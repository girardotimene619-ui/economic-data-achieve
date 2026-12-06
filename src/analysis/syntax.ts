export type Token = { kind: 'word' | 'number' | 'string' | 'symbol' | 'format'; text: string; space?: boolean }

const aliases: Record<string, string> = {
  des: 'describe', desc: 'describe', d: 'describe', codeb: 'codebook', l: 'list', li: 'list',
  gen: 'generate', g: 'generate', rep: 'replace', ren: 'rename', su: 'summarize', sum: 'summarize',
  summ: 'summarize', tab: 'tabulate', ta: 'tabulate', corr: 'correlate', cor: 'correlate',
  reg: 'regress', regr: 'regress', regre: 'regress', regres: 'regress', pred: 'predict', est: 'estimates',
}
const commands = new Set([
  'describe', 'codebook', 'list', 'count', 'generate', 'replace', 'rename', 'drop', 'keep', 'egen',
  'sort', 'gsort', 'reshape', 'destring', 'tostring', 'encode', 'decode', 'misstable', 'summarize', 'tabstat',
  'tabulate', 'correlate', 'pwcorr', 'ttest', 'prtest', 'spearman', 'ktau', 'signrank', 'regress', 'estat', 'predict', 'test', 'testparm', 'lincom',
  'logit', 'logistic', 'probit', 'poisson', 'glm', 'var', 'varstable', 'vargranger', 'dfuller', 'bootstrap', 'jackknife', 'margins', 'marginsplot', 'xtreg', 'xtset', 'tsset', 'areg', 'ivregress', 'estimates', 'set', 'local', 'global',
  'preserve', 'restore', 'collapse', 'duplicates', 'assert', 'newey', 'ranksum', 'anova', 'oneway', 'xtsum', 'xttest0', 'hausman', 'return', 'ereturn', 'display', 'format', 'label', 'order', 'isid', 'recode', 'save', 'use', 'merge', 'append', 'scalar', 'matrix',
])
export const commandNames = [...commands]
export const isName = (name: string) => /^[a-zA-Z_][a-zA-Z_0-9]{0,31}$/.test(name)
export const reservedNames = new Set(['_n', '_N', '_all', '_rc', '_b', '_se', '_cons', '_skip', 'if', 'in', 'using', 'with', 'byte', 'int', 'long', 'float', 'double', 'strL'])
export const isVariableName = (name: string) => isName(name) && !reservedNames.has(name) && !/^str\d+$/.test(name)

export function lex(input: string): Token[] {
  const tokens: Token[] = []
  let position = 0
  while (position < input.length) {
    const rest = input.slice(position)
    const space = position > 0 && /\s/.test(input[position - 1])
    const whitespace = /^\s+/.exec(rest)
    if (whitespace) { position += whitespace[0].length; continue }
    if (rest.startsWith('//')) break
    const string = /^"([^"\r\n]*)"/.exec(rest)
    if (string) { tokens.push({ kind: 'string', text: string[1], space }); position += string[0].length; continue }
    const format = /^%(?:t[dqm]\b|-?\d+\.\d+[A-Za-z]+)/.exec(rest)
    const word = /^[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_][A-Za-z_0-9]*)*/.exec(rest)
    const missing = /^\.[a-z]\b/.exec(rest)
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest)
    const symbol = /^(?:##|==|!=|~=|<=|>=|\(|\)|\[|\]|,|:|\/|\\|'|[.?+*^=#<>!~&|-])/.exec(rest)
    const token = format ? { kind: 'format' as const, text: format[0] } : word ? { kind: 'word' as const, text: word[0] } :
      missing ? { kind: 'symbol' as const, text: missing[0] } : number ? { kind: 'number' as const, text: number[0] } : symbol ? { kind: 'symbol' as const, text: symbol[0] } : undefined
    if (!token) throw new Error('无法识别语法，位置 ' + (position + 1) + '。')
    position += token.text.length
    tokens.push({ ...token, space })
  }
  return tokens
}

export class Cursor {
  index = 0
  constructor(readonly tokens: Token[]) {}
  peek() { return this.tokens[this.index] }
  take() { const token = this.peek(); if (!token) throw new Error('命令不完整。'); this.index++; return token }
  accept(text: string) {
    const token = this.peek()
    if (!token || token.kind === 'string' || token.text !== text) return false
    this.index++
    return true
  }
  expect(text: string) { if (!this.accept(text)) throw new Error('预期 ' + text + '。') }
  name() {
    const token = this.take()
    if (token.kind !== 'word' || !isName(token.text)) throw new Error('无效名称 ' + token.text + '。')
    return token.text
  }
  integer() {
    const negative = this.accept('-')
    const token = this.take()
    const value = Number(token.text) * (negative ? -1 : 1)
    if (token.kind !== 'number' || !Number.isSafeInteger(value)) throw new Error('预期整数。')
    return value
  }
  done() { if (this.peek()) throw new Error('不支持或意外的参数 ' + this.peek().text + '。') }
}

export interface Command {
  name: string
  arguments: Token[]
  condition?: Token[]
  range?: Token[]
  weight?: Token[]
  options: Map<string, Token[] | null>
  by?: { keys: string[]; order: string[]; sort: boolean }
}

function sections(tokens: Token[], wanted: string[]) {
  const parts = new Map<string, Token[]>([['args', []]])
  let current = 'args'
  let depth = 0
  for (const [index, token] of tokens.entries()) {
    const weight = token.text === '[' && tokens[index + 1]?.kind === 'word' && tokens[index + 2]?.text === '='
    if ((token.text !== '[' || weight) && !depth && token.kind !== 'string' && wanted.includes(token.text)) {
      if (parts.has(token.text)) throw new Error('重复的命令限定 ' + token.text + '。')
      current = token.text
      parts.set(current, [])
      if (current !== '[') continue
    }
    if (token.kind !== 'string') {
      if (['(', '['].includes(token.text)) depth++
      if ([')', ']'].includes(token.text)) depth--
      if (depth < 0) throw new Error('括号未配对。')
    }
    parts.get(current)!.push(token)
  }
  if (depth) throw new Error('括号未配对。')
  for (const [name, part] of parts) if (name !== 'args' && !part.length) throw new Error('缺少 ' + name + ' 的参数。')
  return parts
}

function readOptions(tokens: Token[]) {
  const options = new Map<string, Token[] | null>()
  const cursor = new Cursor(tokens)
  while (cursor.peek()) {
    const name = cursor.name()
    if (options.has(name)) throw new Error('重复的选项 ' + name + '。')
    let value: Token[] | null = null
    if (cursor.accept('(')) {
      value = []
      let depth = 1
      while (depth) {
        const token = cursor.take()
        if (token.kind === 'symbol' && token.text === '(') depth++
        if (token.kind === 'symbol' && token.text === ')') depth--
        if (depth) value.push(token)
      }
      if (!value.length) throw new Error('选项 ' + name + ' 缺少参数。')
    }
    options.set(name, value)
  }
  return options
}

export function parse(text: string): Command {
  const tokens = lex(text)
  const prefix = new Cursor(tokens)
  let by: Command['by']
  const sorted = prefix.accept('bysort') || prefix.accept('bys')
  if (sorted || prefix.accept('by')) {
    const keys: string[] = []
    const order: string[] = []
    while (prefix.peek()?.kind === 'word') keys.push(prefix.name())
    if (!keys.length) throw new Error('by / bysort 需要分组变量。')
    if (prefix.accept('(')) {
      while (prefix.peek()?.kind === 'word') order.push(prefix.name())
      prefix.expect(')')
    }
    prefix.expect(':')
    by = { keys, order, sort: sorted }
  }
  const rawName = prefix.name()
  const name = Object.hasOwn(aliases, rawName) ? aliases[rawName] : rawName
  if (!commands.has(name)) throw new Error('当前兼容范围不支持命令 ' + rawName + '。')
  const parts = sections(tokens.slice(prefix.index), ['display', 'scalar', 'matrix'].includes(name) ? [','] :
    ['if', 'in', '[', ...(name === 'use' ? ['using'] : []), ','])
  const using = parts.get('using')
  if (using) parts.get('args')!.push({ text: 'using', kind: 'word', space: true }, ...using)
  const command = {
    name, arguments: parts.get('args')!, condition: parts.get('if'), range: parts.get('in'), weight: parts.get('['),
    options: readOptions(parts.get(',') ?? []), by,
  }
  const heads = [...parts.keys()]
  const expected = ['args', 'if', 'in', '[', 'using', ','].filter(key => parts.has(key))
  if (heads.some((key, index) => key !== expected[index])) throw new Error('命令限定顺序应为 if、in、权重、选项。')
  return command
}

export function allowOptions(command: Command, flags: string[] = [], valued: string[] = []) {
  for (const [name, value] of command.options) {
    if (!(value === null ? flags : valued).includes(name)) throw new Error('不支持或参数形式无效的选项 ' + name + '。')
  }
}
