import Papa from 'papaparse'
import { read, utils, write, type WorkSheet } from 'xlsx'
import { extension } from '../filesystem/local'

export type Cell = string | number | boolean | null
export type CellType = 'text' | 'integer' | 'number' | 'date' | 'boolean' | 'empty'
export const typeLabels: Record<CellType, string> = {
  text: '文本', integer: '整数', number: '数值', date: '日期', boolean: '布尔', empty: '空',
}
export interface Column {
  id: number
  label: string
  heading?: string
  serializedHeading?: Cell
  type: CellType
}
export interface Table {
  columns: Column[]
  rows: Cell[][]
}
export interface TablePreview extends Table {
  rowCount: number
  headerRows: number
}
export interface Sheet {
  name: string
  rows: Cell[][]
  width: number
}
export type Book = { sheets: string[]; readSheet: (name: string) => Sheet }

export const supported = (name: string) => ['XLSX', 'XLS', 'CSV'].includes(extension(name))
export const isMissing = (value: Cell | undefined) => value == null || (typeof value === 'string' && !value.trim())
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
export function asNumber(value: Cell | undefined) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || !numeric.test(value.trim())) return undefined
  const result = Number(value)
  return Number.isFinite(result) ? result : undefined
}

export function asDate(value: Cell | undefined) {
  if (typeof value !== 'string') return undefined
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)?$/.exec(value.trim())
  if (!parts) return undefined
  const [year, month, day] = parts.slice(1).map(Number)
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined
  if (value.includes('T')) {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined
  }
  return date.toISOString().slice(0, 10)
}

export function inferColumnType(rows: Cell[][], column: number): CellType {
  let type: CellType = 'empty'
  for (const row of rows) {
    const value = row[column]
    if (isMissing(value)) continue
    const number = asNumber(value)
    const next = number !== undefined ? Number.isInteger(number) ? 'integer' : 'number' :
      typeof value === 'boolean' ? 'boolean' : asDate(value) ? 'date' : 'text'
    if (type === 'empty' || type === next) type = next
    else if ((type === 'number' || type === 'integer') && (next === 'number' || next === 'integer')) type = 'number'
    else return 'text'
  }
  return type
}

function fromExcel(sheet: WorkSheet, name: string): Sheet {
  const range = sheet['!ref'] ? utils.decode_range(sheet['!ref']) : null
  if (!range) return { name, rows: [], width: 0 }
  // Retain physical row numbers so the header selector matches the workbook.
  const values = utils.sheet_to_json<unknown[]>(sheet, {
    header: 1, raw: true, defval: null, blankrows: true, range: { s: { r: 0, c: 0 }, e: range.e },
  })
  const rows = values.map(row => row.map((value): Cell => {
    if (value instanceof Date) {
      if (!Number.isFinite(value.valueOf())) throw new Error('工作表包含无效日期。')
      const iso = value.toISOString()
      return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso
    }
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('工作表包含无效数值。')
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null
  }))
  return { name, rows, width: range.e.c + 1 }
}

export async function openBook(file: File): Promise<Book> {
  if (!supported(file.name)) throw new Error('请选择 XLSX、XLS 或 CSV 文件。')
  if (extension(file.name) === 'CSV') {
    let content: string
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
    catch { throw new Error('CSV 不是有效的 UTF-8，请使用 UTF-8（可带 BOM）编码保存后重试。') }
    if (content.includes('\u0000')) throw new Error('CSV 含有无效字符，请检查编码。')
    const parsed = Papa.parse<string[]>(content)
    const fault = parsed.errors.find(error => error.code !== 'UndetectableDelimiter')
    if (fault) throw new Error(`CSV 解析失败（第 ${(fault.row ?? 0) + 1} 行）：${fault.message}`)
    const rows: Cell[][] = parsed.data
    if (/(?:\r\n|\r|\n)$/.test(content) && rows.at(-1)?.length === 1 && rows.at(-1)?.[0] === '') rows.pop()
    if (!content) rows.length = 0
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
    return { sheets: ['CSV'], readSheet: () => ({ name: 'CSV', rows, width }) }
  }
  const book = read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  return {
    sheets: book.SheetNames,
    readSheet(name) {
      const sheet = book.Sheets[name]
      if (!sheet) throw new Error('找不到所选工作表。')
      return fromExcel(sheet, name)
    },
  }
}

export function uniqueColumnLabel(title: string, used: Set<string>) {
  let label = title
  for (let suffix = 2; used.has(label); suffix++) label = title + ' (' + suffix + ')'
  used.add(label)
  return label
}

export function makeTable(sheet: Sheet, header: number): Table {
  if (!Number.isInteger(header) || header < 0 || header >= sheet.rows.length || !sheet.width) throw new Error('当前工作表没有有效表头，请选择含列名的行。')
  const rawHeader = sheet.rows[header]
  const rows = sheet.rows.slice(header + 1)
  const used = new Set<string>()
  const columns = Array.from({ length: sheet.width }, (_, id) => {
    const title = isMissing(rawHeader[id]) ? '列 ' + (id + 1) : String(rawHeader[id]).trim()
    const label = uniqueColumnLabel(title, used)
    return { id, label, ...(label !== title ? { heading: title } : {}), type: inferColumnType(rows, id) }
  })
  return { columns, rows }
}

export function summarize(table: Table, headerRows: number): TablePreview {
  return { columns: table.columns, rows: table.rows.slice(0, 10).map(row => table.columns.map((_, index) => row[index] ?? null)),
    rowCount: table.rows.length, headerRows }
}

export function serialize(table: Table, format: 'csv' | 'xlsx', sheetName: string, bom: boolean, dateColumns: number[] = []): Blob {
  const data = [table.columns.map(column => column.serializedHeading ?? column.label), ...table.rows]
  if (format === 'csv') return new Blob([bom ? '\uFEFF' : '', Papa.unparse(data)], { type: 'text/csv;charset=utf-8' })
  const book = utils.book_new()
  const dates = new Set(dateColumns)
  const values = dates.size ? [data[0], ...table.rows.map(row => row.map((value, index) =>
    dates.has(table.columns[index].id) && asDate(value) ? new Date(String(value)) : value))] : data
  utils.book_append_sheet(book, utils.aoa_to_sheet(values, { cellDates: true }), sheetName)
  return new Blob([write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}
