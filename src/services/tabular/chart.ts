import { asDate, asNumber, isMissing, type Cell, type Column, type Table } from './table'
import type { ChartConfig } from '../metadata'

export interface ChartData {
  xLabel: string
  yLabel: string
  categories: string[]
  values: (number | null)[]
  points: [number, number][]
  numericX: boolean
  skipped: number
}

function periodOrder(label: string) {
  const year = /^(\d{4})年?$/.exec(label)
  if (year) return Date.parse(year[1] + '-01-01')
  const quarter = /^(\d{4})(?:年\s*第?|[\s-]*)\s*(?:Q([1-4])|([1-4])季(?:度)?)$/i.exec(label)
  if (quarter) {
    const month = (Number(quarter[2] ?? quarter[3]) - 1) * 3 + 1
    return Date.parse(quarter[1] + '-' + String(month).padStart(2, '0') + '-01')
  }
  const month = /^(\d{4})(?:年|[-/])(\d{1,2})月?$/.exec(label)
  const date = month ? asDate(month[1] + '-' + month[2] + '-01') :
    asDate(label.replace(/[年月]/g, '-').replace(/日$/, ''))
  return date ? Date.parse(date) : undefined
}

export function periodColumns(columns: Column[]) {
  return columns.flatMap(column => {
    const order = periodOrder(column.heading ?? column.label)
    return order === undefined ? [] : [{ id: column.id, label: column.label, order }]
  }).sort((a, b) => a.order - b.order || a.id - b.id)
}

function chartNumber(value: Cell | undefined) {
  if (typeof value !== 'string') return asNumber(value)
  const text = value.trim().replace(/^−/, '-')
  const grouped = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)
  return asNumber(grouped ? text.replaceAll(',', '') : text)
}

function indicatorName(row: Cell[], labelColumn: number) {
  const value = row[labelColumn]
  return isMissing(value) ? '' : String(value).trim()
}

export function chartIndicators(table: Table, labelColumn: number) {
  const periods = periodColumns(table.columns)
  if (!table.columns[labelColumn] || periods.some(period => period.id === labelColumn)) return []
  return table.rows.flatMap((row, index) => {
    const label = indicatorName(row, labelColumn)
    return label && periods.some(period => chartNumber(row[period.id]) !== undefined) ? [{ index, label }] : []
  })
}

export type IndicatorSelection = Pick<Extract<ChartConfig, { layout: 'period-columns' }>, 'labelColumn' | 'row' | 'rowLabel'>

export function periodIndicatorValues(table: Table, periods: ReturnType<typeof periodColumns>, config: IndicatorSelection) {
  if (!periods.length) throw new Error('表头中没有可识别的年份、季度、月份或日期。')
  const row = table.rows[config.row]
  if (!row || !table.columns[config.labelColumn] || periods.some(period => period.id === config.labelColumn) ||
    indicatorName(row, config.labelColumn) !== config.rowLabel) throw new Error('请选择当前工作表中的指标。')
  const values = periods.map(period => chartNumber(row[period.id]) ?? null)
  if (values.every(value => value === null)) throw new Error('此指标在时间列中没有有效数值。')
  return values
}

export function periodChart(table: Table, config: IndicatorSelection): ChartData {
  const periods = periodColumns(table.columns)
  const values = periodIndicatorValues(table, periods, config)
  const points = values.flatMap((value, index): [number, number][] => value === null ? [] : [[index, value]])
  return {
    xLabel: '期间', yLabel: config.rowLabel, categories: periods.map(period => period.label),
    values, points, numericX: false, skipped: periods.length - points.length,
  }
}

export function chartData(table: Table, config: ChartConfig): ChartData {
  if (config.layout === 'period-columns') return periodChart(table, config)
  const x = table.columns[config.x]
  const y = table.columns[config.y]
  if (!x || !y) throw new Error('请选择有效的 X 轴和 Y 轴字段。')
  const categories: string[] = []
  const values: number[] = []
  const points: [number, number][] = []
  const numericX = ['integer', 'number'].includes(x.type)
  let skipped = 0
  for (const row of table.rows) {
    const yValue = chartNumber(row[y.id])
    const xValue = numericX ? chartNumber(row[x.id]) : categories.length
    if (isMissing(row[x.id]) || yValue === undefined || xValue === undefined) {
      skipped++
      continue
    }
    categories.push(String(row[x.id]))
    values.push(yValue)
    points.push([xValue, yValue])
  }
  if (!values.length) throw new Error('没有可绘制的数据。Y 轴需要至少一个有效数值。')
  return { xLabel: x.label, yLabel: y.label, categories, values, points, numericX, skipped }
}
