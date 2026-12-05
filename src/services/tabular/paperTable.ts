import { periodChart, type IndicatorSelection } from './chart'
import { isMissing, type Cell, type Column, type Table } from './table'

export type PaperTableSelection =
  | { layout: 'columns'; columns: number[] }
  | ({ layout: 'period-columns' } & IndicatorSelection)

export interface PaperTable extends Table {
  rowCount: number
}

export const paperPreviewRows = 20

export const paperCellText = (value: Cell | undefined) => isMissing(value) ? '—' : String(value)
export const paperNumberColumn = (column: Column) => column.type === 'integer' || column.type === 'number'

export function makePaperTable(table: Table, selection: PaperTableSelection, limit = Infinity): PaperTable {
  if (selection.layout === 'period-columns') {
    const series = periodChart(table, selection)
    return {
      columns: [{ id: 0, label: series.xLabel, type: 'text' }, { id: 1, label: series.yLabel, type: 'number' }],
      rows: series.categories.slice(0, limit).map((period, index) => [period, series.values[index]]),
      rowCount: series.categories.length,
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
