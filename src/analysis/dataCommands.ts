import { absentValue, assertNew, compare, isString, numeric, sortedData, storeValue, variable, varlist, type Data, type Storage, type Value } from './dataset'
import { readFormat } from './displayFormat'
import type { Obs } from './expression'
import { isid, recode } from './recode'
import { moments, quantile, type Result } from './results'
import { allowOptions, Cursor, isVariableName, type Command } from './syntax'

export const dataCommands = new Set(['collapse', 'duplicates', 'order', 'label', 'format', 'recode', 'isid'])

function collapse(data: Data, command: Command, sample: Obs[]): Result[] {
  allowOptions(command, ['cw'], ['by'])
  const cursor = new Cursor(command.arguments)
  const keys = varlist(data, command.options.get('by') ?? [])
  const specs: { operation: string; source: number; target: string }[] = []
  const names = new Set(keys.map(i => data.variables[i].name))
  let operation = 'mean'
  while (cursor.peek()) {
    if (cursor.accept('(')) {
      operation = cursor.name()
      cursor.expect(')')
      if (!['mean', 'sum', 'count', 'sd', 'min', 'max', 'median', 'first', 'last', 'firstnm', 'lastnm'].includes(operation)) throw new Error('不支持 collapse 统计量 ' + operation + '。')
      if (!cursor.peek() || cursor.peek().text === '(') throw new Error('collapse 统计量缺少变量。')
    }
    const first = cursor.name()
    const assignment = cursor.accept('=')
    const source = variable(data, assignment ? cursor.name() : first)
    const target = assignment ? first : data.variables[source].name
    if (names.has(target) || !isVariableName(target)) {
      throw new Error('collapse 输出变量名无效或重复：' + target)
    }
    if (isString(data.variables[source])) throw new Error('该 collapse 统计量要求数值变量。')
    names.add(target)
    specs.push({ operation, source, target })
  }
  if (!specs.length || !sample.length) throw new Error('collapse 需要变量和有效观测。')
  const used = specs.map(spec => spec.source)
  const groups = new Map<string, { key: Value[]; rows: Value[][] }>()
  for (const { index } of sample) {
    const row = data.rows[index]
    const absent = absentValue
    if (command.options.has('cw') && used.some(i => absent(row[i]))) continue
    const key = keys.map(i => row[i]), id = JSON.stringify(key)
    const group = groups.get(id) ?? { key, rows: [] }
    group.rows.push(row)
    groups.set(id, group)
  }
  if (!groups.size) throw new Error('collapse 没有有效观测。')
  const rows = [...groups.values()].map(group => [...group.key, ...specs.map(spec => {
    const values = group.rows.map(row => row[spec.source]).filter(value => !absentValue(value))
    if (spec.operation === 'count') return values.length
    if (spec.operation === 'first') return group.rows[0][spec.source]
    if (spec.operation === 'last') return group.rows.at(-1)![spec.source]
    if (spec.operation === 'firstnm') return values[0] ?? null
    if (spec.operation === 'lastnm') return values.at(-1) ?? null
    if (spec.operation === 'median') return quantile((values as number[]).sort((a, b) => a - b), 50)
    const m = moments(values.map(numeric) as number[])
    if (spec.operation === 'mean') return m.mean
    if (spec.operation === 'sum') return m.sum
    if (spec.operation === 'min') return m.min
    if (spec.operation === 'max') return m.max
    return m.variance === null ? null : Math.sqrt(m.variance)
  })])
  const variables = [...keys.map(i => data.variables[i]), ...specs.map(spec => {
    const source = data.variables[spec.source]
    const type: Storage = spec.operation === 'count' ? 'long'
      : ['min', 'max', 'first', 'last', 'firstnm', 'lastnm'].includes(spec.operation) ? source.type
      : source.type === 'double' ? 'double' : 'float'
    return { name: spec.target, type, format: spec.operation === 'count' ? undefined : source.format,
      label: Array.from('(' + spec.operation + ') ' + (source.label || source.name)).slice(0, 80).join('') }
  })]
  for (let i = keys.length; i < variables.length; i++) {
    if (variables[i].type === 'float' && rows.some(row => row[i] !== null && Math.abs(Number(row[i])) > 1.7014117331926443e38)) {
      variables[i].type = 'double'
    }
    for (const row of rows) row[i] = storeValue(row[i], variables[i].type)
  }
  Object.assign(data, sortedData({ ...data, variables, rows, time: undefined }, keys.map((_, i) => i)))
  return [{ title: 'Collapse', lines: ['Number of obs = ' + rows.length] }]
}

function duplicates(data: Data, command: Command, sample: Obs[]): Result[] {
  const args = new Cursor(command.arguments)
  const action = args.name()
  if (!['report', 'list', 'tag', 'drop'].includes(action)) throw new Error('duplicates 支持 report、list、tag、drop。')
  allowOptions(command, action === 'drop' ? ['force'] : [], action === 'tag' ? ['generate'] : [])
  const explicit = !!args.peek()
  const keys = varlist(data, command.arguments.slice(args.index), true)
  if (!keys.length) throw new Error('duplicates 需要有效变量。')
  if (action === 'drop' && (explicit !== command.options.has('force'))) throw new Error('指定字段的 duplicates drop 必须加 force；全变量去重请省略 force。')
  const grouped = new Map<string, number[]>()
  for (const { index } of sample) {
    const key = JSON.stringify(keys.map(i => data.rows[index][i]))
    const rows = grouped.get(key) ?? []
    rows.push(index)
    grouped.set(key, rows)
  }
  const groups = [...grouped.values()]
  if (action === 'drop') {
    const dropped = new Set(groups.flatMap(group => group.slice(1)))
    data.rows = data.rows.filter((_, i) => !dropped.has(i))
    return [{ title: 'Duplicates drop', lines: [dropped.size + ' observations deleted'], returned: { N: sample.length, N_drop: dropped.size } }]
  }
  if (action === 'tag') {
    const option = new Cursor(command.options.get('generate') ?? [])
    const name = option.name()
    option.done()
    assertNew(data, name)
    const tags = new Map(groups.flatMap(group => group.map(index => [index, group.length - 1] as const)))
    data.variables.push({ name, type: 'long', label: 'tagged duplicates (if any)' })
    data.rows.forEach((row, i) => row.push(storeValue(tags.get(i) ?? null, 'long')))
    return [{ title: 'Duplicates tag', lines: [name], returned: { N: sample.length } }]
  }
  if (action === 'list') return [{
    title: 'Duplicated observations', returned: { N: sample.length }, headers: ['Group', 'Obs', ...keys.map(i => data.variables[i].name)],
    rows: groups.filter(group => group.length > 1).flatMap((group, id) => group.map(index => [id + 1, index + 1, ...keys.map(i => data.rows[index][i])])).slice(0, 1000),
  }]
  const counts = new Map<number, number>()
  groups.forEach(group => counts.set(group.length, (counts.get(group.length) ?? 0) + group.length))
  return [{ title: 'Duplicates report', headers: ['Copies', 'Observations', 'Surplus'],
    rows: [...counts].sort(([a], [b]) => a - b).map(([copies, count]) => [copies, count, count - count / copies]),
    returned: { N: sample.length, unique_value: groups.length } }]
}

function metadata(data: Data, command: Command): Result[] {
  const args = new Cursor(command.arguments)
  if (command.name === 'format') {
    allowOptions(command)
    const format = readFormat(command.arguments.slice(-1))
    const columns = varlist(data, command.arguments.slice(0, -1))
    if (!columns.length || columns.some(i => isString(data.variables[i]))) throw new Error('format 需要数值变量。')
    columns.forEach(i => { data.variables[i].format = format })
    return [{ title: 'Format', lines: [format] }]
  }
  if (command.name === 'order') {
    allowOptions(command, ['first', 'last', 'alphabetic'], ['before', 'after'])
    if (['first', 'last', 'before', 'after'].filter(option => command.options.has(option)).length > 1) throw new Error('只能指定一种 order 位置。')
    const chosen = varlist(data, command.arguments)
    if (!chosen.length) throw new Error('order 需要变量列表。')
    if (command.options.has('alphabetic')) chosen.sort((a, b) => compare(data.variables[a].name, data.variables[b].name))
    const rest = data.variables.flatMap((_, index) => chosen.includes(index) ? [] : [index])
    let at = command.options.has('last') ? rest.length : 0
    const relative = command.options.get('before') ?? command.options.get('after')
    if (relative) {
      const reference = new Cursor(relative)
      const index = variable(data, reference.name())
      reference.done()
      at = rest.indexOf(index)
      if (at < 0) throw new Error('order 参照变量不能同时移动。')
      if (command.options.has('after')) at++
    }
    rest.splice(at, 0, ...chosen)
    data.variables = rest.map(i => data.variables[i])
    data.rows = data.rows.map(row => rest.map(i => row[i]))
    return [{ title: 'Order', lines: [data.variables.map(v => v.name).join(' ')] }]
  }
  const action = args.name()
  const labelText = (maximum: number) => {
    const text = args.take()
    if (text.kind !== 'string' || Array.from(text.text).length > maximum || text.text.includes('\0')) throw new Error('需要带引号、长度有效的标签。')
    return text.text
  }
  const attach = (column: Data['variables'][number], name?: string, nofix = false) => {
    const labels = name ? data.valueLabels![name] : undefined
    column.valueLabel = name
    column.labels = labels
    if (labels && column.format && !nofix) {
      const width = Object.values(labels).reduce((max, value) => Math.max(max, Array.from(value).length), 0)
      column.format = column.format.replace(/^(%-?)(\d+)/, (_match, prefix, previous) =>
        prefix + Math.min(244, Math.max(+previous, width)))
    }
  }
  if (action === 'data') {
    allowOptions(command)
    data.label = args.peek() ? labelText(80) : undefined
    args.done()
  } else if (action === 'copy') {
    allowOptions(command, ['replace'])
    const source = args.name(), target = args.name()
    args.done()
    const definitions = data.valueLabels ??= {}
    if (!Object.hasOwn(definitions, source)) throw new Error('找不到值标签 ' + source + '。')
    if (source === target || Object.hasOwn(definitions, target) && !command.options.has('replace')) {
      throw new Error('值标签目标已存在或与源同名。')
    }
    Object.defineProperty(definitions, target, { value: { ...definitions[source] }, enumerable: true, configurable: true, writable: true })
    data.variables.filter(v => v.valueLabel === target).forEach(v => attach(v, target))
  } else if (action === 'variable' || action === 'var') {
    allowOptions(command)
    const v = data.variables[variable(data, args.name())]
    v.label = args.peek() ? labelText(80) : ''
    args.done()
  } else if (action === 'define') {
    allowOptions(command, ['add', 'modify', 'replace', 'nofix'])
    const name = args.name()
    const definitions = data.valueLabels ??= {}
    const existing = Object.hasOwn(definitions, name) ? definitions[name] : undefined
    const add = command.options.has('add'), modify = command.options.has('modify'), replace = command.options.has('replace')
    if (replace && (add || modify)) throw new Error('replace 不能与 add 或 modify 同时指定。')
    if (existing && !add && !modify && !replace) throw new Error('值标签已定义；请指定 add、modify 或 replace。')
    const labels: Record<string, string> = existing && !replace ? { ...existing } : {}
    const entered = new Set<number>()
    while (args.peek()) {
      const value = args.integer()
      if (value < -2147483647 || value > 2147483620 || entered.has(value) || (!modify && Object.hasOwn(labels, value))) {
        throw new Error('值标签代码越界或重复。修改已有值请使用 modify。')
      }
      entered.add(value)
      const text = labelText(32000)
      if (!text && modify) delete labels[value]
      else labels[value] = text
    }
    if (!entered.size || Object.keys(labels).length > 65536) throw new Error('label define 需要有效代码，且值标签数不得超过 65,536。')
    // Define an own property even for a valid name such as __proto__.
    Object.defineProperty(definitions, name, { value: labels, enumerable: true, writable: true, configurable: true })
    data.variables.filter(column => column.valueLabel === name).forEach(column => attach(column, name, command.options.has('nofix')))
  } else if (action === 'values') {
    allowOptions(command, ['nofix'])
    const rest = command.arguments.slice(args.index)
    const ending = rest.at(-1)
    const detach = ending?.text === '.' || rest.length === 1
    const name = detach ? undefined : new Cursor(rest.slice(-1)).name()
    const indices = varlist(data, rest.slice(0, !detach || ending?.text === '.' ? -1 : undefined))
    if (!indices.length) throw new Error('label values 需要变量列表。')
    if (indices.some(i => isString(data.variables[i]))) throw new Error('值标签只能关联数值变量。')
    if (name && (!data.valueLabels || !Object.hasOwn(data.valueLabels, name))) throw new Error('找不到值标签 ' + name + '。')
    indices.forEach(i => attach(data.variables[i], name, command.options.has('nofix')))
  } else if (['dir', 'list', 'drop'].includes(action)) {
    allowOptions(command)
    const definitions = data.valueLabels ?? {}
    const selected: string[] = []
    if (args.accept('_all')) {
      args.done()
      selected.push(...Object.keys(definitions))
    } else {
      while (args.peek()) selected.push(args.name())
      if (action === 'drop' && !selected.length) throw new Error('label drop 需要标签名或 _all。')
      if (action === 'dir' && selected.length) throw new Error('label dir 不接受额外参数。')
      if (!selected.length) selected.push(...Object.keys(definitions))
    }
    if (selected.some(name => !Object.hasOwn(definitions, name))) throw new Error('找不到指定的值标签。')
    if (action === 'dir') return [{ title: 'Label dir', lines: selected }]
    if (action === 'list') return selected.map(name => ({
      title: name, headers: ['Value', 'Label'], rows: Object.entries(definitions[name]).map(([code, label]) => [Number(code), label]),
    }))
    // Preserve variable-to-label names so a later label define can reattach them.
    for (const name of selected) {
      delete definitions[name]
      data.variables.filter(v => v.valueLabel === name).forEach(v => { v.labels = undefined })
    }
  } else throw new Error('label 支持 variable、define、values、dir、list 和 drop。')
  return [{ title: 'Label ' + action }]
}

export function dataCommand(data: Data, command: Command, sample: Obs[]) {
  if (command.name === 'isid') return isid(data, command)
  if (command.name === 'recode') return recode(data, command, sample)
  if (command.name === 'collapse') return collapse(data, command, sample)
  if (command.name === 'duplicates') return duplicates(data, command, sample)
  return metadata(data, command)
}
