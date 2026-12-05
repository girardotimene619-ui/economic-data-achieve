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
