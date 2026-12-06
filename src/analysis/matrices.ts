import { CholeskyDecomposition, determinant } from 'ml-matrix'
import { Matrix } from './linearAlgebra'
import { Cursor, type Token } from './syntax'

export const reference = (namespace: string, name: string) => namespace + '(' + name + ')'
export type MatrixLookup = (name: string) => Matrix

type Names = { rowNames: string[]; columnNames: string[] }
const names = new WeakMap<Matrix, Names>()
export function matrixNames(matrix: Matrix): Names {
  return names.get(matrix) ?? {
    rowNames: Array.from({ length: matrix.rows }, (_, i) => 'r' + (i + 1)),
    columnNames: Array.from({ length: matrix.columns }, (_, i) => 'c' + (i + 1)),
  }
}
export function namedMatrix(matrix: Matrix, entry: Partial<Names>) {
  names.set(matrix, { ...matrixNames(matrix), ...entry })
  return matrix
}
export function matrixScalar(name: string, matrix: Matrix) {
  if (matrix.rows !== matrix.columns) throw new Error(name + '() 需要方阵。')
  return name === 'trace' ? matrix.trace() : determinant(matrix)
}
export function matrixExpression(tokens: Token[], lookup: MatrixLookup) {
  const cursor = new Cursor(tokens)
  function primary(): Matrix {
    if (cursor.accept('(')) {
      const rows: number[][] = [[]]
      do {
        const sign = cursor.accept('-') ? -1 : 1
        const token = cursor.take()
        const value = sign * Number(token.text)
        if (token.kind !== 'number' || !Number.isFinite(value)) throw new Error('矩阵字面量需要有限数值。')
        rows.at(-1)!.push(value)
        if (cursor.accept(')')) break
        if (cursor.accept('\\')) rows.push([])
        else cursor.expect(',')
        if (rows.length > 128 || rows.at(-1)!.length > 128) throw new Error('矩阵最多支持 128×128。')
      } while (true)
      if (rows.some(row => row.length !== rows[0].length || row.length > 128)) throw new Error('矩阵各行长度必须一致，且最多支持 128×128。')
      return new Matrix(rows)
    }
    const name = cursor.name()
    if (name === 'invsym' && cursor.accept('(')) {
      const matrix = primary()
      cursor.expect(')')
      if (!matrix.isSymmetric()) throw new Error('invsym() 需要对称矩阵。')
      const decomposition = new CholeskyDecomposition(matrix)
      if (!decomposition.isPositiveDefinite()) throw new Error('当前 invsym() 仅支持正定矩阵。')
      const source = matrixNames(matrix)
      return namedMatrix(decomposition.solve(Matrix.eye(matrix.rows)), { rowNames: source.columnNames, columnNames: source.rowNames })
    }
    let referenceName = name
    if (['r', 'e'].includes(name) && cursor.accept('(')) {
      referenceName = reference(name, cursor.name())
      cursor.expect(')')
    }
    const matrix = lookup(referenceName)
    if (matrix.to1DArray().some(value => !Number.isFinite(value))) throw new Error('当前矩阵运算不支持缺失矩阵元素。')
    if (!cursor.accept("'")) return matrix
    const metadata = matrixNames(matrix)
    return namedMatrix(matrix.transpose(), { rowNames: metadata.columnNames, columnNames: metadata.rowNames })
  }
  function product(): Matrix {
    if (cursor.peek()?.kind === 'number' && tokens[cursor.index + 1]?.text === '*') {
      const scale = Number(cursor.take().text)
      cursor.expect('*')
      const matrix = product()
      return namedMatrix(matrix.clone().mul(scale), matrixNames(matrix))
    }
    let result = primary()
    while (cursor.accept('*')) {
      const right = primary()
      if (result.columns !== right.rows) throw new Error('矩阵乘法的尺寸不匹配。')
      result = namedMatrix(result.mmul(right), { rowNames: matrixNames(result).rowNames, columnNames: matrixNames(right).columnNames })
    }
    return result
  }
  let result = product()
  while (cursor.peek()?.text === '+' || cursor.peek()?.text === '-') {
    const operator = cursor.take().text
    const right = product()
    if (result.rows !== right.rows || result.columns !== right.columns) throw new Error('矩阵加减法要求相同尺寸。')
    result = namedMatrix(operator === '+' ? Matrix.add(result, right) : Matrix.sub(result, right), matrixNames(result))
  }
  cursor.done()
  if (result.to1DArray().some(value => !Number.isFinite(value))) throw new Error('矩阵运算结果超出数值范围。')
  return namedMatrix(result.clone(), matrixNames(result))
}
