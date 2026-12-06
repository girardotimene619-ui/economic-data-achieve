const dayMs = 86400000
const epoch = Date.UTC(1960, 0, 1)
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const yearValid = (year: number) => Number.isInteger(year) && year >= 100 && year <= 9999

export function mdy(month: number, day: number, year: number) {
  if (!yearValid(year) || !Number.isInteger(month) || month < 1 || month > 12 ||
      !Number.isInteger(day) || day < 1 || day > 31) return null
  const instant = Date.UTC(year, month - 1, day)
  return new Date(instant).getUTCDate() === day ? (instant - epoch) / dayMs : null
}

export function parseYmd(text: string) {
  const match = /^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})$/.exec(text.trim())
  return match ? mdy(Number(match[2]), Number(match[3]), Number(match[1])) : null
}

export function periodFromDate(value: number, monthsPerPeriod: number) {
  const date = new Date(epoch + value * dayMs)
  const year = date.getUTCFullYear()
  return Number.isInteger(value) && yearValid(year)
    ? (year - 1960) * (12 / monthsPerPeriod) + Math.floor(date.getUTCMonth() / monthsPerPeriod) : null
}

export function dateFromMonth(monthsSince1960: number) {
  const year = Math.floor(monthsSince1960 / 12)
  return mdy(monthsSince1960 - 12 * year + 1, 1, 1960 + year)
}

export function dateDisplay(value: number, format: string) {
  const date = new Date(epoch + value * dayMs)
  if (format === '%td' && Number.isInteger(value) && yearValid(date.getUTCFullYear())) {
    return String(date.getUTCDate()).padStart(2, '0') + months[date.getUTCMonth()] + date.getUTCFullYear()
  }
  if (format === '%tm' || format === '%tq') {
    const periods = format === '%tm' ? 12 : 4
    const year = Math.floor(value / periods)
    if (Number.isInteger(value) && yearValid(1960 + year)) {
      return (1960 + year) + format.at(-1)! + (value - periods * year + 1)
    }
  }
  return '.'
}
