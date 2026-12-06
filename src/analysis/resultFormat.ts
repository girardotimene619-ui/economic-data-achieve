import { missingLabel, type Value } from './dataset'

export type MarginsPlot = { field: string; level: number; points: { x: number; estimate: number; lower: number; upper: number }[] }
export type Result = { title: string; lines?: string[]; headers?: string[]; rows?: Value[][]; numeric?: unknown; plot?: MarginsPlot; matrices?: Record<string, (number | null)[][]>; returned?: Record<string, Value> }
export function renderNumber(value: Value): string {
  if (typeof value === 'string') return value
  if (value === null) return '.'
  if (typeof value === 'object') return missingLabel(value)
  if (!Number.isFinite(value)) return '.'
  if (!value) return '0'
  const abs = Math.abs(value)
  return abs < .0001 || abs >= 1e8 ? value.toExponential(6) : Number(value.toPrecision(8)).toString()
}

export function textResult(result: Result) {
  const rows = result.rows && result.headers
    ? [result.headers.join('\t'), ...result.rows.map(row => row.map(renderNumber).join('\t'))]
    : []
  return [result.title, ...(result.lines ?? []), ...rows].join('\n')
}
