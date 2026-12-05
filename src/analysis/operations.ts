import { asNumber } from '../services/tabular/table'
import { assertNew, compare, isString, numeric, sortedData, sorting, storeValue, stringType, utf8Length, variable, varlist, type Data, type Storage, type Value } from './dataset'
import { expression, type Obs, type StoredResult } from './expression'
import { moments, quantile, type Result } from './results'
import { reshape } from './reshape'
import { allowOptions, Cursor, type Command } from './syntax'

const result = (title: string, line?: string): Result[] => [{ title, lines: line ? [line] : undefined }]
export const operations = new Set(['generate', 'replace', 'rename', 'drop', 'keep', 'egen', 'sort', 'gsort', 'reshape', 'destring', 'tostring', 'encode', 'decode', 'xtset', 'tsset'])

function assign(data: Data, index: number, name: string, storage: Storage | undefined, samples: Map<number, Value>) {
  const replacing = index >= 0
  const variableType = replacing ? data.variables[index].type : storage
  const values = [...samples.values()]
  const string = variableType ? variableType.startsWith('str') : values.some(value => typeof value === 'string')
  const type = variableType ?? (string ? stringType(values.reduce<number>((width, value) => Math.max(width, typeof value === 'string' ? utf8Length(value) : 0), 1)) : 'float')
  if (replacing) {
    if (data.time && [data.time.panel, data.time.time].includes(name)) throw new Error('请先清除时间或面板声明，再修改声明变量。')
    if (data.sorted.includes(name)) data.sorted = data.sorted.slice(0, data.sorted.indexOf(name))
    samples.forEach((value, row) => { data.rows[row][index] = storeValue(value, type) })
  } else {
    data.variables.push({ name, type, label: '' })
    data.rows.forEach((row, i) => row.push(samples.has(i) ? storeValue(samples.get(i)!, type) : string ? '' : null))
  }
  return result(replacing ? 'Replace' : 'Generate', name + ' · ' + type + ' · ' + samples.size + ' obs')
}

export function sampleFor(data: Data, command: Command, all: Obs[], stored?: StoredResult) {
  const range = command.range ? new Cursor(command.range) : undefined
  const condition = command.condition ? expression(data, command.condition, { stored }) : undefined
  let start = 1, end = all.length
  if (range) {
    if (command.by) throw new Error('by 前缀不支持 in。')
    const endpoint = () => {
      if (range.accept('f')) return 1
      if (range.accept('l')) return all.length
      const value = range.integer()
      return value < 0 ? all.length + 1 + value : value
    }
    start = endpoint()
    end = range.accept('/') ? endpoint() : start
    range.done()
    if (start < 1 || end > all.length || start > end) throw new Error('in 范围超出当前观测或顺序无效。')
  }
  return all.filter(item => item.position + 1 >= start && item.position + 1 <= end && (!condition || numeric(condition(item)) !== 0))
}

function generate(data: Data, command: Command, sample: Obs[], stored?: StoredResult) {
  allowOptions(command, [], command.name === 'egen' ? ['by'] : [])
  const args = new Cursor(command.arguments)
  let name = args.name()
  let storage: Storage | undefined
  const replace = command.name === 'replace'
  if (!replace && /^(?:byte|int|long|float|double|str[1-9][0-9]*|strL)$/.test(name)) {
    storage = name as Storage
    if (name.startsWith('str') && name !== 'strL' && Number(name.slice(3)) > 2045) throw new Error('str# 最大宽度为 2045。')
    name = args.name()
  }
  const col = replace ? variable(data, name) : -1
  if (!replace) assertNew(data, name)
  args.expect('=')
  if (command.name !== 'egen') {
    const remaining = command.arguments.slice(args.index)
    if (replace && remaining.some(token => /^[LFD]\d*\./.test(token.text))) throw new Error('replace 中的时间序列运算符暂未支持。')
    const evaluate = expression(data, remaining, { stored, runningSum: true })
    return assign(data, col, replace ? data.variables[col].name : name, storage, new Map(sample.map(obs => [obs.index, evaluate(obs)])))
  }
  const fn = args.name()
  if (!['mean', 'total', 'count', 'min', 'max', 'median', 'sd'].includes(fn)) throw new Error('不支持 egen 函数 ' + fn + '()。')
  args.expect('(')
  const argTokens = command.arguments.slice(args.index, -1)
  if (command.arguments.at(-1)?.text !== ')') throw new Error('egen 函数缺少右括号。')
  const evaluate = expression(data, argTokens, { stored })
  const by = command.options.get('by')
  if (by && command.by) throw new Error('egen 不能同时指定 by() 和 by 前缀。')
  const keys = by ? varlist(data, by) : []
  const groups = new Map<string, Obs[]>()
  for (const item of sample) {
    const key = JSON.stringify(keys.map(col => data.rows[item.index][col]))
    const items = groups.get(key) ?? []
    items.push(item)
    groups.set(key, items)
  }
  const output = new Map<number, Value>()
  for (const items of groups.values()) {
    const values = items.map(evaluate).filter(value => value !== null && value !== '')
    const numbers = fn === 'count' ? [] : values.map(numeric) as number[]
    const m = moments(numbers)
    const summaries = { mean: m.mean, total: m.sum, count: values.length, min: m.min, max: m.max,
      median: quantile(numbers.sort((a, b) => a - b), 50), sd: m.variance === null ? null : Math.sqrt(m.variance) }
    const value = summaries[fn as keyof typeof summaries]
    items.forEach(obs => output.set(obs.index, value))
  }
  return assign(data, col, name, storage, output)
}

function conversion(data: Data, command: Command, sample: Obs[]) {
  const encoding = command.name === 'encode' || command.name === 'decode'
  allowOptions(command, encoding ? [] : ['replace'], encoding ? ['generate'] : ['generate', ...(command.name === 'destring' ? ['ignore'] : [])])
  const sources = varlist(data, command.arguments, command.name === 'destring')
  if (!sources.length || (encoding && sources.length !== 1)) throw new Error('转换需要有效的源变量列表。')
  const generate = command.options.get('generate')
  const replace = command.options.has('replace')
  if (Boolean(generate) === replace) throw new Error('请明确选择 generate() 或 replace。')
  const destination = generate ? new Cursor(generate) : undefined
  const ignore = command.options.get('ignore')
  if (ignore && (ignore.length !== 1 || ignore[0].kind !== 'string')) throw new Error('ignore() 需要一个带引号的字符串。')
  const changes: string[] = []
  for (const col of sources) {
    const target = destination?.name()
    if (target) assertNew(data, target)
    const source = data.variables[col]
    const string = isString(source)
    if (command.name === 'destring' && !string || command.name === 'tostring' && string) {
      if (target) throw new Error('源变量已是目标类型：' + source.name)
      continue
    }
    if (replace && [data.time?.panel, data.time?.time].includes(source.name)) throw new Error('不能转换已声明的面板或时间变量。')
    const selected = new Set(sample.map(obs => obs.index))
    const category = command.name === 'encode'
      ? [...new Set(sample.map(obs => data.rows[obs.index][col]).filter(value => value !== ''))].sort(compare) : []
    if (command.name === 'encode' && (!string || category.length > 65536)) throw new Error('encode 需要字符串变量，且标签数不得超过 65,536。')
    if (command.name === 'decode' && (string || !source.labels)) throw new Error('decode 需要带有值标签的数值变量。')
    const codes = new Map(category.map((value, index) => [value, index + 1]))
    const textOutput = command.name === 'decode' || command.name === 'tostring'
    const output = data.rows.map((row, i): Value => {
      if (!selected.has(i)) return textOutput ? '' : null
      const value = row[col]
      if (command.name === 'encode') return value === '' ? null : codes.get(value)!
      if (command.name === 'decode') return value === null ? '.' : source.labels![String(value)] ?? String(value)
      if (command.name === 'tostring') {
        if (value === null) return '.'
        const number = numeric(value)!
        if (!Number.isSafeInteger(number) || Math.abs(number) > 999999999) throw new Error('tostring 默认格式暂仅支持 9 位以内的整数。')
        return String(number)
      }
      const removed = ignore ? [...ignore[0].text].reduce((text, symbol) => text.split(symbol).join(''), String(value)) : String(value)
      const raw = removed.trim()
      if (!raw || raw === '.') return null
      const parsed = asNumber(raw)
      if (parsed === undefined) throw new Error('变量 ' + source.name + ' 含不可逆的非数值字符。')
      return parsed
    })
    let storage: Storage = textOutput ? stringType(output.reduce<number>((width, value) => Math.max(width, utf8Length(String(value))), 1)) : 'double'
    if (command.name === 'encode') storage = 'long'
    if (command.name === 'destring') {
      const numbers = output.filter((value): value is number => value !== null && typeof value === 'number')
      if (numbers.every(Number.isInteger)) {
        if (numbers.every(v => v >= -127 && v <= 100)) storage = 'byte'
        else if (numbers.every(v => v >= -32767 && v <= 32740)) storage = 'int'
        else if (numbers.every(v => v >= -2147483647 && v <= 2147483620)) storage = 'long'
      }
    }
    const metadata = { name: target ?? source.name, label: source.label, type: storage,
      labels: category.length ? Object.fromEntries(category.map((item, index) => [index + 1, String(item)])) : undefined }
    if (replace) {
      data.variables[col] = metadata
      data.rows.forEach((row, i) => { row[col] = storeValue(output[i], storage) })
      if (data.sorted.includes(source.name)) data.sorted = data.sorted.slice(0, data.sorted.indexOf(source.name))
    } else {
      data.variables.push(metadata)
      data.rows.forEach((row, i) => row.push(storeValue(output[i], storage)))
    }
    changes.push(metadata.name)
  }
  destination?.done()
  return result(command.name, changes.join(' '))
}

export function operate(data: Data, command: Command, sample: Obs[], stored?: StoredResult): Result[] {
  const args = new Cursor(command.arguments)
  switch (command.name) {
    case 'generate':
    case 'replace':
    case 'egen': return generate(data, command, sample, stored)
    case 'reshape': return reshape(data, command)
    case 'rename': {
      allowOptions(command)
      const index = variable(data, args.name())
      const name = args.name()
      args.done()
      assertNew(data, name)
      const old = data.variables[index].name
      data.variables[index].name = name
      data.sorted = data.sorted.map(v => v === old ? name : v)
      if (data.time?.panel === old) data.time.panel = name
      if (data.time?.time === old) data.time.time = name
      return result('Rename', old + ' → ' + name)
    }
    case 'drop':
    case 'keep': {
      allowOptions(command)
      const keep = command.name === 'keep'
      if (command.condition || command.range) {
        args.done()
        const selected = new Set(sample.map(obs => obs.index))
        const count = data.rows.length
        data.rows = data.rows.filter((_, index) => selected.has(index) === keep)
        return result(command.name, (count - data.rows.length) + ' observations deleted')
      }
      const selected = varlist(data, command.arguments)
      if (!selected.length) throw new Error(command.name + ' 需要变量列表或样本限制。')
      const retained = data.variables.flatMap((_, index) => selected.includes(index) === keep ? [index] : [])
      data.variables = retained.map(index => data.variables[index])
      data.rows = retained.length ? data.rows.map(row => retained.map(index => row[index])) : []
      const lost = (name: string) => !data.variables.some(item => item.name === name)
      const lostKey = data.sorted.findIndex(lost)
      if (lostKey >= 0) data.sorted = data.sorted.slice(0, lostKey)
      if ((data.time?.panel && lost(data.time.panel)) || (data.time?.time && lost(data.time.time))) data.time = undefined
      return result(command.name, selected.length + ' variables selected')
    }
    case 'sort':
    case 'gsort': {
      allowOptions(command, command.name === 'sort' ? ['stable'] : [])
      const keys: { index: number; reverse: boolean }[] = []
      while (args.peek()) {
        const reverse = command.name === 'gsort' && args.accept('-')
        if (command.name === 'gsort' && !reverse) args.accept('+')
        keys.push({ index: variable(data, args.name()), reverse })
      }
      if (!keys.length || new Set(keys.map(item => item.index)).size !== keys.length) throw new Error('需要互不重复的排序变量。')
      if (command.name === 'gsort' && keys.some(key => key.reverse && data.rows.some(row => row[key.index] === null))) {
        throw new Error('gsort 降序中的数值缺失值暂未支持。')
      }
      if (command.name === 'gsort' && new Set(data.rows.map(row => JSON.stringify(keys.map(key => row[key.index])))).size !== data.rows.length) {
        throw new Error('gsort 的排序键必须唯一，以便在 Stata 中重现行顺序。')
      }
      data.rows = sorting(data, keys)
      const firstReverse = keys.findIndex(key => key.reverse)
      data.sorted = (firstReverse < 0 ? keys : keys.slice(0, firstReverse)).map(key => data.variables[key.index].name)
      return result('Sort', keys.map(key => (key.reverse ? '-' : '') + data.variables[key.index].name).join(' '))
    }
    case 'destring':
    case 'tostring':
    case 'encode':
    case 'decode': return conversion(data, command, sample)
    case 'xtset':
    case 'tsset': {
      allowOptions(command, ['clear'], ['delta'])
      if (command.options.has('clear')) {
        args.done()
        if (command.options.has('delta')) throw new Error('clear 不能与 delta() 同时使用。')
        data.time = undefined
        return result(command.name, 'Time settings cleared')
      }
      if (!args.peek()) {
        if (command.options.size) throw new Error('delta() 需要时间变量。')
        return result(command.name, data.time ? [data.time.panel, data.time.time, 'delta = ' + data.time.delta].filter(Boolean).join(' · ') : 'Not set')
      }
      const first = variable(data, args.name())
      const second = args.peek() ? variable(data, args.name()) : undefined
      args.done()
      const panel = command.name === 'xtset' || second !== undefined ? first : undefined
      const time = panel === undefined ? first : second
      if (panel !== undefined && panel === time) throw new Error('面板变量与时间变量必须不同。')
      const position = [panel, time].filter((col): col is number => col !== undefined)
      const key = command.options.get('delta')
      const cursor = new Cursor(key ?? [])
      const delta = key ? cursor.integer() : 1
      cursor.done()
      if (delta < 1 || (key && time === undefined)) throw new Error('delta() 需要正整数和时间变量。')
      const seen = new Set<string>()
      for (const col of position) {
        if (isString(data.variables[col]) || data.rows.some(row => !Number.isSafeInteger(row[col]))) {
          throw new Error('面板及时间变量必须是无缺失的整数。')
        }
      }
      if (time !== undefined) for (const row of data.rows) {
        const key = JSON.stringify(position.map(col => row[col]))
        if (seen.has(key)) throw new Error('同一面板内存在重复时间值。')
        seen.add(key)
      }
      Object.assign(data, sortedData(data, position))
      data.time = { panel: panel === undefined ? undefined : data.variables[panel].name, time: time === undefined ? undefined : data.variables[time].name, delta }
      return result(command.name, [data.time.panel, data.time.time, 'delta = ' + delta].filter(Boolean).join(' · '))
    }
  }
  throw new Error('当前兼容范围不支持 ' + command.name + '。')
}
