import { dateFromMonth, mdy, parseYmd, periodFromDate } from './calendar'
import { formatValue, readFormat } from './displayFormat'
import { absentValue, compare, extendedMissing, isString, missingLabel, MAX_DOUBLE, numeric, timeReader, timeTerm, utf8Length, variable, type Data, type Value } from './dataset'
import { matrixNames, matrixScalar, reference, type MatrixLookup } from './matrices'
import { Cursor, type Token } from './syntax'

export interface Obs { index: number; position: number; size: number; group?: number }
export type StoredResult = (kind: 'r' | 'e' | '_b' | '_se' | 'c' | 'scalar', key: string, obs: Obs) => Value
export interface ExpressionOptions { stored?: StoredResult; runningSum?: boolean; random?: () => number; matrix?: MatrixLookup }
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

function textArgument(value: Value, name: string) {
  if (typeof value !== 'string') throw new Error(name + '() 需要字符串参数。')
  return value
}

function stringSlice(text: string, start: number, length: number, unicode: boolean) {
  const characters = unicode ? Array.from(text) : new TextEncoder().encode(text)
  const offset = start > 0 ? start - 1 : characters.length + start
  if (!Number.isInteger(start) || offset < 0 || start === 0 || length < 0) return ''
  const segment = characters.slice(offset, offset + length)
  return Array.isArray(segment) ? segment.join('') : new TextDecoder().decode(segment)
}

function fn(name: string, args: Evaluate[], random?: () => number): Evaluate {
  if (['daily', 'date'].includes(name) && args.length === 2) return obs => {
    const text = textArgument(args[0](obs), name)
    if (textArgument(args[1](obs), name) !== 'YMD') throw new Error(name + '() 当前只支持 YMD 掩码的纯数字日期。')
    if (/[A-Za-z]/.test(text)) throw new Error(name + '() 当前不支持字母月份。')
    return parseYmd(text)
  }
  if (name === 'mdy' && args.length === 3) return obs => {
    const [month, day, year] = args.map(arg => numeric(arg(obs)))
    return month === null || day === null || year === null ? null : mdy(month, day, year)
  }
  if (['ym', 'yq'].includes(name) && args.length === 2) return obs => {
    const [year, period] = args.map(arg => numeric(arg(obs)))
    const width = name === 'ym' ? 12 : 4
    return year !== null && period !== null && Number.isInteger(year) && year >= 100 && year <= 9999 &&
      Number.isInteger(period) && period >= 1 && period <= width ? (year - 1960) * width + period - 1 : null
  }
  if (['dofm', 'mofd', 'qofd'].includes(name) && args.length === 1) return obs => {
    const value = numeric(args[0](obs))
    if (value === null || !Number.isInteger(value)) return null
    return name === 'dofm' ? dateFromMonth(value) : periodFromDate(value, name === 'mofd' ? 1 : 3)
  }
  if (['substr', 'usubstr'].includes(name) && args.length === 3) return obs => {
    const text = textArgument(args[0](obs), name)
    const start = numeric(args[1](obs)), length = numeric(args[2](obs))
    return start === null ? '' : stringSlice(text, start, length ?? Infinity, name === 'usubstr')
  }
  if (name === 'strpos' && args.length === 2) return obs => {
    const text = textArgument(args[0](obs), name), needle = textArgument(args[1](obs), name)
    const position = text.indexOf(needle)
    return !needle || position < 0 ? 0 : utf8Length(text.slice(0, position)) + 1
  }
  if (name === 'subinstr' && args.length === 4) return obs => {
    const text = textArgument(args[0](obs), name), needle = textArgument(args[1](obs), name)
    const substitute = textArgument(args[2](obs), name), limit = numeric(args[3](obs))
    if (!needle || (limit !== null && limit < 1)) return text
    const pieces = text.split(needle)
    return pieces[0] + pieces.slice(1).map((piece, i) => (limit === null || i < Math.floor(limit) ? substitute : needle) + piece).join('')
  }
  if (name === 'string' && args.length === 2) return obs => {
    const value = args[0](obs)
    if (typeof value === 'string') throw new Error('string() 需要数值参数。')
    const format = readFormat([{ kind: 'format', text: textArgument(args[1](obs), name), space: false }])
    return value === null ? '.' : typeof value === 'object' ? missingLabel(value) : String(formatValue(value, format)).trim()
  }
  if (name === 'word' && args.length === 2) return obs => {
    const text = textArgument(args[0](obs), name)
    const position = numeric(args[1](obs))
    const words = text.trim().split(/ +/)
    return position === null || !Number.isInteger(position) || position === 0 ? '' :
      (words.at(position > 0 ? position - 1 : position) ?? '')
  }
  if (name === 'runiform' && !args.length && random) return random
  if (name === 'mod' && args.length === 2) return obs => {
    const x = numeric(args[0](obs)), y = numeric(args[1](obs))
    return x === null || y === null || y === 0 ? null : finite(x - y * Math.floor(x / y))
  }
  if (['strlen', 'ustrlen', 'strtrim', 'strlower', 'strupper'].includes(name) && args.length === 1) return obs => {
    const text = args[0](obs)
    if (typeof text !== 'string') throw new Error(name + '() 需要字符串。')
    if (name === 'strlen') return utf8Length(text)
    if (name === 'ustrlen') return Array.from(text).length
    if (name === 'strtrim') return text.replace(/^ +| +$/g, '')
    return text.replace(/[a-z]/gi, char => name === 'strlower' ? char.toLowerCase() : char.toUpperCase())
  }
  if (Object.hasOwn(math, name) && args.length === 1) return obs => {
    const value = numeric(args[0](obs))
    return value === null ? null : finite(math[name](value))
  }
  if (name === 'missing' && args.length) return obs => Number(args.some(arg => absentValue(arg(obs))))
  if (name === 'real' && args.length === 1) return obs => {
    const value = args[0](obs)
    if (typeof value !== 'string') throw new Error('real() 需要字符串。')
    const raw = value.trim()
    if (/^\.[a-z]$/.test(raw)) return extendedMissing(raw.charCodeAt(1) - 96)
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
  function matrixElement(name: string, close: string): Evaluate {
    const row = parse(1)
    cursor.expect(',')
    const column = parse(1)
    cursor.expect(close)
    if (!options.matrix) throw new Error('此命令不支持索引矩阵。')
    const matrix = options.matrix(name)
    return obs => {
      const coordinate = (value: Value, labels: string[]) => {
        if (typeof value !== 'string') return numeric(value)
        const positions = labels.flatMap((label, i) => label === value ? [i] : [])
        if (positions.length !== 1) throw new Error('矩阵条带名称不存在或不唯一：' + value)
        return positions[0] + 1
      }
      const { rowNames, columnNames } = matrixNames(matrix)
      const i = coordinate(row(obs), rowNames), j = coordinate(column(obs), columnNames)
      return i === null || j === null || !Number.isInteger(i) || !Number.isInteger(j) || i < 1 || j < 1 ||
        i > matrix.rows || j > matrix.columns ? null : finite(matrix.get(i - 1, j - 1))
    }
  }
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
    if (token.kind === 'symbol' && /^\.[a-z]$/.test(token.text)) {
      return () => extendedMissing(token.text.charCodeAt(1) - 96)
    }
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
    if ((token.text === '_b' || token.text === '_se') && cursor.accept('[')) {
      const term: string[] = []
      while (!cursor.accept(']')) {
        const part = cursor.take()
        if (part.kind === 'string' || !/^[A-Za-z_0-9.#]+$/.test(part.text)) throw new Error('无效的模型系数名称。')
        term.push(part.text)
      }
      if (!term.length || !options.stored) throw new Error('需要可访问的模型系数名称。')
      const stored = options.stored, kind = token.text
      return obs => stored(kind, term.join(''), obs)
    }
    if (cursor.accept('(')) {
      if (['det', 'trace'].includes(token.text)) {
        let name = cursor.name()
        if (['r', 'e'].includes(name) && cursor.accept('(')) {
          name = reference(name, cursor.name())
          cursor.expect(')')
        }
        cursor.expect(')')
        if (!options.matrix) throw new Error('此命令不支持矩阵函数。')
        const matrix = options.matrix(name)
        return () => finite(matrixScalar(token.text, matrix))
      }
      if (token.text === 'el') {
        let name = cursor.name()
        if (['r', 'e'].includes(name) && cursor.accept('(')) {
          name = reference(name, cursor.name())
          cursor.expect(')')
        }
        cursor.expect(',')
        return matrixElement(name, ')')
      }
      if (['r', 'e', 'c', 'scalar'].includes(token.text)) {
        const key = cursor.name()
        cursor.expect(')')
        if (!options.stored) throw new Error('此命令不支持引用存储结果。')
        const stored = options.stored, namespace = token.text as 'r' | 'e' | 'c' | 'scalar'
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
      return fn(token.text, args, options.random)
    }
    if (token.text === '_n') return obs => obs.position + 1
    if (token.text === '_N') return obs => obs.size
    const time = timeTerm(token.text)
    if (time) {
      variable(data, time.name)
      return obs => temporal(time.name, obs.index, time.operators)
    }
    if (options.matrix && cursor.accept('[')) return matrixElement(token.text, ']')
    if (!data.variables.some(v => v.name === token.text) && options.stored &&
        !data.variables.some(v => v.name.startsWith(token.text))) {
      const stored = options.stored, name = token.text
      return obs => stored('scalar', name, obs)
    }
    const index = variable(data, token.text)
    if (cursor.accept('[')) {
      const subscript = parse(1)
      cursor.expect(']')
      return obs => {
        const position = numeric(subscript(obs))
        if (position === null || !Number.isInteger(position) || position < 1 || position > obs.size) {
          return isString(data.variables[index]) ? '' : null
        }
        return data.rows[obs.index - obs.position + position - 1][index]
      }
    }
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
