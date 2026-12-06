import { absentValue, isString, variable, type Data, type Value } from './dataset'
import { decompose, Matrix } from './linearAlgebra'
import { confidence, fit, inference, type Model } from './models'
import type { Result } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

export function resample(data: Data, prefix: Command, regression: Command, random: () => number,
  cancelled: () => boolean): { model: Model; result: Result } {
  const bootstrap = prefix.name === 'bootstrap'
  allowOptions(prefix, [], bootstrap ? ['reps', 'seed', 'level'] : ['cluster', 'level'])
  if (regression.name !== 'regress' || regression.weight || regression.options.size || regression.by || regression.condition || regression.range) {
    throw new Error('当前重抽样仅支持不带限定词、权重或选项的 regress。')
  }
  if (regression.arguments.some(token => token.kind !== 'word' || token.text.includes('.'))) {
    throw new Error('当前重抽样仅支持普通数值变量。')
  }
  const args = new Cursor(prefix.arguments)
  args.expect('_b')
  let coefficient: string | undefined
  if (args.accept('[')) { coefficient = args.name(); args.expect(']') }
  args.done()
  const cluster = new Cursor(prefix.options.get('cluster') ?? [])
  const clusterIndex = cluster.peek() ? variable(data, cluster.name()) : undefined
  cluster.done()
  const available = data.rows.flatMap((row, index) => clusterIndex === undefined || !absentValue(row[clusterIndex]) ? [index] : [])
  const full = fit(data, regression, available)
  if (full.omitted?.length) throw new Error('当前重抽样不支持原估计存在省略项。')
  const n = full.n, k = full.names.length
  const indices = coefficient ? [full.names.indexOf(coefficient)] : full.names.map((_, i) => i)
  if (indices.includes(-1)) throw new Error('回归没有请求的系数：' + coefficient)
  const names = indices.map(index => full.names[index])
  const dependent = full.sample.map(row => full.observed(row)!)
  const groups = new Map<Value, number[]>()
  full.sample.forEach((row, index) => {
    const key = clusterIndex === undefined ? index : data.rows[row][clusterIndex]
    const members = groups.get(key) ?? []
    members.push(index)
    groups.set(key, members)
  })
  const parameters = new Cursor(prefix.options.get('reps') ?? [])
  const reps = bootstrap ? parameters.peek() ? parameters.integer() : 50 : groups.size
  parameters.done()
  if (reps < 2 || reps > 500 || reps * n * k > 5_000_000) throw new Error('重抽样需要至少两次重复，当前最多 500 次并限制总计算规模。')
  const seedOption = new Cursor(prefix.options.get('seed') ?? [])
  let state = seedOption.peek() ? seedOption.integer() : undefined
  if (state !== undefined && (state < 0 || state > 2147483647)) throw new Error('seed() 需要 Stata 范围内的非负整数。')
  seedOption.done()
  const draw = () => {
    if (state === undefined) return random()
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  const all = full.sample.map((_, i) => i)
  const exclude = [...groups.values()]
  const successes: number[][] = []
  const trials: { observations: number[]; coefficients?: number[]; error?: string }[] = []
  for (let i = 0; i < reps; i++) {
    if (cancelled()) throw new Error('已取消脚本。')
    const chosen = bootstrap ? all.map(() => Math.floor(draw() * n)) : all.filter(index => !exclude[i].includes(index))
    const observations = chosen.map(index => full.sample[index] + 1)
    try {
      if (chosen.length <= k) throw new Error('重复样本残差自由度不足。')
      const X = new Matrix(chosen.map(index => full.design[index]))
      const beta = decompose(X, '重复样本设计矩阵').solve(Matrix.columnVector(chosen.map(index => dependent[index])))
      const coefficients = indices.map(index => beta.get(index, 0))
      successes.push(coefficients)
      trials.push({ observations, coefficients })
    } catch (error) {
      trials.push({ observations, error: String(error instanceof Error ? error.message : error) })
    }
  }
  if (successes.length < 2 || !bootstrap && successes.length !== reps) throw new Error('有效重复不足或 jackknife 存在失败的删组样本，无法估计方差。')
  const draws = new Matrix(successes)
  const centered = draws.subRowVector(draws.mean('column'))
  const m = successes.length
  const covariance = centered.transpose().mmul(centered).mul(bootstrap ? 1 / (m - 1) : (m - 1) / m)
  const coefficients = indices.map(i => full.coefficients[i])
  const df = bootstrap ? undefined : m - 1
  const level = confidence(prefix)
  const info = coefficients.map((b, i) => inference(b, covariance.get(i, i), level, df))
  const std = info.map(item => item.se)
  const model: Model = { ...full, method: prefix.name, names, termOrder: undefined, coefficients,
    covariance: covariance.to2DArray(), standardErrors: std, intervals: info.map(item => [item.lower, item.upper]),
    pValues: info.map(item => item.p), df, modelDf: names.length, statistic: null, p: null, unitWeights: false,
    fitted: () => null, designAt: undefined, marginal: undefined, rmse: undefined, r2: undefined, adjR2: undefined }
  const failed = reps - m
  const result: Result = { title: bootstrap ? 'Bootstrap results' : 'Jackknife results',
    lines: ['Number of obs = ' + n, 'Replications = ' + reps + ', successful = ' + m + ', failed = ' + failed,
      ...(bootstrap ? ['浏览器随机流不同于原生 Stata。'] : [])],
    headers: ['Statistic', 'Observed', 'Std. err.', bootstrap ? 'z' : 't', 'p', '[' + level + '% conf.', 'interval]'],
    rows: info.map((r, i) => [names[i], coefficients[i], r.se, r.stat, r.p, r.lower, r.upper]),
    numeric: { n, reps, failed, successful: m, names, coefficients, covariance: covariance.to2DArray(), standardErrors: std,
      intervals: model.intervals, pValues: model.pValues, trials },
  }
  return { model, result }
}
