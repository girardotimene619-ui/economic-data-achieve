import { decompose, gramInverse, Matrix, sandwich } from './linearAlgebra'
import { wald, type Model } from './models'
import { chisqTail, fTail, moments, renderNumber, type Result } from './results'
import { allowOptions, type Command } from './syntax'

function residuals(x: Matrix, y: Matrix, factor = decompose(x)) {
  return Matrix.sub(y, x.mmul(factor.solve(y)))
}

const squaredNorm = (values: number[]) => values.reduce((total, value) => total + value ** 2, 0)

export function firstStage(model: Model, command: Command): Result {
  allowOptions(command, ['all', 'forcenonrobust'])
  const stage = model.firstStage
  if (model.method !== 'ivregress' || !stage) throw new Error('estat firststage 需要活动的 IV 2SLS 模型。')
  const { instruments: z, excluded, endogenous, clusters } = stage
  const n = z.rows, df = n - z.columns, q = excluded.length
  if (df <= 0 || q < 1) throw new Error('第一阶段需要排除工具变量及正的残差自由度。')
  const single = endogenous === 1 || command.options.has('all')
  const multi = endogenous > 1 || command.options.has('all')
  const included = Array.from({ length: z.columns }, (_, i) => i).filter(i => !excluded.includes(i))
  const controls = z.selection(model.sample.map((_, i) => i), included)
  const controlsFactor = decompose(controls)
  const y = new Matrix(model.design.map(row => row.slice(0, endogenous)))
  const factor = decompose(z, '第一阶段工具变量矩阵')
  const coefficients = factor.solve(y)
  const fitted = z.mmul(coefficients)
  const errors = Matrix.sub(y, fitted)
  const restricted = residuals(controls, y, controlsFactor)
  const partialFit = residuals(controls, fitted, controlsFactor)
  const bread = gramInverse(z, factor)
  const clusterCount = clusters ? new Set(clusters).size : undefined
  const jointDf = clusterCount === undefined ? df : clusterCount - 1
  const singleRows: (number | null)[][] = []
  const multiRows: (number | null)[][] = []
  let exactFit = false

  for (let j = 0; j < endogenous; j++) {
    const sse = squaredNorm(errors.getColumn(j))
    const restrictedSse = squaredNorm(restricted.getColumn(j))
    const total = (moments(y.getColumn(j)).variance ?? 0) * (n - 1)
    const hasResidualVariance = sse > total * 1e-27
    if (!hasResidualVariance) exactFit = true
    if (single) {
      const r2 = total > 0 ? 1 - sse / total : null
      const partial = restrictedSse > 0 ? Math.max(0, 1 - sse / restrictedSse) : null
      let f: number | null = null
      if (hasResidualVariance) {
        if (!model.robust) f = Math.max(0, (restrictedSse - sse) / q / (sse / df))
        else {
          const grouped = new Map<number | string, number[]>()
          for (let i = 0; i < n; i++) {
            const key = clusters?.[i] ?? i
            const score = grouped.get(key) ?? Array<number>(z.columns).fill(0)
            for (let c = 0; c < score.length; c++) score[c] += z.get(i, c) * errors.get(i, j)
            grouped.set(key, score)
          }
          const correction = clusterCount === undefined ? n / df : clusterCount / (clusterCount - 1) * (n - 1) / df
          const v = sandwich(bread, [...grouped.values()], correction)
          const chi2 = wald(excluded.map(c => coefficients.get(c, j)), v.selection(excluded, excluded))
          if (chi2 !== null) f = chi2 / q
        }
      }
      singleRows.push([r2, r2 === null ? null : 1 - (1 - r2) * (n - 1) / df, partial,
        f, q, jointDf, f === null ? null : fTail(f, q, jointDf)])
    }
    if (multi) {
      function orthogonalized(matrix: Matrix) {
        if (endogenous === 1) return residuals(controls, Matrix.columnVector(matrix.getColumn(j)), controlsFactor).to1DArray()
        const other = matrix.to2DArray().map((row, i) => [...controls.getRow(i), ...row.filter((_, c) => c !== j)])
        return residuals(new Matrix(other), Matrix.columnVector(matrix.getColumn(j))).to1DArray()
      }
      const actual = orthogonalized(y), predicted = orthogonalized(fitted)
      const denominator = squaredNorm(actual) * squaredNorm(predicted)
      const cross = actual.reduce((sum, value, i) => sum + value * predicted[i], 0)
      const shea = denominator > 0 ? Math.min(1, cross ** 2 / denominator) : null
      multiRows.push([shea, shea === null ? null : 1 - (1 - shea) * (n - 1) / (df + 1)])
    }
  }

  let mineig: number | undefined
  const reportMineig = !model.robust || command.options.has('forcenonrobust')
  if (reportMineig && !exactFit) {
    try {
      const errorFactor = decompose(errors, '第一阶段误差协方差')
      const whitening = errorFactor.rightSingularVectors.mmul(Matrix.diag(errorFactor.diagonal.map(s => Math.sqrt(df) / s)))
      const singular = decompose(partialFit.mmul(whitening), '排除工具投影').diagonal.at(-1)!
      mineig = singular ** 2 / q
    } catch {
      // A singular error covariance leaves the eigenvalue undefined, not zero.
    }
  }
  const rows: Result['rows'] = []
  if (single) singleRows.forEach((values, j) => rows.push([model.names[j], ...values.slice(0, 4), values[6], ...(multi ? multiRows[j] : [])]))
  else multiRows.forEach((values, j) => rows.push([model.names[j], ...values]))
  const lines = [
    ...(mineig !== undefined ? ['Minimum eigenvalue statistic = ' + renderNumber(mineig),
      'Stock–Yogo 临界值表暂未支持。'] : reportMineig ? ['第一阶段矩阵秩不足，无法计算最小特征值。'] : []),
    ...(singleRows.some(row => row[3] === null) ? ['至少一个第一阶段的残差或检验协方差无法识别联合 F 检验。'] : []),
  ]
  return { title: 'First-stage regression summary statistics', lines, rows,
    headers: ['Variable', ...(single ? ['R-sq.', 'Adjusted R-sq.', 'Partial R-sq.', 'F(' + q + ', ' + jointDf + ')', 'Prob > F'] : []),
      ...(multi ? ['Shea partial R-sq.', 'Shea adjusted partial R-sq.'] : [])],
    returned: mineig === undefined ? {} : { mineig },
    matrices: { ...(single ? { singleresults: singleRows } : {}), ...(multi ? { multiresults: multiRows } : {}) },
    numeric: { single: singleRows, multi: multiRows, mineig, coefficients: coefficients.to2DArray(), instrumentNames: stage.instrumentNames },
  }
}

export function classicalIvDiagnostic(model: Model, command: Command, type: string): Result {
  allowOptions(command)
  const stage = model.firstStage
  if (model.method !== 'ivregress' || !stage) throw new Error('estat ' + type + ' 需要活动的 IV 2SLS 模型。')
  const { instruments: z, excluded, endogenous } = stage
  const n = z.rows, k = model.names.length, restrictions = excluded.length - endogenous
  if (type === 'overid' && restrictions < 1) throw new Error('模型恰好识别，没有可检验的过度识别限制。')
  if (model.robust) throw new Error('estat ' + type + ' 当前仅支持经典同方差 IV。')
  const zFactor = decompose(z, '工具变量矩阵')
  const u = Matrix.columnVector(model.errors)
  const total = squaredNorm(model.errors)
  const fit = z.mmul(zFactor.solve(u))
  const explained = squaredNorm(fit.to1DArray())
  if (type === 'overid') {
    const df = restrictions, sargan = n * explained / total
    if (!(n - sargan > 0) || n <= z.columns) throw new Error('辅助工具变量回归无有效残差。')
    const basmann = sargan * (n - z.columns) / (n - sargan)
    const p_sargan = chisqTail(sargan, df), p_basmann = chisqTail(basmann, df)
    const returned = { df, sargan, p_sargan, basmann, p_basmann }
    return { title: 'Tests of overidentifying restrictions', headers: ['Test', 'chi2', 'df', 'p'],
      rows: [['Sargan', sargan, df, p_sargan], ['Basmann', basmann, df, p_basmann]], numeric: returned, returned }
  }
  const X = new Matrix(model.design)
  const y = Matrix.columnVector(model.sample.map(row => model.observed(row)!))
  const restrictedErrors = residuals(X, y)
  const restrictedSse = squaredNorm(restrictedErrors.to1DArray())
  const augmented = new Matrix(model.design.map((row, i) => [...z.getRow(i), ...row.slice(0, endogenous)]))
  const restrictedExplained = squaredNorm(augmented.mmul(decompose(augmented).solve(restrictedErrors)).to1DArray())
  const difference = Math.max(0, restrictedExplained - explained)
  const df = n - k - endogenous
  if (!(restrictedSse > difference) || df < 1) throw new Error('内生性检验辅助模型无有效残差或自由度。')
  const durbin = n * difference / restrictedSse, wu = (difference / endogenous) / ((restrictedSse - difference) / df)
  const p_durbin = chisqTail(durbin, endogenous), p_wu = fTail(wu, endogenous, df)
  const returned = { durbin, p_durbin, wu, p_wu, df: endogenous, wudf_r: df }
  return { title: 'Tests of endogeneity', headers: ['Test', 'Statistic', 'df', 'Residual df', 'p'],
    rows: [['Durbin', durbin, endogenous, null, p_durbin], ['Wu–Hausman', wu, endogenous, df, p_wu]], numeric: returned, returned }
}
