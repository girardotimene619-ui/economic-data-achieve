import { isMissing, type Cell, type Table } from './table'

const pageSize = 40

export interface RowSearch {
  header: number
  query: string
  page: number
}

function summarizeRow(row: Cell[], matchedCell?: string) {
  const fragments = row.filter(value => !isMissing(value)).slice(0, 3).map(value => String(value).trim())
  if (matchedCell !== undefined && !fragments.includes(matchedCell)) {
    fragments.splice(2, 1, matchedCell)
  }
  return fragments.map(value => value.length > 80 ? value.slice(0, 79) + '…' : value).join(' · ')
}

export function searchRows(table: Table, { header, query, page }: RowSearch) {
  const firstRow = header + 2
  const offset = page * pageSize
  const keyword = query.trim().toLocaleLowerCase()
  const rowNumber = /^#\s*(\d+)$/.exec(keyword)
  const rows: { index: number; number: number; summary: string }[] = []
  const add = (index: number, matchedCell?: string) => {
    rows.push({ index, number: index + firstRow, summary: summarizeRow(table.rows[index], matchedCell) })
  }
  let total = 0
  if (rowNumber) {
    const index = Number(rowNumber[1]) - firstRow
    if (table.rows[index]) { add(index); total = 1 }
  } else if (!keyword) {
    total = table.rows.length
    for (let index = offset; index < Math.min(total, offset + pageSize); index++) add(index)
  } else {
    for (const [index, row] of table.rows.entries()) {
      const match = row.find(value => value != null && String(value).toLocaleLowerCase().includes(keyword))
      if (match === undefined) continue
      if (total >= offset && rows.length < pageSize) add(index, String(match).trim())
      total++
    }
  }
  return { rows, total, pages: Math.ceil(total / pageSize) }
}
