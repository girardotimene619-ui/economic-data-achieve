import { useEffect, useRef, useState } from 'react'
import { ChartLine, Download, Play } from 'lucide-react'
import { init, use } from 'echarts/core'
import { BarChart, LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { Button } from '../../components/ui'
import { DataGrid, TableControls } from '../../components/TableControls'
import { basename, message } from '../../services/filesystem/local'
import type { ChartConfig, ChartLayout, Dataset } from '../../services/metadata'
import { periodColumns, type ChartData } from '../../services/tabular/chart'
import type { PaperTable, PaperTableSelection } from '../../services/tabular/paperTable'
import { supported } from '../../services/tabular/table'
import type { TableSession } from '../../services/tabular/useTable'
import { selectFile, useArchive } from '../../stores/archive'
import { edit } from './Library'
import { paperChartOptions } from './paperChart'
import { PaperTableView } from './PaperTableView'

use([LineChart, BarChart, ScatterChart, GridComponent, TitleComponent, TooltipComponent, CanvasRenderer])
const types = { line: '折线图', bar: '柱状图', scatter: '散点图', table: '三线表' } as const
type OutputType = keyof typeof types
type Indicator = { index: number; label: string }
type ChartForm = {
  token: string; layout: ChartLayout; type: OutputType; x: string; y: string; labelColumn: string; row: string
  tableColumns?: number[]
  tableRows?: number[]
}
type GeneratedOutput =
  | { key: string; kind: 'chart'; config: ChartConfig; data: ChartData }
  | { key: string; kind: 'table'; data: PaperTable }

export function Preview({ item, session }: { item: Dataset; session: TableSession }) {
  const { files, selectedFileId } = useArchive()
  const file = item.missing?.includes(selectedFileId) ? undefined : files[selectedFileId]
  const [draft, setDraft] = useState<ChartForm>()
  const [indicators, setIndicators] = useState<{ key: string; rows?: Indicator[]; error?: string }>()
  const [generated, setGenerated] = useState<GeneratedOutput>()
  const [error, setError] = useState<{ key: string; message: string }>()
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const node = useRef<HTMLDivElement>(null)
  const rowPicker = useRef<HTMLDetailsElement>(null)
  const chart = useRef<ReturnType<typeof init> | null>(null)
  const config = item.chart?.path === selectedFileId && item.chart.sheet === session.sheet && item.chart.header === session.header ? item.chart : undefined
  const columns = session.data?.columns ?? []
  const periods = periodColumns(columns)
  const periodIds = new Set(periods.map(period => period.id))
  const labels = columns.filter(column => !periodIds.has(column.id))
  const defaultLabel = labels.find(column => /^(项目|指标|科目|名称|item|indicator)$/i.test(column.label)) ?? labels[0]
  const savedSeries = config?.layout === 'period-columns' ? config : undefined
  const xy = config?.layout !== 'period-columns' ? config : undefined
  const form: ChartForm = draft?.token === session.token ? draft : {
    token: session.token,
    layout: config ? config.layout ?? 'columns' : periods.length >= 2 && labels.length ? 'period-columns' : 'columns',
    type: config?.type ?? 'line', x: xy ? String(xy.x) : '', y: xy ? String(xy.y) : '',
    labelColumn: savedSeries ? String(savedSeries.labelColumn) : String(defaultLabel?.id ?? ''),
    row: savedSeries ? String(savedSeries.row) : '',
  }
  const labelColumn = form.layout === 'period-columns' && periods.length
    ? labels.find(column => String(column.id) === form.labelColumn)?.id ?? defaultLabel?.id : undefined
  const indicatorKey = JSON.stringify([session.token, labelColumn])
  const availableIndicators = indicators?.key === indicatorKey ? indicators : undefined
  const selectedIndicator = availableIndicators?.rows?.find(row => String(row.index) === form.row &&
    (draft?.token === session.token || !savedSeries || (savedSeries.labelColumn === labelColumn && savedSeries.rowLabel === row.label)))

  const tableMode = form.type === 'table'
  const tableColumns = form.tableColumns ?? columns.map(column => column.id)
  const checkedRows = new Set(form.tableRows ?? (selectedIndicator ? [selectedIndicator.index] : []))
  const tableIndicators = availableIndicators?.rows?.filter(row => checkedRows.has(row.index)) ?? []
  const periodSelection = labelColumn !== undefined && selectedIndicator
    ? { layout: 'period-columns' as const, labelColumn, row: selectedIndicator.index, rowLabel: selectedIndicator.label } : undefined
  let chartRequest: ChartConfig | undefined
  let tableRequest: PaperTableSelection | undefined
  if (form.type === 'table') {
    if (form.layout === 'period-columns') {
      if (labelColumn !== undefined && tableIndicators.length) {
        tableRequest = { layout: 'period-columns', labelColumn, indicators: tableIndicators.map(({ index, label }) =>
          ({ row: index, rowLabel: label })) }
      }
    } else if (tableColumns.length && session.data?.rowCount) {
      tableRequest = { layout: 'columns', columns: tableColumns }
    }
  } else {
    const base = { path: selectedFileId, sheet: session.sheet, header: session.header, type: form.type }
    if (form.layout === 'period-columns') {
      if (periodSelection) chartRequest = { ...base, ...periodSelection }
    } else if (form.x !== '' && form.y !== '' && columns[Number(form.x)] && columns[Number(form.y)] && session.data?.rowCount) {
      chartRequest = { ...base, x: Number(form.x), y: Number(form.y) }
    }
  }
  const outputKey = JSON.stringify([session.token, form.type, chartRequest ?? tableRequest])
  const result = generated?.key === outputKey ? generated : undefined
  const chartResult = result?.kind === 'chart' ? result : undefined

  useEffect(() => {
    if (labelColumn === undefined) return
    let active = true
    void session.call('chartIndicators', labelColumn).then(rows => {
      if (active) setIndicators({ key: indicatorKey, rows })
    }).catch(error => {
      if (active) setIndicators({ key: indicatorKey, error: message(error) })
    })
    return () => { active = false }
  }, [indicatorKey, labelColumn])

  useEffect(() => {
    if (!chartResult || !node.current) return
    const instance = init(node.current)
    chart.current = instance
    instance.setOption(paperChartOptions(chartResult.config.type, chartResult.data))
    const resize = new ResizeObserver(() => instance.resize())
    resize.observe(node.current)
    return () => { resize.disconnect(); instance.dispose(); chart.current = null }
  }, [chartResult])

  async function generate() {
    if (!tableRequest && !chartRequest) return
    setBusy(true)
    setError(undefined)
    setGenerated(undefined)
    try {
      if (tableRequest) {
        if (rowPicker.current) rowPicker.current.open = false
        const data = await session.call('paperTable', tableRequest)
        setGenerated({ key: outputKey, kind: 'table', data })
      } else if (chartRequest) {
        const data = await session.call('chart', chartRequest)
        setGenerated({ key: outputKey, kind: 'chart', config: chartRequest, data })
        await edit(item.id, previous => previous.paths.includes(chartRequest.path) ? { ...previous, chart: chartRequest } : previous)
      }
    } catch (error) { setError({ key: outputKey, message: message(error) }) }
    finally { setBusy(false) }
  }

  function download(href: string, extension: 'png' | 'docx') {
    const link = document.createElement('a')
    link.href = href
    link.download = item.title.replace(/[<>:"/\\|?*]/g, '_') + '.' + extension
    link.click()
  }

  async function exportOutput() {
    if (chartResult && chart.current) {
      download(chart.current.getDataURL({ type: 'png', pixelRatio: 3, backgroundColor: '#ffffff' }), 'png')
    } else if (result?.kind === 'table' && tableRequest) {
      setExporting(true)
      setError(undefined)
      try {
        const document = await session.call('paperDocument', { selection: tableRequest, title: item.title })
        const url = URL.createObjectURL(document)
        download(url, 'docx')
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      } catch (error) { setError({ key: outputKey, message: message(error) }) }
      finally { setExporting(false) }
    }
  }

  const available = file && supported(file.name)
  const indicatorLabel = (row: Indicator) => `${row.label}（第 ${session.header + 2 + row.index} 行）`
  let seriesHint = tableMode ? '勾选要纳入三线表的指标。' : '选择指标后生成图表。'
  if (!periods.length) seriesHint = '请将表头行设为包含年份、季度、月份或日期的行。'
  else if (!labels.length) seriesHint = '表头中需要一列用于标记指标名称。'
  else if (!availableIndicators) seriesHint = '正在读取指标…'
  else if (!availableIndicators.rows?.length) seriesHint = '所选名称列没有对应有效数值的指标。'
  return <section className="chart-preview">
    <div className="preview-inputs">
      <label className="stack">预览文件<select value={selectedFileId} onChange={event => selectFile(event.target.value)}>
        {item.paths.map(path => <option key={path} value={path} disabled={!!item.missing?.includes(path)}>{basename(path)}</option>)}
      </select></label>
      {available && <div className="table-controls"><TableControls session={session} guard /></div>}
    </div>
    {!available ? <p className="muted">请选择可用的 XLSX、XLS 或 CSV 文件。</p> : <>
      {session.loading && <p className="muted" role="status">正在读取工作表…</p>}
      {session.error && <p className="form-error" role="alert">{session.error}</p>}
      {session.data && <>
        <div className="chart-controls">
          <label className="inline-field">数据布局<select value={form.layout} onChange={event =>
            setDraft({ ...form, layout: event.target.value as ChartLayout })}>
            <option value="columns">{tableMode ? '按列选择字段' : '按列选择 X / Y'}</option>
            <option value="period-columns">表头期间（指标按行）</option>
          </select></label>
          <label className="inline-field">图表类型<select value={form.type} onChange={event => setDraft({ ...form, type: event.target.value as OutputType })}>
            {Object.entries(types).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <Button disabled={!result || exporting} onClick={() => void exportOutput()}><Download size={15} />{tableMode ? '导出 Word' : '导出图片'}</Button>
        </div>
        <div className="chart-controls">
          {form.layout === 'period-columns' ? <>
            <label className="inline-field">名称列<select disabled={labelColumn === undefined} value={labelColumn ?? ''} onChange={event =>
              setDraft({ ...form, labelColumn: event.target.value, row: '', tableRows: undefined })}>
              {labelColumn === undefined && <option value="">选择列</option>}
              {labels.map(column => <option key={column.id} value={column.id}>{column.label}</option>)}
            </select></label>
            {tableMode ? <details className="paper-columns paper-indicators" ref={rowPicker}>
              <summary>指标（已选 {tableIndicators.length} 项）</summary>
              <div className="paper-column-list" role="group" aria-label="选择要导出的指标">
                {availableIndicators?.rows?.map(row => <label key={row.index}>
                  <input type="checkbox" checked={checkedRows.has(row.index)} onChange={event => {
                    const next = new Set(checkedRows)
                    if (event.target.checked) next.add(row.index)
                    else next.delete(row.index)
                    setDraft({ ...form, tableRows: [...next] })
                  }} />{indicatorLabel(row)}
                </label>)}
              </div>
            </details> : <label className="inline-field">指标<select disabled={!availableIndicators?.rows?.length} value={selectedIndicator?.index ?? ''} onChange={event =>
              setDraft({ ...form, row: event.target.value })}>
              <option value="">选择指标</option>
              {availableIndicators?.rows?.map(row => <option key={row.index} value={row.index}>{indicatorLabel(row)}</option>)}
            </select></label>}
          </> : tableMode ? <details className="paper-columns">
            <summary>导出字段（{tableColumns.length} / {columns.length}）</summary>
            <div className="paper-column-list">{columns.map(column => <label key={column.id}>
              <input type="checkbox" checked={tableColumns.includes(column.id)} onChange={event => {
                const selectedColumns = new Set(tableColumns)
                if (event.target.checked) selectedColumns.add(column.id)
                else selectedColumns.delete(column.id)
                setDraft({ ...form, tableColumns: columns.filter(field => selectedColumns.has(field.id)).map(field => field.id) })
              }} />{column.label}
            </label>)}</div>
          </details> : (['x', 'y'] as const).map(axis => <label key={axis} className="inline-field">{axis.toUpperCase()} 轴<select value={form[axis]}
            onChange={event => setDraft({ ...form, [axis]: event.target.value })}><option value="">选择字段</option>{columns.map(column => <option key={column.id} value={column.id}>{column.label}</option>)}</select></label>)}
          <Button variant="default" disabled={busy || exporting || (!chartRequest && !tableRequest)}
            onClick={() => void generate()}><Play size={14} />{tableMode ? '生成三线表' : '生成图表'}</Button>
        </div>
        {form.layout === 'period-columns' && periods.length > 0 &&
          <small className="muted">{tableMode ? '表格按时间顺序列出' : 'X 轴取表头中的'} {periods.length} 个期间。</small>}
        {form.layout === 'columns' && periods.length >= 2 && labels.length > 0 &&
          <small className="muted">已识别到横排期间。{tableMode ? '按时间整理指标' : '绘制指标的时间走势'}时，可切换到「表头期间（指标按行）」。</small>}
        {availableIndicators?.error && <p className="form-error" role="alert">{availableIndicators.error}</p>}
        {error?.key === outputKey && <p className="form-error" role="alert">{error.message}</p>}
        {chartResult && <div className="chart-result">
          <div className="chart-surface" ref={node} role="img" aria-label={`${chartResult.data.xLabel}与${chartResult.data.yLabel}的${types[chartResult.config.type]}`} />
          {chartResult.data.skipped > 0 && <small className="muted">{chartResult.config.layout === 'period-columns'
            ? `${chartResult.data.skipped} 个期间没有有效数值，已留空。`
            : `已跳过 ${chartResult.data.skipped} 行缺少有效坐标的数据。`}</small>}
        </div>}
        {result?.kind === 'table' && <PaperTableView paper={result.data} title={item.title} />}
        {!result && <p className="muted chart-empty"><ChartLine size={17} />{form.layout === 'period-columns' ? seriesHint :
          !session.data.rowCount ? '当前工作表没有数据行。' : tableMode ? '选择字段后生成三线表。' : '选择列后生成图表。'}</p>}
        <details className="raw-details"><summary>表格数据（前 10 行） · {session.data.rowCount} 行 × {columns.length} 列</summary><DataGrid table={session.data} label="原始表格预览" /></details>
      </>}
    </>}
  </section>
}
