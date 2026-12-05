import { isString, numeric, timeReader, variable, type Data, type Value } from './dataset'
import { Cursor, type Token } from './syntax'

interface Term { base?: number; source: string; name: string; explicit: boolean; kind: 'continuous' | 'factor'; read: (index: number) => Value }

function factorTerm(data: Data, cursor: Cursor, temporal: ReturnType<typeof timeReader>): Term {
  const token = cursor.take()
  if (token.kind !== 'word') throw new Error('模型变量语法无效：' + token.text)
  const raw = token.text
  const dotted = /^(i|c|ib\d+)\.([a-zA-Z_]\w*)$/.exec(raw)
  const time = /^([LFD])(\d*)\.([a-zA-Z_]\w*)$/.exec(raw)
  const index = variable(data, dotted?.[2] ?? time?.[3] ?? raw)
  const name = data.variables[index].name
  if (isString(data.variables[index])) throw new Error('模型变量 ' + name + ' 必须是数值型。')
  if (time) {
    const order = Number(time[2] || 1)
    if (!Number.isSafeInteger(order) || order < 1 || order > 100) throw new Error('时间运算符阶数超出支持范围。')
    return { source: name, name: time[1] + (order === 1 ? '' : order) + '.' + name, kind: 'continuous', explicit: true, read: row => temporal(name, row, time[1], order) }
  }
  const base = dotted?.[1].startsWith('ib') ? Number(dotted[1].slice(2)) : undefined
  return { source: name, name, base, explicit: dotted !== null, kind: dotted?.[1].startsWith('i') ? 'factor' : 'continuous', read: row => data.rows[row][index] }
}

export function designTerms(data: Data, tokens: Token[]) {
  const cursor = new Cursor(tokens)
  const temporal = timeReader(data)
  const interactions: Term[][] = []
  const identities = new Set<string>()
  const include = (parts: Term[]) => {
    const key = parts.map(term => term.kind + ':' + term.name).join('#')
    if (!identities.has(key)) { identities.add(key); interactions.push(parts) }
  }
  while (cursor.peek()) {
    const first = factorTerm(data, cursor, temporal)
    const parts = [first]
    let operator: '#' | '##' | undefined
    while (cursor.peek()?.text === '#' || cursor.peek()?.text === '##') {
      const next = cursor.take().text as '#' | '##'
      if (operator && operator !== next) throw new Error('同一项中混用 # 和 ## 暂未支持。')
      operator = next
      parts.push(factorTerm(data, cursor, temporal))
    }
    if (operator) for (const term of parts) {
      if (!term.explicit) term.kind = 'factor'
    }
    if (parts.length > 4) throw new Error('当前支持至多四项的交互。')
    if (operator === '##') {
      for (let degree = 1; degree <= parts.length; degree++) {
        for (let mask = 1; mask < (1 << parts.length); mask++) {
          const subset = parts.filter((_, index) => mask & (1 << index))
          if (subset.length === degree) include(subset)
        }
      }
    } else include(parts)
  }
  const bases = new Map<string, number | undefined>()
  for (const term of interactions.flat().filter(term => term.kind === 'factor')) {
    if (bases.has(term.name) && bases.get(term.name) !== term.base) throw new Error('同一因子暂不支持混用不同基准：' + term.name)
    bases.set(term.name, term.base)
  }
  for (const parts of interactions) {
    if (parts.length > 1 && parts.some(part => part.kind === 'factor') &&
      !parts.every(part => identities.has(part.kind + ':' + part.name))) {
      throw new Error('分类交互项需要同时指定主效应。请使用 ##，或显式加入主效应。')
    }
  }
  return interactions
}

export function response(data: Data, token: Token) {
  if (token.kind !== 'word') throw new Error('请选择有效的因变量。')
  const item = factorTerm(data, new Cursor([token]), timeReader(data))
  if (item.kind === 'factor') throw new Error('因变量不能使用 i. 前缀。')
  return item
}

interface DesignComponent { source: string; level?: number }
interface DesignColumn { name: string; at: (row: number) => number; factor: boolean; parts: DesignComponent[] }

export interface MarginalDesign {
  variables: Map<string, { read: Term['read']; levels?: number[]; base?: number }>
  columns: DesignComponent[][]
  interactions: string[][]
}

export function marginalDesign(terms: Term[][], columns: DesignColumn[], sample: number[]): MarginalDesign | undefined {
  const variables: MarginalDesign['variables'] = new Map()
  for (const term of terms.flat()) {
    if (term.name !== term.source) return undefined
    const existing = variables.get(term.source)
    if (existing) {
      if (Boolean(existing.levels) !== (term.kind === 'factor')) return undefined
      continue
    }
    if (term.kind === 'continuous') variables.set(term.source, { read: term.read })
    else {
      const levels = [...new Set(sample.map(row => numeric(term.read(row))!))].sort((a, b) => a - b)
      variables.set(term.source, { read: term.read, levels, base: term.base ?? levels[0] })
    }
  }
  return { variables, columns: columns.map(col => col.parts), interactions: terms.map(parts => parts.map(term => term.source)) }
}
export function modelColumns(terms: Term[][], sample: number[], intercept = true) {
  const expanded = new Map<string, DesignColumn[]>()
  const read = (term: Term) => {
    const key = term.kind + ':' + term.name
    const cached = expanded.get(key)
    if (cached) return cached
    let columns: DesignColumn[]
    if (term.kind === 'continuous') columns = [{ name: term.name, at: row => numeric(term.read(row))!, factor: false, parts: [{ source: term.source }] }]
    else {
      if (!intercept) throw new Error('分类变量与 noconstant 同用的基准规则暂未支持。')
      const values = [...new Set(sample.map(row => numeric(term.read(row))!))].sort((a, b) => a - b)
      if (values.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error('因子变量需要非负整数编码。')
      const base = term.base ?? values[0]
      if (!values.includes(base)) throw new Error('估计样本中没有指定的因子基准级：' + base + '.' + term.name)
      columns = values.filter(value => value !== base).map(value => ({ name: value + '.' + term.name, at: row => Number(term.read(row) === value), factor: true, parts: [{ source: term.source, level: value }] }))
    }
    expanded.set(key, columns)
    return columns
  }
  const columns = terms.flatMap(parts => {
    const groups = parts.map(term => {
      const items = read(term)
      return parts.length > 1 && term.kind === 'continuous'
        ? items.map(column => ({ ...column, name: 'c.' + column.name })) : items
    })
    return groups.reduce<DesignColumn[]>((left, right, index) => index === 0 ? right :
      left.flatMap(a => right.map(b => ({ name: a.name + '#' + b.name, at: row => a.at(row) * b.at(row), factor: a.factor || b.factor, parts: [...a.parts, ...b.parts] }))), [])
  })
  if (intercept) columns.push({ name: '_cons', at: () => 1, factor: false, parts: [] })
  if (!columns.length) throw new Error('模型没有可估计的回归项。')
  if (columns.length > 512) throw new Error('设计矩阵超过 512 列。请缩小模型。')
  return columns
}

export function complete(terms: Term[][], row: number) {
  return terms.every(parts => parts.every(term => numeric(term.read(row)) !== null))
}
