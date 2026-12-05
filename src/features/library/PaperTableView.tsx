import { paperCellText, paperNumberColumn, type PaperTable } from '../../services/tabular/paperTable'

export function PaperTableView({ paper, title }: { paper: PaperTable; title: string }) {
  return <>
    <div className="paper-table-scroll" role="region" aria-label="三线表预览" tabIndex={0}>
      <table className="paper-table">
        <caption>{title}</caption>
        <thead><tr>{paper.columns.map(column => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
        <tbody>{paper.rows.map((row, index) => <tr key={index}>{paper.columns.map((column, position) =>
          <td key={column.id} className={paperNumberColumn(column) ? 'paper-number' : undefined}>{paperCellText(row[position])}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {paper.rowCount > paper.rows.length && <small className="muted">预览前 {paper.rows.length} 行，Word 导出全部 {paper.rowCount} 行。</small>}
  </>
}
