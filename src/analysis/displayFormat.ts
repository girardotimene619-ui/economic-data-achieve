import { dateDisplay } from './calendar'
import { type Token } from './syntax'
import type { Value } from './dataset'

export function readFormat(tokens: Token[]) {
  if (tokens.length !== 1 || tokens[0].kind !== 'format') throw new Error('需要原生 Stata 数值格式，如 %12.2f。')
  const format = tokens[0].text
  if (/^%t[dqm]$/.test(format)) return format
  const match = /^%(-?)(\d{1,3})\.(\d{1,2})([fe])$/.exec(format)
  if (!match || +match[2] < 1 || +match[2] > 244 || +match[3] > 20 ||
    +match[2] < +match[3] + (match[4] === 'e' ? 6 : 2)) {
    throw new Error('当前支持有效的 %w.df 或 %w.de 数值显示格式。')
  }
  return format
}

export function formatValue(value: Value, format?: string): Value {
  if (!format || typeof value !== 'number' || !Number.isFinite(value)) return value
  if (/^%t[dqm]$/.test(format)) return dateDisplay(value, format)
  const match = /^%(-?)(\d+)\.(\d+)([fe])$/.exec(format)
  if (!match || +match[3] > 20) return value
  const [, , width, decimals, kind] = match
  if (kind === 'f') {
    const fixed = value.toFixed(+decimals)
    if (fixed.length <= +width && !fixed.includes('e')) return fixed
  }
  return value.toExponential(+decimals).replace(/e([+-])(\d)$/, 'e$10$2')
}
