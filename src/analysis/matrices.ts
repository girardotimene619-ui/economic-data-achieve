import { Matrix } from './linearAlgebra'
import { Cursor, type Token } from './syntax'

export const reference = (namespace: string, name: string) => namespace + '(' + name + ')'
export type MatrixLookup = (name: string) => Matrix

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
    let name = cursor.name()
    if (['r', 'e'].includes(name) && cursor.accept('(')) {
      name = reference(name, cursor.name())
      cursor.expect(')')
    }
    const matrix = lookup(name)
    if (matrix.to1DArray().some(value => !Number.isFinite(value))) throw new Error('当前矩阵运算不支持缺失矩阵元素。')
    return cursor.accept("'") ? matrix.transpose() : matrix
  }
  function product() {
    let result = primary()
    while (cursor.accept('*')) {
      const right = primary()
      if (result.columns !== right.rows) throw new Error('矩阵乘法的尺寸不匹配。')
      result = result.mmul(right)
    }
    return result
  }
  let result = product()
  while (cursor.peek()?.text === '+' || cursor.peek()?.text === '-') {
    const operator = cursor.take().text
    const right = product()
    if (result.rows !== right.rows || result.columns !== right.columns) throw new Error('矩阵加减法要求相同尺寸。')
    result = operator === '+' ? Matrix.add(result, right) : Matrix.sub(result, right)
  }
  cursor.done()
  if (result.to1DArray().some(value => !Number.isFinite(value))) throw new Error('矩阵运算结果超出数值范围。')
  return result.clone()
}
