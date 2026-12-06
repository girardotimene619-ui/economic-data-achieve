import { asNumber } from '../services/tabular/table'
import { absentValue, assertNew, extendedMissing, missingLabel, compare, numericMissing, reorderRows, isString, numeric, sortedData, sorting, storeValue, stringType, utf8Length, variable, varlist, type Data, type Storage, type Value } from './dataset'
import { formatValue, readFormat } from './displayFormat'
import { expression, type Obs, type StoredResult } from './expression'
import { moments, quantile, type Result } from './results'
import { reshape } from './reshape'
import { allowOptions, Cursor, isVariableName, type Command } from './syntax'

const result = (title: string, line?: string): Result[] => [{ title, lines: line ? [line] : undefined }]
export const operations = new Set(['generate', 'replace', 'rename', 'drop', 'keep', 'egen', 'sort', 'gsort', 'reshape', 'destring', 'tostring', 'encode', 'decode', 'xtset', 'tsset'])

function replaceValue(data: Data, index: number, row: number, value: Value) {
  const field = data.variables[index]
  let type = field.type
  if (isString(field) && typeof value === 'string' && type !== 'strL' && utf8Length(value) > Number(type.slice(3))) {
    type = stringType(utf8Length(value))
  } else if (!isString(field) && typeof value === 'number') {
    if ((type === 'byte' || type === 'int' || type === 'long') && !Number.isInteger(value)) type = 'double'
    if (type === 'byte' && (value < -127 || value > 100)) type = 'int'
    if (type === 'int' && (value < -32767 || value > 32740)) type = 'long'
    if (type === 'long' && (value < -2147483647 || value > 2147483620)) type = 'double'
    if (type === 'float' && Math.abs(value) > 1.7014117331926443e38) type = 'double'
  }
  data.rows[row][index] = storeValue(value, type)
  field.type = type
}

function assign(data: Data, name: string, storage: Storage | undefined, samples: Map<number, Value>) {
  const values = [...samples.values()]
  const string = storage ? storage.startsWith('str') : values.some(value => typeof value === 'string')
  const type = storage ?? (string ? stringType(values.reduce<number>((width, value) => Math.max(width, typeof value === 'string' ? utf8Length(value) : 0), 1)) : 'float')
  data.variables.push({ name, type, label: '' })
  data.rows.forEach((row, i) => row.push(samples.has(i) ? storeValue(samples.get(i)!, type) : string ? '' : null))
  return result('Generate', name + ' · ' + type + ' · ' + samples.size + ' obs')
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

function generate(data: Data, command: Command, sample: Obs[], stored?: StoredResult, random?: () => number) {
  if (command.name !== 'egen') allowOptions(command)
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
    const evaluate = expression(data, remaining, { stored, random, runningSum: true })
    if (replace) {
      const field = data.variables[col]
      if (data.time && [data.time.panel, data.time.time].includes(field.name)) throw new Error('请先清除时间或面板声明，再修改声明变量。')
      const sorted = data.sorted.indexOf(field.name)
      if (sorted >= 0) data.sorted = data.sorted.slice(0, sorted)
      for (const obs of sample) replaceValue(data, col, obs.index, evaluate(obs))
      return result('Replace', field.name + ' · ' + field.type + ' · ' + sample.length + ' obs')
    }
    return assign(data, name, storage, new Map(sample.map(obs => [obs.index, evaluate(obs)])))
  }
  const fn = args.name()
  args.expect('(')
  const argTokens = command.arguments.slice(args.index, -1)
  if (command.arguments.at(-1)?.text !== ')') throw new Error('egen 函数缺少右括号。')
  const rowFns = ['rowtotal', 'rowmean', 'rowmin', 'rowmax', 'rowsd', 'rowmedian', 'rowmiss', 'rownonmiss']
  if (rowFns.includes(fn) || fn === 'group' || fn === 'tag' || fn === 'rank') {
    const output = egenValues(data, fn, argTokens, command, sample, stored)
    return assign(data, name, storage, output)
  }
  if (!['mean', 'total', 'count', 'min', 'max', 'median', 'sd'].includes(fn)) throw new Error('不支持 egen 函数 ' + fn + '()。')
  allowOptions(command, [], ['by'])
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
    const values = items.map(evaluate).filter(value => !absentValue(value))
    const numbers = fn === 'count' ? [] : values.map(numeric) as number[]
    const m = moments(numbers)
    const summaries = { mean: m.mean, total: m.sum, count: values.length, min: m.min, max: m.max,
      median: quantile(numbers.sort((a, b) => a - b), 50), sd: m.variance === null ? null : Math.sqrt(m.variance) }
    const value = summaries[fn as keyof typeof summaries]
    items.forEach(obs => output.set(obs.index, value))
  }
  return assign(data, name, storage, output)
}

function egenValues(data: Data, fn: string, tokens: Command['arguments'], command: Command, sample: Obs[], stored?: StoredResult) {
  allowOptions(command, ['group', 'tag', 'rowtotal'].includes(fn) ? ['missing'] : [], fn === 'rank' ? ['by'] : [])
  const output = new Map<number, Value>()
  const absent = absentValue
  if (fn === 'rank') {
    const evaluate = expression(data, tokens, { stored })
    const keys = varlist(data, command.options.get('by') ?? [])
    const groups = new Map<string, { value: number; index: number }[]>()
    for (const obs of sample) {
      const value = numeric(evaluate(obs))
      if (value === null) continue
      const key = JSON.stringify(keys.map(col => data.rows[obs.index][col]))
      const group = groups.get(key) ?? []
      group.push({ value, index: obs.index })
      groups.set(key, group)
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a.value - b.value)
      for (let start = 0, end = 0; start < group.length; start = end) {
        end = start + 1
        while (end < group.length && group[start].value === group[end].value) end++
        for (let i = start; i < end; i++) output.set(group[i].index, (start + 1 + end) / 2)
      }
    }
    return output
  }
  const columns = varlist(data, tokens)
  if (!columns.length) throw new Error('egen ' + fn + '() 需要变量列表。')
  if (fn === 'group' || fn === 'tag') {
    const rows = sample.map(({ index }) => ({ index, key: columns.map(col => data.rows[index][col]) }))
    if (fn === 'group') rows.sort((a, b) => {
      for (let i = 0; i < columns.length; i++) { const order = compare(a.key[i], b.key[i]); if (order) return order }
      return 0
    })
    const groups = new Map<string, number>()
    for (const { index, key } of rows) {
      if (!command.options.has('missing') && key.some(absent)) {
        if (fn === 'tag') output.set(index, 0)
        continue
      }
      const id = JSON.stringify(key)
      const code = groups.get(id)
      if (code === undefined) groups.set(id, groups.size + 1)
      output.set(index, fn === 'tag' ? Number(code === undefined) : groups.get(id)!)
    }
    return output
  }
  if (columns.some(col => isString(data.variables[col]))) throw new Error('该 egen 行统计函数需要数值变量。')
  for (const { index } of sample) {
    const numbers = columns.map(col => data.rows[index][col]).filter(value => !numericMissing(value)) as number[]
    if (fn === 'rowmiss' || fn === 'rownonmiss') {
      output.set(index, fn === 'rowmiss' ? columns.length - numbers.length : numbers.length)
      continue
    }
    const m = moments(numbers)
    const summaries: Record<string, Value> = {
      rowtotal: numbers.length || !command.options.has('missing') ? m.sum : null,
      rowmean: m.mean, rowmin: m.min, rowmax: m.max,
      rowsd: m.variance === null ? null : Math.sqrt(m.variance),
      rowmedian: quantile(numbers.sort((a, b) => a - b), 50),
    }
    output.set(index, summaries[fn])
  }
  return output
}

function conversion(data: Data, command: Command, sample: Obs[]) {
  const encoding = command.name === 'encode' || command.name === 'decode'
  allowOptions(command,
    encoding ? command.name === 'encode' ? ['noextend'] : [] : ['replace', 'force'],
    command.name === 'destring' ? ['generate', 'ignore'] : command.name === 'tostring' ? ['generate', 'format'] :
      command.name === 'encode' ? ['generate', 'label'] : ['generate'])
  const force = command.options.has('force')
  const formatTokens = command.options.get('format')
  const format = formatTokens ? readFormat(formatTokens) : undefined
  const labelTokens = command.options.get('label')
  const labelCursor = labelTokens ? new Cursor(labelTokens) : undefined
  const namedLabel = labelCursor?.name()
  labelCursor?.done()
  const sources = varlist(data, command.arguments, command.name === 'destring')
  if (!sources.length || (encoding && sources.length !== 1)) throw new Error('转换需要有效的源变量列表。')
  const generate = command.options.get('generate')
  const replace = command.options.has('replace')
  if (Boolean(generate) === replace) throw new Error('请明确选择 generate() 或 replace。')
  const destination = generate ? new Cursor(generate) : undefined
  const ignore = command.options.get('ignore')
  if (ignore && (ignore.length !== 1 || ignore[0].kind !== 'string')) throw new Error('ignore() 需要一个带引号的字符串。')
  const changes: string[] = []
  let forced = 0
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
    const labelName = command.name === 'encode' ? namedLabel ?? target : undefined
    const dictionaries: NonNullable<Data['valueLabels']> = data.valueLabels ??= Object.create(null)
    const original = labelName && Object.hasOwn(dictionaries, labelName) ? dictionaries[labelName] : undefined
    const dictionary = { ...original }
    const codes = new Map<Value, number>()
    if (labelName) {
      const existing = Object.entries(dictionary).sort(([a], [b]) => Number(a) - Number(b))
      existing.forEach(([code, text]) => { if (!codes.has(text)) codes.set(text, Number(code)) })
      if (command.options.has('noextend') && !original) throw new Error('encode, noextend 需要已定义的值标签。')
      let next = Math.max(0, ...existing.map(([code]) => Number(code))) + 1
      for (const value of category) if (!codes.has(value)) {
        if (original) throw new Error('值标签 ' + labelName + ' 缺少类别 ' + value + '。请先用 label define 添加代码。')
        dictionary[next] = String(value)
        codes.set(value, next++)
      }
      Object.defineProperty(dictionaries, labelName, { value: dictionary, configurable: true, writable: true, enumerable: true })
    }
    const textOutput = command.name === 'decode' || command.name === 'tostring'
    const output = data.rows.map((row, i): Value => {
      if (!selected.has(i)) return textOutput ? '' : null
      const value = row[col]
      if (command.name === 'encode') return value === '' ? null : codes.get(value)!
      if (command.name === 'decode') return numericMissing(value) ? value ? missingLabel(value) : '.' : source.labels![String(value)] ?? String(value)
      if (command.name === 'tostring') {
        if (numericMissing(value)) return value ? missingLabel(value) : '.'
        const number = numeric(value)!
        const text = format ? String(formatValue(number, format)) : Number.isSafeInteger(number) && Math.abs(number) <= 999999999 ? String(number) : undefined
        if (text === undefined) throw new Error('tostring 非整数或长数字需要显式设置 format()。')
        if (Number(text) !== number) {
          if (!force) throw new Error('tostring 指定格式会丢失精度；请增大精度或显式指定 force。')
          forced++
        }
        return text
      }
      const removed = ignore ? [...ignore[0].text].reduce((text, symbol) => text.split(symbol).join(''), String(value)) : String(value)
      const raw = removed.trim()
      if (!raw || raw === '.') return null
      const parsed = asNumber(raw)
      if (parsed !== undefined) return parsed
      if (/^\.[a-z]$/.test(raw)) return extendedMissing(raw.charCodeAt(1) - 96)
      if (!force) throw new Error('变量 ' + source.name + ' 含不可逆的非数值字符。')
      forced++
      return null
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
      ...(labelName ? { valueLabel: labelName, labels: dictionary } : {}) }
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
  return result(command.name, changes.join(' ') + (forced ? ' · ' + forced + ' forced conversions' : ''))
}

export function operate(data: Data, command: Command, sample: Obs[], stored?: StoredResult, random?: () => number): Result[] {
  const args = new Cursor(command.arguments)
  switch (command.name) {
    case 'generate':
    case 'replace':
    case 'egen': return generate(data, command, sample, stored, random)
    case 'reshape': return reshape(data, command)
    case 'rename': {
      allowOptions(command)
      const before: string[] = [], after: string[] = []
      if (args.accept('(')) {
        while (!args.accept(')')) before.push(args.name())
        args.expect('(')
        while (!args.accept(')')) after.push(args.name())
      } else {
        before.push(args.name())
        after.push(args.name())
      }
      args.done()
      if (!before.length || before.length !== after.length) throw new Error('批量 rename 需要相同数量的旧名称和新名称。')
      const indices = before.map(name => variable(data, name))
      if (new Set(indices).size !== indices.length || new Set(after).size !== after.length ||
          after.some(name => !isVariableName(name) || data.variables.some((v, i) => v.name === name && !indices.includes(i)))) {
        throw new Error('rename 包含重复、无效或已经使用的名称。')
      }
      const renames = new Map(indices.map((index, i) => [data.variables[index].name, after[i]]))
      const renamed = (name: string) => renames.get(name) ?? name
      indices.forEach((index, i) => { data.variables[index].name = after[i] })
      data.sorted = data.sorted.map(renamed)
      if (data.time) {
        if (data.time.panel) data.time.panel = renamed(data.time.panel)
        if (data.time.time) data.time.time = renamed(data.time.time)
      }
      if (data.reshape) {
        data.reshape.i = data.reshape.i.map(renamed)
        data.reshape.j = renamed(data.reshape.j)
      }
      return result('Rename', [...renames].map(([old, name]) => old + ' → ' + name).join(', '))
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
      allowOptions(command, command.name === 'sort' ? ['stable'] : ['mfirst'])
      const keys: { index: number; reverse: boolean }[] = []
      while (args.peek()) {
        const reverse = command.name === 'gsort' && args.accept('-')
        if (command.name === 'gsort' && !reverse) args.accept('+')
        keys.push({ index: variable(data, args.name()), reverse })
      }
      if (!keys.length || new Set(keys.map(item => item.index)).size !== keys.length) throw new Error('需要互不重复的排序变量。')
      reorderRows(data, command.name === 'gsort' ? [...data.rows].sort((a, b) => {
        for (const { index, reverse } of keys) {
          const order = compare(a[index], b[index])
          if (order) return reverse && (command.options.has('mfirst') || !numericMissing(a[index]) && !numericMissing(b[index])) ? -order : order
        }
        return 0
      }) : sorting(data, keys))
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
      const phases = new Map<Value, bigint>()
      if (time !== undefined) for (const row of data.rows) {
        const group = panel === undefined ? 0 : row[panel]
        const period = BigInt(delta)
        const moment = BigInt(row[time] as number)
        const phase = (moment % period + period) % period
        if (phases.has(group) && phases.get(group) !== phase) throw new Error('时间值不符合声明的 delta() 周期。')
        phases.set(group, phase)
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
