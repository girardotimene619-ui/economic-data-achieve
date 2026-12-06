import { jStat } from 'jstat'
import { absentValue, numeric, variable, type Data, type Value } from './dataset'
import { complete, designTerms, modelColumns, response } from './design'
import { decompose, gramInverse, independentColumns, Matrix, sandwich } from './linearAlgebra'
import { confidence, inference, wald, type Model } from './models'
import { chisqTail } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

export type Family = 'gaussian' | 'binomial' | 'poisson'
export type ResponsePrediction = 'xb' | 'n' | 'ir' | 'mu' | 'pearson' | 'deviance'
const logistic = (x: number) => x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x))
const logLogistic = (x: number) => -Math.max(0, -x) - Math.log1p(Math.exp(-Math.abs(x)))
const norm2 = (values: number[]) => values.reduce((sum, value) => sum + value * value, 0)
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

function familyRules(family: Family) {
  if (family === 'gaussian') return {
    mean: (eta: number) => eta,
    variance: () => 1,
    likelihood: (y: number, eta: number) => -.5 * (y - eta) ** 2,
    deviance: (y: number, mean: number) => (y - mean) ** 2,
  }
  if (family === 'binomial') return {
    mean: logistic,
    variance: (mean: number) => mean * (1 - mean),
    likelihood: (y: number, eta: number) => logLogistic(y ? eta : -eta),
    deviance: (y: number, mean: number) => -2 * (y ? Math.log(mean) : Math.log1p(-mean)),
  }
  return {
    mean: Math.exp,
    variance: (mean: number) => mean,
    likelihood: (y: number, eta: number) => y * eta - Math.exp(eta),
    deviance: (y: number, mean: number) => 2 * ((y ? y * Math.log(y / mean) : 0) - (y - mean)),
  }
}

function estimate(X: Matrix, y: number[], offset: number[], family: Family) {
  const rules = familyRules(family), width = X.columns
  const objective = (eta: number[]) => sum(eta.map((value, i) => rules.likelihood(y[i], value)))
  const predictor = (beta: Matrix) => X.mmul(beta).to1DArray().map((value, i) => value + offset[i])
  let beta = Matrix.zeros(width, 1)
  if (family === 'gaussian') {
    beta = decompose(X).solve(Matrix.columnVector(y.map((value, i) => value - offset[i])))
  } else {
    const total = sum(y)
    if (!total || family === 'binomial' && total === y.length) throw new Error('有效响应没有有限的最大似然估计。')
    const start = family === 'poisson' ? Math.log(total / sum(offset.map(Math.exp))) : Math.log(total / (y.length - total))
    if (!Number.isFinite(start)) throw new Error('初始均值超出可计算范围。')
    beta.set(width - 1, 0, start)
    let converged = false
    for (let iteration = 0; iteration < 100; iteration++) {
      const eta = predictor(beta), means = eta.map(rules.mean)
      const weighted = new Matrix(X.to2DArray().map((row, i) => row.map(x => x * Math.sqrt(rules.variance(means[i])))))
      const score = X.transpose().mmul(Matrix.columnVector(y.map((value, i) => value - means[i])))
      const change = gramInverse(weighted).mmul(score)
      const before = objective(eta)
      let step = 1, proposed = Matrix.add(beta, change), after = objective(predictor(proposed))
      while ((!Number.isFinite(after) || after < before - 1e-12) && step > 1 / 2048) {
        step /= 2
        proposed = Matrix.add(beta, Matrix.mul(change, step))
        after = objective(predictor(proposed))
      }
      if (!Number.isFinite(after) || after < before - 1e-10) throw new Error('模型对数似然未收敛。')
      beta = proposed
      if (change.to1DArray().every((value, i) => Math.abs(value * step) <= 1e-10 * (1 + Math.abs(beta.get(i, 0))))) {
        converged = true
        break
      }
    }
    if (!converged) throw new Error('模型未收敛，请检查完全分离或数据范围。')
  }
  const eta = predictor(beta), means = eta.map(rules.mean)
  if (family !== 'gaussian' && means.some(mu => !Number.isFinite(mu) || mu <= 0 || family === 'binomial' && mu >= 1)) {
    throw new Error('有效预测均值接近计算边界或存在完全分离。')
  }
  const errors = y.map((value, i) => value - means[i])
  const information = new Matrix(X.to2DArray().map((row, i) => row.map(x => x * Math.sqrt(rules.variance(means[i])))))
  let ll = objective(eta)
  if (family === 'poisson') ll -= sum(y.map(value => jStat.gammaln(value + 1)))
  if (family === 'gaussian') ll = -.5 * y.length * (1 + Math.log(2 * Math.PI * norm2(errors) / y.length))
  return { coefficients: beta.to1DArray(), bread: gramInverse(information), errors, means, ll }
}

export function fitResponse(data: Data, command: Command, selected: number[]): Model {
  const glm = command.name === 'glm'
  allowOptions(command, glm ? [] : ['irr'], glm ? ['family', 'link', 'vce', 'level'] : ['offset', 'exposure', 'vce', 'level'])
  if (command.weight) throw new Error('当前计数模型与 GLM 不支持权重。')
  const option = (key: string, fallback: string) => {
    const cursor = new Cursor(command.options.get(key) ?? [])
    if (!cursor.peek()) return fallback
    const name = cursor.name()
    cursor.done()
    return name
  }
  const familyName = option('family', glm ? 'gaussian' : 'poisson')
  const family = (familyName === 'normal' ? 'gaussian' : familyName) as Family
  const canonical = { poisson: 'log', gaussian: 'identity', binomial: 'logit' }[family]
  if (!canonical || option('link', canonical) !== canonical) throw new Error('当前 GLM 只支持 Gaussian identity、Poisson log 和 Bernoulli logit。')
  const variance = new Cursor(command.options.get('vce') ?? [])
  const vce = variance.peek() ? variance.name() : 'oim'
  if (family === 'gaussian' && vce !== 'oim') throw new Error('当前稳健 GLM 仅支持离散族的标准尺度。')
  if (!['oim', 'robust', 'cluster'].includes(vce)) throw new Error('当前模型不支持指定的 vce()。')
  const cluster = vce === 'cluster' ? variable(data, variance.name()) : undefined
  variance.done()
  const exposure = option('exposure', ''), offset = option('offset', '')
  if (exposure && offset) throw new Error('offset() 与 exposure() 互斥。')
  const offsetColumn = exposure || offset ? variable(data, exposure || offset) : undefined
  const getOffset = (row: number) => {
    if (offsetColumn === undefined) return 0
    const value = numeric(data.rows[row][offsetColumn])
    if (value === null) return null
    if (exposure && value <= 0) throw new Error('exposure() 需要正数。')
    return exposure ? Math.log(value) : value
  }
  const args = new Cursor(command.arguments)
  const dependent = response(data, args.take())
  const terms = designTerms(data, command.arguments.slice(args.index))
  const sample: number[] = [], values: number[] = [], offsets: number[] = []
  for (const index of selected) {
    const y = numeric(dependent.read(index)), off = getOffset(index)
    if (y === null || off === null || !complete(terms, index) || cluster !== undefined && absentValue(data.rows[index][cluster])) continue
    if (family === 'poisson' && (!Number.isSafeInteger(y) || y < 0) || family === 'binomial' && y !== 0 && y !== 1) {
      throw new Error('响应变量包含当前分布不支持的值。')
    }
    sample.push(index)
    values.push(y)
    offsets.push(off)
  }
  const n = sample.length
  if (n < 2) throw new Error('有效观测不足。')
  const all = modelColumns(terms, sample)
  const full = new Matrix(sample.map(row => all.map(col => col.at(row))))
  const retained = independentColumns(full, true)
  const columns = retained.map(i => all[i]), k = retained.length, dfResidual = n - k
  if (dfResidual < 1) throw new Error('模型没有正的残差自由度。')
  const matrix = full.selection(sample.map((_, i) => i), retained)
  const { coefficients, bread, errors, means, ll } = estimate(matrix, values, offsets, family)
  if (!Number.isFinite(ll)) throw new Error('模型完全拟合或对数似然不可计算。')
  const rules = familyRules(family)
  const pearson = sum(errors.map((error, i) => error * error / rules.variance(means[i])))
  const deviance = sum(values.map((y, i) => rules.deviance(y, means[i])))
  const scale = family === 'gaussian' ? pearson / dfResidual : 1
  let covariance = bread.clone().mul(scale)
  const robust = vce !== 'oim'
  let clusters: number | undefined
  const design = matrix.to2DArray()
  if (robust) {
    const grouped = new Map<Value, number[]>()
    sample.forEach((row, i) => {
      const key = cluster === undefined ? i : data.rows[row][cluster]
      const score = grouped.get(key) ?? Array<number>(k).fill(0)
      design[i].forEach((x, j) => { score[j] += x * errors[i] })
      grouped.set(key, score)
    })
    const groups = grouped.size
    if (groups < 2) throw new Error('聚类方差至少需要两个有效聚类。')
    if (cluster !== undefined) clusters = groups
    covariance = sandwich(bread, [...grouped.values()], groups / (groups - 1))
  }
  const ll0 = glm || robust ? undefined : estimate(Matrix.ones(n, 1), values, offsets, family).ll
  const modelDf = k - 1
  const statistic = !modelDf || glm ? null : robust ?
    wald(coefficients.slice(0, modelDf), covariance.subMatrix(0, modelDf - 1, 0, modelDf - 1)) : Math.max(0, 2 * (ll - ll0!))
  const level = confidence(command)
  const inferred = coefficients.map((value, i) => inference(value, covariance.get(i, i), level))
  const predict = (kind: ResponsePrediction, row: number) => {
    if (!complete(terms, row)) return null
    const linear = columns.reduce((total, col, i) => total + col.at(row) * coefficients[i], 0)
    if (kind === 'ir') return Math.exp(linear)
    const off = getOffset(row)
    if (off === null) return null
    const eta = linear + off
    if (kind === 'xb') return eta
    const mean = rules.mean(eta)
    if (kind === 'mu' || kind === 'n') return mean
    const y = numeric(dependent.read(row))
    if (y === null || rules.variance(mean) <= 0) return null
    if (kind === 'pearson') return (y - mean) / Math.sqrt(rules.variance(mean))
    return Math.sign(y - mean) * Math.sqrt(Math.max(0, rules.deviance(y, mean)))
  }
  return { method: command.name, outcome: dependent.name, n, modelDf, coefficients, covariance: covariance.to2DArray(),
    names: columns.map(col => col.name), termOrder: all.map(col => col.name), omitted: all.filter(col => !columns.includes(col)).map(col => col.name),
    ll, statistic, p: statistic === null ? null : chisqTail(statistic, modelDf),
    robust, clusters, clusterVariable: cluster === undefined ? undefined : data.variables[cluster].name,
    level, standardErrors: inferred.map(item => item.se), intervals: inferred.map(item => [item.lower, item.upper]),
    pValues: inferred.map(item => item.p), fitted: row => predict(glm ? 'mu' : 'n', row), observed: row => numeric(dependent.read(row)),
    sample, design, errors, data, intercept: true, unitWeights: true,
    responseModel: { family, scale, pearson, deviance, dfResidual, predict, irr: command.options.has('irr') } }
}
