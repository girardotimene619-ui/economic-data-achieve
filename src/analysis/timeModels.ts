import { EigenvalueDecomposition } from 'ml-matrix'
import { isString, numeric, timeReader, variable, varlist, type Data } from './dataset'
import { decompose, gramInverse, Matrix } from './linearAlgebra'
import { confidence, inference, wald, type Model } from './models'
import { chisqTail, critical, normalCdf, renderNumber, type Result } from './results'
import { numberList } from './script'
import { allowOptions, Cursor, type Command } from './syntax'

export interface VarSystem {
  equations: string[]
  terms: string[]
  lags: number[]
  beta: Matrix
  sigma: Matrix
  invXX: Matrix
  prediction: (equation: string, index: number, residual: boolean) => number | null
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const vectorNames = (columns: string[], lags: number[]) => [
  ...lags.flatMap(lag => columns.map(name => (lag === 1 ? 'L.' : 'L' + lag + '.') + name)), '_cons',
]

function requireTime(data: Data, name: string) {
  if (!data.time?.time || data.time.panel) throw new Error(name + ' 需要 tsset 声明单一时间序列。')
  return data.time
}

export function fitVar(data: Data, command: Command, selected: number[]): { model: Model; result: Result } {
  allowOptions(command, ['dfk'], ['lags', 'level'])
  const clock = requireTime(data, 'var')
  const cols = varlist(data, command.arguments)
  if (cols.length < 2 || cols.length > 12 || cols.some(i => isString(data.variables[i]))) {
    throw new Error('当前 VAR 支持 2–12 个数值内生变量。')
  }
  const tokens = command.options.get('lags')
  const lags = (tokens ? numberList(tokens.map(t => (t.space ? ' ' : '') + t.text).join('')).map(Number) : [1, 2]).sort((a, b) => a - b)
  if (!lags.length || new Set(lags).size !== lags.length || lags.some(n => n < 1 || n > 20)) throw new Error('lags() 需要 1–20 阶互不重复的正整数。')
  const names = cols.map(i => data.variables[i].name), terms = vectorNames(names, lags)
  if (terms.length * names.length > 128) throw new Error('VAR 最多支持 128 个方程系数。')
  const time = timeReader(data)
  function designAt(index: number) {
    const values = lags.flatMap(order => names.map(name => numeric(time(name, index, [{ op: 'L', order }]))))
    return values.some(value => value === null) ? null : [...values as number[], 1]
  }
  const sample: number[] = [], design: number[][] = [], outcomes: number[][] = []
  selected.forEach(index => {
    const x = designAt(index), y = cols.map(col => numeric(data.rows[index][col]))
    if (x && y.every(v => v !== null)) {
      sample.push(index)
      design.push(x)
      outcomes.push(y as number[])
    }
  })
  const n = sample.length, k = terms.length, g = names.length
  if (n <= k) throw new Error('VAR 没有足够的完整滞后或残差自由度。')
  const X = new Matrix(design), Y = new Matrix(outcomes)
  const dec = decompose(X, 'VAR 设计矩阵')
  const beta = dec.solve(Y)
  const E = Matrix.sub(Y, X.mmul(beta))
  const invXX = gramInverse(X, dec)
  const dfk = command.options.has('dfk')
  const sigma = E.transpose().mmul(E).div(dfk ? n - k : n)
  const covariance = new Matrix(range(g * k).map(i => range(g * k).map(j =>
    sigma.get(Math.floor(i / k), Math.floor(j / k)) * invXX.get(i % k, j % k))))
  const eqTerms = names.flatMap(name => terms.map(term => name + ':' + term))
  const coefficients = names.flatMap((_, i) => beta.getColumn(i))
  const level = confidence(command)
  const inferred = coefficients.map((coef, i) => inference(coef, covariance.get(i, i), level))
  const prediction = (equation: string, row: number, residual: boolean) => {
    const index = names.indexOf(equation)
    if (index < 0) throw new Error('找不到 VAR 方程 ' + equation + '。')
    const values = designAt(row)
    if (!values) return null
    const xb = values.reduce((total, value, i) => total + value * beta.get(i, index), 0)
    if (!residual) return xb
    const observed = numeric(data.rows[row][cols[index]])
    return observed === null ? null : observed - xb
  }
  const system: VarSystem = { equations: names, terms, lags, beta, sigma, invXX, prediction }
  const model: Model = {
    method: 'var', outcome: names.join(' '), names: eqTerms, coefficients, covariance: covariance.to2DArray(),
    n, modelDf: k - 1, statistic: null, p: null, level, robust: false,
    standardErrors: inferred.map(x => x.se), intervals: inferred.map(x => [x.lower, x.upper]), pValues: inferred.map(x => x.p),
    data, sample, dependencies: [...names, clock.time!], design, errors: E.getColumn(0), intercept: true, unitWeights: true,
    fitted: row => prediction(names[0], row, false), observed: row => numeric(data.rows[row][cols[0]]), vectorSystem: system,
  }
  return { model, result: { title: 'Vector autoregression', lines: ['Number of obs = ' + n],
    headers: ['Equation: coefficient', 'Coef.', 'Std. err.', 'z', 'P>|z|', '[' + level + '% conf.', 'interval]'],
    rows: eqTerms.map((name, i) => [name, coefficients[i], inferred[i].se, inferred[i].stat,
      inferred[i].p, inferred[i].lower, inferred[i].upper]),
    numeric: { n, coefficients, terms, equations: names, beta: beta.to2DArray(), sigma: sigma.to2DArray(),
      covariance: covariance.to2DArray(), standardErrors: inferred.map(x => x.se), dfk } } }
}

export function varDiagnostic(model: Model | undefined, command: Command): Result {
  allowOptions(command)
  new Cursor(command.arguments).done()
  const system = model?.vectorSystem
  if (!system) throw new Error(command.name + ' 需要活动 VAR 模型。')
  const { equations, terms, lags, beta, sigma, invXX } = system
  const g = equations.length, p = lags.at(-1)!
  if (command.name === 'varstable') {
    const companion = Matrix.zeros(g * p, g * p)
    lags.forEach((lag, lagIndex) => equations.forEach((_, response) => equations.forEach((__, variable) =>
      companion.set(response, (lag - 1) * g + variable, beta.get(lagIndex * g + variable, response)))))
    for (let i = g; i < g * p; i++) companion.set(i, i - g, 1)
    const eigen = new EigenvalueDecomposition(companion)
    const roots = eigen.realEigenvalues.map((real, i) => {
      const imaginary = eigen.imaginaryEigenvalues[i]
      return { real, imaginary, modulus: Math.hypot(real, imaginary) }
    }).sort((a, b) => b.modulus - a.modulus)
    const stable = roots.every(root => root.modulus < 1)
    return { title: 'Eigenvalue stability condition', headers: ['Real', 'Imaginary', 'Modulus'],
      rows: roots.map(root => [root.real, root.imaginary, root.modulus]), lines: [stable ? 'VAR is stable.' : 'VAR is not stable.'],
      numeric: { roots, moduli: roots.map(root => root.modulus), stable } }
  }
  const numeric = equations.flatMap((equation, response) => {
    const others = equations.flatMap((name, variable) => variable === response ? [] : [{
      excluded: name, indices: lags.map((_, i) => i * g + variable),
    }])
    const groups = [...others, { excluded: 'ALL', indices: others.flatMap(group => group.indices) }]
    return groups.map(({ excluded, indices }) => {
      if (!indices.length || indices.some(i => i >= terms.length - 1)) throw new Error('不能构造 Granger 限制。')
      const covariance = invXX.selection(indices, indices).mul(sigma.get(response, response))
      const chi2 = wald(indices.map(i => beta.get(i, response)), covariance)
      if (chi2 === null) throw new Error('Granger 检验方差矩阵不可识别。')
      return { equation, excluded, chi2, df: indices.length, p: chisqTail(chi2, indices.length) }
    })
  })
  return { title: 'Granger causality Wald tests', headers: ['Equation', 'Excluded', 'chi2', 'df', 'p'],
    rows: numeric.map(item => [item.equation, item.excluded, item.chi2, item.df, item.p]), numeric }
}

// Fuller table entries at sample sizes 25, 50, 100 and 250. The Stata
// time-series manual specifies linear interpolation between the entries.
const fuller = {
  noConstant: [[-2.66, -1.95, -1.60], [-2.62, -1.95, -1.61], [-2.60, -1.95, -1.61], [-2.58, -1.95, -1.62]],
  constant: [[-3.75, -3.00, -2.63], [-3.58, -2.93, -2.60], [-3.51, -2.89, -2.58], [-3.46, -2.88, -2.57]],
  trend: [[-4.38, -3.60, -3.24], [-4.15, -3.50, -3.18], [-4.04, -3.45, -3.15], [-3.99, -3.43, -3.13]],
}
const tableSizes = [25, 50, 100, 250]

// MacKinnon (1994) asymptotic response surface for one series.
const surfaces = {
  constant: { split: -1.61, minimum: -18.83, maximum: 2.74, tail: [2.1659, 1.4412, .038269], body: [1.7339, .93202, -.12745, -.010368] },
  trend: { split: -2.89, minimum: -16.18, maximum: .7, tail: [3.2512, 1.6047, .049588], body: [2.5261, .61654, -.37956, -.060285] },
}

export function dickeyFuller(data: Data, command: Command, selected: number[]): Result {
  allowOptions(command, ['trend', 'noconstant', 'regress'], ['lags'])
  const clock = requireTime(data, 'dfuller')
  const timeCol = variable(data, clock.time!)
  const args = new Cursor(command.arguments)
  const col = variable(data, args.name())
  args.done()
  const name = data.variables[col].name
  if (isString(data.variables[col])) throw new Error('dfuller 需要数值变量。')
  const lagOption = new Cursor(command.options.get('lags') ?? [])
  const lags = lagOption.peek() ? lagOption.integer() : 0
  lagOption.done()
  if (lags < 0 || lags > 20) throw new Error('当前 dfuller 只支持 0–20 阶滞后。')
  const trend = command.options.has('trend'), constant = !command.options.has('noconstant')
  if (trend && !constant) throw new Error('trend 与 noconstant 不能同时使用。')
  const time = timeReader(data)
  const read = (index: number, op: 'L' | 'D', lag: number) =>
    numeric(time(name, index, [...(lag ? [{ op: 'L', order: lag }] : []), ...(op === 'D' ? [{ op: 'D', order: 1 }] : [])]))
  const design: number[][] = [], outcomes: number[] = []
  const origin = numeric(data.rows[0]?.[timeCol] ?? null) ?? 0
  for (const index of selected) {
    const row = [read(index, 'L', 1), ...range(lags).map(i => read(index, 'D', i + 1))]
    if (trend) row.push((numeric(data.rows[index][timeCol])! - origin) / clock.delta + 1)
    if (constant) row.push(1)
    const dep = read(index, 'D', 0)
    if (dep !== null && row.every(value => value !== null)) {
      design.push(row as number[])
      outcomes.push(dep)
    }
  }
  const N = outcomes.length, k = 1 + lags + Number(trend) + Number(constant)
  if (N <= k) throw new Error('ADF 辅助回归没有足够的完整观测或自由度。')
  const X = new Matrix(design), y = Matrix.columnVector(outcomes)
  const dec = decompose(X, 'ADF 辅助回归')
  const beta = dec.solve(y)
  const residual = Matrix.sub(y, X.mmul(beta)).to1DArray()
  const mse = residual.reduce((sum, e) => sum + e ** 2, 0) / (N - k)
  if (!(mse > 0)) throw new Error('ADF 辅助回归完全拟合。')
  const cov = gramInverse(X, dec).mul(mse)
  const estimates = beta.to1DArray().map((coef, i) => inference(coef, cov.get(i, i), 95, N - k))
  const Zt = estimates[0].stat
  const surface = trend ? surfaces.trend : surfaces.constant
  const coefficients = Zt <= surface.split ? surface.tail : surface.body
  const approximation = coefficients.reduceRight((sum, b) => Zt * sum + b, 0)
  const p = constant ? Zt > surface.maximum ? 1 : Zt < surface.minimum ? 0 : normalCdf(approximation) : undefined
  const names = ['L.' + name, ...range(lags).map(i => 'L' + (i ? i + 1 : '') + 'D.' + name),
    ...(trend ? ['_trend'] : []), ...(constant ? ['_cons'] : [])]
  const table = estimates.map((item, i) => [beta.get(i, 0), item.se, item.stat, item.p, item.lower, item.upper])
  if (N < tableSizes[0] || N > tableSizes.at(-1)!) throw new Error('当前 Fuller 临界值表仅支持 25–250 条有效观测。')
  const right = Math.max(1, tableSizes.findIndex(size => size >= N)), left = right - 1
  const proportion = (N - tableSizes[left]) / (tableSizes[right] - tableSizes[left])
  const bounds = fuller[trend ? 'trend' : constant ? 'constant' : 'noConstant']
  const [cv_1, cv_5, cv_10] = bounds[left].map((value, i) => value + proportion * (bounds[right][i] - value))
  const returned = { N, lags, Zt, cv_1, cv_5, cv_10, level: 95, ...(p === undefined ? {} : { p }) }
  const rtable = table.map(row => [...row, N - k, critical(95, N-k), 0])
  return { title: 'Augmented Dickey–Fuller test', lines: ['Number of obs = ' + N, 'Z(t) = ' + Zt,
    'Dickey–Fuller critical values (1% / 5% / 10%) = ' + [cv_1, cv_5, cv_10].map(renderNumber).join(' / '),
    ...(p === undefined ? [] : ['MacKinnon approximate p-value = ' + p])],
    numeric: { ...returned, coefficients: beta.to1DArray(), covariance: cov.to2DArray(), names },
    ...(command.options.has('regress') ? { headers: ['Term', 'Coef.', 'Std. err.', 't', 'p', '95% lower', '95% upper'],
      rows: table.map((row, i) => [names[i], ...row]) } : {}),
    returned, matrices: { table: range(9).map(j => rtable.map(row => row[j])) } }
}
