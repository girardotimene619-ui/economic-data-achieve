import { asDate, asNumber, isMissing, type Cell, type CellType, type Table } from '../../services/tabular/table'
import { fieldLabel, fieldRef, transpose, type CleaningColumn, type CleaningTable, type FieldRef, type Structure } from './structure'

export type Conversion = 'text' | 'integer' | 'number' | 'date'
export const operators = {
  eq: '等于', ne: '不等于', gt: '大于', ge: '大于等于', lt: '小于', le: '小于等于', contains: '包含',
}
export type Operator = keyof typeof operators
export interface FilterRule { column: FieldRef; operator: Operator; value: string }
export interface RowSelection {
  mode: 'include' | 'exclude'
  indices: number[]
}
export interface Rules {
  columns: FieldRef[] | 'all'
  rows?: RowSelection
  structure?: Structure
  missing: { mode: 'keep' | 'fill' | 'remove'; columns: FieldRef[]; value: string }
  duplicates: { enabled: boolean; columns: FieldRef[] }
  conversions: { column: FieldRef; type: Conversion }[]
  filters: FilterRule[]
}

export const processingOrder = ['解析与表头确认', '手动选行', '表结构转换', '缺失值处理', '类型转换', '去重', '条件筛选', '输出字段投影']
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

export interface PreparedCleaning {
  table: CleaningTable
  originalRows?: number[]
  unselected: number
  header: number
  transformed: boolean
}

export function prepareCleaning(table: Table, rules: Pick<Rules, 'rows' | 'structure'>, header = 0, rawHeader?: Cell[]): PreparedCleaning {
  const rowIndices = new Set(rules.rows?.indices)
  if (rules.rows?.indices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= table.rows.length)) {
    throw new Error('行筛选引用了当前工作表中不存在的行。')
  }
  const includeRows = rules.rows?.mode === 'include'
  if (!rules.rows && !rules.structure) return { table, unselected: 0, header, transformed: false }
  const indices: number[] = []
  for (let index = 0; index < table.rows.length; index++) {
    if (rowIndices.has(index) === includeRows) indices.push(index)
  }
  const unselected = table.rows.length - indices.length
  if (rules.structure) {
    return { table: transpose(table, rules.structure, header, indices, rawHeader), unselected, header, transformed: true }
  }
  return { table: { ...table, rows: indices.map(index => table.rows[index]) }, originalRows: indices, unselected, header, transformed: false }
}

function invalidRuleFields(rules: Rules, fields: CleaningColumn[]) {
  const allowed = new Set(fields.map(fieldRef))
  const groups: [string, FieldRef[]][] = [
    ['输出字段', rules.columns === 'all' ? [] : rules.columns],
    ['缺失值处理', rules.missing.mode === 'keep' ? [] : rules.missing.columns],
    ['重复行处理', rules.duplicates.enabled ? rules.duplicates.columns : []],
    ['数据类型转换', rules.conversions.map(rule => rule.column)],
    ['筛选条件', rules.filters.map(rule => rule.column)],
  ]
  return groups.flatMap(([name, refs]) => {
    const invalid = [...new Set(refs.filter(ref => !allowed.has(ref)))]
    return invalid.length ? [name + '（' + invalid.map(fieldLabel).join('、') + '）'] : []
  })
}

export function cleanPrepared(prepared: PreparedCleaning, rules: Rules, retain = Infinity) {
  const { table, originalRows, unselected, header, transformed } = prepared
  const invalid = invalidRuleFields(rules, table.columns)
  if (invalid.length) throw new Error('以下规则引用了失效字段，请重新配置：' + invalid.join('、') + '。')
  const all = table.columns.map(fieldRef)
  const positions = new Map(table.columns.map((column, index) => [fieldRef(column), index]))
  const position = (id: FieldRef) => positions.get(id)!
  if (rules.missing.mode === 'fill' && isMissing(rules.missing.value)) throw new Error('请填写非空的缺失值替代内容。')
  const output = (rules.columns === 'all' ? all : rules.columns).map(position)
  if (!output.length) throw new Error('请至少勾选一个输出字段。')
  const scope = (ids: FieldRef[]) => (ids.length ? ids : all).map(position)
  const missing = rules.missing.mode === 'keep' ? [] : scope(rules.missing.columns)
  const dedupe = rules.duplicates.enabled ? scope(rules.duplicates.columns) : []
  const conversions = new Map(rules.conversions.map(rule => [position(rule.column), rule.type]))
  const filters = rules.filters.map(rule => {
    const index = position(rule.column)
    return { index, match: comparator(rule, conversions.get(index) ?? table.columns[index].type, table.columns[index].label) }
  })
  const stats = { unselected, filled: 0, missingRemoved: 0, converted: 0, duplicateRemoved: 0, filtered: 0 }
  const seen = new Set<string>()
  const rows: Cell[][] = []
  let rowCount = 0
  for (const [index, input] of table.rows.entries()) {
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
        const row = transformed ? '转换后第 ' + (index + 2) + ' 行' : '第 ' + ((originalRows?.[index] ?? index) + header + 2) + ' 行'
        throw new Error(row + '的「' + table.columns[column].label + '」无法转换为目标类型。')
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

export function clean(table: Table, rules: Rules, header = 0, retain = Infinity, rawHeader?: Cell[]) {
  return cleanPrepared(prepareCleaning(table, rules, header, rawHeader), rules, retain)
}
