import { dataCommand, dataCommands } from './dataCommands'
import { fileCommands, filename, SessionFiles } from './dataFiles'
import { diagnostic } from './diagnostics'
import { formatValue, readFormat } from './displayFormat'
import { assertNew, dimensions, numeric, sortedData, storeValue, variable, varlist, type Data, type Storage, type Value } from './dataset'
import { expression, type Obs, type StoredResult } from './expression'
import { fitResponse, type ResponsePrediction } from './glm'
import { anova, oneway } from './groupTests'
import { matrixExpression, matrixNames, namedMatrix, type MatrixLookup } from './matrices'
import { margins } from './margins'
import { Matrix, independentColumns, inverse } from './linearAlgebra'
import { confidence, fit, linearCombination, modelResult, type Model } from './models'
import { hausman, randomEffectsTest } from './panelDiagnostics'
import { fitPanel } from './panelModels'
import { operate, operations, sampleFor } from './operations'
import { chisqTail, displayP, fTail, renderNumber, textResult, type Result } from './results'
import { estimationResults, modelLikelihood, modelRowMapping, sameEstimationData, type Stored } from './returned'
import { resample } from './resampling'
import { dickeyFuller, fitVar, varDiagnostic } from './timeModels'
import { statistics, stats } from './statistics'
import { numberList, program, values, type Statement } from './script'
import { allowOptions, commandNames, Cursor, lex, parse, type Command, isName } from './syntax'

export interface Entry {
  command: string
  elapsed: number
  results?: Result[]
  error?: string
  replay?: string
}
const regressions = new Set(['regress', 'logit', 'logistic', 'probit', 'poisson', 'glm', 'ivregress', 'areg', 'xtreg', 'newey'])
const qualifiers = new Set(['use', 'list', 'count', 'misstable', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest', 'prtest', 'spearman', 'ktau', 'signrank',
  'generate', 'replace', 'egen', 'drop', 'keep', 'regress', 'ivregress', 'logit', 'logistic', 'probit', 'poisson', 'glm', 'predict', 'areg', 'xtreg', 'assert', 'collapse', 'duplicates', 'newey', 'xtsum', 'ranksum', 'anova', 'oneway', 'recode', 'margins', 'var', 'dfuller'])
const grouped = new Set(['list', 'count', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest', 'egen', 'generate', 'replace', 'assert', 'xtsum'])
const changesObservations = new Set(['sort', 'gsort', 'reshape', 'collapse', 'duplicates', 'tsset', 'xtset', 'isid'])
const entryError = (error: unknown) => error instanceof Error ? error.message : String(error)

export class AnalysisEngine {
  data: Data
  readonly history: Entry[] = []
  private model?: Model
  private unreplayableReason?: string
  private lastMargins?: Result['plot']
  private returned: Stored = {}
  private preserved?: Data
  private observationOrder = 0
  private models = new Map<string, Model>()
  private seed = 0x9e3779b9
  private matrices = new Map<string, Matrix>()
  private returnedMatrices = new Map<string, Matrix>()
  private scalars = new Map<string, Value>()
  private random = () => {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0
    return this.seed / 4294967296
  }
  private locals = new Map<string, string>()
  private globals = new Map<string, string>()
  private temporary = new Map<string, string>()
  private programs = new Map<string, Statement[]>()
  private programReturns?: Stored
  private activeArguments?: string[]
  private scriptFiles = new Map<string, string>()
  private rc = 0
  readonly files: SessionFiles
  constructor(readonly initial: Data) {
    this.data = initial
    this.files = new SessionFiles(initial)
  }

  summary() { return dimensions(this.data) }
  output() {
    return this.history.map(entry => '. ' + entry.command + '\n' + (entry.error ?? entry.results?.map(textResult).join('\n\n') ?? '')).join('\n\n')
  }
  replay() {
    if (this.unreplayableReason) throw new Error(this.unreplayableReason)
    return this.history.flatMap(entry => entry.replay ? [entry.replay] : [])
  }

  importScript(name: string, input: string) {
    const key = filename(name, 'do')
    if (input.length > 1_000_000) throw new Error('do 文件上限为 100 万个字符。')
    if (this.scriptFiles.has(key)) throw new Error('会话中已有脚本 ' + key + '。')
    this.scriptFiles.set(key, input)
    return key
  }

  run(input: string, script = false): Entry[] {
    const run = this.runSteps(input, script)
    let result = run.next()
    while (!result.done) result = run.next()
    return result.value
  }

  *runSteps(input: string, script = false, cancelled = () => false): Generator<void, Entry[]> {
    const start = this.history.length
    let steps = 0
    const report = (command: string, error: unknown, captured = false) => {
      const reason = entryError(error)
      this.rc = reason.startsWith('断言失败') ? 9 : reason.startsWith('找不到变量') ? 111 : reason.includes('不支持命令') ? 199 : 198
      this.history.push({ command, elapsed: 0, ...(captured ? { results: [{ title: 'Capture', lines: ['r(' + this.rc + ')'] }] } : { error: reason }) })
    }
    const execute = function* (this: AnalysisEngine, statements: Statement[], stop: boolean, inheritedQuiet = false, scriptDepth = 0, nested = false): Generator<void, boolean> {
      for (const statement of statements) {
        if (cancelled() || ++steps > 10000) throw new Error(cancelled() ? '已取消脚本。' : '脚本超过 10,000 步，已停止。')
        yield
        if (cancelled()) throw new Error('已取消脚本。')
        const { line, body, otherwise } = statement
        let command = line, quiet = inheritedQuiet, captured = false
        const started = performance.now(), seed = this.seed
        try {
          let prefix: RegExpExecArray | null
          while ((prefix = /^(capture|cap|quietly|qui|noisily|noi)\s+/.exec(command))) {
            if (/^cap/.test(prefix[1])) captured = true
            else quiet = /^qui/.test(prefix[1])
            command = command.slice(prefix[0].length)
          }
          if (body) {
            const head = /^(foreach|forvalues|forv|if|while)\s+(.+)$/.exec(command)!
            let toRun = body
            if (head[1] === 'if') {
              const truth = numeric(this.scalar(lex(this.expand(head[2])))) !== 0
              toRun = truth ? body : otherwise ?? []
              if (!(yield* execute.call(this, toRun, true, quiet, scriptDepth, true))) {
                if (!captured && stop) return false
                continue
              }
            } else if (head[1] === 'while') {
              while (numeric(this.scalar(lex(this.expand(head[2])))) !== 0) {
                if (cancelled() || ++steps > 10000) throw new Error(cancelled() ? '已取消脚本。' : '脚本超过 10,000 步，已停止。')
                yield
                if (!(yield* execute.call(this, toRun, true, quiet, scriptDepth, true))) {
                  if (!captured && stop) return false
                  break
                }
              }
            } else {
              const spec = /^([A-Za-z_]\w{0,30})\s+(in|of)\s+(.+)$/.exec(head[2])
              const range = /^([A-Za-z_]\w{0,30})\s*=\s*(.+)$/.exec(head[2])
              const key = head[1] === 'foreach' ? spec?.[1] : range?.[1]
              if (!key) throw new Error('循环头语法无效。')
              const items = head[1] === 'foreach' ? this.foreach(spec![2], spec![3]) : values(this.expand(range![2]))
              for (const item of items) {
                if (cancelled() || ++steps > 10000) throw new Error(cancelled() ? '已取消脚本。' : '脚本超过 10,000 步，已停止。')
                yield
                this.locals.set(key, item)
                if (!(yield* execute.call(this, toRun, true, quiet, scriptDepth, true))) {
                  if (!captured && stop) return false
                  break
                }
              }
            }
            continue
          }
          const definition = /^program\s+define\s+([A-Za-z_]\w{0,30})\s*,\s*rclass\n([\s\S]+)\nend$/.exec(command)
          if (definition) {
            const [, name, source] = definition
            if (this.programs.has(name) || commandNames.includes(name)) throw new Error('程序名称已存在：' + name)
            this.programs.set(name, program(source))
            this.history.push({ command: line, elapsed: performance.now() - started, replay: line,
              results: quiet ? undefined : [{ title: 'Program defined', lines: [name] }] })
            this.rc = 0
            continue
          }
          const expanded = this.expand(command)
          const dropProgram = /^program\s+drop\s+([A-Za-z_]\w{0,30})$/.exec(expanded)
          if (dropProgram) {
            if (!this.programs.delete(dropProgram[1])) throw new Error('找不到程序 ' + dropProgram[1] + '。')
            this.history.push({ command: line, elapsed: performance.now() - started, replay: expanded,
              results: quiet ? undefined : [{ title: 'Program dropped', lines: [dropProgram[1]] }] })
            this.rc = 0
            continue
          }
          const name = /^[A-Za-z_]\w*/.exec(expanded)?.[0]
          const registered = name && this.programs.get(name)
          if (registered) {
            if (scriptDepth >= 8) throw new Error('程序或 do 文件最多嵌套调用 8 层。')
            const parameters = [...this.foreach('in', expanded.slice(name.length))]
            const oldLocals = this.locals, oldArgs = this.activeArguments, oldReturns = this.programReturns
            const oldResults = this.returned, oldMatrices = this.returnedMatrices
            const savedData = this.data, savedModel = this.model
            const localReturns: Stored = Object.create(null)
            this.locals = new Map()
            this.activeArguments = parameters
            this.programReturns = localReturns
            const nestedStart = this.history.length
            let success = false
            try {
              success = yield* execute.call(this, registered, true, quiet, scriptDepth + 1, true)
            } finally {
              this.locals = oldLocals
              this.activeArguments = oldArgs
              this.programReturns = oldReturns
              this.returned = success ? localReturns : oldResults
              this.returnedMatrices = success ? new Map() : oldMatrices
              const nestedEntries = this.history.slice(nestedStart)
              if (!success && (this.data !== savedData || this.model !== savedModel || nestedEntries.some(entry => entry.replay))) {
                this.unreplayableReason = '失败程序执行了部分有效步骤，当前会话无法安全复现。'
              }
              for (const entry of nestedEntries) delete entry.replay
            }
            if (!success && !captured && stop) return false
            if (success) {
              this.history.push({ command: line, elapsed: performance.now() - started, replay: expanded,
                results: quiet ? undefined : [{ title: 'Program: ' + name, returned: localReturns, numeric: localReturns }] })
              this.rc = 0
            }
            continue
          }
          const replication = /^(jackknife|bootstrap)\b([^:]*):\s*(.+)$/.exec(expanded)
          if (replication) {
            const { model, result } = resample(this.data, parse(replication[1] + replication[2]), parse(replication[3]), this.random, cancelled)
            this.model = model
            this.history.push({ command: line, elapsed: performance.now() - started, replay: expanded,
              results: quiet ? undefined : [result] })
            this.rc = 0
            continue
          }
          const doCommand = /^do\s+(.+)$/.exec(expanded)
          if (doCommand) {
            if (scriptDepth >= 8) throw new Error('do 文件最多嵌套调用 8 层。')
            const args = new Cursor(lex(doCommand[1]))
            const token = args.take()
            const parameters: string[] = []
            while (args.peek()) {
              const parameter = args.take()
              if (parameter.kind === 'symbol' || (args.peek() && !args.peek().space)) throw new Error('do 需要以空格分隔的简单参数。')
              parameters.push(parameter.text)
            }
            const name = filename(token.text, 'do')
            const content = this.scriptFiles.get(name)
            if (content === undefined) throw new Error('请先导入 do 文件 ' + name + '。')
            const saved = this.locals, savedArguments = this.activeArguments
            this.locals = new Map(parameters.map((value, index) => [String(index + 1), value]))
            this.activeArguments = parameters
            try {
              if (!(yield* execute.call(this, program(content), true, quiet, scriptDepth + 1, true)) && !captured && stop) return false
            } finally { this.locals = saved; this.activeArguments = savedArguments }
            continue
          }
          const { results, replay: recorded } = this.executeLine(expanded)
          let replay = recorded
          if (replay === expanded && !nested && !script && !this.temporary.size && command !== expanded) replay = command
          if (replay && (scriptDepth || script) && /^local\s+/.test(replay)) {
            replay = /^local\s+\w+\s*=/.test(replay) ? replay.replace(/^local\s+\w+/, 'local __eda_script_local') : undefined
          }
          if (replay && /\b_rc\b/.test(replay)) replay = replay.replace(/"[^"]*"|\b_rc\b/g, token => token === '_rc' ? String(this.rc) : token)
          this.history.push({ command: line, results: quiet ? undefined : results, elapsed: performance.now() - started,
            replay: replay ? this.nativePaths(replay) : undefined })
          this.rc = 0
        } catch (error) {
          if (cancelled() || steps > 10000) throw error
          this.seed = seed
          report(line, error, captured)
          if (stop && !captured) return false
        }
      }
      return true
    }
    const saved = this.locals
    if (script) this.locals = new Map()
    try {
      if (input.length > 1_000_000) throw new Error('脚本文本超出 100 万字符。')
      yield* execute.call(this, program(input), script)
    } catch (error) {
      report('script', error)
    } finally {
      if (script) this.locals = saved
    }
    return this.history.slice(start)
  }

  private expand(line: string) {
    let expanded = line
    for (let depth = 0; depth < 20; depth++) {
      if (!/[`$]/.test(expanded)) return expanded
      const step = expanded.replace(/`([A-Za-z_]\w*)'|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,
        (_match, local, global, simple) => (local ? this.locals : this.globals).get(local ?? global ?? simple) ?? '')
      if (step === expanded) break
      expanded = step
    }
    throw new Error('该宏结构不受支持或展开超过上限。')
  }

  private nativePaths(line: string) {
    for (const [path, macro] of this.temporary) line = line.replaceAll(path, '`' + macro + "'")
    return line
  }

  private foreach(mode: string, raw: string): Iterable<string> {
    const list = this.expand(raw)
    if (mode === 'in') return [...list.matchAll(/"([^"]*)"|([^\s"]+)/g)].map(token => token[1] ?? token[2])
    const [kind, ...rest] = list.split(/\s+/)
    if (kind === 'numlist') return numberList(rest.join(' '))
    if (kind === 'varlist') return varlist(this.data, lex(rest.join(' '))).map(index => this.data.variables[index].name)
    if ((kind === 'local' || kind === 'global') && rest.length === 1 && isName(rest[0])) {
      return this.foreach('in', (kind === 'local' ? this.locals : this.globals).get(rest[0]) ?? '')
    }
    throw new Error('foreach 支持 in、of varlist、of numlist、of local 或 of global。')
  }

  private executeLine(line: string): { results: Result[]; replay?: string } {
    const argsBinding = /^args\s+(.+)$/.exec(line)
    if (argsBinding) {
      if (!this.activeArguments) throw new Error('args 当前仅支持在程序或导入的 do 文件中使用。')
      const names = argsBinding[1].trim().split(/\s+/)
      if (!names.every(isName) || new Set(names).size !== names.length) throw new Error('args 需要不同的局部宏名称。')
      names.forEach((name, index) => this.locals.set(name, this.activeArguments![index] ?? ''))
      return { results: [] }
    }
    const returnScalar = /^return\s+scalar\s+([A-Za-z_]\w{0,30})\s*=\s*(.+)$/.exec(line)
    if (returnScalar) {
      if (!this.programReturns) throw new Error('return scalar 当前仅支持用户 rclass 程序。')
      this.programReturns[returnScalar[1]] = numeric(this.scalar(lex(returnScalar[2])))
      return { results: [] }
    }
    const list = /^numlist\s+"([^"]+)"$/.exec(line)
    if (list) {
      const numlist = numberList(list[1]).join(' ')
      const result = { title: 'Number list', lines: [numlist], returned: { numlist } }
      this.setReturned(result)
      return { results: [result], replay: line }
    }
    const unab = /^unab\s+([A-Za-z_]\w{0,30})\s*:\s*(.+)$/.exec(line)
    if (unab) {
      const fields = varlist(this.data, lex(unab[2])).map(i => this.data.variables[i].name).join(' ')
      if (!fields) throw new Error('unab 未匹配变量。')
      this.locals.set(unab[1], fields)
      return { results: [{ title: 'Unab', lines: [fields] }], replay: line }
    }
    const macro = /^(local|global)\s+([A-Za-z_]\w{0,30})(?:\s+(.*)|(?==)(.*))?$/.exec(line)
    if (macro) {
      const raw = (macro[3] ?? macro[4] ?? '').trim()
      const expression = raw.startsWith('=')
      let value: Value = expression ? this.scalar(lex(raw.slice(1))) : raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw
      if (raw.startsWith(':')) {
        const words = /^:\s*word\s+count\s+(.+)$/.exec(raw)
        const word = /^:\s*word\s+(\d+)\s+of\s+(.+)$/.exec(raw)
        if (words) value = [...this.foreach('in', words[1])].length
        else if (word) {
          const position = Number(word[1])
          if (!Number.isSafeInteger(position) || position < 1) throw new Error('word # of 需要正整数位置。')
          value = [...this.foreach('in', word[2])][position - 1] ?? ''
        } else throw new Error('当前扩展宏函数支持 : word count 和 : word # of。')
      }
      const scope = macro[1] === 'local' ? this.locals : this.globals
      scope.set(macro[2], value === null ? '.' : typeof value === 'object' ? renderNumber(value) : String(value))
      return { results: [{ title: macro[1], lines: [macro[2]] }], replay: line }
    }
    const temporary = /^tempfile\s+(.+)$/.exec(line)
    if (temporary) {
      const names = temporary[1].split(/\s+/)
      if (!names.every(isName)) throw new Error('tempfile 需要有效的局部宏名称。')
      const replay = names.map(name => {
        const path = '__eda_virtual_' + (this.temporary.size + 1) + '.dta'
        const native = '__eda_internal_file_' + (this.temporary.size + 1)
        this.temporary.set(path, native)
        this.locals.set(name, path)
        return native
      }).join(' ')
      return { results: [{ title: 'Tempfile', lines: names }], replay: 'tempfile ' + replay }
    }
    const parsed = parse(line)
    const results = this.execute(parsed)
    // Native sort may randomize ties. Record an explicit stable ordering.
    let replay = line
    if (parsed.name === 'sort' && !parsed.options.has('stable')) {
      replay = 'sort ' + parsed.arguments.map(token => token.text).join(' ') + ', stable'
    } else if (parsed.by?.sort) {
      const { keys, order } = parsed.by
      replay = 'sort ' + [...keys, ...order].join(' ') + ', stable\n' + line.replace(/^bys(?:ort)?\b/, 'by')
    }
    return { results, replay }
  }

  private stored(data: Data): StoredResult {
    const model = this.model
    const r = this.returned
    let e: Stored | undefined
    let indices: Set<number> | undefined
    let rowMap: number[] | undefined
    return (kind, key, obs) => {
      if (kind === 'e' && key === 'sample') {
        if (!model) throw new Error('当前工作数据无法安全重建 e(sample)。')
        rowMap ??= modelRowMapping(data, model, model.method === 'regress')
        if (!rowMap) throw new Error('当前工作数据无法安全重建 e(sample)。')
        indices ??= new Set(model.sample)
        return Number(indices.has(rowMap[obs.index]))
      }
      if (kind === '_b' || kind === '_se') {
        if (!model) throw new Error('当前没有活动估计结果。')
        const index = model.names.indexOf(key)
        if (index >= 0) return (kind === '_b' ? model.coefficients : model.standardErrors)[index]
        if (model.omitted?.includes(key)) return 0
        throw new Error('当前模型没有系数 ' + key + '。')
      }
      if (kind === 'c') {
        if (key === 'N') return data.rows.length
        if (key === 'k') return data.variables.length
        if (key === 'type') return 'float'
        if (key === 'level') return 95
        throw new Error('不支持系统值 c(' + key + ')。')
      }
      if (kind === 'scalar') {
        if (key === '_rc') return this.rc
        if (!this.scalars.has(key)) throw new Error('找不到变量或标量 ' + key + '。')
        return this.scalars.get(key)!
      }
      const values = kind === 'r' ? r : e ??= estimationResults(model)
      if (!Object.hasOwn(values, key)) throw new Error('当前不支持或没有结果 ' + kind + '(' + key + ')。')
      return values[key]
    }
  }

  private lookupMatrix: MatrixLookup = name => {
    if (name === 'e(b)' || name === 'e(V)') {
      const model = this.model
      if (!model) throw new Error('当前没有活动估计结果。')
      const terms = model.termOrder ?? model.names
      const indices = terms.map(term => model.names.indexOf(term))
      const labels = terms.map((term, index) => indices[index] >= 0 ? term : 'o.' + term)
      if (name === 'e(b)') return namedMatrix(new Matrix([indices.map(i => model.coefficients[i] ?? 0)]), { columnNames: labels })
      const covariance = indices.map(i => indices.map(j => model.covariance[i]?.[j] ?? 0))
      return namedMatrix(new Matrix(covariance), { rowNames: labels, columnNames: labels })
    }
    const matrix = this.matrices.get(name) ?? this.returnedMatrices.get(name)
    if (!matrix) throw new Error('找不到矩阵 ' + name + '。')
    return matrix
  }

  private scalar(tokens: Command['arguments']) {
    if (tokens.some(token => token.kind === 'word' && token.text === '_n')) throw new Error('暂不支持 display 的 _n 控制符。')
    // Restrict scalar calls to non-observation expressions.
    const stored = this.stored(this.data)
    return expression({ ...this.data, variables: [], rows: [] }, tokens,
      { random: this.random, matrix: this.lookupMatrix, stored: (kind, key, obs) => {
        if (kind === 'e' && key === 'sample') throw new Error('标量表达式不支持 e(sample)。')
        return stored(kind, key, obs)
      } })({ index: 0, position: 0, size: this.data.rows.length })
  }

  private setReturned(result?: Result) {
    this.lastMargins = result?.returned?.cmd === 'margins' ? result.plot : undefined
    this.returned = result?.returned ?? {}
    this.returnedMatrices = new Map(Object.entries(result?.matrices ?? {}).map(([key, table]) =>
      ['r(' + key + ')', new Matrix(table.map(row => row.map(cell => cell ?? NaN)))]))
  }

  private execute(command: Command): Result[] {
    const { name } = command
    if (name === 'xtsum' && command.range) throw new Error('xtsum 不支持 in。')
    if ((command.condition || command.range) && !qualifiers.has(name)) throw new Error(name + ' 当前不支持 if 或 in。')
    if (command.weight && name !== 'regress' && !regressions.has(name)) throw new Error(name + ' 当前不支持权重。')
    if (command.by && !grouped.has(name)) throw new Error(name + ' 当前不支持 by / bysort。')
    if (name === 'preserve' || name === 'restore') {
      allowOptions(command, name === 'restore' ? ['not', 'preserve'] : [])
      if (command.options.size > 1) throw new Error('restore, not 与 preserve 互斥。')
      new Cursor(command.arguments).done()
      if (name === 'preserve') {
        if (this.preserved) throw new Error('已有 preserve 尚未 restore。')
        this.preserved = this.data
      } else {
        if (!this.preserved) throw new Error('没有可还原的 preserve 数据集。')
        if (!command.options.has('not')) this.data = this.preserved
        if (!command.options.has('preserve')) this.preserved = undefined
      }
      return [{ title: name }]
    }
    if (fileCommands.has(name) || name === 'isid' && command.arguments.some(token => token.kind === 'word' && token.text === 'using')) {
      const result = this.files.execute(this.data, command)
      if (result.data !== this.data) {
        result.data.observationOrder = ++this.observationOrder
        delete result.data.observationIds
        this.data = result.data
      }
      if (result.error) {
        this.unreplayableReason = '会话包含失败但改变数据的 merge assert()，无法安全生成复现脚本。'
        throw new Error(result.error)
      }
      return [{ title: name, lines: result.lines }]
    }
    if (name === 'return' || name === 'ereturn') {
      allowOptions(command)
      const args = new Cursor(command.arguments)
      args.expect('list')
      args.done()
      const stored = name === 'return' ? this.returned : estimationResults(this.model)
      const prefix = name === 'return' ? 'r(' : 'e('
      return [{ title: name + ' list', headers: ['Result', 'Value'],
        rows: Object.entries(stored).map(([key, value]) => [prefix + key + ')', value]), numeric: stored }]
    }
    if (name === 'matrix') {
      allowOptions(command)
      const args = new Cursor(command.arguments)
      const key = args.name()
      if (key === 'list') {
        let name = args.name()
        if (args.accept('(')) { name += '(' + args.name() + ')'; args.expect(')') }
        args.done()
        const matrix = this.lookupMatrix(name)
        const metadata = matrixNames(matrix)
        return [{ title: 'Matrix ' + name, headers: metadata.columnNames, numeric: metadata, rows: matrix.to2DArray().map(row => row.map(cell => Number.isFinite(cell) ? cell : null)) }]
      }
      if (key === 'colnames' || key === 'rownames') {
        const name = args.name()
        if (!this.matrices.has(name)) throw new Error('矩阵命名需要会话中的命名矩阵。')
        const matrix = this.lookupMatrix(name)
        args.expect('=')
        const labels: string[] = []
        while (args.peek()) labels.push(args.name())
        const columns = key === 'colnames'
        if (labels.length !== (columns ? matrix.columns : matrix.rows)) throw new Error('名称数须等于矩阵相应维度。')
        namedMatrix(matrix, columns ? { columnNames: labels } : { rowNames: labels })
        return [{ title: 'Matrix ' + name, lines: [labels.join(' ')] }]
      }
      args.expect('=')
      const matrix = matrixExpression(command.arguments.slice(args.index), this.lookupMatrix)
      this.matrices.set(key, matrix)
      return [{ title: 'Matrix ' + key, lines: [matrix.rows + ' × ' + matrix.columns] }]
    }
    if (name === 'scalar') {
      allowOptions(command)
      const args = new Cursor(command.arguments)
      const key = args.name()
      args.expect('=')
      const value = this.scalar(command.arguments.slice(args.index))
      this.scalars.set(key, value)
      return [{ title: 'Scalar', numeric: value }]
    }
    if (name === 'display') {
      allowOptions(command)
      const fmt = command.arguments[0]?.kind === 'format' ? readFormat(command.arguments.slice(0, 1)) : undefined
      const value = this.scalar(command.arguments.slice(fmt ? 1 : 0))
      return [{ title: 'Display', lines: [renderNumber(formatValue(value, fmt))], numeric: value }]
    }
    if (name === 'set') {
      allowOptions(command)
      const args = new Cursor(command.arguments)
      args.expect('seed')
      const seed = args.integer()
      args.done()
      if (seed < 0 || seed > 2147483647) throw new Error('随机种子必须在 0 到 2147483647 范围内。')
      this.seed = seed
      return [{ title: 'Seed', lines: [String(seed)] }]
    }
    const action = command.arguments[0]?.text
    const readonly = name === 'isid' && !command.options.has('sort') ||
      name === 'duplicates' && (action === 'report' || action === 'list') ||
      name === 'label' && (action === 'dir' || action === 'list') ||
      (name === 'xtset' || name === 'tsset') && !action && !command.options.size
    const writes = !readonly && (operations.has(name) || dataCommands.has(name)) || command.by?.sort || name === 'predict'
    let data = writes ? structuredClone(this.data) : this.data
    const by = command.by
    let populations: Obs[][] = [data.rows.map((_, index) => ({ index, position: index, size: data.rows.length }))]
    if (by) {
      const indices = [...by.keys, ...by.order].map(key => variable(data, key))
      const keys = indices.map(index => data.variables[index].name)
      if (new Set(indices).size !== indices.length) throw new Error('分组和组内排序变量不得重复。')
      if (by.sort) {
        data = sortedData(data, indices)
        // The sorted clone has not been committed, but e(sample) must already
        // see that its observation numbers cannot safely index this clone.
        data.observationOrder = this.observationOrder + 1
      }
      else if (!keys.every((key, index) => data.sorted[index] === key)) throw new Error('数据尚未按 by 指定的键排序。')
      const groups: number[][] = []
      let current: number[] = []
      let previous: string | undefined
      data.rows.forEach((row, index) => {
        const key = JSON.stringify(indices.slice(0, by.keys.length).map(col => row[col]))
        if (key !== previous) { current = []; groups.push(current); previous = key }
        current.push(index)
      })
      populations = groups.map((group, groupIndex) => group.map((index, position) => ({ index, position, size: group.length, group: groupIndex })))
      if (!populations.length) throw new Error('没有观测可用于分组。')
      // bysort ties are not deterministic in native Stata. Reject grouped
      // commands whose values could depend on tie order.
      if (by.sort && /\b_n\b/.test([...command.arguments, ...command.condition ?? []].map(token => token.text).join(' '))) {
        if (new Set(data.rows.map(row => JSON.stringify(indices.map(col => row[col])))).size !== data.rows.length) {
          throw new Error('bysort 和 _n 需要能唯一确定行顺序的组内排序变量。')
        }
      }
    }
    const stored = this.stored(data)
    const eligible = populations.map(population => sampleFor(data, command, population, stored))
    const selected = eligible[0].map(item => item.index)
    if (name === 'assert') {
      allowOptions(command)
      const evaluate = expression(data, command.arguments, { stored })
      const failures = eligible.flat().filter(obs => numeric(evaluate(obs)) === 0).length
      if (failures) throw new Error('断言失败：' + failures + ' 条观测不符合条件。')
      this.commitData(data, command)
      return [{ title: 'Assert', lines: ['Assertion is true'] }]
    }
    if (name === 'oneway') {
      const output = oneway(data, command, selected)
      this.setReturned(output.at(-1))
      return output
    }
    if (name === 'marginsplot') {
      allowOptions(command)
      new Cursor(command.arguments).done()
      if (!this.lastMargins || this.returned.cmd !== 'margins') throw new Error('当前 marginsplot 需要最近一次 margins 含单个 at() 变量和可用置信区间。')
      const { field, points, level } = this.lastMargins
      return [{ title: 'Predictive margins plot', plot: this.lastMargins, numeric: { field, points, level },
        headers: [field, 'Margin', level + '% lower', level + '% upper'],
        rows: points.map(point => [point.x, point.estimate, point.lower, point.upper]) }]
    }
    if (name === 'dfuller') {
      const output = dickeyFuller(data, command, selected)
      this.setReturned(output)
      return [output]
    }
    if (name === 'var') {
      const { model, result } = fitVar(data, command, selected)
      this.model = model
      return [result]
    }
    if (name === 'varstable' || name === 'vargranger') return [varDiagnostic(this.model, command)]
    if (name === 'anova') {
      this.lastMargins = undefined
      const estimated = anova(data, command, selected)
      this.model = estimated.model
      return [estimated.result]
    }
    if (regressions.has(name)) {
      const model = name === 'areg' || name === 'xtreg' ? fitPanel(data, command, selected) :
        name === 'glm' || name === 'poisson' ? fitResponse(data, command, selected) : fit(data, command, selected)
      const result = modelResult(model)
      this.lastMargins = undefined
      this.model = model
      return [result]
    }
    if (name === 'estimates') return this.estimates(command)
    if (name === 'hausman' || name === 'xttest0') {
      const output = name === 'xttest0' ? randomEffectsTest(this.model, command) : (() => {
        allowOptions(command)
        const args = new Cursor(command.arguments)
        const fe = this.models.get(args.name()), re = this.models.get(args.name())
        args.done()
        return hausman(fe, re)
      })()
      this.setReturned(output)
      return [output]
    }
    if (['predict', 'test', 'testparm', 'lincom', 'estat', 'margins'].includes(name)) {
      const output = this.post(data, command, selected)
      if (name === 'predict') this.data = data
      else this.setReturned(output)
      return [output]
    }
    if (!statistics.has(name) && !operations.has(name) && !dataCommands.has(name)) throw new Error('当前兼容范围不支持命令 ' + name + '。')
    let output: Result[]
    if (statistics.has(name)) {
      output = eligible.flatMap((sample, i) => {
        const information = stats(data, command, sample.map(item => item.index))
        if (by) {
          const observation = data.rows[populations[i][0].index]
          const suffix = by.keys.map(key => key + ' = ' + (observation[variable(data, key)] ?? '.')).join(', ')
          return information.map(item => ({ ...item, title: item.title + ' · ' + suffix }))
        }
        return information
      })
      this.setReturned(output.at(-1))
    } else if (dataCommands.has(name)) {
      output = dataCommand(data, command, eligible.flat())
      if (name === 'duplicates') this.setReturned(output.at(-1))
    } else if (by && name === 'egen') {
      const options = new Map(command.options)
      if (options.has('by')) throw new Error('egen 不能同时指定 by() 和 by 前缀。')
      options.set('by', by.keys.map(text => ({ kind: 'word', text })))
      output = operate(data, { ...command, by: undefined, options }, eligible.flat(), stored, this.random)
    } else output = operate(data, command, eligible.flat(), stored, this.random)
    this.commitData(data, command)
    return output
  }

  private commitData(data: Data, command: Command) {
    if (data === this.data) return
    const name = command.name
    if (command.by?.sort || (name !== 'sort' && name !== 'gsort' && changesObservations.has(name) &&
      (name !== 'isid' || command.options.has('sort')) &&
      (name !== 'duplicates' || command.arguments[0]?.text === 'drop') &&
      (!['tsset', 'xtset'].includes(name) || command.arguments.length > 0))) {
      data.observationOrder = ++this.observationOrder
      delete data.observationIds
    }
    this.data = data
  }

  private estimates(command: Command): Result[] {
    const args = new Cursor(command.arguments)
    const action = args.name()
    if (action === 'store' || action === 'restore') {
      allowOptions(command)
      const name = args.name()
      args.done()
      if (action === 'store') {
        if (!this.model) throw new Error('当前没有估计结果可保存。')
        this.models.set(name, this.model)
      } else {
        const stored = this.models.get(name)
        if (!stored) throw new Error('找不到模型 ' + name + '。')
        this.model = stored
      }
      return [{ title: 'Estimates ' + action, lines: [name] }]
    }
    if (['dir', 'drop', 'clear'].includes(action)) {
      allowOptions(command)
      if (action === 'dir') {
        args.done()
        return [{ title: 'Estimates dir', headers: ['Name', 'Command', 'N'], rows: [...this.models].map(([key, model]) => [key, model.method, model.n]) }]
      }
      if (action === 'clear' || args.accept('_all') || args.accept('*')) {
        args.done()
        this.models.clear()
      } else {
        const names: string[] = []
        while (args.peek()) names.push(args.name())
        if (!names.length || names.some(key => !this.models.has(key))) throw new Error('estimates drop 需要已保存的模型名称。')
        names.forEach(key => this.models.delete(key))
      }
      return [{ title: 'Estimates ' + action }]
    }
    if (action !== 'table') throw new Error('estimates 当前支持 store、restore、dir、drop、clear 和 table。')
    allowOptions(command, ['b', 'se', 'p', 't'], ['stats', 'b', 'se', 'p', 't', 'stfmt'])
    const formatted = new Map(['b', 'se', 'p', 't', 'stfmt'].flatMap(name => {
      const tokens = command.options.get(name)
      return tokens ? [[name, readFormat(tokens)] as const] : []
    }))
    const extras = ['se', 'p', 't'].filter(option => command.options.has(option))
    const selected = new Map<string, Model>()
    while (args.peek()) {
      if (args.accept('*') || args.accept('all')) {
        this.models.forEach((model, name) => selected.set(name, model))
        continue
      }
      const name = args.accept('.') ? '.' : args.name()
      const model = name === '.' ? this.model : this.models.get(name)
      if (!model) throw new Error('找不到模型 ' + name + '。')
      selected.set(name, model)
    }
    if (!command.arguments.length && this.model) selected.set('.', this.model)
    if (!selected.size) throw new Error('没有可显示的估计结果。')
    const models = [...selected.values()]
    const rows: Result['rows'] = []
    for (const term of new Set(models.flatMap(model => model.termOrder ?? model.names))) {
      rows.push([term, ...models.map(model => model.omitted?.includes(term) ? '(omitted)' : formatValue(model.coefficients[model.names.indexOf(term)] ?? null, formatted.get('b')))])
      for (const extra of extras) rows.push(['  ' + extra, ...models.map(model => {
        const index = model.names.indexOf(term)
        if (index < 0) return null
        const statistic = model.coefficients[index] / model.standardErrors[index]
        const value = extra === 'p' ? model.pValues[index] : extra === 't' ? statistic : model.standardErrors[index]
        return extra === 'p' && !formatted.has(extra) ? displayP(value, statistic) : formatValue(value, formatted.get(extra))
      })])
    }
    for (const token of command.options.get('stats') ?? []) {
      if (token.kind !== 'word') throw new Error('stats() 需要统计量名称。')
      const name = token.text
      const stored = models.map(estimationResults)
      if (!['r2_w', 'r2_b', 'r2_o', 'N_g', 'sigma_u', 'sigma_e', 'rho', 'aic', 'bic', 'rank', 'N', 'r2', 'r2_a', 'rmse', 'll', 'll_0', 'r2_p', 'F', 'chi2', 'p', 'df_m', 'df_r', 'N_clust'].includes(name) &&
          !stored.some(result => Object.hasOwn(result, name))) throw new Error('不支持估计表统计量 ' + name + '。')
      rows.push([name, ...models.map((model, i) => {
        const ll = modelLikelihood(model)
        const value = name === 'aic' || name === 'bic'
          ? ll === undefined ? null : -2 * ll + model.names.length * (name === 'aic' ? 2 : Math.log(model.n))
          : name === 'rank' ? independentColumns(new Matrix(model.covariance), false).length : stored[i][name] ?? null
        return formatValue(value, formatted.get('stfmt'))
      })])
    }
    return [{ title: 'Estimates table', headers: ['Variable', ...selected.keys()], rows }]
  }

  private post(data: Data, command: Command, selected: number[]): Result {
    const model = this.model
    if (!model) throw new Error('请先运行支持的模型估计。')
    const args = new Cursor(command.arguments)
    if (command.name === 'margins') {
      if (!sameEstimationData(this.data, model)) throw new Error('工作数据在模型估计后已更改，请重新估计后再计算边际效应。')
      const output = margins(model, command, selected)
      if (command.options.has('post')) {
        const table = output.rows!
        const covariance = output.matrices!.V as number[][]
        const names = table.map(row => String(row[0]))
        const allowed = new Set(selected)
        this.model = { ...model, method: 'margins', names, n: Number(output.returned!.N), modelDf: names.length,
          termOrder: undefined, omitted: undefined, statistic: null, p: null, ll: undefined, ll0: undefined, r2: undefined,
          adjR2: undefined, rmse: undefined, robust: false, clusters: undefined, clusterVariable: undefined, vce: 'delta',
          coefficients: table.map(row => Number(row[1])), covariance,
          standardErrors: table.map(row => Number(row[2])), pValues: table.map(row => Number(row[4])),
          intervals: table.map(row => [Number(row[5]), Number(row[6])]), designAt: undefined, marginal: undefined,
          fitted: () => null, sample: model.sample.filter(row => allowed.has(row)) }
      }
      return output
    }
    if (command.name === 'estat') {
      const name = args.name()
      return diagnostic(model, name, command, command.arguments.slice(args.index))
    }
    if (command.name === 'predict') {
      if (['bootstrap', 'jackknife'].includes(model.method)) throw new Error('当前不能在重抽样估计后使用 predict。')
      if (model.method === 'margins') throw new Error('margins, post 之后不能用原模型 predict，请恢复原估计。')
      const response = model.responseModel
      const vector = model.vectorSystem
      if (vector) {
        allowOptions(command, ['xb', 'residuals', 'resid'], ['equation'])
        const opts = new Cursor(command.options.get('equation') ?? [])
        const equation = opts.peek() ? opts.name() : vector.equations[0]
        opts.done()
        if (!vector.equations.includes(equation)) throw new Error('找不到 VAR 方程 ' + equation + '。')
        const residual = command.options.has('residuals') || command.options.has('resid')
        if (command.options.has('xb') && residual || command.options.has('residuals') && command.options.has('resid')) throw new Error('只能指定一种 VAR 预测结果。')
        if (!sameEstimationData(this.data, model)) throw new Error('工作数据在 VAR 估计后已更改。')
        let name = args.name()
        let type: Storage = 'float'
        if (name === 'float' || name === 'double') { type = name; name = args.name() }
        args.done()
        assertNew(data, name)
        const selection = new Set(selected)
        data.rows.forEach((row, index) => row.push(selection.has(index) ? storeValue(vector.prediction(equation, index, residual), type) : null))
        data.variables.push({ name, type, label: '' })
        return { title: 'VAR prediction', lines: [name] }
      }
      const supported = model.method === 'poisson' ? ['xb', 'n', 'ir'] : ['xb', 'mu', 'pearson', 'deviance']
      allowOptions(command, response ? supported : ['xb', 'residuals', 'resid', 'pr', 'stdp', 'stdf', 'u', 'ue', 'e', 'xbu'])
      const rowMap = modelRowMapping(this.data, model, model.method === 'regress')
      if (!rowMap) throw new Error('工作数据在模型估计后已更改，请重新估计后再预测。')
      const flags = [...command.options.keys()]
      if (flags.length > 1) throw new Error('只能指定一种预测结果。')
      const flag = flags[0]
      const panelFlag = ['u', 'ue', 'e', 'xbu'].find(type => type === flag) as 'u' | 'ue' | 'e' | 'xbu' | undefined
      if (panelFlag && !model.panelPrediction) throw new Error('该模型不支持请求的面板预测类型。')
      const binary = ['logit', 'probit'].includes(model.method)
      if (binary ? (flag && !['pr', 'xb', 'stdp'].includes(flag)) : flag === 'pr') throw new Error('当前模型不支持请求的预测类型。')
      let name = args.name()
      let storage: Storage = 'float'
      if (name === 'float' || name === 'double') { storage = name; name = args.name() }
      args.done()
      assertNew(data, name)
      const residual = flag === 'residuals' || flag === 'resid'
      if (residual && !['regress', 'ivregress'].includes(model.method)) throw new Error('当前只支持 OLS 和 IV 2SLS 的结构方程残差。')
      if (flag === 'stdf' && (model.method !== 'regress' || model.robust || !model.unitWeights || model.rmse === undefined)) {
        throw new Error('当前 predict, stdf 仅支持常规无权 OLS。')
      }
      if ((flag === 'stdp' || flag === 'stdf') && !model.designAt) throw new Error('该模型暂不支持 predict, stdp。')
      const sample = new Set(selected)
      data.rows.forEach((row, index) => {
        const original = rowMap[index]
        let value = sample.has(index) ? panelFlag ? model.panelPrediction!(panelFlag, original) : model.fitted(original) : null
        if (sample.has(index) && response && flag) value = response.predict(flag as ResponsePrediction, original)
        if (sample.has(index) && (flag === 'stdp' || flag === 'stdf' || binary && flag === 'xb')) {
          const design = model.designAt!(original)
          value = design ? linearCombination(model, design, model.level)[flag === 'stdp' || flag === 'stdf' ? 'se' : 'coefficient'] : null
          if (flag === 'stdf' && value !== null) value = Math.hypot(value, model.rmse!)
        }
        if (value !== null && residual) {
          const observed = model.observed(original)
          value = observed === null ? null : observed - value
        }
        row.push(storeValue(value, storage))
      })
      data.variables.push({ name, label: '', type: storage })
      return { title: 'Predict', lines: [name] }
    }
    const k = model.names.length
    const term = () => {
      let name = ''
      do {
        const token = args.take()
        if (token.kind !== 'word' && token.kind !== 'number') throw new Error('需要当前模型的系数名。')
        name += token.text
        if (token.kind === 'number' && token.text.endsWith('.')) name += args.name()
        if (!args.accept('#')) break
        name += '#'
      } while (args.peek())
      const index = model.names.indexOf(name)
      if (index < 0) throw new Error(model.omitted?.includes(name) ? '系数 ' + name + ' 因共线性被省略，不能检验。' : '当前模型中没有可估计的系数 ' + name + '。')
      return index
    }
    if (command.name === 'lincom') {
      allowOptions(command, [], ['level'])
      const vector = Array<number>(k).fill(0)
      let count = 0
      while (args.peek()) {
        const negative = args.accept('-')
        const positive = args.accept('+')
        if ((positive && negative) || (count && !positive && !negative)) throw new Error('lincom 需要以 + 或 - 连接系数。')
        let multiplier = 1
        const number = args.peek()
        if (number?.kind === 'number' && !number.text.endsWith('.')) {
          multiplier = Number(args.take().text)
          args.expect('*')
        }
        vector[term()] += (negative ? -1 : 1) * multiplier
        count++
      }
      if (!count || !vector.some(Boolean)) throw new Error('没有可检验的非零线性组合。')
      const level = confidence(command)
      const result = linearCombination(model, vector, level)
      return { title: 'Linear combination', headers: ['Coef.', 'Std. err.', model.df === undefined ? 'z' : 't', 'p', '[' + level + '% conf.', 'interval]'],
        rows: [[result.coefficient, result.se, result.stat, result.p, result.lower, result.upper]], numeric: result, returned: { estimate: result.coefficient, se: result.se, p: result.p, lb: result.lower, ub: result.upper, df: model.df ?? null } }
    }
    allowOptions(command)
    if (args.peek()?.text === '(' || command.name === 'testparm') {
      const restrictions: { index: number; value: number }[] = []
      if (command.name === 'testparm') {
        while (args.peek()) {
          const token = args.peek()
          if (token.kind === 'word' && token.text.startsWith('i.')) {
            args.take()
            const field = data.variables[variable(data, token.text.slice(2))].name
            const indices = model.names.flatMap((name, index) => name.endsWith('.' + field) && /^\d+\./.test(name) && !name.includes('#') ? [index] : [])
            if (!indices.length) throw new Error('没有可检验的分类变量主效应：' + field)
            indices.forEach(index => restrictions.push({ index, value: 0 }))
          } else restrictions.push({ index: term(), value: 0 })
        }
      } else while (args.accept('(')) {
        const index = term()
        args.expect('=')
        const sign = args.accept('-') ? -1 : (args.accept('+'), 1)
        const value = args.take()
        if (value.kind !== 'number' || !Number.isFinite(Number(value.text))) throw new Error('括号内的 test 限制需要有限数值。')
        args.expect(')')
        restrictions.push({ index, value: sign * Number(value.text) })
      }
      args.done()
      if (!restrictions.length || new Set(restrictions.map(r => r.index)).size !== restrictions.length) throw new Error('联合检验需要非空且独立的系数限制。')
      const delta = Matrix.columnVector(restrictions.map(r => model.coefficients[r.index] - r.value))
      const cov = new Matrix(restrictions.map(left => restrictions.map(right => model.covariance[left.index][right.index])))
      return this.waldResult(model, delta.transpose().mmul(inverse(cov, 'Wald 检验的协方差')).mmul(delta).get(0, 0), restrictions.length)
    }
    const first = term()
    let indices = [first]
    let restriction: number[] | undefined
    if (args.accept('=')) {
      if (args.peek()?.kind === 'number' && !args.peek()!.text.endsWith('.') || ['+', '-'].includes(args.peek()?.text ?? '')) {
        const sign = args.accept('-') ? -1 : 1
        if (sign > 0) args.accept('+')
        const value = args.take()
        if (value.kind !== 'number') throw new Error('test 需要数值限制或系数名。')
        restriction = [sign * Number(value.text)]
      } else {
        const second = term()
        if (second === first) throw new Error('两个系数必须不同。')
        const contrast = Array<number>(k).fill(0)
        contrast[first] = 1
        contrast[second] = -1
        const result = linearCombination(model, contrast, model.level)
        args.done()
        return this.waldResult(model, result.stat ** 2, 1)
      }
      args.done()
    } else {
      while (args.peek()) indices.push(term())
      indices = [...new Set(indices)]
    }
    const values = Matrix.columnVector(indices.map((index, i) => model.coefficients[index] - (restriction?.[i] ?? 0)))
    const covariance = new Matrix(indices.map(i => indices.map(j => model.covariance[i][j])))
    const chi2 = values.transpose().mmul(inverse(covariance, 'Wald 检验的协方差')).mmul(values).get(0, 0)
    return this.waldResult(model, chi2, indices.length)
  }

  private waldResult(model: Model, chi2: number, a: number): Result {
    if (!(chi2 >= 0) || !Number.isFinite(chi2)) throw new Error('无法计算 Wald 检验。')
    const { df } = model
    const value = df === undefined ? chi2 : chi2 / a
    const p = df === undefined ? chisqTail(value, a) : fTail(value, a, df)
    return { title: 'Wald test', headers: [df === undefined ? 'chi2(' + a + ')' : 'F(' + a + ', ' + df + ')', 'Prob'], rows: [[value, p]], numeric: { value, p, df, modelDf: a }, returned: { [df === undefined ? 'chi2' : 'F']: value, p, df: a, ...(df === undefined ? {} : { df_r: df }) } }
  }
}
