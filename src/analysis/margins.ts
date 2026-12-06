import { absentValue, compare, numeric, variable, type Value } from './dataset'
import type { MarginalDesign } from './design'
import { Matrix } from './linearAlgebra'
import { confidence, inference, type Model } from './models'
import { critical, normalCdf, normalDensity, type Result } from './results'
import { allowOptions, Cursor, type Command, type Token } from './syntax'

type Settings = Map<string, number>
type Scenario = { label: string; values: Settings }
type Effect = { label: string; derivative?: string; contrast?: { name: string; base: number; level: number } }

function scenariosAt(tokens: Token[], variables: MarginalDesign['variables']): Scenario[] {
  const cursor = new Cursor(tokens)
  const used = new Set<string>()
  let scenarios: Scenario[] = [{ label: '', values: new Map() }]
  const readNumber = () => {
    const sign = cursor.accept('-') ? -1 : (cursor.accept('+'), 1)
    const token = cursor.take(), value = sign * Number(token.text)
    if (token.kind !== 'number' || !Number.isFinite(value)) throw new Error('at() 需要有限的数值。')
    return value
  }
  while (cursor.peek()) {
    const name = cursor.name()
    const variable = variables.get(name)
    if (!variable || used.has(name)) throw new Error('at() 的变量无效或重复：' + name)
    used.add(name)
    cursor.expect('=')
    const numbers: number[] = []
    if (cursor.accept('(')) {
      while (!cursor.accept(')')) {
        const first = readNumber()
        numbers.push(first)
        if (cursor.accept('(')) {
          const step = readNumber()
          cursor.expect(')')
          const last = readNumber()
          if (!step || (last - first) / step < 0) throw new Error('at() 数值范围与步长无效。')
          const count = Math.floor((last - first) / step + 1e-12)
          if (numbers.length + count > 256) throw new Error('at() 最多支持 256 个取值。')
          for (let i = 1; i <= count; i++) numbers.push(first + i * step)
        }
      }
    } else numbers.push(readNumber())
    if (!numbers.length || scenarios.length * numbers.length > 256) throw new Error('at() 需要数值，最多支持 256 个场景。')
    if (variable.levels && numbers.some(value => !variable.levels!.includes(value))) throw new Error('at() 指定的因子水平未在估计样本中出现：' + name)
    scenarios = scenarios.flatMap(scenario => numbers.map(value => ({
      label: [scenario.label, name + '=' + value].filter(Boolean).join(' '), values: new Map([...scenario.values, [name, value]]),
    })))
  }
  return scenarios
}

function factorMargins(tokens: Token[], variables: MarginalDesign['variables'], scenario: Scenario): Scenario[] {
  if (!tokens.length) return [scenario]
  const cursor = new Cursor(tokens)
  const scenarios: Scenario[] = []
  function factor() {
    const token = cursor.take(), name = token.text.replace(/^i\./, '')
    if (token.kind !== 'word' || !variables.get(name)?.levels) throw new Error('margins 需要模型中的分类变量：' + name)
    if (scenario.values.has(name)) throw new Error('marginlist 与 at() 中重复指定分类变量：' + name)
    return name
  }
  while (cursor.peek()) {
    const names = [factor()]
    while (cursor.accept('#')) names.push(factor())
    if (new Set(names).size !== names.length) throw new Error('margins 的交互列表有重复分类变量。')
    let cells: Scenario[] = [scenario]
    for (const name of names) {
      const levels = variables.get(name)!.levels!
      if (cells.length * levels.length + scenarios.length > 256) throw new Error('margins 最多支持 256 个分类组合。')
      cells = cells.flatMap(cell => levels.map(level => ({
        label: [cell.label, level + '.' + name].filter(Boolean).join(' · '), values: new Map([...cell.values, [name, level]]),
      })))
    }
    scenarios.push(...cells)
  }
  return scenarios
}

function effectsFor(option: Token[] | null | undefined, variables: MarginalDesign['variables']): Effect[] {
  if (!option) return [{ label: '' }]
  const cursor = new Cursor(option)
  const names: string[] = []
  if (cursor.accept('*')) { cursor.done(); names.push(...variables.keys()) }
  else while (cursor.peek()) names.push(cursor.name())
  const effects: Effect[] = []
  for (const name of new Set(names)) {
    const variable = variables.get(name)
    if (!variable) throw new Error('dydx() 需要模型中的变量：' + name)
    if (!variable.levels) effects.push({ derivative: name, label: name })
    else for (const level of variable.levels) {
      if (level !== variable.base) effects.push({ label: level + '.' + name, contrast: { name, base: variable.base!, level } })
    }
  }
  if (!effects.length) throw new Error('没有可计算的边际效应。')
  return effects
}

function designAt(parts: MarginalDesign['columns'], observed: Settings, settings: Settings, derivative?: string) {
  const read = (source: string) => settings.get(source) ?? observed.get(source)!
  const row: number[] = [], slope: number[] = []
  for (const column of parts) {
    let value = 1, d = 0
    for (const term of column) {
      const input = read(term.source)
      const factor = term.level === undefined ? input : Number(input === term.level)
      if (derivative !== undefined) d = d * factor + (term.source === derivative && term.level === undefined ? value : 0)
      value *= factor
    }
    row.push(value)
    if (derivative !== undefined) slope.push(d)
  }
  return { row, slope }
}

export function margins(model: Model, command: Command, selected: number[] = model.sample): Result {
  allowOptions(command, ['atmeans', 'post'], ['dydx', 'level', 'at', 'over', 'predict', 'pwcompare'])
  const optionName = (key: string) => {
    const tokens = command.options.get(key)
    if (!tokens) return undefined
    const args = new Cursor(tokens)
    const name = args.name()
    args.done()
    return name
  }
  const over = optionName('over'), predict = optionName('predict'), pwcompare = optionName('pwcompare')
  const atmeans = command.options.has('atmeans')
  if (predict && predict !== 'xb') throw new Error('当前 margins 的 predict() 仅支持 xb。')
  if (pwcompare && pwcompare !== 'effects') throw new Error('当前 margins 仅支持 pwcompare(effects)。')
  if (pwcompare && command.options.has('post')) throw new Error('当前 margins 暂不支持 pwcompare(effects) 与 post 组合。')
  if (!['logit', 'probit', 'regress'].includes(model.method) || !model.unitWeights) {
    throw new Error('当前 margins 支持无权 regress、logit 和 probit。')
  }
  const geometry = model.marginal
  const option = command.options.get('dydx'), at = command.options.get('at')
  const requestsCounterfactual = option || at || atmeans || command.arguments.length > 0
  if (!geometry && requestsCounterfactual) throw new Error('暂不支持时间算符或同变量混用因子与连续项的反事实 margins。')
  if (geometry && model.omitted?.length && requestsCounterfactual &&
      (geometry.interactions.some(term => term.length > 1) || [...geometry.variables.values()].some(v => v.levels))) {
    throw new Error('因子或交互模型存在省略项，反事实边际量的可估性尚未支持。')
  }
  const variables = geometry ? new Map([...geometry.variables].filter(([name]) => !model.omitted?.includes(name))) : new Map()
  const scenarios = scenariosAt(at ?? [], variables).flatMap(scenario => factorMargins(command.arguments, variables, scenario))
  const effects = effectsFor(option, variables)
  if (scenarios.length * effects.length > 256) throw new Error('margins 最多支持 256 项估计。')
  if (atmeans && [...variables.values()].some(v => v.levels)) throw new Error('当前 atmeans 仅支持连续变量模型。')
  if (pwcompare && (option || !command.arguments.length || at || over)) throw new Error('当前 pwcompare(effects) 仅支持简单分类预测边际。')
  const allowed = new Set(selected)
  const usable = model.sample.flatMap((index, position) => allowed.has(index) ? [position] : [])
  const subgroups = new Map<Value, number[]>()
  if (over) {
    const col = variable(model.data, over)
    for (const position of usable) {
      const key = model.data.rows[model.sample[position]][col]
      if (absentValue(key)) continue
      const members = subgroups.get(key) ?? []
      members.push(position)
      subgroups.set(key, members)
    }
  } else subgroups.set('', usable)
  const size = [...subgroups.values()].reduce((sum, group) => sum + group.length, 0)
  if (!size) throw new Error('没有满足条件的估计样本。')
  if (scenarios.length * effects.length * subgroups.size > 256) throw new Error('margins 最多支持 256 项估计。')
  const level = confidence(command), k = model.names.length
  const dot = (row: number[]) => row.reduce((sum, value, i) => sum + value * model.coefficients[i], 0)
  const observed = requestsCounterfactual && geometry ? model.sample.map(index =>
    new Map([...variables].map(([name, variable]) => [name, numeric(variable.read(index))!]))) : undefined

  function average(settings: Settings, positions: number[], derivative?: string) {
    const means = new Map<string, number>()
    if (atmeans) for (const name of variables.keys()) {
      means.set(name, positions.reduce((sum, i) => sum + observed![i].get(name)!, 0) / positions.length)
    }
    const domain = atmeans ? positions.slice(0, 1) : positions
    let estimate = 0
    const gradient = Array<number>(k).fill(0)
    for (const i of domain) {
      const { row, slope } = observed ? designAt(geometry!.columns, atmeans ? means : observed[i], settings, derivative) : { row: model.design[i], slope: [] }
      const eta = dot(row)
      const probit = !predict && model.method === 'probit'
      const binary = !predict && model.method !== 'regress'
      const p = probit ? normalCdf(eta) : binary ? 1 / (1 + Math.exp(-eta)) : eta
      const d = probit ? normalDensity(eta) : binary ? p * (1 - p) : 1
      if (!derivative) {
        estimate += p
        for (let j = 0; j < k; j++) gradient[j] += d * row[j]
      } else {
        const dd = probit ? -eta * d : binary ? d * (1 - 2 * p) : 0
        const deta = dot(slope)
        estimate += d * deta
        for (let j = 0; j < k; j++) gradient[j] += dd * deta * row[j] + d * slope[j]
      }
    }
    const n = domain.length
    return { estimate: estimate / n, gradient: gradient.map(value => value / n) }
  }

  const contrast = (changed: { estimate: number; gradient: number[] }, base: typeof changed, label: string) =>
    ({ label, estimate: changed.estimate - base.estimate, gradient: changed.gradient.map((value, j) => value - base.gradient[j]) })
  let calculated = [...subgroups.entries()].sort(([a], [b]) => compare(a, b)).flatMap(([key, positions]) =>
    scenarios.flatMap(scenario => effects.map(effect => {
      const label = [over ? over + '=' + key : '', scenario.label, effect.label].filter(Boolean).join(' · ') || '_cons'
      if (!effect.contrast) return { label, ...average(scenario.values, positions, effect.derivative) }
      const { name, level, base } = effect.contrast
      return contrast(average(new Map([...scenario.values, [name, level]]), positions),
        average(new Map([...scenario.values, [name, base]]), positions), label)
    })))
  if (pwcompare) {
    if (calculated.length < 2 || calculated.length * (calculated.length - 1) / 2 > 256) {
      throw new Error('pwcompare(effects) 需要至少两个水平，且最多支持 256 个比较。')
    }
    calculated = calculated.flatMap((a, i) => calculated.slice(0, i).map(b => contrast(a, b, a.label + ' vs ' + b.label)))
  }
  const jacobian = new Matrix(calculated.map(row => row.gradient))
  const covariance = jacobian.mmul(new Matrix(model.covariance)).mmul(jacobian.transpose())
  const fitted = calculated.map(({ estimate }, i) => ({ estimate, ...inference(estimate, covariance.get(i, i), level, model.df) }))
  const table = fitted.map(value => [value.estimate, value.se, value.stat, value.p, value.lower, value.upper])
  const extra = [model.df ?? null, critical(level, model.df), 0]
  const dimension = !over && !option && !pwcompare && !command.arguments.length &&
    scenarios.length > 1 && scenarios.every(scenario => scenario.values.size === 1) ?
    scenarios[0].values.keys().next().value : undefined
  const points = dimension ? scenarios.map((scenario, i) => ({
    x: scenario.values.get(dimension)!, estimate: fitted[i].estimate, lower: fitted[i].lower, upper: fitted[i].upper,
  })) : []
  const plot = dimension && points.every(point => point.lower !== null && point.upper !== null)
    ? { field: dimension, level, points: points.map(point => ({ ...point, lower: point.lower!, upper: point.upper! })) } : undefined
  return {
    title: option ? 'Average marginal effects' : 'Predictive margins',
    lines: ['Number of obs = ' + size, 'Delta-method standard errors',
      ...(effects.some(effect => effect.contrast) ? ['Factor effects are discrete changes from the base level.'] : [])],
    headers: ['Variable', option ? 'dy/dx' : 'Margin', 'Std. err.', model.df === undefined ? 'z' : 't', 'p', '[' + level + '% conf.', 'interval]'],
    rows: calculated.map(({ label }, i) => [label, ...table[i]]),
    ...(plot ? { plot } : {}),
    numeric: fitted,
    returned: { N: size, level, cmd: 'margins', est_cmd: model.method, vce: 'delta' },
    matrices: { b: [fitted.map(value => value.estimate)], V: covariance.to2DArray(), Jacobian: jacobian.to2DArray(),
      table: Array.from({ length: 9 }, (_, i) => table.map(row => i < 6 ? row[i] : extra[i - 6])) },
  }
}
