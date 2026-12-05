import { dataCommand, dataCommands } from './dataCommands'
import { diagnostic } from './diagnostics'
import { formatValue, readFormat } from './displayFormat'
import { assertNew, dimensions, numeric, sortedData, storeValue, variable, type Data, type Storage } from './dataset'
import { expression, type Obs, type StoredResult } from './expression'
import { anova } from './groupTests'
import { margins } from './margins'
import { Matrix, independentColumns, inverse } from './linearAlgebra'
import { confidence, fit, linearCombination, modelResult, type Model } from './models'
import { hausman, randomEffectsTest } from './panelDiagnostics'
import { fitPanel } from './panelModels'
import { operate, operations, sampleFor } from './operations'
import { chisqTail, displayP, fTail, renderNumber, textResult, type Result } from './results'
import { estimationResults, modelLikelihood, sameEstimationData, type Stored } from './returned'
import { statistics, stats } from './statistics'
import { allowOptions, Cursor, lex, logicalLines, parse, type Command } from './syntax'

export interface Entry {
  command: string
  elapsed: number
  results?: Result[]
  error?: string
  replay?: string
}
const regressions = new Set(['regress', 'logit', 'probit', 'ivregress', 'areg', 'xtreg', 'newey'])
const qualifiers = new Set(['list', 'count', 'misstable', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest',
  'generate', 'replace', 'egen', 'drop', 'keep', 'regress', 'ivregress', 'logit', 'probit', 'predict', 'areg', 'xtreg', 'assert', 'collapse', 'duplicates', 'newey', 'xtsum', 'ranksum', 'anova'])
const grouped = new Set(['list', 'count', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest', 'egen', 'generate', 'replace', 'assert', 'xtsum'])
const changesObservations = new Set(['sort', 'gsort', 'reshape', 'collapse', 'duplicates', 'tsset', 'xtset'])
const entryError = (error: unknown) => error instanceof Error ? error.message : String(error)

export class AnalysisEngine {
  data: Data
  readonly history: Entry[] = []
  private model?: Model
  private returned: Stored = {}
  private preserved?: Data
  private observationOrder = 0
  private models = new Map<string, Model>()
  private macros = new Map<string, string>()
  constructor(readonly initial: Data) { this.data = initial }

  summary() { return dimensions(this.data) }
  output() {
    return this.history.map(entry => '. ' + entry.command + '\n' + (entry.error ?? entry.results?.map(textResult).join('\n\n') ?? '')).join('\n\n')
  }
  replay() { return this.history.flatMap(entry => entry.replay ? [entry.replay] : []) }

  run(input: string): Entry[] {
    const batch: Entry[] = []
    let lines: string[]
    try { lines = logicalLines(input) }
    catch (error) {
      const entry = { command: input, elapsed: 0, error: entryError(error) }
      this.history.push(entry)
      return [entry]
    }
    for (const line of lines) {
      const started = performance.now()
      try {
        const macro = /^(local|global)\s+([a-zA-Z_]\w{0,30})\s+(?:"([^"$`\r\n]+)"|([a-zA-Z0-9_.+-]+))$/.exec(line)
        let results: Result[]
        let replay = line
        if (macro) {
          this.macros.set(macro[1] + ':' + macro[2], macro[3] ?? macro[4])
          results = [{ title: macro[1], lines: [macro[2]] }]
        } else {
          // Macro expansion precedes tokenization in Stata. Only literal assignments
          // and two native reference forms are accepted here.
          const expand = (kind: string, name: string) => {
            const value = this.macros.get(kind + ':' + name)
            if (value === undefined) throw new Error('宏未定义：' + name)
            return value
          }
          const expanded = line.includes('`') || line.includes('$') ? line.replace(/`([a-zA-Z_]\w*)'|\$\{([a-zA-Z_]\w*)\}|\$([a-zA-Z_]\w*)/g,
            (_match, local, global, simple) => local ? expand('local', local) : expand('global', global ?? simple)) : line
          if (/[`$]/.test(expanded)) throw new Error('该宏或扩展宏语法暂未支持。')
          const localExpression = /^local\s+([a-zA-Z_]\w{0,30})\s*=\s*(.+)$/.exec(expanded)
          if (localExpression) {
            const value = this.scalar(lex(localExpression[2]))
            if (typeof value === 'string') throw new Error('当前 local = 仅支持数值表达式。')
            this.macros.set('local:' + localExpression[1], value === null ? '.' : String(value))
            results = [{ title: 'local', lines: [localExpression[1]] }]
          } else {
            const parsed = parse(expanded)
            results = this.execute(parsed)
            // Stata's default sort does not guarantee the order of ties.
            // A stable sort followed by by reproduces the observed order.
            if (parsed.name === 'sort' && !parsed.options.has('stable')) {
              replay = 'sort ' + parsed.arguments.map(token => token.text).join(' ') + ', stable'
            } else if (parsed.by?.sort) {
              const { keys, order } = parsed.by
              replay = 'sort ' + [...keys, ...order].join(' ') + ', stable\n' + expanded.replace(/^bys(?:ort)?\b/, 'by')
            }
          }
        }
        const entry = { command: line, results, elapsed: performance.now() - started, replay }
        this.history.push(entry)
        batch.push(entry)
      } catch (error) {
        const entry = { command: line, error: entryError(error), elapsed: performance.now() - started }
        this.history.push(entry)
        batch.push(entry)
      }
    }
    return batch
  }

  private stored(data: Data): StoredResult {
    const model = this.model
    const r = this.returned
    const e = estimationResults(model)
    let indices: Set<number> | undefined
    return (kind, key, obs) => {
      if (kind === 'e' && key === 'sample') {
        if (!model || (!indices && !sameEstimationData(data, model))) throw new Error('当前工作数据无法安全重建 e(sample)。')
        indices ??= new Set(model.sample)
        return Number(indices.has(obs.index))
      }
      const values = kind === 'r' ? r : e
      if (!Object.hasOwn(values, key)) throw new Error('当前不支持或没有结果 ' + kind + '(' + key + ')。')
      return values[key]
    }
  }

  private scalar(tokens: Command['arguments']) {
    if (tokens.some(token => token.kind === 'word' && token.text === '_n')) throw new Error('暂不支持 display 的 _n 控制符。')
    // Restrict scalar calls to non-observation expressions.
    return expression({ ...this.data, variables: [], rows: [] }, tokens,
      { stored: (kind, key, obs) => {
        if (kind === 'e' && key === 'sample') throw new Error('标量表达式不支持 e(sample)。')
        return this.stored(this.data)(kind, key, obs)
      } })({ index: 0, position: 0, size: this.data.rows.length })
  }

  private execute(command: Command): Result[] {
    const { name } = command
    if (name === 'xtsum' && command.range) throw new Error('xtsum 不支持 in。')
    if ((command.condition || command.range) && !qualifiers.has(name)) throw new Error(name + ' 当前不支持 if 或 in。')
    if (command.weight && name !== 'regress' && !regressions.has(name)) throw new Error(name + ' 当前不支持权重。')
    if (command.by && !grouped.has(name)) throw new Error(name + ' 当前不支持 by / bysort。')
    if (name === 'preserve' || name === 'restore') {
      allowOptions(command)
      new Cursor(command.arguments).done()
      if (name === 'preserve') {
        if (this.preserved) throw new Error('已有 preserve 尚未 restore。')
        this.preserved = this.data
      } else {
        if (!this.preserved) throw new Error('没有可还原的 preserve 数据集。')
        this.data = this.preserved
        this.preserved = undefined
      }
      return [{ title: name }]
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
      // No random function is exposed until Stata RNG equivalence is established.
      return [{ title: 'Seed', lines: [String(seed)] }]
    }
    let data = operations.has(name) || dataCommands.has(name) || command.by?.sort || name === 'predict' ? structuredClone(this.data) : this.data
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
    if (name === 'anova') {
      const estimated = anova(data, command, selected)
      this.model = estimated.model
      return [estimated.result]
    }
    if (regressions.has(name)) {
      const model = name === 'areg' || name === 'xtreg' ? fitPanel(data, command, selected) : fit(data, command, selected)
      const result = modelResult(model)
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
      this.returned = output.returned ?? {}
      return [output]
    }
    if (['predict', 'test', 'lincom', 'estat', 'margins'].includes(name)) {
      const output = this.post(data, command, selected)
      if (name === 'predict') this.data = data
      else if (output.returned || ['test', 'lincom', 'estat', 'margins'].includes(name)) this.returned = output.returned ?? {}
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
      this.returned = output.at(-1)?.returned ?? {}
    } else if (dataCommands.has(name)) {
      output = dataCommand(data, command, eligible.flat())
      if (name === 'duplicates') this.returned = output.at(-1)?.returned ?? {}
    } else if (by && name === 'egen') {
      const options = new Map(command.options)
      if (options.has('by')) throw new Error('egen 不能同时指定 by() 和 by 前缀。')
      options.set('by', by.keys.map(text => ({ kind: 'word', text })))
      output = operate(data, { ...command, by: undefined, options }, eligible.flat(), stored)
    } else output = operate(data, command, eligible.flat(), stored)
    this.commitData(data, command)
    return output
  }

  private commitData(data: Data, command: Command) {
    if (data === this.data) return
    const name = command.name
    if (command.by?.sort || (changesObservations.has(name) &&
      (name !== 'duplicates' || command.arguments[0]?.text === 'drop') &&
      (!['tsset', 'xtset'].includes(name) || command.arguments.length > 0))) {
      data.observationOrder = ++this.observationOrder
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
    if (action !== 'table') throw new Error('estimates 当前支持 store、restore 和 table。')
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
      if (!['aic', 'bic', 'rank', 'N', 'r2', 'r2_a', 'rmse', 'll', 'll_0', 'r2_p', 'F', 'chi2', 'p', 'df_m', 'df_r', 'N_clust'].includes(name) &&
          !stored.some(result => typeof result[name] === 'number')) throw new Error('不支持估计表统计量 ' + name + '。')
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
      return margins(model, command)
    }
    if (command.name === 'estat') {
      const name = args.name()
      return diagnostic(model, name, command, command.arguments.slice(args.index))
    }
    if (command.name === 'predict') {
      allowOptions(command, ['xb', 'residuals', 'resid', 'pr', 'stdp'])
      if (!sameEstimationData(this.data, model)) throw new Error('工作数据在模型估计后已更改，请重新估计后再预测。')
      const flags = [...command.options.keys()]
      if (flags.length > 1) throw new Error('只能指定一种预测结果。')
      const flag = flags[0]
      const binary = ['logit', 'probit'].includes(model.method)
      if (binary ? (flag && !['pr', 'xb', 'stdp'].includes(flag)) : flag === 'pr') throw new Error('当前模型不支持请求的预测类型。')
      let name = args.name()
      let storage: Storage = 'float'
      if (name === 'float' || name === 'double') { storage = name; name = args.name() }
      args.done()
      assertNew(data, name)
      const residual = flag === 'residuals' || flag === 'resid'
      if (residual && model.method !== 'regress') throw new Error('当前只支持线性回归残差。')
      if (flag === 'stdp' && !model.designAt) throw new Error('该模型暂不支持 predict, stdp。')
      const sample = new Set(selected)
      data.rows.forEach((row, index) => {
        let value = sample.has(index) ? model.fitted(index) : null
        if (sample.has(index) && (flag === 'stdp' || binary && flag === 'xb')) {
          const design = model.designAt!(index)
          value = design ? linearCombination(model, design, model.level)[flag === 'stdp' ? 'se' : 'coefficient'] : null
        }
        if (value !== null && residual) {
          const observed = model.observed(index)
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
