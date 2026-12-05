export type Result = { title: string; lines?: string[]; headers?: string[]; rows?: (string | number | null)[][]; numeric?: unknown; matrices?: Record<string, (number | null)[][]>; returned?: Record<string, string | number | null> }
export function renderNumber(value: string | number | null): string {
  if (typeof value === 'string') return value
  if (value === null || !Number.isFinite(value)) return '.'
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
