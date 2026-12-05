import { periodColumns, periodIndicatorValues, type IndicatorSelection } from './chart'
import { isMissing, uniqueColumnLabel, type Cell, type Column, type Table } from './table'

export type PaperTableSelection =
  | { layout: 'columns'; columns: number[] }
  | { layout: 'period-columns'; labelColumn: number; indicators: Omit<IndicatorSelection, 'labelColumn'>[] }

export interface PaperTable extends Table {
  rowCount: number
}

export const paperPreviewRows = 20

export const paperCellText = (value: Cell | undefined) => isMissing(value) ? '—' : String(value)
export function makePaperTable(table: Table, selection: PaperTableSelection, limit = Infinity): PaperTable {
  if (selection.layout === 'period-columns') {
    const { labelColumn, indicators } = selection
    if (!indicators.length) throw new Error('请选择至少一项指标。')
    if (indicators.length > 62) throw new Error('除期间列外，Word 三线表最多支持 62 项指标。')
    const periods = periodColumns(table.columns)
    const series = indicators.map(indicator => periodIndicatorValues(table, periods, { ...indicator, labelColumn }))
    const names = new Set(['期间'])
    const columns: Column[] = [{ id: 0, label: '期间', type: 'text' }]
    indicators.forEach(({ rowLabel }, index) => columns.push({ id: index + 1, label: uniqueColumnLabel(rowLabel, names), type: 'number' }))
    return {
      columns,
      rows: periods.slice(0, limit).map((period, index) => [period.label, ...series.map(values => values[index])]),
      rowCount: periods.length,
    }
  }
  const ids = new Set(selection.columns)
  const columns = table.columns.filter(column => ids.has(column.id))
  if (!columns.length || !table.rows.length) throw new Error('请选择至少一个字段，并确认工作表包含数据。')
  if (columns.length > 63) throw new Error('Word 表格最多支持 63 列，请减少导出字段。')
  if (columns.length !== ids.size) throw new Error('所选字段已变化，请重新选择。')
  return {
    columns,
    rows: table.rows.slice(0, limit).map(row => columns.map(column => row[column.id] ?? null)),
    rowCount: table.rows.length,
  }
}
