import { asNumber, type Table } from '../services/tabular/table'
import { Cursor, isVariableName, type Token } from './syntax'

export interface ExtendedMissing { missing: number }
export type Value = number | string | null | ExtendedMissing
export const extendedMissing = (code: number): ExtendedMissing => ({ missing: code })
export const missingLabel = (value: ExtendedMissing) => '.' + String.fromCharCode(96 + value.missing)
export const numericMissing = (value: Value): value is null | ExtendedMissing => typeof value === 'object'
export const categoryKey = (value: Value) => JSON.stringify(value)
export const absentValue = (value: Value) => numericMissing(value) || value === ''
export type Storage = 'byte' | 'int' | 'long' | 'float' | 'double' | `str${number}` | 'strL'
export interface Variable {
  name: string
  type: Storage
  label: string
  labels?: Record<string, string>
  valueLabel?: string
  format?: string
}
export interface Data {
  variables: Variable[]
  label?: string
  rows: Value[][]
  sorted: string[]
  observationOrder?: number
  observationIds?: number[]
  valueLabels?: Record<string, Record<string, string>>
  reshape?: { direction: string; stubs: string[]; i: string[]; j: string; string: boolean }
  time?: { panel?: string; time?: string; delta: number }
}
export const isString = (variable: Variable) => variable.type.startsWith('str')
const encoder = new TextEncoder()
export const utf8Length = (value: string) => encoder.encode(value).length
export const stringType = (length: number): Storage => length > 2045 ? 'strL' : `str${Math.max(1, length)}`
export const MAX_DOUBLE = 8.98846567431158e307

export function numeric(value: Value): number | null {
  if (typeof value === 'string') throw new Error('类型不匹配，表达式需要数值。')
  return numericMissing(value) ? null : value
}

export function loadData(table: Table): Data {
  const vars: Variable[] = []
  const rows: Value[][] = table.rows.map(() => [])
  const used = new Set<string>()
  for (const [index, column] of table.columns.entries()) {
    const label = Array.from(column.heading ?? column.label).slice(0, 80).join('')
    const normalized = column.label.replace(/[^a-zA-Z_0-9]/g, '_').replace(/^_+$/, '')
    const stem = /^[a-zA-Z_]/.test(normalized) ? normalized.slice(0, 32) : 'v' + (index + 1)
    let name = stem
    for (let suffix = 2; used.has(name) || !isVariableName(name); suffix++) {
      const tail = '_' + suffix
      name = stem.slice(0, 32 - tail.length) + tail
    }
    used.add(name)
    const cells = table.rows.map(row => row[index] ?? null)
    const absent = (value: typeof cells[number]) => value === null || (typeof value === 'string' && /^(?:|\.[a-z]?)$/.test(value.trim()))
    const isNumeric = cells.every(value => absent(value) || asNumber(value) !== undefined)
    let width = 1
    cells.forEach((cell, row) => {
      if (isNumeric) {
        const text = typeof cell === 'string' ? cell.trim() : ''
        const value = absent(cell) ? (/^\.[a-z]$/.test(text) ? extendedMissing(text.charCodeAt(1) - 96) : null) : asNumber(cell)!
        if (typeof value === 'number' && Math.abs(value) >= MAX_DOUBLE) throw new Error('数值超出 Stata double 的范围。')
        rows[row].push(value)
      } else {
        const text = cell === null ? '' : String(cell)
        if (text.includes('\0')) throw new Error('字符串中包含 NUL，无法准确导入。')
        width = Math.max(width, utf8Length(text))
        rows[row].push(text)
      }
    })
    vars.push({ name, label, type: isNumeric ? 'double' : stringType(width) })
  }
  return { variables: vars, rows, sorted: [] }
}

export function variable(data: Data, name: string) {
  const exact = data.variables.findIndex(item => item.name === name)
  if (exact >= 0) return exact
  const matches = data.variables.flatMap((item, index) => item.name.startsWith(name) ? [index] : [])
  if (matches.length === 1) return matches[0]
  throw new Error(matches.length ? '变量缩写不唯一：' + name : '找不到变量 ' + name + '。')
}

export function varlist(data: Data, tokens: Token[], all = false) {
  const cursor = new Cursor(tokens)
  const resolved: number[] = []
  while (cursor.peek()) {
    if (cursor.accept('_all')) {
      resolved.push(...data.variables.map((_, index) => index))
      continue
    }
    if (cursor.peek()?.text === '*' || cursor.peek()?.text === '?' ||
        ['*', '?'].includes(tokens[cursor.index + 1]?.text) && !tokens[cursor.index + 1]?.space) {
      let pattern = cursor.take().text
      while (cursor.peek() && !cursor.peek().space && /^[A-Za-z_0-9*?]+$/.test(cursor.peek().text)) pattern += cursor.take().text
      const match = new RegExp('^' + pattern.replaceAll('*', '.*').replaceAll('?', '.') + '$')
      const indices = data.variables.flatMap((item, index) => match.test(item.name) ? [index] : [])
      if (!indices.length) throw new Error('通配符没有匹配任何变量：' + pattern)
      resolved.push(...indices)
      continue
    }
    const start = variable(data, cursor.name())
    if (cursor.accept('-')) {
      const end = variable(data, cursor.name())
      if (end < start) throw new Error('变量范围的顺序无效。')
      for (let index = start; index <= end; index++) resolved.push(index)
    } else resolved.push(start)
  }
  return all && !resolved.length ? data.variables.map((_, index) => index) : [...new Set(resolved)]
}

export function assertNew(data: Data, name: string) {
  if (!isVariableName(name)) throw new Error('此变量名不可用：' + name)
  if (data.variables.some(item => item.name === name)) throw new Error('变量 ' + name + ' 已存在。')
}

export function storeValue(value: Value, type: Storage): Value {
  if (type.startsWith('str')) {
    if (typeof value !== 'string') throw new Error('类型不匹配，变量需要字符串。')
    if (type !== 'strL' && utf8Length(value) > Number(type.slice(3))) {
      throw new Error('字符串超出变量存储宽度，请先转换类型。')
    }
    return value
  }
  if (numericMissing(value)) return value
  const number = numeric(value)!
  if (type === 'float' && Math.abs(number) <= 1.7014117331926443e38) return Math.fround(number)
  if (type === 'double' && Math.abs(number) < MAX_DOUBLE) return number
  const ranges = { byte: [-127, 100], int: [-32767, 32740], long: [-2147483647, 2147483620] }
  if (type === 'byte' || type === 'int' || type === 'long') {
    const [min, max] = ranges[type]
    if (Number.isInteger(number) && number >= min && number <= max) return number
  }
  throw new Error('值超出 ' + type + ' 的存储范围或需要类型提升。请显式使用合适的类型。')
}

export function compare(a: Value, b: Value) {
  if (a === b) return 0
  if (numericMissing(a)) return numericMissing(b) ? (a?.missing ?? 0) - (b?.missing ?? 0) : 1
  if (numericMissing(b)) return -1
  if (typeof a === 'string' && typeof b === 'string') {
    // Stata orders strings by UTF-8 byte sequence, not by locale.
    const left = encoder.encode(a)
    const right = encoder.encode(b)
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
      if (left[index] !== right[index]) return left[index] - right[index]
    }
    return left.length - right.length
  }
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
  throw new Error('无法比较字符串和数值。')
}

export function sorting(data: Data, keys: { index: number; reverse: boolean }[]) {
  return [...data.rows].sort((a, b) => {
    for (const { index, reverse } of keys) {
      const order = compare(a[index], b[index])
      if (order) return reverse ? -order : order
    }
    return 0
  })
}

export function reorderRows(data: Data, rows: Value[][]) {
  const ids = new Map(data.rows.map((row, index) => [row, data.observationIds?.[index] ?? index]))
  data.observationIds = rows.map(row => ids.get(row)!)
  data.rows = rows
}

export function sortedData(data: Data, indices: number[]) {
  return { ...data, rows: sorting(data, indices.map(index => ({ index, reverse: false }))), sorted: indices.map(index => data.variables[index].name) }
}

export function dimensions(data: Data) {
  let missing = 0
  for (const row of data.rows) for (const value of row) if (absentValue(value)) missing++
  return { variables: data.variables, observations: data.rows.length, missing }
}

export function timeTerm(name: string) {
  const match = /^((?:[LFDS]\d*)+)\.([A-Za-z_]\w*)$/.exec(name)
  if (!match) return undefined
  const operators = [...match[1].matchAll(/([LFDS])(\d*)/g)].map(([, op, count]) => ({ op, order: Number(count || 1) }))
  if (operators.length > 4 || operators.some(({ op, order }) => !Number.isSafeInteger(order) || order < 1 || order > (op === 'D' ? 10 : 100))) {
    throw new Error('时间算符最多四层。差分阶数须在 1–10，其余阶数须在 1–100。')
  }
  return { name: match[2], operators }
}

export function timeReader(data: Data) {
  const declared = data.time
  let panels: Map<Value, Map<number, number>> | undefined
  return (name: string, row: number, operators: { op: string; order: number }[]): Value => {
    if (!declared?.time) throw new Error('时间运算符需要先执行 tsset 或指定时间变量的 xtset。')
    const column = variable(data, name)
    if (isString(data.variables[column])) throw new Error('时间运算符只能用于数值变量。')
    const time = variable(data, declared.time)
    const panel = declared.panel ? variable(data, declared.panel) : -1
    if (!panels) {
      panels = new Map()
      data.rows.forEach((entry, index) => {
        const moment = numeric(entry[time])
        const group = panel < 0 ? 0 : entry[panel]
        if (moment === null || numericMissing(group)) return
        const series = panels!.get(group) ?? new Map()
        if (series.has(moment)) throw new Error('时间声明下存在重复观测。')
        series.set(moment, index)
        panels!.set(group, series)
      })
    }
    const series = panels.get(panel < 0 ? 0 : data.rows[row][panel])
    const moment = numeric(data.rows[row][time])
    if (!series || moment === null) return null
    const cache = Array.from({ length: operators.length + 1 }, () => new Map<number, Value>())
    const evaluate = (point: number, depth: number): Value => {
      if (!Number.isSafeInteger(point)) return null
      const found = cache[depth].get(point)
      if (found !== undefined) return found
      const value = calculate(point, depth)
      cache[depth].set(point, value)
      return value
    }
    const calculate = (point: number, depth: number): Value => {
      const index = series.get(point)
      if (index === undefined) return null
      const operator = operators[depth]
      if (!operator) return data.rows[index][column]
      const { op, order } = operator
      const delta = declared.delta
      if (op === 'L' || op === 'F') return evaluate(point + (op === 'L' ? -order : order) * delta, depth + 1)
      if (op === 'S') {
        const current = numeric(evaluate(point, depth + 1)), past = numeric(evaluate(point - delta * order, depth + 1))
        return current === null || past === null ? null : current - past
      }
      let sum = 0, coefficient = 1
      for (let offset = 0; offset <= order; offset++) {
        const value = numeric(evaluate(point - offset * delta, depth + 1))
        if (value === null) return null
        sum += (offset % 2 ? -1 : 1) * coefficient * value
        coefficient = coefficient * (order - offset) / (offset + 1)
      }
      return Number.isFinite(sum) && Math.abs(sum) < MAX_DOUBLE ? sum : null
    }
    return evaluate(moment, 0)
  }
}
