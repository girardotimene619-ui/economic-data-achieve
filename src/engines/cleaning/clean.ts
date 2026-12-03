import { asDate, asNumber, isMissing, type Cell, type CellType, type Table } from '../../services/tabular/table'

export type Conversion = 'text' | 'integer' | 'number' | 'date'
export const operators = {
  eq: '等于', ne: '不等于', gt: '大于', ge: '大于等于', lt: '小于', le: '小于等于', contains: '包含',
}
export type Operator = keyof typeof operators
export interface FilterRule { column: number; operator: Operator; value: string }
export interface RowSelection {
  mode: 'include' | 'exclude'
  indices: number[]
}
export interface Rules {
  columns: number[]
  rows?: RowSelection
  missing: { mode: 'keep' | 'fill' | 'remove'; columns: number[]; value: string }
  duplicates: { enabled: boolean; columns: number[] }
  conversions: { column: number; type: Conversion }[]
  filters: FilterRule[]
}

export const processingOrder = ['解析与表头确认', '手动选行', '缺失值处理', '类型转换', '去重', '条件筛选', '输出字段投影']
export const defaultRules = (columns: number[]): Rules => ({
  columns, missing: { mode: 'keep', columns: [], value: '' }, duplicates: { enabled: false, columns: [] }, conversions: [], filters: [],
})
const normalize = (cell: Cell | undefined): Cell => cell ?? null

function convert(value: Cell, type: Conversion): Cell {
  if (isMissing(value)) return value
  if (type === 'text') return String(value)
  const result = type === 'date' ? asDate(value) : asNumber(value)
  if (result === undefined || (type === 'integer' && !Number.isSafeInteger(result))) throw new Error('无法转换')
  return result
}

function comparator(rule: FilterRule, type: CellType, label: string) {
  const numeric = type === 'number' || type === 'integer'
  const date = type === 'date'
  const operand = numeric ? asNumber(rule.value) : date ? asDate(rule.value) : rule.value
  if (operand === undefined && rule.operator !== 'contains' && !isMissing(rule.value)) throw new Error(`「${label}」的筛选值无效。`)
  if (!['eq', 'ne', 'contains'].includes(rule.operator) && isMissing(rule.value)) throw new Error(`「${label}」的比较值不能为空。`)
  if (rule.operator === 'contains' && !rule.value) throw new Error(`「${label}」的包含条件不能为空。`)
  return (value: Cell) => {
    if (rule.operator === 'contains') return !isMissing(value) && String(value).includes(rule.value)
    const missing = isMissing(value)
    if (missing || isMissing(rule.value)) {
      if (rule.operator === 'eq') return missing && isMissing(rule.value)
      if (rule.operator === 'ne') return missing !== isMissing(rule.value)
      return false
    }
    const left = numeric ? asNumber(value) : date ? asDate(value) : String(value)
    if (left === undefined || operand === undefined) return false
    switch (rule.operator) {
      case 'eq': return left === operand
      case 'ne': return left !== operand
      case 'gt': return left > operand
      case 'ge': return left >= operand
      case 'lt': return left < operand
      case 'le': return left <= operand
    }
  }
}

export function clean(table: Table, rules: Rules, header = 0, retain = Infinity) {
  const all = table.columns.map(column => column.id)
  const byId = new Map(table.columns.map((column, index) => [column.id, { ...column, index }]))
  const position = (id: number) => {
    const field = byId.get(id)
    if (!field) throw new Error('规则引用了无效字段。')
    return field.index
  }
  if (!rules.columns.length) throw new Error('请至少勾选一个输出字段。')
  if (rules.missing.mode === 'fill' && isMissing(rules.missing.value)) throw new Error('请填写非空的缺失值替代内容。')
  const rowIndices = new Set(rules.rows?.indices)
  if (rules.rows?.indices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= table.rows.length)) {
    throw new Error('行筛选引用了当前工作表中不存在的行。')
  }
  const includeRows = rules.rows?.mode === 'include'
  const output = rules.columns.map(position)
  const missing = (rules.missing.columns.length ? rules.missing.columns : all).map(position)
  const dedupe = (rules.duplicates.columns.length ? rules.duplicates.columns : all).map(position)
  const conversions = new Map(rules.conversions.map(rule => [position(rule.column), rule.type]))
  const filters = rules.filters.map(rule => {
    const index = position(rule.column)
    return { index, match: comparator(rule, conversions.get(index) ?? table.columns[index].type, table.columns[index].label) }
  })
  const stats = { unselected: 0, filled: 0, missingRemoved: 0, converted: 0, duplicateRemoved: 0, filtered: 0 }
  const seen = new Set<string>()
  const rows: Cell[][] = []
  let rowCount = 0
  for (const [index, input] of table.rows.entries()) {
    if (rowIndices.has(index) !== includeRows) {
      stats.unselected++
      continue
    }
    if (rules.missing.mode === 'remove' && missing.some(column => isMissing(input[column]))) {
      stats.missingRemoved++
      continue
    }
    const row = table.columns.map((_, column) => normalize(input[column]))
    if (rules.missing.mode === 'fill') for (const column of missing) {
      if (!isMissing(row[column])) continue
      row[column] = rules.missing.value
      stats.filled++
    }
    for (const [column, type] of conversions) {
      try {
        const before = row[column]
        row[column] = convert(before, type)
        if (before !== row[column]) stats.converted++
      } catch {
        throw new Error(`第 ${index + header + 2} 行的「${table.columns[column].label}」无法转换为目标类型。`)
      }
    }
    if (rules.duplicates.enabled) {
      const key = JSON.stringify(dedupe.map(column => isMissing(row[column]) ? null : row[column]))
      if (seen.has(key)) {
        stats.duplicateRemoved++
        continue
      }
      seen.add(key)
    }
    if (!filters.every(rule => rule.match(row[rule.index]))) {
      stats.filtered++
      continue
    }
    rowCount++
    if (rows.length < retain) rows.push(output.map(column => row[column]))
  }
  const columns = output.map(index => ({ ...table.columns[index], type: conversions.get(index) ?? table.columns[index].type }))
  return { table: { columns, rows }, rowCount, stats }
}
