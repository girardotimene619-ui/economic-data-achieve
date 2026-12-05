import { makeTable, openBook, type Book } from '../services/tabular/table'
import { loadData } from './dataset'
import { AnalysisEngine } from './engine'
import { doFile, replayZip, type Source } from './replay'

export type Request =
  | { kind: 'open'; file: File }
  | { kind: 'load'; source: Omit<Source, 'first' | 'last'>; range?: [number, number] }
  | { kind: 'run'; input: string }
  | { kind: 'cancel' }
  | { kind: 'import-file'; file: File }
  | { kind: 'download-data'; name: string }
  | { kind: 'export'; format: 'do' | 'text' | 'zip' }

export type Reply =
  | { kind: 'open'; sheets: string[] }
  | { kind: 'load'; stats: ReturnType<AnalysisEngine['summary']> }
  | { kind: 'import-file'; name: string; files: string[] }
  | { kind: 'run'; files: string[]; entries: ReturnType<AnalysisEngine['run']>; stats: ReturnType<AnalysisEngine['summary']> }
  | { kind: 'export'; blob: Blob; name: string }
  | { kind: 'error'; reason: string }

let book: Book | undefined
let source: Source | undefined
let engine: AnalysisEngine | undefined
let running = false
let cancelled = false
const send = (reply: Reply) => self.postMessage(reply)

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const request = event.data
    if (request.kind === 'cancel') { if (running) cancelled = true; return }
    if (running) return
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
        running = true
        cancelled = false
        try {
          const steps = engine.runSteps(request.input, false, () => cancelled)
          let result = steps.next()
          let count = 0
          while (!result.done) {
            if (++count % 32 === 0) await new Promise(resolve => setTimeout(resolve, 0))
            result = steps.next()
          }
          send({ kind: 'run', entries: result.value, files: engine.files.names(), stats: engine.summary() })
        } finally { running = false }
      } else if (request.kind === 'import-file') {
        const file = request.file
        if (file.size > (file.name.endsWith('.do') ? 4 : 64) * 1024 * 1024) throw new Error('文件大小超过会话导入上限。')
        const name = file.name.endsWith('.do') ? engine.importScript(file.name, await file.text()) : engine.files.import(file.name, new Uint8Array(await file.arrayBuffer()))
        send({ kind: 'import-file', name, files: engine.files.names() })
      } else if (request.kind === 'download-data') {
        send({ kind: 'export', blob: new Blob([engine.files.get(request.name)], { type: 'application/octet-stream' }), name: request.name })
      } else if (request.format === 'text') {
        send({ kind: 'export', blob: new Blob([engine.output() + '\n'], { type: 'text/plain;charset=utf-8' }), name: 'results.txt' })
      } else {
        const script = doFile(source, engine.initial, engine.replay())
        const blob = request.format === 'do' ? new Blob([script], { type: 'text/plain;charset=utf-8' }) : replayZip(script, engine.initial, engine.output(), engine.files.inputs, engine.files.outputs())
        send({ kind: 'export', blob, name: request.format === 'do' ? 'analysis.do' : 'analysis-reproduction.zip' })
      }
    }
  } catch (error) {
    send({ kind: 'error', reason: error instanceof Error ? error.message : String(error) })
  }
}
