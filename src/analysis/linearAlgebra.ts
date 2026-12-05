import { Matrix, SingularValueDecomposition } from 'ml-matrix'

export { Matrix }
export function decompose(matrix: Matrix, context = '设计矩阵') {
  const svd = new SingularValueDecomposition(matrix, { autoTranspose: true })
  const diagonal = svd.diagonal
  if (!diagonal.every(Number.isFinite) || diagonal.length < matrix.columns ||
    diagonal.at(-1)! <= diagonal[0] * Math.max(matrix.rows, matrix.columns) * Number.EPSILON * 8) {
    throw new Error(context + '秩不足，存在完全共线性或不可识别参数。请调整模型。')
  }
  return svd
}

export function inverse(matrix: Matrix, context?: string) {
  return decompose(matrix, context).inverse()
}

export function gramInverse(design: Matrix, svd = decompose(design)) {
  const right = svd.rightSingularVectors
  return right.mmul(Matrix.diag(svd.diagonal.map(value => 1 / value ** 2))).mmul(right.transpose())
}

export function sandwich(bread: Matrix, scores: number[][], correction = 1) {
  const score = new Matrix(scores)
  return bread.mmul(score.transpose().mmul(score)).mmul(bread.transpose()).mul(correction)
}

/** Retain linearly independent terms in command order, protecting the intercept.
 * Normalize each column for the rank test so the scale of an input does not
 * determine whether another coefficient can be estimated.
 */
export function independentColumns(matrix: Matrix, intercept: boolean) {
  const order = Array.from({ length: matrix.columns }, (_, i) => i)
  if (intercept) order.unshift(order.pop()!)
  const basis: number[][] = []
  const kept: number[] = []
  const tolerance = 32 * Number.EPSILON * Math.max(matrix.rows, matrix.columns)
  const norm = (values: number[]) => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
  for (const index of order) {
    const column = matrix.getColumn(index)
    const scale = column.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0)
    if (!Number.isFinite(scale)) throw new Error('设计矩阵包含超出计算范围的值。')
    if (scale === 0) continue
    const scaled = column.map(value => value / scale)
    const length = norm(scaled)
    const residual = scaled.map(value => value / length)
    for (let pass = 0; pass < 2; pass++) for (const vector of basis) {
      const dot = residual.reduce((sum, value, row) => sum + value * vector[row], 0)
      vector.forEach((value, row) => { residual[row] -= dot * value })
    }
    const remainder = norm(residual)
    if (remainder <= tolerance) continue
    basis.push(residual.map(value => value / remainder))
    kept.push(index)
  }
  return kept.sort((a, b) => a - b)
}
