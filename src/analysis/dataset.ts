import { asNumber, type Table } from '../services/tabular/table'
import { Cursor, isVariableName, type Token } from './syntax'

export type Value = number | string | null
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
  rows: Value[][]
  sorted: string[]
  observationOrder?: number
  valueLabels?: Record<string, Record<string, string>>
  reshape?: { direction: string; stubs: string[]; i: string[]; j: string; string: boolean }
  time?: { panel?: string; time?: string; delta: number }
}
export const isString = (variable: Variable) => variable.type.startsWith('str')
const encoder = new TextEncoder()
export const utf8Length = (value: string) => encoder.encode(value).length
export const stringType = (length: number): Storage => length > 2045 ? 'strL' : `str${Math.max(1, length)}`
export const MAX_DOUBLE = 8.98846567431158e307
export const numericMissing = (value: unknown): value is null => value === null

export function numeric(value: Value): number | null {
  if (typeof value === 'string') throw new Error('类型不匹配，表达式需要数值。')
  return value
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
    const absent = (value: typeof cells[number]) => value === null || (typeof value === 'string' && ['', '.'].includes(value.trim()))
    for (const cell of cells) {
      if (typeof cell === 'string' && /^\.[a-z]$/.test(cell.trim())) {
        throw new Error('字段「' + label + '」使用扩展缺失值；当前导入只支持普通缺失值。')
      }
    }
    const isNumeric = cells.every(value => absent(value) || asNumber(value) !== undefined)
    let width = 1
    cells.forEach((cell, row) => {
      if (isNumeric) {
        const value = absent(cell) ? null : asNumber(cell)!
        if (value !== null && Math.abs(value) >= MAX_DOUBLE) throw new Error('数值超出 Stata double 的范围。')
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
  const number = numeric(value)
  if (number === null) return null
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
  if (a === null) return 1
  if (b === null) return -1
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

export function sortedData(data: Data, indices: number[]) {
  return { ...data, rows: sorting(data, indices.map(index => ({ index, reverse: false }))), sorted: indices.map(index => data.variables[index].name) }
}

export function dimensions(data: Data) {
  let missing = 0
  for (const row of data.rows) for (const value of row) if (value === null || value === '') missing++
  return { variables: data.variables, observations: data.rows.length, missing }
}

export function timeReader(data: Data) {
  const declared = data.time
  let lookup: Map<string, number> | undefined
  return (name: string, row: number, operator: string, order: number): Value => {
    if (!declared?.time) throw new Error('时间运算符需要先执行 tsset 或指定时间变量的 xtset。')
    const column = variable(data, name)
    if (isString(data.variables[column])) throw new Error('时间运算符只能用于数值变量。')
    const time = variable(data, declared.time)
    const panel = declared.panel ? variable(data, declared.panel) : -1
    const key = (index: number, moment: number) => JSON.stringify([panel >= 0 ? data.rows[index][panel] : null, moment])
    if (!lookup) {
      lookup = new Map()
      data.rows.forEach((entry, index) => {
        const moment = numeric(entry[time])
        if (moment === null || (panel >= 0 && entry[panel] === null)) return
        const at = key(index, moment)
        if (lookup!.has(at)) throw new Error('时间声明下存在重复观测。')
        lookup!.set(at, index)
      })
    }
    const moment = numeric(data.rows[row][time])
    if (moment === null || (panel >= 0 && data.rows[row][panel] === null)) return null
    const valueAt = (offset: number) => {
      const target = moment + offset * declared.delta
      if (!Number.isSafeInteger(target)) return null
      const index = lookup!.get(key(row, target))
      return index === undefined ? null : numeric(data.rows[index][column])
    }
    if (operator === 'L') return valueAt(-order)
    if (operator === 'F') return valueAt(order)
    let sum = 0
    let coefficient = 1
    for (let offset = 0; offset <= order; offset++) {
      const value = valueAt(-offset)
      if (value === null) return null
      sum += (offset % 2 ? -1 : 1) * coefficient * value
      coefficient = coefficient * (order - offset) / (offset + 1)
    }
    return Number.isFinite(sum) && Math.abs(sum) < MAX_DOUBLE ? sum : null
  }
}
