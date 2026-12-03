import { useEffect, useRef, useState } from 'react'
import { ChartLine, Download, Play } from 'lucide-react'
import { init, use } from 'echarts/core'
import { BarChart, LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { Button } from '../../components/ui'
import { DataGrid, TableControls } from '../../components/TableControls'
import { basename, message } from '../../services/filesystem/local'
import type { ChartConfig, ChartLayout, Dataset } from '../../services/metadata'
import { periodColumns, type ChartData } from '../../services/tabular/chart'
import { supported } from '../../services/tabular/table'
import type { TableSession } from '../../services/tabular/useTable'
import { selectFile, useArchive } from '../../stores/archive'
import { edit } from './Library'

use([LineChart, BarChart, ScatterChart, GridComponent, TooltipComponent, CanvasRenderer])
const types = { line: '折线图', bar: '柱状图', scatter: '散点图' } as const
type Indicator = { index: number; label: string }
type ChartForm = { token: string; layout: ChartLayout; type: ChartConfig['type']; x: string; y: string; labelColumn: string; row: string }

export function Preview({ item, session }: { item: Dataset; session: TableSession }) {
  const { files, selectedFileId, theme } = useArchive()
  const file = item.missing?.includes(selectedFileId) ? undefined : files[selectedFileId]
  const [draft, setDraft] = useState<ChartForm>()
  const [indicators, setIndicators] = useState<{ key: string; rows?: Indicator[]; error?: string }>()
  const [generated, setGenerated] = useState<{ key: string; config: ChartConfig; data: ChartData }>()
  const [error, setError] = useState<{ key: string; message: string }>()
  const [busy, setBusy] = useState(false)
  const node = useRef<HTMLDivElement>(null)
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

  const base = { path: selectedFileId, sheet: session.sheet, header: session.header, type: form.type }
  let request: ChartConfig | undefined
  if (form.layout === 'period-columns') {
    if (labelColumn !== undefined && selectedIndicator) {
      request = { ...base, layout: form.layout, labelColumn, row: selectedIndicator.index, rowLabel: selectedIndicator.label }
    }
  } else if (form.x !== '' && form.y !== '' && columns[Number(form.x)] && columns[Number(form.y)] && session.data?.rowCount) {
    request = { ...base, x: Number(form.x), y: Number(form.y) }
  }
  const chartKey = JSON.stringify([session.token, request])
  const result = generated?.key === chartKey ? generated : undefined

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
    if (!result || !node.current) return
    const instance = init(node.current)
    chart.current = instance
    const { config, data } = result
    const { categories, values, points, numericX } = data
    const scatter = config.type === 'scatter'
    const continuous = scatter && numericX
    const axisColor = theme === 'dark' ? '#c7bfe7' : '#494778'
    instance.setOption({
      animation: false,
      textStyle: { color: axisColor },
      grid: { top: 18, bottom: 28, left: 16, right: 18, containLabel: true },
      tooltip: { trigger: scatter ? 'item' : 'axis', confine: true, renderMode: 'richText' },
      xAxis: { type: continuous ? 'value' : 'category', data: continuous ? undefined : categories,
        axisLabel: { color: axisColor, hideOverlap: true } },
      yAxis: { type: 'value', axisLabel: { color: axisColor }, splitLine: { lineStyle: { color: theme === 'dark' ? '#3a3354' : '#e6e2f7' } } },
      series: [{ name: data.yLabel, type: config.type, data: scatter ? points : values,
        itemStyle: { color: '#603cff' }, ...(config.type === 'line' ? { areaStyle: { opacity: 0.13 }, symbolSize: 5, connectNulls: false } : {}) }],
    })
    const resize = new ResizeObserver(() => instance.resize())
    resize.observe(node.current)
    return () => { resize.disconnect(); instance.dispose(); chart.current = null }
  }, [result, theme])

  async function generate() {
    if (!request) return
    setBusy(true)
    setError(undefined)
    setGenerated(undefined)
    try {
      const data = await session.call('chart', request)
      setGenerated({ key: chartKey, config: request, data })
      await edit(item.id, previous => previous.paths.includes(request.path) ? { ...previous, chart: request } : previous)
    } catch (error) { setError({ key: chartKey, message: message(error) }) }
    finally { setBusy(false) }
  }

  function exportChart() {
    if (!chart.current || !result) return
    const link = document.createElement('a')
    link.href = chart.current.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: theme === 'dark' ? '#211e34' : '#f8f7fd' })
    link.download = item.title.replace(/[<>:"/\\|?*]/g, '_') + '.png'
    link.click()
  }

  const available = file && supported(file.name)
  let seriesHint = '选择指标后生成图表。'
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
            <option value="columns">按列选择 X / Y</option>
            <option value="period-columns">表头期间（指标按行）</option>
          </select></label>
          <label className="inline-field">图表类型<select value={form.type} onChange={event => setDraft({ ...form, type: event.target.value as ChartConfig['type'] })}>
            {Object.entries(types).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <Button disabled={!result} onClick={exportChart}><Download size={15} />导出图片</Button>
        </div>
        <div className="chart-controls">
          {form.layout === 'period-columns' ? <>
            <label className="inline-field">名称列<select disabled={labelColumn === undefined} value={labelColumn ?? ''} onChange={event =>
              setDraft({ ...form, labelColumn: event.target.value, row: '' })}>
              {labelColumn === undefined && <option value="">选择列</option>}
              {labels.map(column => <option key={column.id} value={column.id}>{column.label}</option>)}
            </select></label>
            <label className="inline-field">指标<select disabled={!availableIndicators?.rows?.length} value={selectedIndicator?.index ?? ''} onChange={event =>
              setDraft({ ...form, row: event.target.value })}>
              <option value="">选择指标</option>
              {availableIndicators?.rows?.map(row => <option key={row.index} value={row.index}>
                {row.label}（第 {session.header + 2 + row.index} 行）
              </option>)}
            </select></label>
          </> : (['x', 'y'] as const).map(axis => <label key={axis} className="inline-field">{axis.toUpperCase()} 轴<select value={form[axis]}
            onChange={event => setDraft({ ...form, [axis]: event.target.value })}><option value="">选择字段</option>{columns.map(column => <option key={column.id} value={column.id}>{column.label}</option>)}</select></label>)}
          <Button variant="default" disabled={busy || !request}
            onClick={() => void generate()}><Play size={14} />生成图表</Button>
        </div>
        {form.layout === 'period-columns' && periods.length > 0 && <small className="muted">X 轴取表头中的 {periods.length} 个期间。</small>}
        {availableIndicators?.error && <p className="form-error" role="alert">{availableIndicators.error}</p>}
        {error?.key === chartKey && <p className="form-error" role="alert">{error.message}</p>}
        {result ? <div className="chart-result">
          <strong>{result.data.yLabel}</strong>
          <div className="chart-surface" ref={node} role="img" aria-label={`${result.data.xLabel}与${result.data.yLabel}的${types[result.config.type]}`} />
          {result.data.skipped > 0 && <small className="muted">{result.config.layout === 'period-columns'
            ? `${result.data.skipped} 个期间没有有效数值，已留空。`
            : `已跳过 ${result.data.skipped} 行缺少有效坐标的数据。`}</small>}
        </div> : <p className="muted chart-empty"><ChartLine size={17} />{form.layout === 'period-columns'
          ? seriesHint : session.data.rowCount ? '选择列后生成图表。' : '当前工作表没有数据行。'}</p>}
        <details className="raw-details"><summary>表格数据（前 10 行） · {session.data.rowCount} 行 × {columns.length} 列</summary><DataGrid table={session.data} label="原始表格预览" /></details>
      </>}
    </>}
  </section>
}
