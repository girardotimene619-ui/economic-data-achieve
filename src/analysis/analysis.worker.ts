import { makeTable, openBook, type Book } from '../services/tabular/table'
import { loadData } from './dataset'
import { AnalysisEngine } from './engine'
import { doFile, replayZip, type Source } from './replay'

export type Request =
  | { kind: 'open'; file: File }
  | { kind: 'load'; source: Omit<Source, 'first' | 'last'>; range?: [number, number] }
  | { kind: 'run'; input: string }
  | { kind: 'export'; format: 'do' | 'text' | 'zip' }

export type Reply =
  | { kind: 'open'; sheets: string[] }
  | { kind: 'load'; stats: ReturnType<AnalysisEngine['summary']> }
  | { kind: 'run'; entries: ReturnType<AnalysisEngine['run']>; stats: ReturnType<AnalysisEngine['summary']> }
  | { kind: 'export'; blob: Blob; name: string }
  | { kind: 'error'; reason: string }

let book: Book | undefined
let source: Source | undefined
let engine: AnalysisEngine | undefined
const send = (reply: Reply) => self.postMessage(reply)

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const request = event.data
    if (request.kind === 'open') {
      book = await openBook(request.file)
      if (!book.sheets.length) throw new Error('找不到可用的工作表。')
      send({ kind: 'open', sheets: book.sheets })
    } else if (request.kind === 'load') {
      if (!book) throw new Error('请先选择数据文件。')
      const { sheet, header } = request.source
      const input = book.readSheet(sheet)
      const table = makeTable(input, header - 1)
      const [first, last] = request.range ?? [header + 1, input.rows.length]
      if (request.range && (first <= header || last < first || last > input.rows.length)) {
        throw new Error('数据行范围应位于表头之后，并且不能超出工作表末行。')
      }
      const dataset = loadData({ ...table, rows: table.rows.slice(first - header - 1, last - header) })
      engine = new AnalysisEngine(dataset)
      source = { ...request.source, first, last }
      send({ kind: 'load', stats: engine.summary() })
    } else {
      if (!engine || !source) throw new Error('请先载入工作数据。')
      if (request.kind === 'run') {
        send({ kind: 'run', entries: engine.run(request.input), stats: engine.summary() })
      } else if (request.format === 'text') {
        send({ kind: 'export', blob: new Blob([engine.output() + '\n'], { type: 'text/plain;charset=utf-8' }), name: 'results.txt' })
      } else {
        const script = doFile(source, engine.initial, engine.replay())
        const blob = request.format === 'do' ? new Blob([script], { type: 'text/plain;charset=utf-8' }) : replayZip(script, engine.initial, engine.output())
        send({ kind: 'export', blob, name: request.format === 'do' ? 'analysis.do' : 'analysis-reproduction.zip' })
      }
    }
  } catch (error) {
    send({ kind: 'error', reason: error instanceof Error ? error.message : String(error) })
  }
}
