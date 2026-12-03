import { useId } from 'react'
import type { TableSession } from '../services/tabular/useTable'
import type { Table } from '../services/tabular/table'
import { allowSwitch, update } from '../stores/archive'

export function TableControls({ session, guard = false, disabled = false }: { session: TableSession; guard?: boolean; disabled?: boolean }) {
  const headerId = useId()
  return <>
    <label className="stack">工作表<select value={session.sheet} disabled={disabled || !session.sheets.length} onChange={event => {
      if (!guard || allowSwitch()) update({ activeSheet: event.target.value, header: 0, dirty: false })
    }}>
      {!session.sheets.length && <option value="">请选择表格文件</option>}
      {session.sheets.map(name => <option key={name}>{name}</option>)}
    </select></label>
    <label className="stack" htmlFor={headerId}>表头行<input id={headerId} type="number" min={1} max={session.data?.headerRows}
      value={session.header + 1} disabled={disabled || !session.sheet} onChange={event => {
        const value = event.target.valueAsNumber
        if (Number.isSafeInteger(value) && value >= 1 && value !== session.header + 1 && (!guard || allowSwitch())) update({ header: value - 1, dirty: false })
      }} /></label>
  </>
}

export function DataGrid({ table, label }: { table: Table; label: string }) {
  return <div className="table-scroll" role="region" aria-label={label} tabIndex={0}>
    <table><thead><tr>{table.columns.map(column => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{table.rows.slice(0, 10).map((row, index) => <tr key={index}>{table.columns.map((column, columnIndex) => <td key={column.id}>{row[columnIndex] == null ? '—' : String(row[columnIndex])}</td>)}</tr>)}</tbody></table>
    {!table.rows.length && <p className="muted table-empty">没有数据行</p>}
  </div>
}
