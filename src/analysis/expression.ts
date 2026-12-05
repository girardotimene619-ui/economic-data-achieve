import { compare, MAX_DOUBLE, numeric, timeReader, variable, type Data, type Value } from './dataset'
import { Cursor, type Token } from './syntax'

export interface Obs { index: number; position: number; size: number; group?: number }
export type StoredResult = (kind: 'r' | 'e', key: string, obs: Obs) => Value
export interface ExpressionOptions { stored?: StoredResult; runningSum?: boolean }
export type Evaluate = (obs: Obs) => Value
export const truth = (value: Value) => numeric(value) !== 0
const finite = (value: number) => Number.isFinite(value) && Math.abs(value) < MAX_DOUBLE ? value : null
const precedence = new Map([['|', 1], ['&', 2], ['==', 3], ['!=', 3], ['~=', 3], ['<', 4], ['>', 4], ['<=', 4], ['>=', 4], ['+', 5], ['-', 5], ['*', 6], ['/', 6], ['^', 8]])
const math: Record<string, (x: number) => number> = {
  abs: Math.abs, sqrt: Math.sqrt, ln: Math.log, log: Math.log, log10: Math.log10, exp: Math.exp,
  floor: Math.floor, ceil: Math.ceil, int: Math.trunc, sin: Math.sin, cos: Math.cos, tan: Math.tan,
}

function binary(operator: string, left: Value, right: Value): Value {
  if (operator === '&' || operator === '|') return Number(operator === '&' ? truth(left) && truth(right) : truth(left) || truth(right))
  if (['==', '!=', '~=', '<', '>', '<=', '>='].includes(operator)) {
    if ((typeof left === 'string') !== (typeof right === 'string')) throw new Error('无法比较字符串和数值。')
    const cmp = compare(left, right)
    if (operator === '==') return Number(cmp === 0)
    if (operator === '!=' || operator === '~=') return Number(cmp !== 0)
    if (operator === '<') return Number(cmp < 0)
    if (operator === '>') return Number(cmp > 0)
    if (operator === '<=') return Number(cmp <= 0)
    return Number(cmp >= 0)
  }
  if (operator === '+' && typeof left === 'string' && typeof right === 'string') return left + right
  const a = numeric(left), b = numeric(right)
  if (a === null || b === null) return null
  switch (operator) {
    case '+': return finite(a + b)
    case '-': return finite(a - b)
    case '*': return finite(a * b)
    case '/': return finite(a / b)
    case '^': return finite(a ** b)
  }
  throw new Error('未知运算符。')
}

function fn(name: string, args: Evaluate[]): Evaluate {
  if (Object.hasOwn(math, name) && args.length === 1) return obs => {
    const value = numeric(args[0](obs))
    return value === null ? null : finite(math[name](value))
  }
  if (name === 'missing' && args.length) return obs => Number(args.some(arg => {
    const value = arg(obs)
    return value === null || value === ''
  }))
  if (name === 'real' && args.length === 1) return obs => {
    const value = args[0](obs)
    if (typeof value !== 'string') throw new Error('real() 需要字符串。')
    const raw = value.trim()
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ? finite(Number(raw)) : null
  }
  if (name === 'inrange' && args.length === 3) return obs => {
    const [x, low, high] = args.map(arg => numeric(arg(obs)))
    return Number(x !== null && (low === null || x >= low) && (high === null || x <= high))
  }
  if (name === 'inlist' && args.length >= 2) return obs => {
    const first = args[0](obs)
    return Number(args.slice(1).some(arg => compare(first, arg(obs)) === 0))
  }
  if (name === 'cond' && args.length === 3) return obs => truth(args[0](obs)) ? args[1](obs) : args[2](obs)
  if ((name === 'min' || name === 'max') && args.length >= 2) return obs => {
    const values = args.map(arg => numeric(arg(obs))).filter(value => value !== null)
    return values.length ? values.reduce((a, b) => name === 'min' ? Math.min(a, b) : Math.max(a, b)) : null
  }
  throw new Error('不支持的函数或参数数量：' + name + '()。')
}

export function expression(data: Data, tokens: Token[], options: ExpressionOptions = {}): Evaluate {
  const cursor = new Cursor(tokens)
  const temporal = timeReader(data)
  function primary(): Evaluate {
    if (cursor.accept('(')) { const value = parse(1); cursor.expect(')'); return value }
    if (cursor.accept('-')) {
      const value = parse(7)
      return obs => { const result = numeric(value(obs)); return result === null ? null : finite(-result) }
    }
    if (cursor.accept('+')) {
      const value = parse(7)
      return obs => numeric(value(obs))
    }
    if (cursor.accept('!') || cursor.accept('~')) {
      const value = parse(7)
      return obs => Number(!truth(value(obs)))
    }
    if (cursor.accept('.')) return () => null
    const token = cursor.take()
    if (token.kind === 'string') {
      if (/[\0\r\n]/.test(token.text)) throw new Error('不支持含控制字符的命令字符串。')
      return () => token.text
    }
    if (token.kind === 'number') {
      const value = finite(Number(token.text))
      if (value === null) throw new Error('数值常量超出范围。')
      return () => value
    }
    if (token.kind !== 'word') throw new Error('无效的表达式。')
    if (cursor.accept('(')) {
      if (token.text === 'r' || token.text === 'e') {
        const key = cursor.name()
        cursor.expect(')')
        if (!options.stored) throw new Error('此命令不支持引用存储结果。')
        const stored = options.stored, namespace = token.text
        return obs => stored(namespace, key, obs)
      }
      const args: Evaluate[] = []
      if (!cursor.accept(')')) {
        do { args.push(parse(1)) } while (cursor.accept(','))
        cursor.expect(')')
      }
      if (token.text === 'sum' && options.runningSum && args.length === 1) {
        let lastGroup: number | undefined
        let total = 0
        return obs => {
          if (lastGroup !== obs.group) { total = 0; lastGroup = obs.group }
          total += numeric(args[0](obs)) ?? 0
          return finite(total)
        }
      }
      return fn(token.text, args)
    }
    if (token.text === '_n') return obs => obs.position + 1
    if (token.text === '_N') return obs => obs.size
    const time = /^([LFD])(\d*)\.([A-Za-z_]\w*)$/.exec(token.text)
    if (time) {
      const order = Number(time[2] || 1)
      if (!Number.isSafeInteger(order) || order < 1 || order > 100) throw new Error('仅支持 1 到 100 阶的单个时间运算符。')
      variable(data, time[3])
      return obs => temporal(time[3], obs.index, time[1], order)
    }
    const index = variable(data, token.text)
    return obs => data.rows[obs.index][index]
  }
  function parse(level: number): Evaluate {
    let left = primary()
    while (cursor.peek()?.kind === 'symbol') {
      const operator = cursor.peek().text
      const priority = precedence.get(operator)
      if (priority === undefined || priority < level) break
      cursor.take()
      const right = parse(priority + 1)
      const previous = left
      left = obs => binary(operator, previous(obs), right(obs))
    }
    return left
  }
  const evaluate = parse(1)
  cursor.done()
  return evaluate
}
