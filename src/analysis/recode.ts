import { absentValue, assertNew, numericMissing, compare, isString, sortedData, storeValue, varlist, type Data, type Value } from './dataset'
import type { Obs } from './expression'
import { allowOptions, Cursor, type Command } from './syntax'

export function isid(data: Data, command: Command) {
  allowOptions(command, ['missok', 'sort'])
  const keys = varlist(data, command.arguments)
  if (!keys.length) throw new Error('isid 需要键变量。')
  const seen = new Set<string>()
  for (const row of data.rows) {
    const parts = keys.map(key => row[key])
    if (!command.options.has('missok') && parts.some(absentValue)) throw new Error('isid 键包含缺失值。')
    const key = JSON.stringify(parts)
    if (seen.has(key)) throw new Error('isid 键不能唯一识别观测。')
    seen.add(key)
  }
  if (command.options.has('sort')) Object.assign(data, sortedData(data, keys))
  return [{ title: 'Isid', lines: ['Variables uniquely identify the observations'] }]
}

export function recode(data: Data, command: Command, sample: Obs[]) {
  allowOptions(command, [], ['generate', 'gen'])
  if (command.options.has('generate') && command.options.has('gen')) throw new Error('不能重复指定 generate()。')
  const start = command.arguments.findIndex(token => token.kind === 'symbol' && token.text === '(')
  if (start < 1) throw new Error('recode 需要变量与括号中的规则。')
  const cols = varlist(data, command.arguments.slice(0, start))
  if (cols.some(col => isString(data.variables[col]))) throw new Error('recode 需要数值变量。')
  const args = new Cursor(command.arguments.slice(start))
  const rules: { matches: (value: Value) => boolean; value: Value }[] = []
  const labels = Object.create(null) as Record<string, string>
  const special = new Set<string>()
  function number(): number | null {
    if (args.accept('.')) return null
    const sign = args.accept('-') ? -1 : 1
    const token = args.take()
    const value = Number(token.text) * sign
    if (token.kind !== 'number' || !Number.isFinite(value)) throw new Error('recode 需要普通数值或系统缺失值。')
    return value
  }
  while (args.accept('(')) {
    const tests: ((value: Value) => boolean)[] = []
    while (!args.accept('=')) {
      const token = args.peek()?.text
      if (token && ['else', '*', 'nonmissing', 'missing'].includes(token)) {
        args.take()
        const key = token === '*' ? 'else' : token
        if (tests.length || special.has(key)) throw new Error('recode 特殊规则不能重复或与其他匹配值混用。')
        special.add(key)
        tests.push(value => key === 'else' || (key === 'missing' ? numericMissing(value) : !numericMissing(value)))
        args.expect('=')
        break
      }
      if (special.size) throw new Error('recode 特殊规则应在普通规则之后。')
      const min = args.accept('min')
      const left = min ? -Infinity : number()
      if (args.accept('/')) {
        const right = args.accept('max') ? Infinity : number()
        if (compare(left, right) > 0) throw new Error('recode 范围顺序无效。')
        tests.push(value => compare(left, value) <= 0 && compare(value, right) <= 0)
      } else {
        if (min) throw new Error('recode 的 min 必须作为范围下限。')
        tests.push(value => left === value)
      }
    }
    if (!tests.length) throw new Error('recode 规则缺少匹配值。')
    const value = number()
    if (args.peek()?.kind === 'string') {
      const label = args.take().text
      if (value === null || !Number.isInteger(value) || value < -2147483647 || value > 2147483620 ||
        Object.hasOwn(labels, value) || label.includes(String.fromCharCode(0))) throw new Error('recode 值标签需要唯一且有效的整数代码。')
      labels[value] = label
    }
    args.expect(')')
    rules.push({ matches: cell => tests.some(test => test(cell)), value })
  }
  args.done()
  const output = command.options.get('generate') ?? command.options.get('gen')
  const destinations = output?.map(token => {
    if (token.kind !== 'word') throw new Error('generate() 需要新的变量名。')
    assertNew(data, token.text)
    return token.text
  })
  if (destinations && (destinations.length !== cols.length || new Set(destinations).size !== destinations.length)) {
    throw new Error('generate() 需要与源变量数一致且互不重复的变量名。')
  }
  if (Object.keys(labels).length && !destinations) throw new Error('当前 recode 值标签需要 generate()。')
  for (const [index, col] of cols.entries()) {
    const source = data.variables[col]
    const values = sample.map(obs => {
      const original = data.rows[obs.index][col]
      const rule = rules.find(rule => rule.matches(original))
      return rule ? rule.value : original
    })
    let type = source.type
    // Widen rather than rounding a recode result into a smaller storage type.
    if (values.some(value => {
      try { return storeValue(value, type) !== value } catch { return true }
    })) type = 'double'
    if (destinations) {
      const name = destinations[index]
      const field: Data['variables'][number] = { name, type, label: 'RECODE of ' + source.name }
      if (Object.keys(labels).length) {
        const definitions = data.valueLabels ??= {}
        if (Object.hasOwn(definitions, name)) throw new Error('recode 目标同名值标签已存在。')
        Object.defineProperty(definitions, name, { value: { ...labels }, enumerable: true, configurable: true, writable: true })
        field.valueLabel = name
        field.labels = definitions[name]
      }
      data.variables.push(field)
    }
    else {
      if (data.time?.time === source.name || data.time?.panel === source.name) throw new Error('请先清除时间或面板声明，然后重编码声明变量。')
      data.variables[col] = { ...source, type }
      const sorted = data.sorted.indexOf(source.name)
      if (sorted >= 0) data.sorted.splice(sorted)
    }
    if (destinations) data.rows.forEach(row => row.push(null))
    sample.forEach((obs, i) => { data.rows[obs.index][destinations ? data.variables.length - 1 : col] = values[i] })
  }
  return [{ title: 'Recode', lines: [cols.length + ' variables'] }]
}
