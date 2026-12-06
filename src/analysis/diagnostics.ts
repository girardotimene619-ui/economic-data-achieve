import { varlist, numeric } from './dataset'
import { classicalIvDiagnostic, firstStage } from './ivFirstStage'
import { decompose, gramInverse, Matrix } from './linearAlgebra'
import type { Model } from './models'
import { modelLikelihood } from './returned'
import { chisqTail, fTail, moments, renderNumber, type Result } from './results'
import { allowOptions, Cursor, type Command, type Token } from './syntax'

export function diagnostic(model: Model, name: string, command: Command, args: Token[]): Result {
  const noArguments = () => { if (args.length) throw new Error('estat ' + name + ' 不接受变量列表。') }
  if (name === 'gof') {
    allowOptions(command)
    noArguments()
    if (model.method !== 'poisson' || !model.responseModel || model.robust) throw new Error('estat gof 当前支持常规 Poisson 模型。')
    const { pearson, deviance, dfResidual: df } = model.responseModel
    const pDeviance = chisqTail(deviance, df), pPearson = chisqTail(pearson, df)
    return { title: 'Poisson goodness of fit', headers: ['Statistic', 'chi2', 'df', 'p'],
      rows: [['Deviance', deviance, df, pDeviance], ['Pearson', pearson, df, pPearson]],
      numeric: { deviance, pearson, df, pDeviance, pPearson }, returned: { deviance, pearson, df, p_dev: pDeviance, p_pear: pPearson } }
  }
  if (name === 'classification') {
    noArguments()
    allowOptions(command, [], ['cutoff'])
    if (model.method !== 'logit' || !model.unitWeights) throw new Error('estat classification 当前仅支持无权 logit 或 logistic。')
    const option = command.options.get('cutoff')
    const cursor = new Cursor(option ?? [])
    const token = option ? cursor.take() : undefined
    const cutoff = token ? Number(token.text) : .5
    cursor.done()
    if (token && (token.kind !== 'number' || cutoff < 0 || cutoff > 1)) throw new Error('cutoff() 需要 0 到 1 之间的概率。')
    const cells = [[0, 0], [0, 0]]
    model.sample.forEach(index => {
      const prediction = model.fitted(index)! >= cutoff ? 0 : 1
      cells[prediction][model.observed(index) ? 0 : 1]++
    })
    const [[tp, fp], [fn, tn]] = cells, n = model.n
    const pct = (a: number, b: number) => b ? 100 * a / b : null
    const sensitivity = pct(tp, tp + fn), specificity = pct(tn, tn + fp)
    const positivePredictive = pct(tp, tp + fp), negativePredictive = pct(tn, tn + fn), correctlyClassified = pct(tp + tn, n)
    return { title: 'Logistic model classification', lines: ['Cutoff = ' + cutoff],
      headers: ['Classified', 'D', '~D', 'Total'],
      rows: [['+', tp, fp, tp + fp], ['−', fn, tn, fn + tn], ['Total', tp + fn, fp + tn, n]],
      numeric: { cutoff, n, cells, sensitivity, specificity, positivePredictive, negativePredictive, correctlyClassified },
      returned: { P_corr: correctlyClassified, P_pos: positivePredictive, P_neg: negativePredictive,
        P_p1: sensitivity, P_n0: specificity } }
  }
  if (name === 'overid' || name === 'endogenous') { noArguments(); return classicalIvDiagnostic(model, command, name) }
  if (name === 'firststage') { noArguments(); return firstStage(model, command) }
  if (name === 'ic') {
    allowOptions(command)
    noArguments()
    const ll = modelLikelihood(model)
    if (ll === undefined) throw new Error('estat ic 当前支持无权 regress、logit 与 probit。')
    const k = model.names.length
    const aic = -2 * ll + 2 * k, bic = -2 * ll + Math.log(model.n) * k
    return { title: 'Akaike and Bayesian information criteria', headers: ['Obs', 'll(model)', 'df', 'AIC', 'BIC'],
      rows: [[model.n, ll, k, aic, bic]], numeric: { ll, df: k, aic, bic } }
  }
  if (!['vif', 'ovtest', 'hettest'].includes(name)) throw new Error('不支持的回归诊断：estat ' + name + '。')
  if (model.method !== 'regress' || !model.intercept || !model.unitWeights) throw new Error('该诊断仅支持含截距的无权 regress。')
  const k = model.modelDf
  if (!k) throw new Error('当前模型只包含截距。')
  if (name === 'vif') {
    allowOptions(command)
    noArguments()
    const matrix = new Matrix(model.design)
    const inverseGram = gramInverse(matrix)
    const rows = model.names.slice(0, k).map((term, col) => {
      const values = moments(matrix.getColumn(col))
      const vif = Math.max(1, inverseGram.get(col, col) * values.variance! * (values.n - 1))
      return [term, vif, 1 / vif]
    })
    return { title: 'Variance inflation factors', headers: ['Variable', 'VIF', '1/VIF'], rows,
      lines: ['Mean VIF = ' + renderNumber(rows.reduce((sum, row) => sum + Number(row[1]), 0) / k)] }
  }
  if (model.robust) throw new Error('该诊断需要默认 OLS 协方差。')
  const fitted = model.sample.map(index => model.fitted(index)!)
  if (name === 'ovtest') {
    allowOptions(command)
    noArguments()
    const { min, max } = moments(fitted)
    const normalized = fitted.map(value => (value - min!) / (max! - min!))
    const y = model.sample.map(row => model.observed(row)!)
    const x = new Matrix(model.design.map((row, i) => [...row, ...[2, 3, 4].map(power => normalized[i] ** power)]))
    const df = model.n - x.columns
    if (df <= 0) throw new Error('RESET 扩展模型没有足够的残差自由度。')
    const residuals = x.mmul(decompose(x, 'RESET 扩展模型').solve(Matrix.columnVector(y))).to1DArray().map((v, i) => y[i] - v)
    const sse = residuals.reduce((sum, e) => sum + e * e, 0)
    const restricted = model.errors.reduce((sum, e) => sum + e * e, 0)
    if (!(sse > restricted * Number.EPSILON ** 2)) throw new Error('RESET 扩展模型完全拟合。')
    const f = Math.max(0, (restricted - sse) / 3 / (sse / df)), p = fTail(f, 3, df)
    return { title: 'Ramsey RESET test', headers: ['F', 'df1', 'df2', 'Prob > F'],
      rows: [[f, 3, df, p]], numeric: { f, p, df }, returned: { F: f, p, df: 3, df_r: df } }
  }
  allowOptions(command, ['rhs', 'normal', 'iid', 'fstat'])
  const options = ['normal', 'iid', 'fstat'].filter(option => command.options.has(option))
  if (options.length > 1 || (args.length && command.options.has('rhs'))) throw new Error('hettest 的方差假设或回归变量重复指定。')
  const rhs = command.options.has('rhs')
  const columns = varlist(model.data, args)
  const predictors = rhs ? model.design.map(row => row.slice(0, k)) : columns.length ?
    model.sample.map(row => columns.map(col => numeric(model.data.rows[row][col]))) : fitted.map(value => [value])
  if (predictors.some(row => row.some(value => value === null))) throw new Error('hettest 指定的变量在估计样本中有缺失。')
  const width = predictors[0].length, df = model.n - width - 1
  if (df <= 0) throw new Error('异方差检验辅助模型的残差自由度不足。')
  const matrix = new Matrix(predictors.map(row => [...row as number[], 1]))
  const squared = model.errors.map(value => value ** 2)
  const m = moments(squared)
  if (!m.mean || !m.variance) throw new Error('残差平方没有足够变异。')
  const centered = squared.map(value => value / m.mean! - 1)
  const predicted = matrix.mmul(decompose(matrix, '异方差检验辅助模型').solve(Matrix.columnVector(centered))).to1DArray()
  const explained = predicted.reduce((sum, value) => sum + value * value, 0)
  const unexplained = centered.reduce((sum, value, i) => sum + (value - predicted[i]) ** 2, 0)
  const r2 = explained / (explained + unexplained)
  const isF = options[0] === 'fstat', iid = isF || options[0] === 'iid'
  if (isF && !(unexplained > Number.EPSILON ** 2)) throw new Error('辅助模型完全拟合，无法计算 F 检验。')
  const statistic = isF ? (explained / width) / (unexplained / df) : iid ? model.n * r2 : explained / 2
  const p = isF ? fTail(statistic, width, df) : chisqTail(statistic, width)
  return { title: 'Breusch–Pagan/Cook–Weisberg test for heteroskedasticity',
    lines: ['Assumption: ' + (iid ? 'Independent and identically distributed errors' : 'Normal error terms'), 'H0: Constant variance'],
    headers: [isF ? 'F(' + width + ', ' + df + ')' : 'chi2(' + width + ')', isF ? 'Prob > F' : 'Prob > chi2'],
    rows: [[statistic, p]], numeric: { statistic, p, df: width }, returned: { [isF ? 'F' : 'chi2']: statistic, p, df: width, ...(isF ? { df_r: df } : {}) } }
}
