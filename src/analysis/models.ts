import { numeric, variable, type Data } from './dataset'
import { complete, designTerms, marginalDesign, modelColumns, response, type MarginalDesign } from './design'
import { expression } from './expression'
import { Cursor, allowOptions, type Command } from './syntax'
import { Matrix, decompose, gramInverse, independentColumns, inverse, sandwich } from './linearAlgebra'
import { chisqTail, critical, displayP, fTail, normalCdf, normalDensity, pValue, renderNumber, type Result } from './results'

export interface Model {
  method: string
  outcome: string
  names: string[]
  omitted?: string[]
  termOrder?: string[]
  ll?: number
  ll0?: number
  designAt?: (row: number) => number[] | null
  dependencies?: string[]
  randomEffectsLm?: number
  coefficients: number[]
  covariance: number[][]
  n: number
  df?: number
  modelDf: number
  r2?: number
  adjR2?: number
  rmse?: number
  statistic: number | null
  p: number | null
  standardErrors: number[]
  intervals: [number, number][]
  pValues: number[]
  level: number
  robust: boolean
  clusters?: number
  vce?: 'hc2' | 'hc3' | 'robust' | 'cluster' | 'conventional'
  clusterVariable?: string
  marginal?: MarginalDesign
  firstStage?: {
    instruments: Matrix
    excluded: number[]
    endogenous: number
    clusters?: (string | number)[]
  }
  sample: number[]
  fitted: (row: number) => number | null
  observed: (row: number) => number | null
  design: number[][]
  errors: number[]
  intercept: boolean
  unitWeights: boolean
  data: Data
  panel?: { name: string; groups: number; random: boolean; min: number; max: number; mean: number;
    within?: number; between?: number; overall?: number; sigmaU: number; sigmaE: number; rho: number; corr?: number; groupF?: number; groupP?: number }
}

function weightRule(data: Data, command: Command) {
  if (!command.weight) return { kind: '', read: () => 1 as number | null }
  const cursor = new Cursor(command.weight)
  cursor.expect('[')
  const weight = cursor.name()
  const kind = ['fw', 'fweight'].includes(weight) ? 'fweight' :
    ['aw', 'aweight'].includes(weight) ? 'aweight' : ''
  if (!kind) throw new Error('当前 regress 支持 aweight 与 fweight。')
  cursor.expect('=')
  const read = expression(data, command.weight.slice(cursor.index, -1))
  return { kind, read: (index: number) => numeric(read({ index, position: index, size: data.rows.length })) }
}

function vce(data: Data, command: Command) {
  const value = command.options.get('vce')
  if (command.options.has('robust') && value) throw new Error('robust 与 vce() 不能重复指定。')
  if (!value) return { robust: command.options.has('robust'), cluster: -1 }
  const cursor = new Cursor(value)
  const name = cursor.name()
  if (name === 'cluster') {
    const cluster = variable(data, cursor.name())
    cursor.done()
    return { robust: true, cluster }
  }
  cursor.done()
  if ((name === 'hc2' || name === 'hc3') && command.name === 'regress') {
    if (command.weight) throw new Error('当前 HC2/HC3 仅支持无权 OLS。')
    return { robust: true, cluster: -1, leverage: name as 'hc2' | 'hc3' }
  }
  if (name === 'robust') return { robust: true, cluster: -1 }
  if ((name === 'ols' && command.name === 'regress') || (name === 'unadjusted' && command.name === 'ivregress')) return { robust: false, cluster: -1 }
  throw new Error('不支持的方差估计方法 vce(' + name + ')。')
}

export function confidence(command: Command) {
  const option = command.options.get('level')
  if (!option) return 95
  const cursor = new Cursor(option)
  const token = cursor.take()
  const level = Number(token.text)
  cursor.done()
  if (token.kind !== 'number' || !(level >= 10 && level <= 99.99)) throw new Error('置信水平必须在 10 至 99.99 之间。')
  return level
}

export function wald(beta: number[], covariance: Matrix) {
  try {
    const values = Matrix.columnVector(beta)
    const value = values.transpose().mmul(inverse(covariance, '检验的协方差矩阵')).mmul(values).get(0, 0)
    return Number.isFinite(value) && value >= 0 ? value : null
  } catch { return null }
}

export function inference(coef: number, variance: number, level: number, df?: number) {
  if (!(variance >= 0) || !Number.isFinite(variance)) throw new Error('无法计算参数方差。')
  const se = Math.sqrt(variance)
  const stat = se > 0 ? coef / se : NaN
  const width = critical(level, df) * se
  return { se, stat, p: pValue(stat, df), lower: coef - width, upper: coef + width }
}

export function modelResult(model: Model): Result {
  const { method, outcome, n, df, modelDf, statistic, p, r2, adjR2, rmse, level, robust, clusters } = model
  const { panel } = model
  const linear = df !== undefined || method === 'regress' || method === 'areg'
  const testLabel = linear ? 'F(' + modelDf + ', ' + df + ')' : ((robust || method === 'ivregress' || panel?.random) ? 'Wald' : 'LR') + ' chi2(' + modelDf + ')'
  const labels = [
    'Number of obs = ' + n,
    ...(modelDf ? [testLabel + ' = ' + renderNumber(statistic), 'Prob > ' + (linear ? 'F' : 'chi2') + ' = ' + renderNumber(displayP(p, statistic ?? NaN))] : []),
    ...(model.ll === undefined ? [] : ['Log likelihood = ' + renderNumber(model.ll)]),
    ...(clusters === undefined ? [] : ['Number of clusters = ' + clusters + (model.clusterVariable ? ' (' + model.clusterVariable + ')' : '')]),
    ...(r2 === undefined ? [] : [(linear || method === 'ivregress' ? 'R-squared' : 'Pseudo R2') + ' = ' + renderNumber(r2)]),
    ...(adjR2 === undefined || method === 'ivregress' ? [] : ['Adj R-squared = ' + renderNumber(adjR2)]),
    ...(rmse === undefined ? [] : ['Root MSE = ' + renderNumber(rmse)]),
    ...(panel ? [panel.name + ' · Number of groups = ' + panel.groups] : []),
    ...(panel && method === 'xtreg' ? [
      'Obs per group: min ' + panel.min + ', avg ' + renderNumber(panel.mean) + ', max ' + panel.max,
      'R-squared (within / between / overall) = ' + [panel.within, panel.between, panel.overall].map(v => renderNumber(v ?? null)).join(' / '),
      'sigma_u = ' + renderNumber(panel.sigmaU), 'sigma_e = ' + renderNumber(panel.sigmaE), 'rho = ' + renderNumber(panel.rho),
      'corr(u_i, Xb) = ' + (panel.random ? '0 (assumed)' : renderNumber(panel.corr ?? null)),
    ] : []),
    ...(panel?.groupF === undefined ? [] : ['F test of group effects (' + (panel.groups - 1) + ', ' + df + ') = ' + renderNumber(panel.groupF) +
      ', Prob > F = ' + renderNumber(panel.groupP ?? null)]),

  ]
  const title = { newey: 'Regression with Newey–West standard errors', regress: 'Linear regression', logit: 'Logistic regression', probit: 'Probit regression', ivregress: 'Instrumental variables 2SLS regression', areg: 'Linear regression, absorbing indicators', xtreg: panel?.random ? 'Random-effects GLS regression' : 'Fixed-effects (within) regression' }[method] ?? method
  return { title, lines: labels,
    headers: [outcome, 'Coef.', robust ? 'Robust std. err.' : 'Std. err.', df === undefined ? 'z' : 't', df === undefined ? 'P>|z|' : 'P>|t|', '[' + level + '% conf.', 'interval]'],
    rows: (model.termOrder ?? model.names).map(name => {
      const index = model.names.indexOf(name)
      if (index === -1) return [name, '0 (omitted)', '', '', '', '', '']
      const coef = model.coefficients[index]
      const [lo, hi] = model.intervals[index]
      return [name, coef, model.standardErrors[index], coef / model.standardErrors[index], displayP(model.pValues[index], coef / model.standardErrors[index]), lo, hi]
    }),
    numeric: {
      n, df, modelDf, statistic, p, r2, adjR2, rmse, clusters, panel, names: model.names, omitted: model.omitted ?? [], ll: model.ll, ll0: model.ll0,
      coefficients: model.coefficients, covariance: model.covariance, standardErrors: model.standardErrors,
      intervals: model.intervals, pValues: model.pValues,
    },
  }
}

function binaryFit(x: Matrix, y: number[], method: string) {
  let beta = Matrix.zeros(x.columns, 1)
  const probit = method === 'probit'
  const objective = (b: Matrix) => x.mmul(b).to1DArray().reduce((sum, eta, i) => {
    const margin = y[i] ? eta : -eta
    return sum + (probit ? Math.log(normalCdf(margin)) : -Math.max(0, -margin) - Math.log1p(Math.exp(-Math.abs(margin))))
  }, 0)
  let likelihood = objective(beta)
  let converged = false
  for (let iteration = 0; iteration < 100; iteration++) {
    const eta = x.mmul(beta).to1DArray()
    const probabilities = eta.map(value => probit ? normalCdf(value) : 1 / (1 + Math.exp(-value)))
    const slopes = eta.map((value, row) => probit ? normalDensity(value) : probabilities[row] * (1 - probabilities[row]))
    if (probabilities.some(p => p < 1e-12 || p > 1 - 1e-12)) throw new Error('极端预测概率或完全分离，无法可靠估计当前模型。')
    const scores = probabilities.map((p, index) => (y[index] - p) * slopes[index] / (p * (1 - p)))
    const weighted = x.to2DArray().map((row, i) => row.map(value => value * slopes[i] / Math.sqrt(probabilities[i] * (1 - probabilities[i]))))
    const design = new Matrix(weighted)
    const delta = gramInverse(design).mmul(x.transpose().mmul(Matrix.columnVector(scores)))
    let scale = 1
    let candidate = Matrix.add(beta, delta)
    let next = objective(candidate)
    while ((!Number.isFinite(next) || next < likelihood - 1e-12) && scale > 1 / 1024) {
      scale /= 2
      candidate = Matrix.add(beta, Matrix.mul(delta, scale))
      next = objective(candidate)
    }
    if (!Number.isFinite(next) || next < likelihood - 1e-10) throw new Error('模型似然无法收敛。')
    beta = candidate
    likelihood = next
    if (delta.to1DArray().every((value, i) => Math.abs(value * scale) <= 1e-9 * (1 + Math.abs(beta.get(i, 0))))) {
      converged = true
      break
    }
  }
  if (!converged) throw new Error('模型未收敛，请检查样本和分离。')
  // For probit, Stata uses the observed Hessian rather than the expected information.
  const eta = x.mmul(beta).to1DArray()
  const information = eta.map((value, i) => {
    if (!probit) { const p = 1 / (1 + Math.exp(-value)); return p * (1 - p) }
    const signed = y[i] ? value : -value
    const ratio = normalDensity(signed) / normalCdf(signed)
    return ratio * (ratio + signed)
  })
  const hessianDesign = new Matrix(x.to2DArray().map((row, i) => row.map(value => value * Math.sqrt(information[i]))))
  return { coefficients: beta.to1DArray(), covariance: gramInverse(hessianDesign), likelihood }
}

export function fit(data: Data, command: Command, selected: number[]): Model {
  const binary = command.name === 'logit' || command.name === 'probit'
  const iv = command.name === 'ivregress'
  const newey = command.name === 'newey'
  if (binary) allowOptions(command, [], ['level'])
  else if (iv) allowOptions(command, ['small'], ['vce', 'level'])
  else if (newey) allowOptions(command, ['noconstant'], ['lag', 'level'])
  else allowOptions(command, ['noconstant', 'robust'], ['vce', 'level'])
  let lag = 0
  if (newey) {
    const lagOption = command.options.get('lag')
    if (!lagOption) throw new Error('newey 必须指定 lag(#)。')
    const cursor = new Cursor(lagOption)
    lag = cursor.integer()
    cursor.done()
    if (lag < 0) throw new Error('newey 的滞后阶数不能为负。')
    if (!data.time?.time || data.time.panel) throw new Error('newey 需要 tsset 声明单一时间序列。')
    if (command.weight) throw new Error('当前 newey 仅支持无权回归。')
  }
  if ((binary || iv) && command.weight) throw new Error(command.name + ' 的加权估计暂未支持。')
  const { robust: sandwichVce, cluster, leverage } = vce(data, command)
  const robust = sandwichVce || newey
  const level = confidence(command)
  const args = new Cursor(command.arguments)
  if (iv) args.expect('2')
  if (iv) {
    // The tokenizer keeps the numerical prefix of the official 2sls subcommand.
    args.expect('sls')
  }
  const dependent = response(data, args.take())
  const raw = command.arguments.slice(args.index)
  const left = raw.findIndex(token => token.text === '(')
  const equal = raw.findIndex(token => token.text === '=')
  const right = raw.findIndex(token => token.text === ')')
  if (iv && !(left >= 0 && equal > left + 1 && right === raw.length - 1 && right > equal + 1)) {
    throw new Error('使用 ivregress 2sls y exog (endog = instruments)。')
  }
  const exogenous = designTerms(data, iv ? raw.slice(0, left) : raw)
  const endogenous = iv ? designTerms(data, raw.slice(left + 1, equal)) : []
  const instruments = iv ? [...exogenous, ...designTerms(data, raw.slice(equal + 1, right))] : []
  if (iv && [...exogenous, ...endogenous, ...instruments].some(term => term.length !== 1 || term[0].kind !== 'continuous')) {
    throw new Error('ivregress 2sls 当前仅支持普通数值变量。')
  }
  const terms = [...endogenous, ...exogenous]
  const small = command.options.has('small')
  if (iv && small && cluster >= 0) throw new Error('ivregress 的 small 与聚类组合暂未验证。')
  const intercept = !command.options.has('noconstant')
  const weights = weightRule(data, command)
  const sample: number[] = []
  let w: number[] = []
  let y: number[] = []
  for (const row of selected) {
    const value = numeric(dependent.read(row))
    if (value === null || !complete(terms, row) || !complete(instruments, row)) continue
    if (cluster !== -1 && [null, ''].includes(data.rows[row][cluster] as null | '')) continue
    const weight = weights.read(row)
    if (weight === null || weight === 0) continue
    if (weight < 0 || (weights.kind === 'fweight' && !Number.isSafeInteger(weight))) throw new Error('样本含有无效的回归权重。')
    sample.push(row)
    w.push(weight)
    y.push(value)
  }
  if (!sample.length) throw new Error('没有完整的有效观测。')
  if (newey) {
    const time = variable(data, data.time!.time!)
    const delta = data.time!.delta
    if (lag >= sample.length) throw new Error('newey 的 lag() 须小于估计样本量。')
    if (sample.some((row, i) => i && Number(data.rows[row][time]) - Number(data.rows[sample[i - 1]][time]) !== delta)) {
      throw new Error('newey 的有效时间样本不连续或未按时间排序。')
    }
  }
  const n = weights.kind === 'fweight' ? w.reduce((sum, weight) => sum + weight, 0) : sample.length
  if (!Number.isSafeInteger(n)) throw new Error('频数权重合计超出精确整数范围。')
  if (weights.kind === 'aweight') {
    const total = w.reduce((sum, weight) => sum + weight, 0)
    if (!Number.isFinite(total) || !(total > 0)) throw new Error('权重合计无法计算。')
    w = w.map(weight => weight / (total / n))
  }
  if (binary) {
    y = y.map(value => Number(value !== 0))
    if (new Set(y).size !== 2) throw new Error('因变量没有同时包含零和非零观测。')
  }
  const allColumns = modelColumns(terms, sample, intercept)
  const rawDesign = sample.map(row => allColumns.map(column => column.at(row)))
  const full = new Matrix(rawDesign.map((row, i) => row.map(value => value * Math.sqrt(w[i]))))
  const kept = command.name === 'regress' || newey ? independentColumns(full, intercept) : allColumns.map((_, i) => i)
  if (!kept.length) throw new Error('模型完全共线，没有可估计的系数。')
  const active = new Set(kept)
  const omitted = allColumns.flatMap((column, i) => active.has(i) ? [] : [column.name])
  const columns = kept.map(i => allColumns[i])
  const k = columns.length
  if (n <= k || sample.length < k) throw new Error('估计需要足够的观测和正的残差自由度。')
  const design = rawDesign.map(row => kept.map(i => row[i]))
  const x = full.selection(sample.map((_, i) => i), kept)
  const observed = (row: number) => numeric(dependent.read(row))
  const link = binary ? (value: number) => command.name === 'probit' ? normalCdf(value) : 1 / (1 + Math.exp(-value)) : (value: number) => value
  let coefficients: number[]
  let covariance: Matrix
  let df: number | undefined
  let clusters: number | undefined
  let r2: number | undefined
  let adjR2: number | undefined
  let rmse: number | undefined
  let ll: number | undefined
  let ll0: number | undefined
  let statistic: number | null = null
  let p: number | null = null
  let errors: number[] = []
  let firstStage: Model['firstStage']
  const modelDf = k - Number(intercept)
  if (binary) {
    decompose(x)
    const fitted = binaryFit(x, y, command.name)
    coefficients = fitted.coefficients
    covariance = fitted.covariance
    const ratio = y.reduce((sum, value) => sum + value, 0) / n
    ll = fitted.likelihood
    ll0 = n * (ratio * Math.log(ratio) + (1 - ratio) * Math.log1p(-ratio))
    r2 = 1 - fitted.likelihood / ll0
    if (modelDf) { statistic = Math.max(0, 2 * (fitted.likelihood - ll0)); p = chisqTail(statistic, modelDf) }
  } else {
    let estimatingX = x
    if (iv) {
      const instrumentColumns = modelColumns(instruments, sample, intercept)
      const z = new Matrix(sample.map(row => instrumentColumns.map(column => column.at(row))))
      estimatingX = z.mmul(decompose(z, '工具变量矩阵').solve(x))
      firstStage = {
        instruments: z,
        excluded: instrumentColumns.flatMap((_, i) => i >= exogenous.length && i < instrumentColumns.length - Number(intercept) ? [i] : []),
        endogenous: endogenous.length,
        ...(cluster >= 0 ? { clusters: sample.map(row => data.rows[row][cluster] as string | number) } : {}),
      }
    }
    const svd = decompose(estimatingX)
    const bread = gramInverse(estimatingX, svd)
    coefficients = svd.solve(Matrix.columnVector(y.map((value, i) => Math.sqrt(w[i]) * value))).to1DArray()
    errors = y.map((value, i) => value - design[i].reduce((sum, term, j) => sum + term * coefficients[j], 0))
    const sse = errors.reduce((sum, error, i) => sum + w[i] * error ** 2, 0)
    const weightSum = w.reduce((sum, weight) => sum + weight, 0)
    const mean = intercept ? y.reduce((sum, value, i) => sum + value * w[i], 0) / weightSum : 0
    const tss = y.reduce((sum, value, i) => sum + w[i] * (value - mean) ** 2, 0)
    if (!(sse > tss * 1e-27) || !(tss > 0) || !Number.isFinite(tss + sse)) throw new Error('因变量没有变异，或模型完全拟合，无法可靠计算推断统计量。')
    df = iv && !small ? undefined : n - k
    const mse = sse / (iv && !small ? n : n - k)
    rmse = Math.sqrt(mse)
    r2 = sse > tss && iv ? undefined : 1 - sse / tss
    if (r2 !== undefined) adjR2 = 1 - sse / tss * (n - Number(intercept)) / (n - k)
    const scoreDesign = iv ? estimatingX.to2DArray() : design
    if (newey) {
      const scores = new Matrix(design.map((row, i) => row.map(value => value * errors[i])))
      const scoreTranspose = scores.transpose()
      const meat = scoreTranspose.mmul(scores)
      for (let offset = 1; offset <= lag; offset++) {
        const lagged = scores.subMatrix(0, sample.length - offset - 1, 0, k - 1)
        const current = scores.subMatrix(offset, sample.length - 1, 0, k - 1)
        const cross = lagged.transpose().mmul(current)
        meat.add(Matrix.add(cross, cross.transpose()).mul(1 - offset / (lag + 1)))
      }
      covariance = bread.mmul(meat).mmul(bread.transpose()).mul(n / (n - k))
    } else if (cluster !== -1) {
      const groups = new Map<number | string, number[]>()
      sample.forEach((row, i) => {
        const key = data.rows[row][cluster]!
        const score = groups.get(key) ?? Array<number>(k).fill(0)
        scoreDesign[i].forEach((value, j) => { score[j] += value * w[i] * errors[i] })
        groups.set(key, score)
      })
      clusters = groups.size
      if (clusters < 2) throw new Error('聚类稳健方差至少需要两个有效聚类。')
      const correction = iv ? 1 :
        clusters / (clusters - 1) * (n - 1) / (n - k)
      covariance = sandwich(bread, [...groups.values()], correction)
      if (!iv) df = clusters - 1
    } else if (leverage) {
      const scores = design.map((row, i) => {
        const hat = row.reduce((total, x, j) => total + x * row.reduce((subtotal, z, m) => subtotal + z * bread.get(j, m), 0), 0)
        if (hat < -1e-10 || 1 - hat < 1e-12) throw new Error('有观测的杠杆值等于 1，无法计算 ' + leverage.toUpperCase() + '。')
        const error = errors[i] / (leverage === 'hc2' ? Math.sqrt(1 - Math.max(hat, 0)) : 1 - Math.max(hat, 0))
        return row.map(x => x * error)
      })
      covariance = sandwich(bread, scores, 1)
    } else if (robust) {
      const scores = scoreDesign.map((row, i) => row.map(value => value * errors[i] * (weights.kind === 'fweight' ? Math.sqrt(w[i]) : w[i])))
      covariance = sandwich(bread, scores, iv && !small ? 1 : n / (n - k))
    } else covariance = bread.mul(mse)
    if (modelDf) {
      if (!robust && !iv) statistic = Math.max(0, (tss - sse) / modelDf / mse)
      else {
        const joint = wald(coefficients.slice(0, modelDf), covariance.subMatrix(0, modelDf - 1, 0, modelDf - 1))
        statistic = joint === null ? null : df === undefined ? joint : joint / modelDf
      }
      if (statistic !== null) p = df === undefined ? chisqTail(statistic, modelDf) : fTail(statistic, modelDf, df)
    }
  }
  const inferred = coefficients.map((coefficient, i) => inference(coefficient, covariance.get(i, i), level, df))
  const designAt = (row: number) => complete(terms, row) ? columns.map(column => column.at(row)) : null
  const sources = [dependent, ...terms.flat(), ...instruments.flat()]
  const marginal = ['regress', 'logit', 'probit'].includes(command.name) ? marginalDesign(terms, columns, sample) : undefined
  const timeDependent = newey || sources.some(term => term.source !== term.name)
  const dependencies = [...new Set([...sources.map(term => term.source),
    ...(timeDependent ? [data.time?.panel, data.time?.time].filter((name): name is string => !!name) : [])])]
  return {
    method: command.name, outcome: dependent.name, names: columns.map(column => column.name), coefficients,
    omitted, termOrder: allColumns.map(column => column.name), ll, ll0, designAt, dependencies, firstStage, marginal,
    covariance: covariance.to2DArray(), n, df, modelDf, r2, adjR2, rmse, statistic, p, level, robust, clusters, vce: leverage,
    standardErrors: inferred.map(item => item.se), intervals: inferred.map(item => [item.lower, item.upper]), pValues: inferred.map(item => item.p),
    sample, observed, fitted: row => {
      const values = designAt(row)
      return values ? link(values.reduce((total, value, index) => total + value * coefficients[index], 0)) : null
    },
    design, errors, intercept, unitWeights: !weights.kind, data,
  }
}

export function linearCombination(model: Model, vector: number[], level: number) {
  const coefficient = model.coefficients.reduce((total, value, index) => total + value * vector[index], 0)
  const variance = model.covariance.reduce((total, row, i) =>
    total + row.reduce((sum, value, j) => sum + value * vector[i] * vector[j], 0), 0)
  return { coefficient, ...inference(coefficient, variance, level, model.df) }
}
