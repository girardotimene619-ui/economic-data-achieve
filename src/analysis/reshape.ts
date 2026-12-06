import { absentValue, assertNew, compare, isString, sortedData, variable, varlist, type Data, type Value, type Variable } from './dataset'
import type { Result } from './results'
import { allowOptions, Cursor, isVariableName, type Command } from './syntax'

export function reshape(data: Data, command: Command): Result[] {
  allowOptions(command, ['string'], ['i', 'j'])
  if (data.time) throw new Error('请先清除时间或面板声明，再转换数据形状。')
  const cursor = new Cursor(command.arguments)
  const direction = cursor.name()
  if (!['long', 'wide'].includes(direction)) throw new Error('reshape 需要指定 long 或 wide。')
  const long = direction === 'long'
  const stubs: string[] = []
  while (cursor.peek()) stubs.push(cursor.name())
  if (new Set(stubs).size !== stubs.length) throw new Error('请指定互不重复的变量前缀。')
  const previous = !stubs.length && !command.options.size && data.reshape?.direction !== direction ? data.reshape : undefined
  if (previous) stubs.push(...previous.stubs)
  const i = command.options.get('i'), j = command.options.get('j')
  if (!previous && (!stubs.length || !i || !j)) throw new Error('首次 reshape 需指定变量前缀、i() 与 j()；逆转可省略。')
  const identifiers = previous ? previous.i.map(key => variable(data, key)) : varlist(data, i!)
  const order = new Cursor(j ?? [])
  const name = previous?.j ?? order.name()
  order.done()
  const string = previous?.string ?? command.options.has('string')
  const nonmissing = (value: Value) => !absentValue(value)
  const keyOf = (row: Value[]) => {
    const values = identifiers.map(col => row[col])
    if (!values.every(nonmissing)) throw new Error('i() 标识变量中有缺失值。')
    return JSON.stringify(values)
  }
  const before = data.rows.length
  const output = (variables: Variable[], rows: Value[][], sorted: number[]) => {
    const settings = { direction, stubs, i: identifiers.map(index => data.variables[index].name), j: name, string }
    Object.assign(data, sortedData({ ...data, variables, rows, reshape: settings }, sorted))
    return [{ title: 'Reshape ' + direction, lines: [before + ' → ' + rows.length + ' observations', 'j = ' + name] }]
  }
  if (!long) {
    const jIndex = variable(data, name)
    if (identifiers.includes(jIndex) || isString(data.variables[jIndex]) !== string) throw new Error('j() 类型无效，字符串变量须指定 string。')
    const picks = stubs.map(stub => variable(data, stub))
    if (picks.some(col => col === jIndex || identifiers.includes(col))) throw new Error('i()、j() 和变形变量须互不重叠。')
    const others = data.variables.flatMap((_, idx) => picks.includes(idx) || idx === jIndex ? [] : [idx])
    const suffixes = [...new Set(data.rows.map(row => row[jIndex]))].sort(compare)
    if (!suffixes.length || suffixes.some(value => !nonmissing(value) || (!string && (!Number.isSafeInteger(value) || Number(value) < 0)))) {
      throw new Error('j() 需要非缺失的字符串后缀，或非负整数。')
    }
    const groups = new Map<string, Map<Value, Value[]>>()
    for (const row of data.rows) {
      const key = keyOf(row)
      const map = groups.get(key) ?? new Map<Value, Value[]>()
      if (map.has(row[jIndex])) throw new Error('发现重复的 i() 与 j() 组合。')
      map.set(row[jIndex], row)
      groups.set(key, map)
    }
    const vars = others.map(col => data.variables[col])
    const used = new Set(vars.map(item => item.name))
    for (const [idx, col] of picks.entries()) for (const suffix of suffixes) {
      const name = stubs[idx] + suffix
      if (!isVariableName(name) || used.has(name)) throw new Error('reshape 生成的变量名无效或重复：' + name)
      used.add(name)
      vars.push({ ...data.variables[col], name })
    }
    const rows = [...groups.values()].map(group => {
      const entries = [...group.values()]
      const fixed = others.map(col => {
        if (!entries.every(row => row[col] === entries[0][col])) {
          throw new Error('变量 ' + data.variables[col].name + ' 在同一 i() 内不恒定。')
        }
        return entries[0][col]
      })
      return [...fixed, ...picks.flatMap(col => suffixes.map(suffix => group.get(suffix)?.[col] ?? (isString(data.variables[col]) ? '' : null)))]
    })
    return output(vars, rows, identifiers.map(index => others.indexOf(index)))
  }
  assertNew(data, name)
  if (stubs.includes(name)) throw new Error('j() 与变量前缀重复。')
  const fields = stubs.map(stub => {
    assertNew(data, stub)
    const pairs = new Map<string | number, number>()
    data.variables.forEach((item, index) => {
      if (!item.name.startsWith(stub) || identifiers.includes(index)) return
      const remaining = item.name.slice(stub.length)
      if (!remaining || !string && !/^(0|[1-9]\d*)$/.test(remaining)) return
      const suffix = string ? remaining : Number(remaining)
      if (!string && !Number.isSafeInteger(suffix)) throw new Error('变量后缀超出可用整数范围。')
      pairs.set(suffix, index)
    })
    if (!pairs.size) throw new Error('找不到由前缀 ' + stub + ' 和 j() 后缀组成的变量。')
    const source = data.variables[[...pairs.values()][0]]
    if ([...pairs.values()].some(index => data.variables[index].type !== source.type || data.variables[index].labels)) {
      throw new Error('同组待转换变量的存储类型必须一致，且无值标签。')
    }
    return { pairs, variable: { name: stub, type: source.type, label: '' } }
  })
  const all = fields.flatMap(field => [...field.pairs.values()])
  if (new Set(all).size !== all.length) throw new Error('多个前缀选中了同一变量。')
  const others = data.variables.flatMap((_, index) => all.includes(index) ? [] : [index])
  const suffixes = [...new Set(fields.flatMap(field => [...field.pairs.keys()]))].sort(compare)
  if (data.rows.length * suffixes.length > 1_000_000) throw new Error('reshape 结果超过 100 万条观测。')
  const keys = new Set<string>()
  const rows = data.rows.flatMap(row => {
    const key = keyOf(row)
    if (keys.has(key)) throw new Error('i() 标识不能唯一确定源观测。')
    keys.add(key)
    return suffixes.map(suffix => [
      ...others.map(col => row[col]), suffix, ...fields.map(field => {
        const col = field.pairs.get(suffix)
        return col === undefined ? (isString(field.variable) ? '' : null) : row[col]
      }),
    ])
  })
  const type = string ? 'str' + Math.max(...suffixes.map(suffix => String(suffix).length)) as Variable['type'] :
    Number(suffixes.at(-1)) <= 100 ? 'byte' : Number(suffixes.at(-1)) <= 32740 ? 'int' :
      Number(suffixes.at(-1)) <= 2147483620 ? 'long' : 'double'
  const vars: Variable[] = [...others.map(index => data.variables[index]), { name, type, label: '' }, ...fields.map(field => field.variable)]
  return output(vars, rows, [...identifiers.map(index => others.indexOf(index)), others.length])
}
