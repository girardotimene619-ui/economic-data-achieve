import { jStat } from 'jstat'
import betainc from '@stdlib/math-base-special-betainc'
import gammainc from '@stdlib/math-base-special-gammainc'

export { renderNumber, textResult, type Result } from './resultFormat'
export const normalCdf = (x: number) => {
  if (!Number.isFinite(x)) return x === Infinity ? 1 : x === -Infinity ? 0 : NaN
  const tail = x === 0 ? .5 : .5 * gammainc(x * x / 2, .5, true, true)
  return x <= 0 ? tail : 1 - tail
}
export const normalDensity = (x: number) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI)
export const chisqTail = (x: number, df: number) => gammainc(x / 2, df / 2, true, true)
export const tTail = (t: number, df: number) => betainc(df / (df + t * t), df / 2, .5)
export const fTail = (f: number, a: number, b: number) => betainc(b / (b + a * f), b / 2, a / 2)
export function critical(level: number, df?: number) {
  if (df === undefined) return jStat.normal.inv(.5 + level / 200, 0, 1)
  const tail = 1 - level / 100
  let low = 0, high = 2
  while (tTail(high, df) > tail) high *= 2
  for (let step = 0; step < 60; step++) {
    const mid = (low + high) / 2
    if (tTail(mid, df) > tail) low = mid
    else high = mid
  }
  return (low + high) / 2
}
export const pValue = (stat: number, df?: number) => df === undefined ? chisqTail(stat * stat, 1) : tTail(stat, df)
export const displayP = (p: number | null, statistic: number) => p === 0 && Number.isFinite(statistic) ? '< 5e-324' : p

export function moments(values: number[]) {
  let n = 0, mean = 0, sum = 0, m2 = 0, min = Infinity, max = -Infinity
  for (const value of values) {
    n++
    sum += value
    const delta = value - mean
    mean += delta / n
    m2 += delta * (value - mean)
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  if (n && ![mean, sum, m2].every(Number.isFinite)) throw new Error('统计量超出支持的数值范围。')
  return { n, mean: n ? mean : null, sum, variance: n > 1 ? m2 / (n - 1) : null, min: n ? min : null, max: n ? max : null }
}

export function quantile(ordered: number[], percentile: number) {
  if (!ordered.length) return null
  const point = ordered.length * percentile / 100
  return Number.isInteger(point) && point > 0 && point < ordered.length
    ? (ordered[point - 1] + ordered[point]) / 2 : ordered[Math.max(0, Math.ceil(point) - 1)]
}
