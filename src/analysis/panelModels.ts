import { absentValue, isString, numeric, variable, type Data, type Value } from './dataset'
import { complete, designTerms, modelColumns, response } from './design'
import { Matrix, decompose, gramInverse, independentColumns, sandwich } from './linearAlgebra'
import { confidence, inference, wald, type Model } from './models'
import { chisqTail, fTail, moments } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

function leastSquares(x: Matrix, y: number[], context: string) {
  const svd = decompose(x, context)
  const coefficients = svd.solve(Matrix.columnVector(y))
  const residuals = x.mmul(coefficients).to1DArray().map((value, i) => y[i] - value)
  return { coefficients: coefficients.to1DArray(), residuals, sse: residuals.reduce((sum, value) => sum + value ** 2, 0),
    bread: gramInverse(x, svd) }
}

function squaredCorrelation(a: number[], b: number[]) {
  const x = moments(a), y = moments(b)
  if (!x.variance || !y.variance) return undefined
  const cross = a.reduce((sum, value, i) => sum + (value - x.mean!) * (b[i] - y.mean!), 0)
  return Math.min(1, (cross / ((a.length - 1) * Math.sqrt(x.variance * y.variance))) ** 2)
}

export function fitPanel(data: Data, command: Command, selected: number[]): Model {
  const absorbed = command.name === 'areg'
  allowOptions(command, absorbed ? [] : ['fe', 're', 'be'], absorbed ? ['absorb', 'level', 'vce'] : ['level', 'vce'])
  if (['fe', 're', 'be'].filter(mode => command.options.has(mode)).length > 1) throw new Error('fe、re 和 be 不能同时指定。')
  const betweenOnly = command.options.has('be')
  const random = !absorbed && !betweenOnly && !command.options.has('fe')
  if (command.weight) throw new Error('面板和吸收回归的加权估计暂未支持。')
  const settings = command.options.get('absorb')
  const cursor = new Cursor(settings ?? [])
  const panelName = absorbed ? cursor.name() : data.time?.panel
  if (!panelName) throw new Error('请先使用 xtset 指定面板变量。')
  cursor.done()
  const panel = variable(data, panelName)
  if (isString(data.variables[panel])) throw new Error('当前吸收变量需要数值编码。')
  let cluster: number | undefined
  let clusterVce: 'cluster' | 'robust' | undefined
  const vce = command.options.get('vce')
  if (vce) {
    const variance = new Cursor(vce)
    const mode = variance.name()
    if (mode === 'cluster' && !betweenOnly) { cluster = variable(data, variance.name()); clusterVce = mode }
    else if (mode === 'robust' && !absorbed && !betweenOnly) { cluster = panel; clusterVce = mode }
    else if (mode !== 'conventional' || absorbed) throw new Error('此模型不支持该 vce()。')
    variance.done()
  }
  const args = new Cursor(command.arguments)
  const dependent = response(data, args.take())
  const terms = designTerms(data, command.arguments.slice(args.index))
  const sample: number[] = []
  const y: number[] = []
  const groups = new Map<Value, number[]>()
  for (const row of selected) {
    const membership = numeric(data.rows[row][panel])
    const value = numeric(dependent.read(row))
    if (membership === null || value === null || !complete(terms, row) ||
      (cluster !== undefined && absentValue(data.rows[row][cluster]))) continue
    if (!Number.isSafeInteger(membership) || membership < 0) throw new Error('面板或吸收变量必须是非负整数。')
    const group = groups.get(membership) ?? []
    group.push(y.length)
    groups.set(membership, group)
    sample.push(row)
    y.push(value)
  }
  const n = sample.length, g = groups.size
  if (g < 2) throw new Error('面板估计至少需要两个有效组。')
  const allColumns = modelColumns(terms, sample)
  const full = sample.map(row => allColumns.map(column => column.at(row)))
  const means = allColumns.map((_, i) => moments(full.map(row => row[i])).mean!)
  const yMean = moments(y).mean!
  const entries = [...groups.values()].map(rows => ({
    rows,
    covariates: allColumns.map((_, i) => moments(rows.map(row => full[row][i])).mean!),
    outcome: moments(rows.map(row => y[row])).mean!,
  }))
  const centered = full.map(row => [...row]), adjustedY = [...y]
  entries.forEach(group => group.rows.forEach(row => {
    centered[row] = full[row].map((value, i) => value - group.covariates[i] + means[i])
    adjustedY[row] = y[row] - group.outcome + yMean
  }))
  const owner: number[] = []
  entries.forEach((group, i) => group.rows.forEach(row => { owner[row] = i }))
  if (betweenOnly) {
    const columns = new Matrix(entries.map(group => group.covariates))
    const kept = independentColumns(columns, true)
    const k = kept.length, df = g - k
    if (df < 1) throw new Error('组间回归没有足够残差自由度。')
    const design = columns.selection(entries.map((_, i) => i), kept)
    const meansY = entries.map(group => group.outcome)
    const estimated = leastSquares(design, meansY, '组间设计矩阵')
    const mse = estimated.sse / df, tss = moments(meansY).variance! * (g - 1)
    if (!(mse > 0 && tss > 0)) throw new Error('组间回归存在完全拟合或无组间变异。')
    const covariance = estimated.bread.mul(mse)
    const { coefficients } = estimated
    const level = confidence(command), names = kept.map(i => allColumns[i].name)
    const inferred = coefficients.map((value, i) => inference(value, covariance.get(i, i), level, df))
    const xb = (row: number) => complete(terms, row) ? kept.reduce((sum, col, index) => sum + allColumns[col].at(row) * coefficients[index], 0) : null
    const meanXB = design.mmul(Matrix.columnVector(coefficients)).to1DArray()
    const observedXB = sample.map(row => xb(row)!)
    const modelDf = k - 1, statistic = modelDf ? (tss - estimated.sse) / modelDf / mse : null
    const groupName = data.variables[panel].name
    const sizes = moments(entries.map(group => group.rows.length))
    return { method: 'xtreg', outcome: dependent.name, names, coefficients, covariance: covariance.to2DArray(),
      n, df, modelDf, statistic, p: statistic === null ? null : fTail(statistic, modelDf, df), level, robust: false,
      standardErrors: inferred.map(item => item.se), intervals: inferred.map(item => [item.lower, item.upper]),
      pValues: inferred.map(item => item.p), sample, fitted: xb, observed: row => numeric(dependent.read(row)),
      design: full.map(row => kept.map(i => row[i])), errors: estimated.residuals, intercept: true, unitWeights: true, data,
      vce: 'between', panel: { name: groupName, groups: g, random: false, min: sizes.min!, max: sizes.max!, mean: n / g,
        between: squaredCorrelation(meansY, meanXB), overall: squaredCorrelation(y, observedXB),
        within: squaredCorrelation(withinCentered(), observedXB.map((value, i) => value - meanXB[owner[i]])),
        sigmaU: Math.sqrt(mse), sigmaE: NaN, rho: NaN } }
  }
  const withinKept = independentColumns(new Matrix(centered), true)
  const kept = random ? allColumns.map((_, i) => i) : withinKept
  const retained = new Set(kept)
  const omitted = allColumns.flatMap((column, i) => retained.has(i) ? [] : [column.name])
  const columns = kept.map(i => allColumns[i])
  const k = columns.length
  const modelDf = k - 1
  const residualDf = n - g - (withinKept.length - 1)
  if (residualDf < 1) throw new Error('吸收固定效应后残差自由度不足。')
  const raw = full.map(row => kept.map(i => row[i]))
  const adjusted = centered.map(row => kept.map(i => row[i]))
  entries.forEach(group => { group.covariates = kept.map(i => group.covariates[i]) })
  // RE uses within residuals for sigma_e even when it estimates time-invariant
  // regressors. Only the first-stage within rank determines those residual df.
  const withinDesign = random ? centered.map(row => withinKept.map(i => row[i])) : adjusted
  const within = leastSquares(new Matrix(withinDesign), adjustedY, '组内设计矩阵')
  const mse = within.sse / residualDf
  const wtss = moments(adjustedY).variance! * (n - 1)
  if (!(mse > 0) || within.sse <= wtss * 1e-27 || !Number.isFinite(mse)) throw new Error('组内变异不足或完全拟合，无法可靠估计推断统计量。')
  let model = within
  let variance = mse
  let sigmaU: number | null = null
  let df: number | undefined = residualDf
  if (random) {
    if (g <= k) throw new Error('有效面板数不足，无法计算随机效应的组间方差。')
    const between = leastSquares(new Matrix(entries.map(group => group.covariates)), entries.map(group => group.outcome), '组间设计矩阵')
    const harmonic = g / entries.reduce((sum, group) => sum + 1 / group.rows.length, 0)
    sigmaU = Math.max(0, between.sse / (g - k) - mse / harmonic)
    entries.forEach(group => {
      const theta = 1 - Math.sqrt(mse / (group.rows.length * sigmaU! + mse))
      group.rows.forEach(row => {
        adjusted[row] = raw[row].map((value, i) => value - theta * group.covariates[i])
        adjustedY[row] = y[row] - theta * group.outcome
      })
    })
    model = leastSquares(new Matrix(adjusted), adjustedY, '随机效应 GLS 设计矩阵')
    variance = model.sse / (n - k)
    df = undefined
  }
  let covariance = model.bread.clone().mul(variance)
  let clusters: number | undefined
  if (cluster !== undefined) {
    const aggregated = new Map<Value, number[]>()
    for (const group of entries) {
      const key = data.rows[sample[group.rows[0]]][cluster]
      if (!group.rows.every(i => data.rows[sample[i]][cluster] === key)) {
        throw new Error('当前聚类方差要求每个面板或吸收组完全位于同一聚类中。')
      }
      const score = aggregated.get(key) ?? Array<number>(k).fill(0)
      for (const i of group.rows) adjusted[i].forEach((value, j) => { score[j] += value * model.residuals[i] })
      aggregated.set(key, score)
    }
    clusters = aggregated.size
    if (clusters < 2) throw new Error('聚类稳健方差至少需要两个有效聚类。')
    // RE uses the clustered GLS sandwich but retains asymptotic z/chi-square inference.
    if (!random) df = clusters - 1
    const correction = clusters / (clusters - 1) * (n - 1) / (absorbed ? residualDf : n - k)
    covariance = sandwich(model.bread, [...aggregated.values()], correction)
  }
  const { coefficients } = model
  const level = confidence(command)
  const predictions = (row: number) => complete(terms, row) ? columns.reduce((sum, col, i) => sum + col.at(row) * coefficients[i], 0) : null
  const meanPredictions = entries.map(group => group.covariates.reduce((sum, value, i) => sum + value * coefficients[i], 0))
  const groupErrors = entries.map((group, i) => group.outcome - meanPredictions[i])
  const sst = moments(y).variance! * (n - 1)
  const r2 = absorbed ? 1 - within.sse / sst : undefined
  const adjR2 = absorbed ? 1 - (1 - r2!) * (n - 1) / residualDf : undefined
  const rw = random ? squaredCorrelation(raw.map((row, i) => {
    const centeredPrediction = coefficients.reduce((sum, b, j) => sum + b * row[j], 0)
    return centeredPrediction - meanPredictions[owner[i]]
  }), withinCentered()) : 1 - within.sse / wtss
  const joint = modelDf && (random || cluster !== undefined)
    ? wald(coefficients.slice(0, modelDf), covariance.subMatrix(0, modelDf - 1, 0, modelDf - 1)) : null
  const t = !modelDf ? null : random ? joint :
    cluster !== undefined ? (joint === null ? null : joint / modelDf) : Math.max(0, (wtss - within.sse) / modelDf / mse)
  const p = t === null ? null : random ? chisqTail(t, modelDf) : fTail(t, modelDf, df!)
  const inferred = coefficients.map((value, i) => inference(value, covariance.get(i, i), level, df))
  const pooled = cluster === undefined ? leastSquares(new Matrix(raw), y, '混合回归设计矩阵') : undefined
  const groupF = !random && pooled ? Math.max(0, (pooled.sse - within.sse) / (g - 1) / mse) : undefined
  const sizes = moments(entries.map(group => group.rows.length))
  const effects = random ? sigmaU! : moments(groupErrors).variance!
  const name = data.variables[panel].name
  const lmDenominator = entries.reduce((sum, group) => sum + group.rows.length ** 2, 0) - n
  const lm = random && pooled && pooled.sse > 0 && lmDenominator > 0 ? n ** 2 / (2 * lmDenominator) * Math.max(0,
    entries.reduce((sum, group) => sum + group.rows.reduce((total, i) => total + pooled.residuals[i], 0) ** 2, 0) / pooled.sse - 1) ** 2 : undefined
  const estimatedEffects = new Map<Value, number>()
  entries.forEach((group, i) => {
    const membership = data.rows[sample[group.rows[0]]][panel]
    const shrink = random ? group.rows.length * effects / (group.rows.length * effects + mse) : 1
    estimatedEffects.set(membership, groupErrors[i] * shrink)
  })
  const panelPrediction: Model['panelPrediction'] = absorbed ? undefined : (kind, row) => {
    const effect = estimatedEffects.get(data.rows[row][panel]) ?? null
    if (kind === 'u') return effect
    const xb = predictions(row)
    if (xb === null) return null
    if (kind === 'xbu') return effect === null ? null : xb + effect
    const observed = numeric(dependent.read(row))
    if (observed === null) return null
    return kind === 'ue' ? observed - xb : effect === null ? null : observed - xb - effect
  }
  return {
    method: command.name, panelPrediction, outcome: dependent.name, names: columns.map(col => col.name), coefficients, covariance: covariance.to2DArray(),
    n, df, modelDf, statistic: t, p, level, robust: cluster !== undefined, clusters, omitted, termOrder: allColumns.map(col => col.name),
    randomEffectsLm: lm,
    ...(random ? { vce: clusterVce ?? 'conventional',
      ...(cluster === undefined ? {} : { clusterVariable: data.variables[cluster].name }) } : {}),
    designAt: row => complete(terms, row) ? columns.map(col => col.at(row)) : null, r2, adjR2, rmse: absorbed ? Math.sqrt(mse) : undefined,
    standardErrors: inferred.map(item => item.se), intervals: inferred.map(item => [item.lower, item.upper]), pValues: inferred.map(item => item.p),
    fitted: predictions, observed: row => numeric(dependent.read(row)), design: raw, errors: model.residuals, sample, intercept: true, unitWeights: true, data,
    panel: { name, groups: g, random, min: sizes.min!, max: sizes.max!, mean: n / g,
      within: rw, between: squaredCorrelation(entries.map(group => group.outcome), meanPredictions),
      overall: squaredCorrelation(y, sample.map(row => predictions(row)!)), sigmaU: Math.sqrt(effects), sigmaE: Math.sqrt(mse),
      rho: effects / (effects + mse), corr: random ? undefined :
        signedCorr(owner.map(index => groupErrors[index]), sample.map(row => predictions(row)!)),
      groupF, groupP: groupF === undefined ? undefined : fTail(groupF, g - 1, residualDf) },
  }

  function withinCentered() { return y.map((value, i) => value - entries[owner[i]].outcome) }

}

function signedCorr(a: number[], b: number[]) {
  const squared = squaredCorrelation(a, b)
  if (squared === undefined) return undefined
  const xm = moments(a).mean!, ym = moments(b).mean!
  const sign = a.reduce((sum, value, i) => sum + (value - xm) * (b[i] - ym), 0)
  return Math.sign(sign) * Math.sqrt(squared)
}
