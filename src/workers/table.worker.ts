import { cleanPrepared, prepareCleaning, type PreparedCleaning, type Rules } from '../engines/cleaning/clean'
import { fieldRef, type CleaningColumn } from '../engines/cleaning/structure'
import { chartData, chartIndicators } from '../services/tabular/chart'
import type { ChartConfig } from '../services/metadata'
import { makePaperTable, paperPreviewRows, type PaperTableSelection } from '../services/tabular/paperTable'
import { searchRows, type RowSearch } from '../services/tabular/rows'
import { makeTable, openBook, serialize, summarize, type Book, type Sheet, type Table } from '../services/tabular/table'
import { exportPaperDocument } from '../services/tabular/word'

type CleaningPreview = { stats: ReturnType<typeof cleanPrepared>['stats']; preview: ReturnType<typeof summarize> }
type CleaningResponse = {
  structure?: { columns: CleaningColumn[]; rowCount: number }
  after?: CleaningPreview
  error?: string
}

export interface WorkerTasks {
  open: { input: File; output: string[] }
  sheet: { input: { name: string; header: number }; output: ReturnType<typeof summarize> }
  clean: { input: { rules: Rules; header: number }; output: CleaningResponse }
  export: { input: { rules: Rules; header: number; format: 'csv' | 'xlsx'; bom: boolean }; output: Blob }
  chart: { input: ChartConfig; output: ReturnType<typeof chartData> }
  paperTable: { input: PaperTableSelection; output: ReturnType<typeof makePaperTable> }
  paperDocument: { input: { selection: PaperTableSelection; title: string }; output: Blob }
  chartIndicators: { input: number; output: ReturnType<typeof chartIndicators> }
  rows: { input: RowSearch; output: ReturnType<typeof searchRows> }
}
type Request = { [K in keyof WorkerTasks]: { id: number; method: K; payload: WorkerTasks[K]['input'] } }[keyof WorkerTasks]
let book: Book
let sheet: Sheet
let table: Table
let prepared: { key: string; data: PreparedCleaning } | undefined

async function execute(request: Request) {
  if (request.method === 'open') {
    book = await openBook(request.payload)
    return book.sheets
  }
  if (request.method === 'sheet') {
    if (sheet?.name !== request.payload.name) sheet = book.readSheet(request.payload.name)
    prepared = undefined
    table = makeTable(sheet, request.payload.header)
    return summarize(table, sheet.rows.length)
  }
  if (request.method === 'chart') return chartData(table, request.payload)
  if (request.method === 'paperTable') return makePaperTable(table, request.payload, paperPreviewRows)
  if (request.method === 'paperDocument') {
    const { selection, title } = request.payload
    return exportPaperDocument(makePaperTable(table, selection), title)
  }
  if (request.method === 'chartIndicators') return chartIndicators(table, request.payload)
  if (request.method === 'rows') return searchRows(table, request.payload)
  const { rules, header } = request.payload
  const key = JSON.stringify([header, rules.rows, rules.structure])
  if (prepared?.key !== key) {
    prepared = undefined
    prepared = { key, data: prepareCleaning(table, rules, header, sheet.rows[header]) }
  }
  const input = prepared.data
  if (request.method === 'export') {
    const result = cleanPrepared(input, rules)
    if (input.transformed && request.payload.format === 'xlsx' &&
      (result.table.columns.length > 16384 || result.rowCount + 1 > 1048576)) {
      throw new Error('转换结果超出 XLSX 的 16,384 列或 1,048,576 行（含表头）限制。请缩小输出范围。')
    }
    const dates = new Set(rules.conversions.filter(rule => rule.type === 'date').map(rule => rule.column))
    const dateColumns = result.table.columns.filter(column => dates.has(fieldRef(column))).map(column => column.id)
    return serialize(result.table, request.payload.format, sheet.name, request.payload.bom, dateColumns)
  }
  const structure = input.transformed ? { columns: input.table.columns, rowCount: input.table.rows.length } : undefined
  try {
    const result = cleanPrepared(input, rules, 10)
    return { structure, after: { stats: result.stats, preview: { ...summarize(result.table, sheet.rows.length), rowCount: result.rowCount } } }
  } catch (error) {
    return { structure, error: error instanceof Error ? error.message : String(error) }
  }
}

self.addEventListener('message', async ({ data: request }: MessageEvent<Request>) => {
  try {
    self.postMessage({ id: request.id, result: await execute(request) })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
})
