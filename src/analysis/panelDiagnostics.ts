import { isString, numeric, varlist, variable, type Data, type Value } from './dataset'
import { Matrix, inverse } from './linearAlgebra'
import { CholeskyDecomposition } from 'ml-matrix'
import type { Model } from './models'
import { sameEstimationData } from './returned'
import { chisqTail, moments, type Result } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

export function xtsum(data: Data, command: Command, sample: number[]): Result[] {
  allowOptions(command)
  if (!data.time?.panel) throw new Error('请先用 xtset 声明面板变量。')
  const panel = variable(data, data.time.panel)
  const requested = varlist(data, command.arguments, true)
  const columns = requested.filter(col => !isString(data.variables[col]))
  if (!columns.length || (command.arguments.length && columns.length !== requested.length)) throw new Error('xtsum 需要数值变量。')
  return columns.map(col => {
    const groups = new Map<Value, number[]>()
    for (const row of sample) {
      const key = data.rows[row][panel], value = numeric(data.rows[row][col])
      if (key === null || value === null) continue
      const values = groups.get(key) ?? []
      values.push(value)
      groups.set(key, values)
    }
    const samples = [...groups.values()]
    const overall = moments(samples.flat())
    const means = samples.map(values => moments(values).mean!)
    const between = moments(means)
    const within = moments(samples.flatMap((values, i) => values.map(value => value - means[i] + overall.mean!)))
    const sd = (m: ReturnType<typeof moments>) => m.variance === null ? null : Math.sqrt(m.variance)
    const time = groups.size ? overall.n / groups.size : null
    const returned = { N: overall.n, n: groups.size, Tbar: time, mean: overall.mean,
      sd: sd(overall), min: overall.min, max: overall.max, sd_b: sd(between), min_b: between.min, max_b: between.max,
      sd_w: sd(within), min_w: within.min, max_w: within.max }
    return { title: data.variables[col].name, headers: ['', 'Mean', 'Std. dev.', 'Min', 'Max', 'Observations'],
      rows: [['overall', overall.mean, sd(overall), overall.min, overall.max, overall.n],
        ['between', '', sd(between), between.min, between.max, between.n],
        ['within', '', sd(within), within.min, within.max, time]], numeric: returned, returned }
  })
}

export function randomEffectsTest(model: Model | undefined, command: Command): Result {
  allowOptions(command)
  new Cursor(command.arguments).done()
  if (model?.method !== 'xtreg' || model.randomEffectsLm === undefined || !model.panel?.random) {
    throw new Error('xttest0 需要已估计的传统 xtreg, re 及可用的面板残差。')
  }
  const lm = model.randomEffectsLm, p = lm > 0 ? chisqTail(lm, 1) / 2 : 1
  return { title: 'Breusch and Pagan LM test for random effects', lines: ['H0: Var(u) = 0'],
    headers: ['chibar2(01)', 'Prob > chibar2'], rows: [[lm, p]], numeric: { lm, p }, returned: { lm, p, df: 1 } }
}

export function hausman(fe: Model | undefined, re: Model | undefined): Result {
  if (!fe || !re || fe.method !== 'xtreg' || re.method !== 'xtreg' || fe.panel?.random !== false ||
    re.panel?.random !== true || fe.robust || re.robust || fe.outcome !== re.outcome ||
    fe.panel.name !== re.panel.name || fe.n !== re.n || !fe.sample.every((row, i) => row === re.sample[i]) ||
    !sameEstimationData(fe.data, re) || !sameEstimationData(re.data, fe)) {
    throw new Error('当前 Hausman 需要相同数据和样本的传统 xtreg, fe 与 xtreg, re，按此顺序指定。')
  }
  const shared = fe.names.flatMap((name, i) => name === '_cons' || !re.names.includes(name) ? [] : [{ name, i, j: re.names.indexOf(name) }])
  if (!shared.length) throw new Error('两个模型没有可比较的斜率。')
  const difference = shared.map(({ i, j }) => fe.coefficients[i] - re.coefficients[j])
  const variance = new Matrix(shared.map(left => shared.map(right => {
    const first = fe.covariance[left.i][right.i] + fe.covariance[right.i][left.i]
    const second = re.covariance[left.j][right.j] + re.covariance[right.j][left.j]
    return (first - second) / 2
  })))
  if (!new CholeskyDecomposition(variance).isPositiveDefinite()) {
    throw new Error('Hausman 的协方差差矩阵不是正定矩阵；当前不报告不可靠的卡方值。')
  }
  const delta = Matrix.columnVector(difference)
  const statistic = delta.transpose().mmul(inverse(variance, 'Hausman 协方差差矩阵')).mmul(delta).get(0, 0)
  const df = shared.length, p = chisqTail(statistic, df)
  return { title: 'Hausman specification test', lines: ['chi2(' + df + ') = ' + statistic, 'Prob > chi2 = ' + p],
    headers: ['Coefficient', 'Within', 'GLS', 'Difference', 'Std. err.'],
    rows: shared.map(({ name, i, j }, a) => [name, fe.coefficients[i], re.coefficients[j], difference[a], Math.sqrt(variance.get(a, a))]),
    numeric: { statistic, df, p }, returned: { chi2: statistic, df, p } }
}
