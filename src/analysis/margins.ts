import { numeric } from './dataset'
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
      while (!cursor.accept(')')) numbers.push(readNumber())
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

export function margins(model: Model, command: Command): Result {
  allowOptions(command, [], ['dydx', 'level', 'at'])
  if (!['logit', 'probit', 'regress'].includes(model.method) || !model.unitWeights) {
    throw new Error('当前 margins 支持无权 regress、logit 和 probit。')
  }
  const geometry = model.marginal
  const option = command.options.get('dydx'), at = command.options.get('at')
  const requestsCounterfactual = option || at || command.arguments.length > 0
  if (!geometry && requestsCounterfactual) throw new Error('暂不支持时间算符或同变量混用因子与连续项的反事实 margins。')
  if (geometry && model.omitted?.length && requestsCounterfactual &&
      (geometry.interactions.some(term => term.length > 1) || [...geometry.variables.values()].some(v => v.levels))) {
    throw new Error('因子或交互模型存在省略项，反事实边际量的可估性尚未支持。')
  }
  const variables = geometry ? new Map([...geometry.variables].filter(([name]) => !model.omitted?.includes(name))) : new Map()
  const scenarios = scenariosAt(at ?? [], variables).flatMap(scenario => factorMargins(command.arguments, variables, scenario))
  const effects = effectsFor(option, variables)
  if (scenarios.length * effects.length > 256) throw new Error('margins 最多支持 256 项估计。')
  const level = confidence(command), k = model.names.length
  const dot = (row: number[]) => row.reduce((sum, value, i) => sum + value * model.coefficients[i], 0)
  const observed = requestsCounterfactual && geometry ? model.sample.map(index =>
    new Map([...variables].map(([name, variable]) => [name, numeric(variable.read(index))!]))) : undefined

  function average(settings: Settings, derivative?: string) {
    let estimate = 0
    const gradient = Array<number>(k).fill(0)
    for (let i = 0; i < model.sample.length; i++) {
      const { row, slope } = observed ? designAt(geometry!.columns, observed[i], settings, derivative) : { row: model.design[i], slope: [] }
      const eta = dot(row)
      const probit = model.method === 'probit'
      const binary = model.method !== 'regress'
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
    const n = model.sample.length
    return { estimate: estimate / n, gradient: gradient.map(value => value / n) }
  }

  const calculated = scenarios.flatMap(scenario => effects.map(effect => {
    const label = [scenario.label, effect.label].filter(Boolean).join(' · ') || '_cons'
    if (!effect.contrast) return { label, ...average(scenario.values, effect.derivative) }
    const { name, level, base } = effect.contrast
    const changed = average(new Map([...scenario.values, [name, level]]))
    const reference = average(new Map([...scenario.values, [name, base]]))
    return { label, estimate: changed.estimate - reference.estimate,
      gradient: changed.gradient.map((value, j) => value - reference.gradient[j]) }
  }))
  const jacobian = new Matrix(calculated.map(row => row.gradient))
  const covariance = jacobian.mmul(new Matrix(model.covariance)).mmul(jacobian.transpose())
  const fitted = calculated.map(({ estimate }, i) => ({ estimate, ...inference(estimate, covariance.get(i, i), level, model.df) }))
  const table = fitted.map(value => [value.estimate, value.se, value.stat, value.p, value.lower, value.upper])
  const extra = [model.df ?? null, critical(level, model.df), 0]
  return {
    title: option ? 'Average marginal effects' : 'Predictive margins',
    lines: ['Number of obs = ' + model.n, 'Delta-method standard errors',
      ...(effects.some(effect => effect.contrast) ? ['Factor effects are discrete changes from the base level.'] : [])],
    headers: ['Variable', option ? 'dy/dx' : 'Margin', 'Std. err.', model.df === undefined ? 'z' : 't', 'p', '[' + level + '% conf.', 'interval]'],
    rows: calculated.map(({ label }, i) => [label, ...table[i]]),
    numeric: fitted,
    returned: { N: model.n, level, cmd: 'margins', est_cmd: model.method, vce: 'delta' },
    matrices: { b: [fitted.map(value => value.estimate)], V: covariance.to2DArray(), Jacobian: jacobian.to2DArray(),
      table: Array.from({ length: 9 }, (_, i) => table.map(row => i < 6 ? row[i] : extra[i - 6])) },
  }
}
