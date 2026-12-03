import { asNumber, isMissing, type Table } from './table'
import type { ChartConfig } from '../metadata'

export interface ChartData {
  xLabel: string
  yLabel: string
  categories: string[]
  values: number[]
  points: [number, number][]
  numericX: boolean
  skipped: number
}

export function chartData(table: Table, config: ChartConfig): ChartData {
  const x = table.columns[config.x]
  const y = table.columns[config.y]
  if (!x || !y) throw new Error('请选择有效的 X 轴和 Y 轴字段。')
  const categories: string[] = []
  const values: number[] = []
  const points: [number, number][] = []
  const numericX = ['integer', 'number'].includes(x.type)
  let skipped = 0
  for (const row of table.rows) {
    const yValue = asNumber(row[y.id])
    const xValue = numericX ? asNumber(row[x.id]) : categories.length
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
