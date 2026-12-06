import { absentValue, assertNew, compare, isString, varlist, type Data, type Value, type Variable } from './dataset'
import { expression, truth } from './expression'
import { isid } from './recode'
import { readDta, writeDta } from './dta'
import { allowOptions, Cursor, type Command, type Token } from './syntax'

export const fileCommands = new Set(['use', 'save', 'append', 'merge'])
const missing = (v: Variable): Value => isString(v) ? '' : null
const size = 64 * 1024 * 1024
export const filename = (name: string, suffix: 'dta' | 'do' = 'dta') => {
  if (!name || name.length > 180 || /[\\/:*?"<>|$\x60\u0000-\u001f]/.test(name) ||
      /^\.|[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\b/i.test(name)) {
    throw new Error('请使用会话内的文件名，不能使用目录、绝对路径或设备名称。')
  }
  return /\.[^.]+$/.test(name) ? name.endsWith('.' + suffix) ? name : rejectSuffix(suffix) : name + '.' + suffix
}
function rejectSuffix(suffix: string): never { throw new Error('只接受 .' + suffix + ' 文件。') }

function path(args: Cursor, last = true) {
  const token = args.take()
  if (token.kind !== 'string' && token.kind !== 'word') throw new Error('需要会话中的 DTA 文件名。')
  const name = filename(token.text)
  if (last) args.done()
  return name
}

function identifier(tokens: Token[]) {
  const args = new Cursor(tokens)
  const name = args.name()
  args.done()
  return name
}

function combineType(a: Variable, b: Variable) {
  if (isString(a)) {
    if (a.type === 'strL' || b.type === 'strL') return 'strL'
    return `str${Math.max(Number(a.type.slice(3)), Number(b.type.slice(3)))}` as const
  }
  const ranks = ['byte', 'int', 'long', 'float', 'double'] as const
  if (a.type === 'long' && b.type === 'float' || a.type === 'float' && b.type === 'long') return 'double'
  return ranks[Math.max(ranks.indexOf(a.type as typeof ranks[number]), ranks.indexOf(b.type as typeof ranks[number]))]
}

function layout(master: Data, using: Data, force: boolean, usingFields?: Set<number>) {
  const variables = master.variables.map(v => ({ ...v }))
  const valueLabels = { ...using.valueLabels, ...master.valueLabels }
  const types = new Map(variables.map((v, i) => [v.name, i]))
  const mapping = using.variables.map((v, i) => {
    if (usingFields && !usingFields.has(i)) return -1
    const index = types.get(v.name)
    if (index === undefined) {
      const label = v.valueLabel ? valueLabels[v.valueLabel] : undefined
      variables.push({ ...v, labels: label })
      return variables.length - 1
    }
    if (isString(v) !== isString(variables[index])) {
      if (force) return -1
      throw new Error('文件中同名变量的字符串与数值类型冲突：' + v.name)
    }
    variables[index].type = combineType(variables[index], v)
    return index
  })
  const blank = variables.map(missing)
  return { variables, valueLabels, blank, mapping }
}

function checkUnique(keys: string[], label: string) {
  if (new Set(keys).size !== keys.length) throw new Error(label + '中的键不能唯一识别观测。')
}

function observationRange(tokens: Token[], count: number) {
  const args = new Cursor(tokens)
  function endpoint() {
    if (args.accept('f')) return 0
    if (args.accept('l')) return count - 1
    const i = args.integer()
    if (i === 0) throw new Error('观测编号不能为 0。')
    return i > 0 ? i - 1 : count + i
  }
  const first = endpoint(), last = args.accept('/') ? endpoint() : first
  args.done()
  if (first > last || first < 0 || last >= count) throw new Error('观测限定超出文件范围。')
  return [first, last]
}

function append(master: Data, files: Data[], command: Command) {
  const keep = command.options.get('keep')
  const globs: RegExp[] = []
  if (keep) {
    const patterns: string[] = []
    for (const token of keep) {
      if (token.kind === 'string' || !/^[A-Za-z_0-9*?]+$/.test(token.text)) {
        throw new Error('append keep() 需要完整变量名或通配符。')
      }
      if (token.space || !patterns.length) patterns.push(token.text)
      else patterns[patterns.length - 1] += token.text
    }
    for (const pattern of patterns) globs.push(new RegExp('^' + pattern.replaceAll('*', '.*').replaceAll('?', '.') + '$'))
    const known = [...master.variables, ...files.flatMap(file => file.variables)]
    if (globs.some(pattern => !known.some(v => pattern.test(v.name)))) throw new Error('append keep() 包含不存在的变量名。')
  }
  const status = command.options.get('generate')
  let data = master
  const sources = Array<number>(master.rows.length).fill(0)
  for (const [i, using] of files.entries()) {
    const fields = keep ? new Set(using.variables.flatMap((v, column) =>
      globs.some(pattern => pattern.test(v.name)) ? [column] : [])) : undefined
    const { variables, valueLabels, blank, mapping } = layout(data, using, command.options.has('force'), fields)
    const rows = data.rows.map(row => [...row, ...blank.slice(row.length)])
    for (const entry of using.rows) {
      const row = [...blank]
      mapping.forEach((column, index) => { if (column >= 0) row[column] = entry[index] })
      rows.push(row)
      sources.push(i + 1)
    }
    data = { ...data, variables, valueLabels, rows, sorted: [], time: undefined, reshape: undefined }
  }
  if (status) {
    const name = identifier(status)
    assertNew(data, name)
    const type = files.length <= 100 ? 'byte' : files.length <= 32740 ? 'int' : 'long'
    data.variables.push({ name, type, label: 'Source file' })
    data.rows.forEach((row, index) => row.push(sources[index]))
  }
  return { data, lines: [data.rows.length + ' observations'] }
}

export class SessionFiles {
  private readonly files = new Map<string, Uint8Array<ArrayBuffer>>()
  readonly inputs = new Map<string, Uint8Array<ArrayBuffer>>()
  private clean = new WeakSet<Data>()

  constructor(initial: Data) { this.clean.add(initial) }

  import(name: string, bytes: Uint8Array<ArrayBuffer>) {
    const key = filename(name)
    if (bytes.byteLength > size) throw new Error('DTA 文件上限为 64 MiB。')
    if (this.files.has(key)) throw new Error('会话中已有文件 ' + key + '。')
    readDta(bytes)
    this.files.set(key, bytes)
    this.inputs.set(key, bytes)
    return key
  }
  names() { return [...this.files.keys()].filter(name => !name.startsWith('__eda_virtual_')) }

  outputs() { return new Map(this.names().filter(name => this.files.get(name) !== this.inputs.get(name)).map(name => [name, this.files.get(name)!])) }

  get(name: string) {
    const bytes = this.files.get(filename(name))
    if (!bytes) throw new Error('会话中找不到文件 ' + name + '。请先导入或保存。')
    return bytes
  }

  execute(data: Data, command: Command): { data: Data; lines: string[]; error?: string } {
    const args = new Cursor(command.arguments)
    if (command.name === 'save' || command.name === 'use') {
      const save = command.name === 'save'
      allowOptions(command, save ? ['replace'] : ['clear'])
      const using = command.arguments.findIndex(token => token.kind === 'word' && token.text === 'using')
      if (!save && (command.condition || command.range) && using < 0) throw new Error('带 if 或 in 的 use 需要 using 文件名。')
      const fields = !save && using >= 0 ? command.arguments.slice(0, using) : []
      const key = path(!save && using >= 0 ? new Cursor(command.arguments.slice(using + 1)) : args)
      if (save) {
        if (this.files.has(key) && !command.options.has('replace')) throw new Error('会话内文件已存在。使用 save ..., replace 覆盖。')
        const bytes = writeDta(data)
        if (bytes.byteLength > size) throw new Error('DTA 文件上限为 64 MiB。')
        this.files.set(key, bytes)
        this.clean.add(data)
        return { data, lines: [key, ...(data.time || data.reshape ? ['会话的面板、时间或 reshape 声明未写入 DTA。重新载入后需重新声明。'] : [])] }
      }
      if (!this.clean.has(data) && !command.options.has('clear')) {
        throw new Error('工作数据有未保存的更改。请先保存或使用 use ..., clear。')
      }
      const next = readDta(this.get(key))
      const matches = command.condition ? expression(next, command.condition) : undefined
      const selected = command.range ? observationRange(command.range, next.rows.length) : undefined
      if (matches || selected) next.rows = next.rows.filter((_, index) => (!selected || index >= selected[0] && index <= selected[1]) &&
        (!matches || truth(matches({ index, position: index, size: next.rows.length }))))
      if (fields.length) {
        const columns = varlist(next, fields)
        next.variables = columns.map(column => next.variables[column])
        next.rows = next.rows.map(row => columns.map(column => row[column]))
        const missingKey = next.sorted.findIndex(name => !next.variables.some(v => v.name === name))
        if (missingKey >= 0) next.sorted = next.sorted.slice(0, missingKey)
      }
      this.clean.add(next)
      return { data: next, lines: [key, next.rows.length + ' observations'] }
    }
    if (command.name === 'isid') {
      const using = command.arguments.findIndex(token => token.kind === 'word' && token.text === 'using')
      if (command.options.has('sort')) throw new Error('isid using 不支持 sort。')
      const dataset = readDta(this.get(path(new Cursor(command.arguments.slice(using + 1)))))
      return { data, lines: isid(dataset, { ...command, arguments: command.arguments.slice(0, using) })[0].lines! }
    }
    const merge = command.name === 'merge'
    allowOptions(command, merge ? ['nogen', 'nogenerate', 'force', 'update', 'replace'] : ['force'], merge ? ['keep', 'keepusing', 'generate', 'assert'] : ['generate', 'keep'])
    const update = command.options.has('update'), replace = command.options.has('replace')
    if (replace && !update) throw new Error('merge 的 replace 必须与 update 同时使用。')
    if (!merge) {
      args.expect('using')
      const files: Data[] = []
      while (args.peek()) files.push(readDta(this.get(path(args, false))))
      if (!files.length) throw new Error('append 需要至少一个 using 文件。')
      return append(data, files, command)
    }
    const masterKeys: number[] = []
    let cardinality = ''
    {
      cardinality = args.take().text
      args.expect(':')
      cardinality += ':' + args.take().text
      if (!['1:1', '1:m', 'm:1'].includes(cardinality)) throw new Error('merge 支持 1:1、1:m 和 m:1。')
      while (!args.accept('using')) {
        const key = args.name()
        const index = data.variables.findIndex(v => v.name === key)
        if (index < 0 || masterKeys.includes(index)) throw new Error('merge 键不存在或重复：' + key)
        masterKeys.push(index)
      }
      if (!masterKeys.length) throw new Error('merge 需要键变量。')
    }
    const using = readDta(this.get(path(args)))
    const usingKeys = masterKeys.map(key => using.variables.findIndex(v => v.name === data.variables[key].name))
    const keepusing = command.options.get('keepusing')
    const usingFields = keepusing ? new Set([...usingKeys, ...varlist(using, keepusing)]) : undefined
    const { variables, valueLabels, blank, mapping } = layout(data, using, command.options.has('force'), usingFields)
    const generate = command.options.get('generate')
    const nogen = command.options.has('nogen') || command.options.has('nogenerate')
    if (nogen && generate || command.options.has('nogen') && command.options.has('nogenerate')) {
      throw new Error('不能同时指定互斥的 merge 结果变量选项。')
    }
    const status = generate ? identifier(generate) : merge && !nogen ? '_merge' : undefined
    if (status) {
      assertNew({ ...data, variables }, status)
      const labels = { '1': 'Master only (1)', '2': 'Using only (2)', '3': 'Matched (3)',
        ...(update ? { '4': 'Missing updated (4)', '5': 'Nonmissing conflict (5)' } : {}) }
      if (labels) Object.defineProperty(valueLabels, status, { value: labels, enumerable: true, configurable: true, writable: true })
      variables.push({ name: status, type: 'byte', label: 'Matching result from merge',
        ...(labels ? { valueLabel: status, labels } : {}) })
    }
    function masterRow(row: Value[]) { return [...row, ...blank.slice(row.length)] }
    function usingRow(row: Value[], master?: Value[]) {
      const result = master ? masterRow(master) : [...blank]
      let code = master ? 3 : 2
      mapping.forEach((column, from) => {
        if (column < 0) return
        if (!master || column >= master.length) result[column] = row[from]
        else if (update && !masterKeys.includes(column) && !absentValue(row[from])) {
          if (absentValue(master[column])) {
            result[column] = row[from]
            code = Math.max(code, 4)
          } else if (compare(master[column], row[from]) !== 0) {
            if (replace) result[column] = row[from]
            code = 5
          }
        }
      })
      return { result, code }
    }
    const rows: Value[][] = []
    const counts = [0, 0, 0, 0, 0, 0]
    const codes = (option: 'keep' | 'assert') => command.options.get(option)?.map(token => {
      const keys: Record<string, number> = { master: 1, masters: 1, using: 2, usings: 2, match: 3, matched: 3, matches: 3,
        match_update: 4, match_updates: 4, match_conflict: 5, match_conflicts: 5, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5 }
      if (token.kind === 'string' || !Object.hasOwn(keys, token.text)) throw new Error('merge ' + option + '() 中的匹配状态无效：' + token.text)
      return keys[token.text]
    })
    const keep = codes('keep'), assertion = codes('assert')
    const statuses = new Map<Value[], number>()
    function emit(row: Value[], code: number) {
      if (status) row.push(code)
      rows.push(row)
      statuses.set(row, code)
      counts[code]++
    }
    {
      if (usingKeys.some(key => key >= 0 && mapping[key] < 0)) throw new Error('merge 键类型冲突，force 只适用于非键变量。')
      if (usingKeys.some(key => key < 0)) throw new Error('using 文件缺少 merge 键。')
      const keys = (rows: Data['rows'], indices: number[]) => rows.map(row => JSON.stringify(indices.map(i => row[i])))
      const masterIds = keys(data.rows, masterKeys)
      const usingIds = keys(using.rows, usingKeys)
      if (cardinality.startsWith('1:')) checkUnique(masterIds, '主数据')
      if (cardinality.endsWith(':1')) checkUnique(usingIds, 'using 数据')
      const indexed = new Map<string, number[]>()
      usingIds.forEach((key, i) => {
        const found = indexed.get(key)
        if (found) found.push(i)
        else indexed.set(key, [i])
      })
      const matched = new Set<number>()
      data.rows.forEach((row, i) => {
        const found = indexed.get(masterIds[i])
        if (!found) emit(masterRow(row), 1)
        else found.forEach(j => { const { result, code } = usingRow(using.rows[j], row); emit(result, code); matched.add(j) })
      })
      using.rows.forEach((row, i) => { if (!matched.has(i)) emit(usingRow(row).result, 2) })
      rows.sort((a, b) => {
        for (const col of masterKeys) { const order = compare(a[col], b[col]); if (order) return order }
        return 0
      })
    }
    const sorted = masterKeys.map(key => variables[key].name)
    const mismatch = assertion && counts.some((count, code) => count && !assertion.includes(code))
    const kept = keep && !mismatch ? rows.filter(row => keep.includes(statuses.get(row)!)) : rows
    const lines = ['Master only = ' + counts[1], 'Using only = ' + counts[2], 'Matched = ' + (counts[3] + counts[4] + counts[5]),
      ...(update ? ['Missing updated = ' + counts[4], 'Nonmissing conflict = ' + counts[5]] : [])]
    return { data: { ...data, variables, valueLabels, rows: kept, sorted }, lines,
      ...(mismatch ? { error: '断言失败：merge assert() 未允许全部匹配状态。已保留合并数据以供检查。' } : {}) }
  }
}
