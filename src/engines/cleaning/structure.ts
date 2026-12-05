import { inferColumnType, isMissing, type Cell, type Column, type Table } from '../../services/tabular/table'

export const structureModes = { none: '不转换', observations: '横向转纵向', timeline: '纵向转横向' } as const
export type StructureMode = Exclude<keyof typeof structureModes, 'none'>

export interface LabelRename {
  axis: 'column' | 'row'
  index: number
  label: string
}
export interface Structure {
  mode: StructureMode
  labelColumn: number
  fields?: number[]
  outputLabel: string
  outputPosition?: number
  renames?: LabelRename[]
}

export type FieldRef = number | string
export type CleaningColumn = Column & { fieldKey?: string }
export type CleaningTable = Omit<Table, 'columns'> & { columns: CleaningColumn[] }
export const fieldRef = (column: CleaningColumn): FieldRef => column.fieldKey ?? column.id

export function fieldLabel(ref: FieldRef) {
  if (typeof ref === 'number') return '原表第 ' + (ref + 1) + ' 列'
  try { return String(JSON.parse(ref)[4]) }
  catch { return ref }
}

interface Label { value: Exclude<Cell, null>; name: string; position: string; index: number }
function label(value: Cell | undefined, position: string, kind: string, index: number): Label {
  if (value === undefined || value === null || isMissing(value)) {
    throw new Error(position + '的' + kind + '为空。请排除或重命名该标签。')
  }
  if ((typeof value === 'number' && !Number.isFinite(value)) || (typeof value === 'string' && value.includes('\0'))) {
    throw new Error(position + '的' + kind + '无效。请排除或重命名该标签。')
  }
  return { value, name: String(value), position, index }
}

function validateUnique(labels: Label[], kind: string) {
  const seen = new Map<string, string>()
  for (const { name, position } of labels) {
    const key = name.trim()
    const earlier = seen.get(key)
    if (earlier) throw new Error(earlier + '与' + position + '的' + kind + '「' + name + (kind === '输出字段名称' ? '」冲突。' : '」重复。') + '请排除或重命名其中一个标签。')
    seen.set(key, position)
  }
}

/**
 * Transpose the selected matrix without coercing body values. Original worksheet
 * positions are retained separately so row filtering never renumbers diagnostics.
 */
export function transpose(table: Table, configuration: Structure, header: number, selectedRows: number[], rawHeader?: Cell[]): CleaningTable {
  const { mode, labelColumn, outputLabel, outputPosition = 1, renames = [] } = configuration
  const axis = table.columns.findIndex(column => column.id === labelColumn)
  if (axis < 0) throw new Error('请选择有效的指标名称列或时间列。')
  const wanted = configuration.fields === undefined ? undefined : new Set(configuration.fields)
  const selected = table.columns.flatMap((column, index) =>
    index !== axis && (!wanted || wanted.has(column.id)) ? [index] : [])
  if (wanted && selected.length !== configuration.fields!.length) throw new Error('待转换字段包含重复、无效或用作行标签的列。')
  if (!selected.length) throw new Error('请选择至少一个待转换字段。')
  if (!selectedRows.length) throw new Error('没有可转换的数据行。请先检查表头行和手动行筛选。')
  const columnRenames = new Map<number, string>(), rowRenames = new Map<number, string>()
  for (const override of renames) {
    const changes = override.axis === 'row' ? rowRenames : columnRenames
    const location = override.axis === 'row' ? '第 ' + (override.index + header + 2) + ' 行' : '第 ' + (override.index + 1) + ' 列'
    const valid = override.axis === 'row'
      ? Number.isInteger(override.index) && override.index >= 0 && override.index < table.rows.length
      : table.columns.some(column => column.id === override.index)
    if (!valid) throw new Error(location + '的重命名位置超出当前工作表。')
    if (changes.has(override.index)) throw new Error(location + '有多个重命名，请保留一个。')
    changes.set(override.index, override.label)
  }
  const sourceLabel = (index: number, kind: string) => {
    const column = table.columns[index]
    const value = columnRenames.get(column.id) ?? (rawHeader === undefined ? column.serializedHeading ?? column.heading ?? column.label : rawHeader[index])
    return label(value, '第 ' + (header + 1) + ' 行第 ' + (index + 1) + ' 列', kind, column.id)
  }
  const horizontal = mode === 'observations'
  const rowKind = horizontal ? '指标名称' : '时间值'
  const columnKind = horizontal ? '时间列标题' : '变量标题'
  const axisLabel = sourceLabel(axis, '表头')
  const headers = selected.map(index => sourceLabel(index, columnKind))
  validateUnique(headers, columnKind)
  validateUnique([axisLabel, ...headers], '源字段标题')
  const dataLabels = selectedRows.map(index => label(rowRenames.get(index) ?? table.rows[index][axis],
    '第 ' + (index + header + 2) + ' 行第 ' + (axis + 1) + ' 列', rowKind, index))
  validateUnique(dataLabels, rowKind)
  const newLabel = label(outputLabel, '新字段', '名称', -1)
  validateUnique([newLabel, ...dataLabels], '输出字段名称')
  if (!Number.isInteger(outputPosition) || outputPosition < 1 || outputPosition > dataLabels.length + 1) {
    throw new Error('新字段位置须在 1 至 ' + (dataLabels.length + 1) + ' 列之间。')
  }

  const position = outputPosition - 1
  const rows = selected.map((index, i) => {
    const values = selectedRows.map(row => table.rows[row][index] ?? null)
    values.splice(position, 0, headers[i].value)
    return values
  })
  dataLabels.splice(position, 0, newLabel)
  const columns = dataLabels.map(({ name, value, index }, i) => ({
    id: i,
    fieldKey: JSON.stringify([mode, labelColumn, index === -1 ? 'anchor' : 'row', index, value]),
    label: name,
    serializedHeading: value,
    type: inferColumnType(rows, i),
  }))
  return { columns, rows }
}
