import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ChartNoAxesColumnIncreasing, CircleCheck, Clipboard, Clock3, Code, Copy, Database, Download, FileSpreadsheet, Info, Laptop, Layers, Play, Table2, Terminal, Trash2, ChevronDown } from 'lucide-react'
import { Breadcrumb, ConnectPanel } from '../../components/shell'
import { Button, PanelTitle } from '../../components/ui'
import type { LocalFile } from '../../services/filesystem/local'
import { supported } from '../../services/tabular/table'
import { useArchive } from '../../stores/archive'
import type { Reply, Request } from '../../analysis/analysis.worker'
import type { Entry } from '../../analysis/engine'
import { renderNumber, type MarginsPlot, type Result } from '../../analysis/resultFormat'
import { commandNames } from '../../analysis/syntax'
import './analysis.css'

type HistoryEntry = Entry & { resultId: string }
type Summary = Extract<Reply, { kind: 'load' }>['stats']
type Status = 'idle' | 'opening' | 'loading' | 'ready' | 'running' | 'done' | 'error' | 'exporting'
const statusText: Record<Status, string> = {
  idle: '等待选取数据', opening: '读取文件', loading: '载入工作数据', ready: '就绪',
  running: '运行中', done: '已完成', error: '出现错误', exporting: '正在导出',
}
const keywords = new Set([...commandNames, 'by', 'bysort', 'if', 'in', 'reg', 'regr', 'su', 'sum', 'gen', 'tab', 'vce', 'robust', 'cluster', 'detail', '2sls', 'xtreg', 'reshape', 'merge', 'append', 'margins'])

function highlight(input: string): ReactNode[] {
  const tokens = input.match(/^[ \t]*\*[^\n]*|\/\/[^\n]*|"[^"\n]*"|\b[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|\b[A-Za-z_][A-Za-z_0-9]*\b|[^"\w/]+|./gm) ?? []
  return tokens.map((token, i) => {
    const role = token.startsWith('//') || /^\s*\*/.test(token) ? 'comment' :
      token.startsWith('"') ? 'string' : keywords.has(token) ? 'keyword' : /^\d/.test(token) ? 'number' : ''
    return role ? <span key={i} data-token={role}>{token}</span> : token
  })
}

function DownloadButton({ disabled, onExport }: { disabled: boolean; onExport: (value: 'zip' | 'text') => void }) {
  const [open, setOpen] = useState(false)
  return <div className="analysis-export-menu" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
    onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); (event.currentTarget.firstElementChild as HTMLElement)?.focus() } }}>
    <Button variant="active" disabled={disabled} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Download size={16} /><span>导出结果 <ChevronDown size={12} /></span>
    </Button>
    {open && <div className="panel analysis-export-options">
      <Button variant="ghost" onClick={() => { setOpen(false); onExport('text') }}>文本结果（TXT）</Button>
      <Button variant="ghost" onClick={() => { setOpen(false); onExport('zip') }}>复现包（ZIP）</Button>
    </div>}
  </div>
}

function MarginIntervalPlot({ plot }: { plot: MarginsPlot }) {
  const { field, level, points } = plot
  const ordered = [...points].sort((a, b) => a.x - b.x)
  const left = 66, right = 496, top = 16, bottom = 174
  const xMin = ordered[0].x, xMax = ordered.at(-1)!.x
  const yMin = Math.min(...ordered.map(point => point.lower)), yMax = Math.max(...ordered.map(point => point.upper))
  const x = (value: number) => xMax === xMin ? (left + right) / 2 : left + 8 + (value - xMin) * (right - left - 16) / (xMax - xMin)
  const y = (value: number) => yMax === yMin ? (top + bottom) / 2 : bottom - 6 - (value - yMin) * (bottom - top - 12) / (yMax - yMin)
  const ticks = Array.from({ length: 5 }, (_, i) => yMin + i * (yMax - yMin) / 4)
  return <svg role="img" aria-label={field + ' 的预测边际与 ' + level + '% 置信区间'} viewBox="0 0 510 220"
    style={{ width: '100%', display: 'block' }} fontSize="11" fill="currentColor">
    <line x1={left} x2={left} y1={top} y2={bottom} stroke="currentColor" />
    <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="currentColor" />
    {ticks.map((tick, i) => <g key={i}>
      <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} stroke="currentColor" opacity=".15" />
      <text x={left - 6} y={y(tick) + 4} textAnchor="end">{Number(tick.toPrecision(4))}</text>
    </g>)}
    <polyline fill="none" stroke="currentColor" opacity=".65" points={ordered.map(point => x(point.x) + ',' + y(point.estimate)).join(' ')} />
    {ordered.map((point, i) => <g key={i} data-margins-point={point.x}>
      <line x1={x(point.x)} x2={x(point.x)} y1={y(point.lower)} y2={y(point.upper)} stroke="currentColor" />
      <circle cx={x(point.x)} cy={y(point.estimate)} r="3" />
      {(ordered.length <= 12 || i % Math.ceil(ordered.length / 10) === 0 || i === ordered.length - 1) &&
        <text x={x(point.x)} y={bottom + 16} textAnchor="middle">{renderNumber(point.x)}</text>}
      <title>{point.x + ' · ' + renderNumber(point.estimate) + ' [' + renderNumber(point.lower) + ', ' + renderNumber(point.upper) + ']'}</title>
    </g>)}
    <text x={(left + right) / 2} y="210" textAnchor="middle">{field}</text>
  </svg>
}

function OutputTable({ result }: { result: Result }) {
  return <div className="analysis-result">
    <header><h4>{result.title}</h4>{result.lines && <div>{result.lines.map((line, i) => <div key={i}>{line}</div>)}</div>}</header>
    {result.plot && result.title === 'Predictive margins plot' && <MarginIntervalPlot plot={result.plot} />}
    {result.headers && <div className="analysis-table-scroll"><table><thead><tr>
      {result.headers.map((title, i) => <th key={i} scope="col">{title}</th>)}
    </tr></thead><tbody>{result.rows?.map((row, i) => <tr key={i}>{row.map((value, j) =>
      <td key={j} className={typeof value === 'number' || value === null ? 'analysis-number' : undefined}>{renderNumber(value)}</td>)}</tr>)}</tbody></table></div>}
  </div>
}

function download(reply: Extract<Reply, { kind: 'export' }>) {
  const url = URL.createObjectURL(reply.blob)
  const link = document.createElement('a')
  link.href = url
  link.download = reply.name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function AnalysisSession({ file, active }: { file: LocalFile; active: boolean }) {
  const [status, setStatus] = useState<Status>('opening')
  const [error, setError] = useState('')
  const [sheets, setSheets] = useState<string[]>([])
  const [sheet, setSheet] = useState('')
  const [header, setHeader] = useState('1')
  const [range, setRange] = useState('')
  const loaded = useRef<{ sheet: string; header: string; range: string } | undefined>(undefined)
  const pendingSource = useRef<{ sheet: string; header: string; range: string } | undefined>(undefined)
  const [summary, setSummary] = useState<Summary>()
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const resultScope = useId()
  const nextResult = useRef(0)
  const [availableFiles, setAvailableFiles] = useState<string[]>([])
  const [downloadFile, setDownloadFile] = useState('')
  const [fileNotice, setFileNotice] = useState('')
  const filePicker = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [copied, setCopied] = useState(-1)
  const originalFile = useRef(file)
  const worker = useRef<Worker | null>(null)
  const waiting = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const color = useRef<HTMLPreElement>(null)
  const gutter = useRef<HTMLPreElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const path = file.path
  const busy = ['opening', 'loading', 'running', 'exporting'].includes(status)
  const canRun = summary !== undefined && !busy && Boolean(input.trim())

  function send(request: Request, phase: Status) {
    if (!worker.current || waiting.current) return
    waiting.current = true
    setError('')
    setStatus(phase)
    worker.current.postMessage(request)
  }

  useEffect(() => {
    const engine = new Worker(new URL('../../analysis/analysis.worker.ts', import.meta.url), { type: 'module' })
    worker.current = engine
    waiting.current = true
    function failed(reason: string) { waiting.current = false; setError(reason); setStatus('error') }
    engine.onerror = () => { engine.terminate(); worker.current = null; setSummary(undefined); failed('计算引擎停止运行。请重新选择数据文件。') }
    engine.onmessage = ({ data }: MessageEvent<Reply>) => {
      waiting.current = false
      if (data.kind === 'error') {
        if (pendingSource.current && loaded.current) {
          setSheet(loaded.current.sheet); setHeader(loaded.current.header); setRange(loaded.current.range)
        }
        pendingSource.current = undefined
        failed(data.reason)
        return
      }
      if (data.kind === 'open') {
        setSheets(data.sheets)
        const preferred = useArchive.getState()
        const initial = data.sheets.includes(preferred.activeSheet) ? preferred.activeSheet : data.sheets[0]
        const heading = preferred.header + 1
        setSheet(initial)
        setHeader(String(heading))
        pendingSource.current = { sheet: initial, header: String(heading), range: '' }
        send({ kind: 'load', source: { path, sheet: initial, header: heading } }, 'loading')
      } else if (data.kind === 'load') {
        loaded.current = pendingSource.current
        pendingSource.current = undefined
        setSummary(data.stats)
        setEntries([])
        setAvailableFiles([])
        setDownloadFile('')
        setFileNotice('')
        setStatus('ready')
      } else if (data.kind === 'run') {
        setSummary(data.stats)
        setAvailableFiles(data.files)
        const batch = data.entries.map(entry => ({ ...entry, resultId: resultScope + '-' + nextResult.current++ }))
        setEntries(previous => [...previous, ...batch])
        setStatus(data.entries.some(entry => entry.error) ? 'error' : 'done')
      } else if (data.kind === 'import-file') {
        setAvailableFiles(data.files)
        setFileNotice(data.name)
        if (data.name.endsWith('.do')) {
          setInput('do "' + data.name + '"')
          editor.current?.focus()
        } else setDownloadFile(data.name)
        setStatus('ready')
      } else {
        download(data)
        setStatus('done')
      }
    }
    void originalFile.current.handle.getFile().then(selected => {
      if (worker.current === engine) engine.postMessage({ kind: 'open', file: selected } satisfies Request)
    }).catch(reason => { if (worker.current === engine) failed(reason instanceof Error ? reason.message : String(reason)) })
    return () => { engine.terminate(); worker.current = null; waiting.current = false }
  }, [path, resultScope])

  useEffect(() => { if (results.current) results.current.scrollTop = results.current.scrollHeight }, [entries])
  useEffect(() => { if (active && status === 'ready') editor.current?.focus() }, [active, status])
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'F5') return
      event.preventDefault()
      if (!event.repeat) run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function locateResult(id: string) {
    const panel = results.current
    const target = document.getElementById(id)
    if (!panel || !target || !panel.contains(target)) return
    panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - panel.clientTop
  }

  function run() {
    if (!canRun || waiting.current) return
    send({ kind: 'run', input }, 'running')
    setInput('')
    editor.current?.focus()
  }

  function load(nextSheet: string, nextHeader: string, nextRange: string) {
    const row = Number(nextHeader)
    if (!nextSheet || !Number.isSafeInteger(row) || row < 1) { setError('表头行必须为正整数。'); return }
    const match = /^([1-9]\d*)\s*[:-]\s*([1-9]\d*)$/.exec(nextRange.trim())
    const bounds: [number, number] | undefined = match ? [Number(match[1]), Number(match[2])] : undefined
    if (nextRange.trim() && (!bounds || !bounds.every(Number.isSafeInteger))) { setError('数据行请使用起始行:末行，如 5:100。'); return }
    if (entries.length && !window.confirm('切换工作表或载入范围将开启新的分析会话。要继续吗？')) return
    setSheet(nextSheet)
    setHeader(nextHeader)
    setRange(nextRange)
    pendingSource.current = { sheet: nextSheet, header: nextHeader, range: nextRange }
    send({ kind: 'load', source: { path, sheet: nextSheet, header: row }, range: bounds }, 'loading')
  }

  async function clipboard(paste: boolean, index?: number) {
    try {
      if (!paste && index !== undefined) {
        await navigator.clipboard.writeText(entries[index].command)
        setCopied(index)
      } else if (editor.current) {
        const element = editor.current
        const text = await navigator.clipboard.readText()
        const { selectionStart: start, selectionEnd: end } = element
        setInput(previous => previous.slice(0, start) + text + previous.slice(end))
        element.focus()
        requestAnimationFrame(() => element.setSelectionRange(start + text.length, start + text.length))
      }
    } catch {
      setError(paste ? '浏览器未授权读取剪贴板。可在输入区使用 Ctrl+V。' : '浏览器未授权写入剪贴板。可选中该命令后手动复制。')
    }
  }

  const volume = (summary?.observations ?? 0) * (summary?.variables.length ?? 0)
  return <div className="analysis-layout">
    <main className="analysis-main panel">
      <Breadcrumb file={path} />
      <h1><span><ChartNoAxesColumnIncreasing size={25} /></span>数据分析</h1>
      <div className="analysis-dataset">
        <strong title={file.name}><FileSpreadsheet size={17} />{file.name}</strong>
        <label><Table2 size={15} />工作表<select aria-label="分析工作表" value={sheet} disabled={busy || !sheets.length}
          onChange={event => load(event.target.value, '1', '')}>{sheets.map(item => <option key={item}>{item}</option>)}</select></label>
        <form onSubmit={event => { event.preventDefault(); load(sheet, header, range) }}>
          <label>表头行<input aria-label="分析表头行" type="number" min={1} value={header} onChange={event => setHeader(event.target.value)} disabled={!sheet || busy} /></label>
          <label>数据行<input className="analysis-range" aria-label="分析数据行范围" placeholder="全部" title="工作表物理行号，例如 5:100"
            value={range} onChange={event => setRange(event.target.value)} disabled={!sheet || busy} /></label>
          <Button disabled={!sheet || busy} type="submit">应用</Button>
        </form>
        <div><Database size={15} />观测值 {summary?.observations ?? '—'}</div>
        <div><Layers size={15} />变量数 {summary?.variables.length ?? '—'}</div>
        <div><Info size={15} />缺失值 {summary ? summary.missing + ' (' + (volume ? 100 * summary.missing / volume : 0).toFixed(2) + '%)' : '—'}</div>
      </div>
      {error && <p className="analysis-error" role="alert">{error}</p>}
      <section className="panel analysis-command">
        <div className="analysis-heading"><PanelTitle icon={<Terminal size={18} />}>命令输入</PanelTitle><div className="analysis-tools">
          <Button onClick={() => { setInput(''); editor.current?.focus() }} disabled={!input}><Trash2 size={14} />清空</Button>
          <Button onClick={() => void clipboard(true)} disabled={!summary}><Clipboard size={14} />粘贴</Button>
          <Button disabled={!summary || busy} onClick={() => filePicker.current?.click()}>导入 DTA / do</Button>
          <input hidden ref={filePicker} type="file" accept=".dta,.do" aria-label="导入分析文件" onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) send({ kind: 'import-file', file }, 'loading')
          }} />
          {status === 'running' && <Button onClick={() => worker.current?.postMessage({ kind: 'cancel' } satisfies Request)}>取消运行</Button>}
          <Button variant="default" onClick={run} disabled={!canRun}><Play size={15} />运行 (F5)</Button>
        </div></div>
        {fileNotice && <p className="muted">已导入 {fileNotice}</p>}
        <div className="analysis-editor">
          <pre ref={gutter} aria-hidden="true">{Array.from({ length: Math.max(3, input.split('\n').length) }, (_, i) => i + 1).join('\n')}</pre>
          <div>
            <pre ref={color} aria-hidden="true">{highlight(input)}{'\n'}</pre>
            <textarea ref={editor} aria-label="Stata 命令" aria-keyshortcuts="F5" spellCheck={false} autoCapitalize="off" autoComplete="off" wrap="off"
              disabled={!summary} value={input} onChange={event => setInput(event.target.value)} onScroll={event => {
                if (color.current) { color.current.scrollTop = event.currentTarget.scrollTop; color.current.scrollLeft = event.currentTarget.scrollLeft }
                if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop
              }} />
          </div>
        </div>
      </section>
      <div className="analysis-lower">
        <section className="panel analysis-output">
          <PanelTitle icon={<Terminal size={16} />}>分析结果</PanelTitle>
          <div ref={results} className="analysis-scroll" role="log" aria-label="分析结果" tabIndex={0}>
            {!entries.length && <p className="muted">输入并运行命令以查看结果。</p>}
            {entries.map(entry => <article key={entry.resultId} id={entry.resultId}>
              <code className="analysis-prompt">. {entry.command}</code>
              {entry.error && <p className="analysis-error">{entry.error}</p>}
              {entry.results?.map((item, j) => <OutputTable key={j} result={item} />)}
            </article>)}
          </div>
        </section>
        <section className="panel analysis-history">
          <PanelTitle icon={<Clock3 size={17} />}>历史命令</PanelTitle>
          <div className="analysis-scroll">
            <table><thead><tr><th scope="col">序号</th><th scope="col">命令</th><th scope="col"><span className="sr-only">复制</span></th></tr></thead>
              <tbody>{entries.map((entry, i) => <tr key={entry.resultId}>
                <td><button type="button" className="analysis-history-number" aria-label={'定位第 ' + (i + 1) + ' 条命令结果'}
                  aria-controls={entry.resultId} onClick={() => locateResult(entry.resultId)}>{i + 1}</button></td><td><code>{highlight(entry.command)}</code>{entry.error && <small className="analysis-error">执行失败</small>}</td>
                <td><Button variant="ghost" aria-label={'复制第 ' + (i + 1) + ' 条命令'} onClick={() => void clipboard(false, i)}>{copied === i ? <CircleCheck size={15} /> : <Copy size={15} />}</Button></td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
    <aside className="analysis-right" aria-label="分析会话信息">
      <section className="panel analysis-variables">
        <PanelTitle icon={<Layers size={18} />}>变量列表 ({summary?.variables.length ?? 0})</PanelTitle>
        <div className="analysis-scroll">
          <table><thead><tr><th scope="col">变量名</th><th scope="col">类型</th><th scope="col">标签</th></tr></thead>
            <tbody>{summary?.variables.map(v => <tr key={v.name}><td>{v.name}</td><td>{v.type}</td><td>{v.label || '—'}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
      <section className="panel analysis-export">
        <PanelTitle icon={<Download size={18} />}>导出与复现</PanelTitle>
        <div className="analysis-export-buttons">
          <Button variant="active" disabled={!summary || busy} title="配合复现包中的分析数据使用" onClick={() => send({ kind: 'export', format: 'do' }, 'exporting')}><Code size={17} />生成 do 文件</Button>
          <DownloadButton disabled={!summary || busy} onExport={format => send({ kind: 'export', format }, 'exporting')} />
        </div>
        {availableFiles.length > 0 && <div className="analysis-export-buttons">
          <div className="analysis-dta-choice">
            <Button asChild variant="active">
              <select aria-label="会话数据文件" value={downloadFile} onChange={event => setDownloadFile(event.target.value)}>
                <option value="">选择 DTA</option>
                {availableFiles.map(name => <option key={name}>{name}</option>)}
              </select>
            </Button>
            <ChevronDown size={12} aria-hidden="true" />
          </div>
          <Button variant="active" disabled={busy || !downloadFile} onClick={() => send({ kind: 'download-data', name: downloadFile }, 'exporting')}>下载 DTA</Button>
        </div>}
      </section>
      <section className="panel analysis-status">
        <PanelTitle icon={<Info size={18} />}>运行状态</PanelTitle>
        <dl>
          <div><dt><Laptop size={16} />计算引擎</dt><dd>JavaScript · ml-matrix / stdlib</dd></div>
          <div><dt><Code size={16} />命令语法</dt><dd>Stata 兼容子集</dd></div>
          <div><dt><CircleCheck size={16} />结果状态</dt><dd role="status" data-status={status}>{statusText[status]}</dd></div>
        </dl>
      </section>
    </aside>
  </div>
}

export default function Analysis({ file, active }: { file?: LocalFile; active: boolean }) {
  const { permission, activeRootId } = useArchive()
  if (!permission) return <section className="panel analysis-empty"><ConnectPanel /></section>
  if (!file || !supported(file.name)) return <section className="panel analysis-empty">
    <div className="empty-state"><div className="empty-icon"><ChartNoAxesColumnIncreasing size={29} /></div>
      <h2>选择分析数据</h2><p>从左侧选择 XLSX、XLS 或 CSV 文件。</p>
    </div>
  </section>
  return <AnalysisSession file={file} key={activeRootId + ':' + file.path} active={active} />
}
