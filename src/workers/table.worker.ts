import { clean, type Rules } from '../engines/cleaning/clean'
import { chartData, chartIndicators } from '../services/tabular/chart'
import type { ChartConfig } from '../services/metadata'
import { makePaperTable, paperPreviewRows, type PaperTableSelection } from '../services/tabular/paperTable'
import { searchRows, type RowSearch } from '../services/tabular/rows'
import { makeTable, openBook, serialize, summarize, type Book, type Sheet, type Table } from '../services/tabular/table'

export interface WorkerTasks {
  open: { input: File; output: string[] }
  sheet: { input: { name: string; header: number }; output: ReturnType<typeof summarize> }
  clean: { input: { rules: Rules; header: number }; output: { stats: ReturnType<typeof clean>['stats']; preview: ReturnType<typeof summarize> } }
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

async function execute(request: Request) {
  if (request.method === 'open') {
    book = await openBook(request.payload)
    return book.sheets
  }
  if (request.method === 'sheet') {
    if (sheet?.name !== request.payload.name) sheet = book.readSheet(request.payload.name)
    table = makeTable(sheet, request.payload.header)
    return summarize(table, sheet.rows.length)
  }
  if (request.method === 'chart') return chartData(table, request.payload)
  if (request.method === 'paperTable') return makePaperTable(table, request.payload, paperPreviewRows)
  if (request.method === 'paperDocument') {
    const { selection, title } = request.payload
    const source = table
    const { exportPaperDocument } = await import('../services/tabular/word')
    return exportPaperDocument(makePaperTable(source, selection), title)
  }
  if (request.method === 'chartIndicators') return chartIndicators(table, request.payload)
  if (request.method === 'rows') return searchRows(table, request.payload)
  const { rules, header } = request.payload
  const result = clean(table, rules, header, request.method === 'clean' ? 10 : Infinity)
  if (request.method === 'export') {
    const dateColumns = rules.conversions.filter(rule => rule.type === 'date').map(rule => rule.column)
    return serialize(result.table, request.payload.format, sheet.name, request.payload.bom, dateColumns)
  }
  return { stats: result.stats, preview: { ...summarize(result.table, sheet.rows.length), rowCount: result.rowCount } }
}

self.addEventListener('message', async ({ data: request }: MessageEvent<Request>) => {
  try {
    self.postMessage({ id: request.id, result: await execute(request) })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
})
