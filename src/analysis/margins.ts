import { confidence, inference, type Model } from './models'
import type { Result } from './results'
import { normalCdf, normalDensity } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

export function margins(model: Model, command: Command): Result {
  allowOptions(command, [], ['dydx', 'level', 'at'])
  new Cursor(command.arguments).done()
  if (!['logit', 'probit', 'regress'].includes(model.method) || !model.unitWeights) {
    throw new Error('当前 margins 支持无权 regress、logit 和 probit。')
  }
  const level = confidence(command)
  const option = command.options.get('dydx')
  const k = model.names.length
  const probit = model.method === 'probit'
  const binary = model.method !== 'regress'
  const terms: number[] = []
  if (option) {
    if (model.names.some(name => name.includes('.') || name.includes('#'))) {
      throw new Error('dydx() 暂不支持分类、时间序列或交互模型项。')
    }
    if (option.length === 1 && option[0].text === '*') {
      terms.push(...model.names.flatMap((name, index) => name === '_cons' ? [] : [index]))
    } else {
      const cursor = new Cursor(option)
      while (cursor.peek()) {
        const variable = cursor.name()
        const at = model.names.indexOf(variable)
        if (at < 0 || variable === '_cons') throw new Error('dydx() 需要模型中的普通连续变量。')
        if (!terms.includes(at)) terms.push(at)
      }
    }
    if (!terms.length) throw new Error('当前模型没有可用的连续变量。')
  }
  const at = command.options.get('at')
  let scenarios: { label: string; values: Map<number, number> }[] = [{ label: '', values: new Map() }]
  if (at) {
    if (model.names.some(name => name.includes('.') || name.includes('#'))) throw new Error('at() 暂仅支持普通连续变量的模型。')
    const cursor = new Cursor(at)
    const used = new Set<number>()
    const value = () => {
      const sign = cursor.accept('-') ? -1 : (cursor.accept('+'), 1)
      const token = cursor.take()
      const number = sign * Number(token.text)
      if (token.kind !== 'number' || !Number.isFinite(number)) throw new Error('at() 需要有限的数值；区间缩写暂未支持。')
      return number
    }
    while (cursor.peek()) {
      const name = cursor.name()
      const col = model.names.indexOf(name)
      if (col < 0 || name === '_cons' || used.has(col)) throw new Error('at() 的变量无效或重复：' + name)
      used.add(col)
      cursor.expect('=')
      const numbers: number[] = []
      if (cursor.accept('(')) {
        while (!cursor.accept(')')) numbers.push(value())
      } else numbers.push(value())
      if (!numbers.length || scenarios.length * numbers.length > 256) throw new Error('at() 需要数值，最多支持 256 个场景。')
      scenarios = scenarios.flatMap(scenario => numbers.map(number => ({
        label: [scenario.label, name + '=' + number].filter(Boolean).join(' '), values: new Map([...scenario.values, [col, number]]),
      })))
    }
  }
  const evaluate = (row: number[]) => {
    const eta = row.reduce((total, value, index) => total + value * model.coefficients[index], 0)
    const p = probit ? normalCdf(eta) : binary ? 1 / (1 + Math.exp(-eta)) : eta
    const d = probit ? normalDensity(eta) : binary ? p * (1 - p) : 1
    const dd = probit ? -eta * d : binary ? d * (1 - 2 * p) : 0
    return { row, p, d, dd }
  }
  const calculate = (rows: ReturnType<typeof evaluate>[], term?: number) => {
    const average = (fn: (item: typeof rows[number]) => number) => rows.reduce((sum, item) => sum + fn(item), 0) / rows.length
    const effect = term === undefined ? average(item => item.p) : model.coefficients[term] * average(item => item.d)
    const gradient = Array.from({ length: k }, (_, col) => average(item => term === undefined
      ? item.d * item.row[col] : model.coefficients[term] * item.dd * item.row[col] + (term === col ? item.d : 0)))
    const variance = model.covariance.reduce((sum, row, i) =>
      sum + gradient[i] * row.reduce((dot, item, j) => dot + item * gradient[j], 0), 0)
    return { estimate: effect, ...inference(effect, variance, level, model.df) }
  }
  const values = scenarios.flatMap(scenario => {
    const rows = model.design.map(row => evaluate(scenario.values.size ? row.map((value, col) => scenario.values.get(col) ?? value) : row))
    return (option ? terms : [undefined]).map(term => ({ label: [scenario.label, term === undefined ? (scenario.label ? '' : '_cons') : model.names[term]].filter(Boolean).join(' · '),
      value: calculate(rows, term) }))
  })
  return { title: option ? 'Average marginal effects' : 'Predictive margins', lines: ['Number of obs = ' + model.n, 'Delta-method standard errors'],
    headers: ['Variable', option ? 'dy/dx' : 'Margin', 'Std. err.', model.df === undefined ? 'z' : 't', 'p', '[' + level + '% conf.', 'interval]'],
    rows: values.map(({ label, value }) => [label, value.estimate, value.se, value.stat, value.p, value.lower, value.upper]),
    numeric: values.map(item => item.value),
  }
}
