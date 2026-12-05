import { assertNew, dimensions, numeric, sortedData, storeValue, variable, type Data, type Storage } from './dataset'
import { type Obs } from './expression'
import { margins } from './margins'
import { Matrix, inverse } from './linearAlgebra'
import { confidence, diagnostic, fit, linearCombination, modelResult, type Model } from './models'
import { fitPanel } from './panelModels'
import { operate, operations, sampleFor } from './operations'
import { chisqTail, fTail, textResult, type Result } from './results'
import { statistics, stats } from './statistics'
import { allowOptions, Cursor, logicalLines, parse, type Command } from './syntax'

export interface Entry {
  command: string
  elapsed: number
  results?: Result[]
  error?: string
  replay?: string
}
const regressions = new Set(['regress', 'logit', 'probit', 'ivregress', 'areg', 'xtreg'])
const qualifiers = new Set(['list', 'count', 'misstable', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest',
  'generate', 'replace', 'egen', 'drop', 'keep', 'regress', 'ivregress', 'logit', 'probit', 'predict', 'areg', 'xtreg'])
const grouped = new Set(['list', 'count', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest', 'egen', 'generate', 'replace'])
const entryError = (error: unknown) => error instanceof Error ? error.message : String(error)

export class AnalysisEngine {
  data: Data
  readonly history: Entry[] = []
  private model?: Model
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

  private execute(command: Command): Result[] {
    const { name } = command
    if ((command.condition || command.range) && !qualifiers.has(name)) throw new Error(name + ' 当前不支持 if 或 in。')
    if (command.weight && name !== 'regress' && !regressions.has(name)) throw new Error(name + ' 当前不支持权重。')
    if (command.by && !grouped.has(name)) throw new Error(name + ' 当前不支持 by / bysort。')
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
    let data = operations.has(name) || command.by?.sort || name === 'predict' ? structuredClone(this.data) : this.data
    const by = command.by
    let populations: Obs[][] = [data.rows.map((_, index) => ({ index, position: index, size: data.rows.length }))]
    if (by) {
      const indices = [...by.keys, ...by.order].map(key => variable(data, key))
      const keys = indices.map(index => data.variables[index].name)
      if (new Set(indices).size !== indices.length) throw new Error('分组和组内排序变量不得重复。')
      if (by.sort) data = sortedData(data, indices)
      else if (!keys.every((key, index) => data.sorted[index] === key)) throw new Error('数据尚未按 by 指定的键排序。')
      const groups: number[][] = []
      let current: number[] = []
      let previous: string | undefined
      data.rows.forEach((row, index) => {
        const key = JSON.stringify(indices.slice(0, by.keys.length).map(col => row[col]))
        if (key !== previous) { current = []; groups.push(current); previous = key }
        current.push(index)
      })
      populations = groups.map(group => group.map((index, position) => ({ index, position, size: group.length })))
      if (!populations.length) throw new Error('没有观测可用于分组。')
      // bysort ties are not deterministic in native Stata. Reject grouped
      // commands whose values could depend on tie order.
      if (by.sort && /\b_n\b/.test([...command.arguments, ...command.condition ?? []].map(token => token.text).join(' '))) {
        if (new Set(data.rows.map(row => JSON.stringify(indices.map(col => row[col])))).size !== data.rows.length) {
          throw new Error('bysort 和 _n 需要能唯一确定行顺序的组内排序变量。')
        }
      }
    }
    const eligible = populations.map(population => sampleFor(data, command, population))
    const selected = eligible[0].map(item => item.index)
    if (regressions.has(name)) {
      this.model = name === 'areg' || name === 'xtreg' ? fitPanel(data, command, selected) : fit(data, command, selected)
      return [modelResult(this.model)]
    }
    if (name === 'estimates') return this.estimates(command)
    if (['predict', 'test', 'lincom', 'estat', 'margins'].includes(name)) {
      const output = this.post(data, command, selected)
      if (name === 'predict') this.data = data
      return [output]
    }
    if (!statistics.has(name) && !operations.has(name)) throw new Error('当前兼容范围不支持命令 ' + name + '。')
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
    } else if (by && name === 'egen') {
      const options = new Map(command.options)
      if (options.has('by')) throw new Error('egen 不能同时指定 by() 和 by 前缀。')
      options.set('by', by.keys.map(text => ({ kind: 'word', text })))
      output = operate(data, { ...command, by: undefined, options }, eligible.flat())
    } else output = operate(data, command, eligible.flat())
    if (data !== this.data) this.data = data
    return output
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
    allowOptions(command, ['se', 'p', 't'], ['stats'])
    const extras = ['se', 'p', 't'].filter(option => command.options.has(option))
    if (extras.length > 1) throw new Error('estimates table 只能同时显示 se、p、t 之一。')
    const selected = new Map<string, Model>()
    while (args.peek()) {
      const name = args.name()
      const model = name === '_all' ? undefined : this.models.get(name)
      if (!model) throw new Error('找不到模型 ' + name + '，请显式列出已存储的模型。')
      selected.set(name, model)
    }
    if (!selected.size) throw new Error('请列出已存储的模型。')
    const models = [...selected.values()]
    const rows: Result['rows'] = []
    for (const term of new Set(models.flatMap(model => model.names))) {
      rows.push([term, ...models.map(model => model.coefficients[model.names.indexOf(term)] ?? null)])
      if (extras.length) rows.push(['  ' + extras[0], ...models.map(model => {
        const index = model.names.indexOf(term)
        if (index < 0) return null
        if (extras[0] === 'p') return model.pValues[index]
        if (extras[0] === 't') return model.coefficients[index] / model.standardErrors[index]
        return model.standardErrors[index]
      })])
    }
    for (const token of command.options.get('stats') ?? []) {
      if (!['N', 'r2', 'r2_a', 'rmse'].includes(token.text)) throw new Error('不支持估计表统计量 ' + token.text + '。')
      rows.push([token.text, ...models.map(model => ({ N: model.n, r2: ['regress', 'areg'].includes(model.method) ? model.r2 : undefined, r2_a: model.adjR2, rmse: model.rmse })[token.text] ?? null)])
    }
    return [{ title: 'Estimates table', headers: ['Variable', ...selected.keys()], rows }]
  }

  private post(data: Data, command: Command, selected: number[]): Result {
    const model = this.model
    if (!model) throw new Error('请先运行支持的模型估计。')
    const args = new Cursor(command.arguments)
    if (command.name === 'margins') {
      if (model.data !== this.data) throw new Error('工作数据在模型估计后已更改，请重新估计后再计算边际效应。')
      return margins(model, command)
    }
    if (command.name === 'estat') {
      allowOptions(command)
      const name = args.name()
      args.done()
      return diagnostic(model, name)
    }
    if (command.name === 'predict') {
      allowOptions(command, ['xb', 'residuals', 'resid', 'pr'])
      if (model.data !== this.data) throw new Error('工作数据在模型估计后已更改，请重新估计后再预测。')
      const flags = [...command.options.keys()]
      if (flags.length > 1) throw new Error('只能指定一种预测结果。')
      const flag = flags[0]
      const binary = ['logit', 'probit'].includes(model.method)
      if (binary ? (flag && flag !== 'pr') : flag === 'pr') throw new Error('当前模型不支持请求的预测类型。')
      let name = args.name()
      let storage: Storage = 'float'
      if (name === 'float' || name === 'double') { storage = name; name = args.name() }
      args.done()
      assertNew(data, name)
      const residual = flag === 'residuals' || flag === 'resid'
      if (residual && model.method !== 'regress') throw new Error('当前只支持线性回归残差。')
      const sample = new Set(selected)
      data.rows.forEach((row, index) => {
        let value = sample.has(index) ? model.fitted(index) : null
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
      if (index < 0) throw new Error('当前模型中没有可估计的系数 ' + name + '。')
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
        rows: [[result.coefficient, result.se, result.stat, result.p, result.lower, result.upper]], numeric: result }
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
    return { title: 'Wald test', headers: [df === undefined ? 'chi2(' + a + ')' : 'F(' + a + ', ' + df + ')', 'Prob'], rows: [[value, p]], numeric: { value, p, df, modelDf: a } }
  }
}
