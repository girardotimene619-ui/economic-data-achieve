import { CFB } from 'xlsx'
import { isString, missingLabel, type Data } from './dataset'

export interface Source {
  path: string
  sheet: string
  header: number
  first: number
  last: number
}

const safeComment = (value: string) => value.replace(/[\u0000-\u001f\u007f$`]/g, '_').replaceAll('///', '/ / /')
const encodeString = (value: string) => 'v' + Array.from(value, char => {
  const point = char.codePointAt(0)!
  return point > 0xffff ? '\\U' + point.toString(16).padStart(8, '0') : '\\u' + point.toString(16).padStart(4, '0')
}).join('')

export function sourceCsv(data: Data) {
  return [data.variables.map(item => item.name).join(','), ...data.rows.map(row => row.map(value =>
    typeof value === 'string' ? encodeString(value) : value === null ? '.' : typeof value === 'object' ? missingLabel(value) : String(value)).join(','))].join('\r\n') + '\r\n'
}

export function doFile(source: Source, data: Data, replay: string[]) {
  if (!data.rows.length) throw new Error('空工作表的 Stata 导入暂未验证。可导出文本结果。')
  if (data.variables.some(v => /["$`\u0000-\u001f\u007f]/.test(v.label))) {
    throw new Error('原始列标题含 Stata 引号、宏字符或控制符。请先清理表头，或导出文本结果。')
  }
  const tempName = data.variables.reduce((name, item) => item.name === name ? name + '_' : name, 'eda_numeric')
  const names = data.variables.map(({ name }) => name)
  const lines = [
    'version 19.0',
    'clear all',
    'set more off',
    'set type float',
    'set level 95',
    'set varabbrev on',
    '',
    '* Source file: ' + safeComment(source.path),
    '* Worksheet: ' + safeComment(source.sheet),
    '* Header row: ' + source.header,
    '* Data rows: ' + source.first + '/' + source.last,
    '* Unpack the reproducibility ZIP and set data_root to that directory.',
    'local data_root "."',
    'import delimited using "`data_root\'/analysis-input.csv", clear varnames(1) stringcols(_all) encoding(utf8) case(preserve)',
    'tempvar ' + tempName,
  ]
  const temporary = '`' + tempName + "'"
  const quote = (label: string) => '"' + label + '"'
  for (const item of data.variables) {
    const { name, type, label } = item
    if (isString(item)) {
      lines.push('replace ' + name + ' = ustrunescape(substr(' + name + ', 2, .))', 'recast ' + type + ' ' + name)
    } else {
      lines.push('generate double ' + temporary + ' = real(' + name + ')')
      const column = data.variables.indexOf(item)
      const extended = new Set(data.rows.flatMap(row => typeof row[column] === 'object' && row[column] !== null ? [missingLabel(row[column])] : []))
      extended.forEach(code => lines.push('replace ' + temporary + ' = ' + code + ' if ' + name + ' == "' + code + '"'))
      lines.push('drop ' + name, 'rename ' + temporary + ' ' + name)
    }
    if (label) lines.push('label variable ' + name + ' ' + quote(label))
  }
  names.forEach((_, i) => {
    const name = names[names.length - i - 1]
    lines.push('order ' + name + ', first')
  })
  let pending = false
  for (const line of replay) {
    if (/^preserve(?:\s|$)/.test(line)) pending = true
    if (/^restore(?:\b|,)/.test(line) && !/^restore\s*,\s*preserve\s*$/.test(line)) pending = false
  }
  // A native do-file otherwise restores the preserved input automatically
  // on exit. Keep the final working dataset if the interactive scope was open.
  const pathSetup = replay.some(line => /^(?:(?:save|use|merge|append)\b|isid\b[^\n]*\busing\b)/m.test(line))
    ? ['* Relative session file commands use data_root.', "cd \"`data_root'\""] : []
  const limits = [
    ...(replay.some(line => /\bruniform\s*\(/.test(line)) ? ['* Browser runiform() uses a different RNG from Stata. Seeded draws will differ.'] : []),
    ...(replay.some(line => /^bootstrap\b/m.test(line)) ? ['* Bootstrap uses a different RNG in the browser. Native replicate-level draws will differ.'] : []),
    ...(replay.some(line => /^gsort\b/m.test(line)) ? ['* Native gsort can order ties differently from the browser.'] : []),
    ...(pathSetup.length ? ['* Use a fresh copy of the bundle. Browser DTA does not persist dataset characteristics.'] : []),
  ]
  return [...lines, '', ...limits, ...pathSetup, ...replay, ...(pending ? ['restore, not'] : []), ''].join('\n')
}

export function replayZip(script: string, data: Data, output: string,
  inputs: ReadonlyMap<string, Uint8Array<ArrayBuffer>> = new Map(),
  outputs: ReadonlyMap<string, Uint8Array<ArrayBuffer>> = new Map()) {
  const contents = { 'analysis.do': script, 'analysis-input.csv': sourceCsv(data), 'results.txt': output + '\n' }
  const encoder = new TextEncoder()
  const archive = CFB.utils.cfb_new()
  for (const [name, content] of Object.entries(contents)) CFB.utils.cfb_add(archive, name, encoder.encode(content))
  for (const [name, content] of inputs) CFB.utils.cfb_add(archive, name, content)
  for (const [name, content] of outputs) CFB.utils.cfb_add(archive, 'outputs/' + name, content)
  const bytes = CFB.write(archive, { type: 'array', fileType: 'zip', compression: true }) as Uint8Array<ArrayBuffer>
  return new Blob([bytes], { type: 'application/zip' })
}
