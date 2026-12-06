import { absentValue, categoryKey, compare, numericMissing, isString, numeric, variable, varlist, type Data, type Value } from './dataset'
import { formatValue } from './displayFormat'
import { proportionTest, rankCorrelation, signedRanks } from './rankAndProportion'
import { ranksum } from './groupTests'
import { xtsum } from './panelDiagnostics'
import { confidence } from './models'
import { allowOptions, Cursor, type Command } from './syntax'
import { chisqTail, critical, moments, quantile, renderNumber, tTail, type Result } from './results'

const names = (data: Data, cols: number[]) => cols.map(index => data.variables[index].name)
const missing = absentValue
const values = (data: Data, col: number, rows: number[]) => rows.flatMap(index => {
  const value = numeric(data.rows[index][col])
  return value === null ? [] : [value]
})
const ordered = (a: number[]) => [...a].sort((left, right) => left - right)
const labels = (data: Data, col: number, value: Value) => data.variables[col].labels?.[String(value)] ?? formatValue(value, data.variables[col].format)

function summarize(data: Data, command: Command, rows: number[]): Result[] {
  allowOptions(command, ['detail', 'd'])
  const detailed = command.options.has('detail') || command.options.has('d')
  const columns = varlist(data, command.arguments, true)
  const percentages = [1, 5, 10, 25, 50, 75, 90, 95, 99]
  const sample = columns.map(col => {
    const dataValues = isString(data.variables[col]) ? [] : values(data, col, rows)
    return { name: data.variables[col].name, m: moments(dataValues), dataValues }
  })
  const returned = (m: ReturnType<typeof moments>, sorted?: number[], skewness?: number | null, kurtosis?: number | null) => ({
    N: m.n, sum_w: m.n, mean: m.mean, Var: m.variance, sd: m.variance === null ? null : Math.sqrt(m.variance),
    min: m.min, max: m.max, sum: m.sum,
    ...(sorted ? { ...Object.fromEntries(percentages.map(p => ['p' + p, quantile(sorted, p)])),
      skewness: skewness ?? null, kurtosis: kurtosis ?? null } : {}),
  })
  if (!detailed) return [{ title: 'Summary statistics', returned: sample.length ? returned(sample.at(-1)!.m) : {}, headers: ['Variable', 'Obs', 'Mean', 'Std. dev.', 'Min', 'Max'],
    rows: sample.map(({ name, m }) => [name, m.n, m.mean, m.variance === null ? null : Math.sqrt(m.variance), m.min, m.max]) }]
  return sample.map(({ name, m, dataValues }) => {
    const sorted = ordered(dataValues)
    const sums = m.mean === null ? [] : dataValues.map(value => value - m.mean!)
    const variance = m.variance === null ? null : m.variance * (m.n - 1) / m.n
    const shape = (degree: number) => variance ? sums.reduce((sum, value) => sum + (value / Math.sqrt(variance)) ** degree, 0) / m.n : null
    return { title: name, returned: returned(m, sorted, shape(3), shape(4)), lines: [
      'Obs = ' + m.n, 'Sum of wgt. = ' + m.n, 'Mean = ' + renderNumber(m.mean),
      'Std. dev. = ' + renderNumber(m.variance === null ? null : Math.sqrt(m.variance)),
      'Variance = ' + renderNumber(m.variance), 'Skewness = ' + renderNumber(shape(3)), 'Kurtosis = ' + renderNumber(shape(4)),
    ], headers: ['Percentile', 'Value', 'Smallest', 'Largest'],
    rows: percentages.map((p, i) => [p, quantile(sorted, p), i < 4 ? sorted[i] ?? null : '', i > 4 ? sorted[sorted.length - 9 + i] ?? null : '']) }
  })
}

function tabstat(data: Data, command: Command, rows: number[]): Result[] {
  allowOptions(command, ['save', 'casewise', 'nototal', 'missing'], ['statistics', 'stat', 'columns', 'by'])
  const columns = varlist(data, command.arguments)
  if (!columns.length) throw new Error('tabstat 需要变量列表。')
  const options = command.options.get('statistics') ?? command.options.get('stat')
  if (options?.some(token => token.kind !== 'word')) throw new Error('statistics() 需要合法的统计量名称。')
  const stats = options ? options.map(token => token.text) : ['mean']
  const layout = command.options.get('columns')
  const style = layout?.map(token => token.text).join('') ?? 'statistics'
  if (command.options.has('statistics') && command.options.has('stat')) throw new Error('statistics 与 stat 不能重复指定。')
  if (layout && (layout.length !== 1 || layout[0].kind !== 'word' || !['statistics', 'variables'].includes(style))) throw new Error('columns() 仅支持 statistics 或 variables。')
  const groupTokens = command.options.get('by')
  const group = groupTokens ? new Cursor(groupTokens) : undefined
  const groupIndex = group ? variable(data, group.name()) : undefined
  group?.done()
  if (groupIndex === undefined && (command.options.has('nototal') || command.options.has('missing'))) {
    throw new Error('tabstat 的 nototal 和 missing 选项需要 by()。')
  }
  const eligible = rows.filter(index => {
    const row = data.rows[index]
    return (!command.options.has('casewise') || columns.every(col => !missing(row[col]))) &&
      (groupIndex === undefined || command.options.has('missing') || !missing(row[groupIndex]))
  })
  if (!eligible.length) throw new Error('tabstat 没有有效观测。')
  const calculate = (selected: number[]) => columns.map(index => {
    const sample = values(data, index, selected), m = moments(sample)
    const sorted = ordered(sample)
    const fields: Record<string, number | null> = {
      n: m.n, count: m.n, sum: m.sum, mean: m.mean, sd: m.variance === null ? null : Math.sqrt(m.variance),
      variance: m.variance, min: m.min, max: m.max, median: quantile(sorted, 50), range: m.n ? m.max! - m.min! : null,
      semean: m.variance === null ? null : Math.sqrt(m.variance / m.n),
    }
    return stats.map(stat => {
      if (Object.hasOwn(fields, stat)) return fields[stat]
      if (/^p(?:1|5|10|25|50|75|90|95|99)$/.test(stat)) return quantile(sorted, Number(stat.slice(1)))
      throw new Error('不支持 tabstat 统计量 ' + stat + '。')
    })
  })
  const variables = names(data, columns)
  const tables: Result[] = []
  const scalars: NonNullable<Result['returned']> = {}
  const matrices: NonNullable<Result['matrices']> = {}
  const add = (name: string, label: string, selected: number[]) => {
    const matrix = calculate(selected)
    const transposed = stats.map((_, i) => matrix.map(row => row[i]))
    if (command.options.has('save')) matrices[name] = transposed
    tables.push(style === 'variables'
      ? { title: label, headers: ['Statistic', ...variables], rows: stats.map((stat, i) => [stat, ...transposed[i]]) }
      : { title: label, headers: ['Variable', ...stats], rows: matrix.map((row, i) => [variables[i], ...row]) })
  }
  if (groupIndex !== undefined) {
    const groups = new Map<Value, number[]>()
    for (const index of eligible) {
      const key = data.rows[index][groupIndex]
      const indices = groups.get(key) ?? []
      indices.push(index)
      groups.set(key, indices)
    }
    if (groups.size > 1000) throw new Error('tabstat 最多支持 1,000 个分组。')
    const orderedGroups = [...groups.keys()].sort(compare)
    orderedGroups.forEach((key, i) => {
      const name = renderNumber(labels(data, groupIndex, key))
      if (command.options.has('save')) scalars['name' + (i + 1)] = name
      add('Stat' + (i + 1), data.variables[groupIndex].name + ' = ' + name, groups.get(key)!)
    })
  }
  if (!command.options.has('nototal')) add('StatTotal', group ? 'Total' : 'Summary statistics', eligible)
  if (command.options.has('save')) Object.assign(tables.at(-1)!, { returned: scalars, matrices })
  return tables
}

function tabulate(data: Data, command: Command, rows: number[]): Result[] {
  allowOptions(command, ['missing', 'm', 'row', 'column', 'col', 'cell', 'chi2', 'nolabel', 'nofreq', 'exact'])
  const cols = varlist(data, command.arguments)
  if (!cols.length || cols.length > 2) throw new Error('tabulate 需要一个或两个变量。')
  if (cols.length === 1 && ['row', 'column', 'col', 'cell', 'chi2', 'nofreq', 'exact'].some(name => command.options.has(name))) throw new Error('该选项需要两个列联变量。')
  const obs = rows.map(index => cols.map(col => data.rows[index][col])).filter(row => command.options.has('missing') || command.options.has('m') || !row.some(missing))
  if (!obs.length) throw new Error('没有可用于制表的观测。')
  const unique = cols.map((_, index) => [...new Map(obs.map(row => [categoryKey(row[index]), row[index]])).values()].sort(compare))
  const display = (value: Value, at: number) => command.options.has('nolabel') ? value : labels(data, cols[at], value)
  if (unique.reduce((total, ids) => total * ids.length, 1) > 12000) throw new Error('频数表类别过多。')
  if (cols.length === 1) {
    const counts = new Map<string, number>()
    obs.forEach(([value]) => {
      const key = categoryKey(value)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    })
    let cumulative = 0
    return [{ title: 'One-way table', returned: { N: obs.length, r: unique[0].length }, headers: [data.variables[cols[0]].name, 'Freq.', 'Percent', 'Cum.'], rows: [
      ...unique[0].map(value => {
        const count = counts.get(categoryKey(value))!
        cumulative += count
        return [display(value, 0), count, count / obs.length * 100, cumulative / obs.length * 100]
      }), ['Total', obs.length, 100, ''],
    ] }]
  }
  const keys = unique.map(list => new Map(list.map((value, index) => [categoryKey(value), index])))
  const counts = unique[0].map(() => unique[1].map(() => 0))
  const rowTotals = unique[0].map(() => 0), colTotals = unique[1].map(() => 0)
  for (const [left, right] of obs) {
    const i = keys[0].get(categoryKey(left))!, j = keys[1].get(categoryKey(right))!
    counts[i][j]++; rowTotals[i]++; colTotals[j]++
  }
  const headers = [names(data, cols).join(' / '), ...unique[1].map(value => renderNumber(display(value, 1))), 'Total']
  const table = (title: string, matrix: (i: number, j: number) => number, totals: number[], all: (i: number) => number, joint: number): Result => ({
    title, headers, rows: [...counts.map((row, i) => [display(unique[0][i], 0), ...row.map((_, j) => matrix(i, j)), totals[i]]), ['Total', ...colTotals.map((_, i) => all(i)), joint]],
  })
  const output: Result[] = []
  const total = obs.length
  if (!command.options.has('nofreq')) output.push(table('Frequency', (i, j) => counts[i][j], rowTotals, i => colTotals[i], total))
  if (command.options.has('row')) output.push(table('Row percentages', (i, j) => 100 * counts[i][j] / rowTotals[i], rowTotals.map(() => 100), i => 100 * colTotals[i] / total, 100))
  if (command.options.has('column') || command.options.has('col')) output.push(table('Column percentages', (i, j) => 100 * counts[i][j] / colTotals[j], rowTotals.map(v => 100 * v / total), () => 100, 100))
  if (command.options.has('cell')) output.push(table('Cell percentages', (i, j) => 100 * counts[i][j] / total, rowTotals.map(v => 100 * v / total), i => 100 * colTotals[i] / total, 100))
  const returned: Record<string, number | null> = { N: total, r: counts.length, c: colTotals.length }
  if (command.options.has('chi2')) {
    const df = (counts.length - 1) * (colTotals.length - 1)
    const stat = counts.reduce((sum, row, i) => sum + row.reduce((subtotal, n, j) => {
      const expected = rowTotals[i] * colTotals[j] / total
      return subtotal + (n - expected) ** 2 / expected
    }, 0), 0)
    returned.chi2 = df ? stat : null
    returned.p = df ? chisqTail(stat, df) : null
    output.push({ title: 'Pearson chi-squared', headers: ['chi2', 'df', 'Pr'], rows: [[returned.chi2, df, returned.p]] })
  }
  if (command.options.has('exact')) {
    if (counts.length !== 2 || colTotals.length !== 2) throw new Error('当前 Fisher exact 仅支持 2 × 2 列联表。')
    const [two, one] = fisher2x2(counts[0][0], rowTotals[0], colTotals[0], total)
    returned.p_exact = two
    returned.p1_exact = one
    output.push({ title: 'Fisher exact test', headers: ['Two-sided', 'One-sided'], rows: [[two, one]], numeric: { two, one } })
  }
  if (!output.length) throw new Error('nofreq 需要至少选择一种其他制表统计量。')
  output.at(-1)!.returned = returned
  return output
}

// Ratios of successive hypergeometric masses. Starting at the mode avoids
// underflow in the normalization and preserves small, representable tails.
function fisher2x2(observed: number, row: number, column: number, total: number) {
  const low = Math.max(0, row + column - total), high = Math.min(row, column)
  const mode = Math.min(high, Math.max(low, Math.floor((row + 1) * (column + 1) / (total + 2))))
  const logs = Array<number>(high - low + 1)
  const step = (x: number) => Math.log(row - x) + Math.log(column - x) - Math.log(x + 1) - Math.log(total - row - column + x + 1)
  logs[mode - low] = 0
  for (let x = mode; x < high; x++) logs[x + 1 - low] = logs[x - low] + step(x)
  for (let x = mode; x > low; x--) logs[x - 1 - low] = logs[x - low] - step(x - 1)
  const threshold = logs[observed - low] + 1e-12
  let normalization = 0, two = 0, one = 0
  const left = observed * total <= row * column
  logs.forEach((value, index) => {
    const p = Math.exp(value)
    normalization += p
    if (value <= threshold) {
      two += p
      if (left ? index + low <= observed : index + low >= observed) one += p
    }
  })
  return [Math.min(1, two / normalization), Math.min(1, one / normalization)]
}

function correlations(data: Data, command: Command, rows: number[]): Result[] {
  const pairwise = command.name === 'pwcorr'
  allowOptions(command, pairwise ? ['sig', 'obs', 'listwise', 'casewise', 'bonferroni', 'sidak'] : ['covariance'])
  const bonf = command.options.has('bonferroni'), sidak = command.options.has('sidak')
  if (bonf && sidak) throw new Error('bonferroni 与 sidak 互斥。')
  const covariance = command.options.has('covariance')
  const columns = varlist(data, command.arguments, true)
  const cols = columns.filter(col => !isString(data.variables[col]))
  if (!cols.length || (command.arguments.length && cols.length !== columns.length)) throw new Error('相关系数需要数值变量。')
  if (cols.length > 128) throw new Error('相关系数矩阵最多支持 128 个变量。')
  const listwise = !pairwise || command.options.has('listwise') || command.options.has('casewise')
  const sample = listwise ? rows.filter(row => cols.every(col => !numericMissing(data.rows[row][col]))) : rows
  const pairs = cols.map((left, i) => cols.slice(0, i + 1).map(right => {
    const existing = listwise ? sample : sample.filter(row => !numericMissing(data.rows[row][left]) && !numericMissing(data.rows[row][right]))
    const a = values(data, left, existing), b = values(data, right, existing)
    const x = moments(a), y = moments(b)
    const cross = a.reduce((sum, value, j) => sum + (value - x.mean!) * (b[j] - y.mean!), 0)
    const cov = x.n > 1 ? cross / (x.n - 1) : null
    const r = x.variance && y.variance ? Math.max(-1, Math.min(1, cross / (x.n - 1) / Math.sqrt(x.variance * y.variance))) : null
    const p = r === null || x.n <= 2 ? null : tTail(r * Math.sqrt((x.n - 2) / (1 - r ** 2)), x.n - 2)
    const comparisons = cols.length * (cols.length - 1) / 2
    return { cov, r, n: x.n, p: p === null ? null : bonf ? Math.min(1, comparisons * p) : sidak && comparisons ? -Math.expm1(comparisons * Math.log1p(-p)) : p }
  }))
  const headers = ['', ...names(data, cols)]
  const result = (title: string, key: 'r' | 'n' | 'p' | 'cov'): Result => ({ title, headers,
    rows: pairs.map((row, i) => [headers[i + 1], ...row.map((stat, j) => key === 'p' && i === j ? '' : stat[key])]),
    lines: listwise ? ['Number of obs = ' + sample.length] : undefined,
  })
  const output = [result(covariance ? 'Covariance matrix' : 'Pearson correlations', covariance ? 'cov' : 'r'),
    ...(command.options.has('sig') ? [result('Two-sided significance', 'p')] : []),
    ...(command.options.has('obs') ? [result('Number of observations', 'n')] : [])]
  if (!pairwise) {
    output[0].returned = { N: sample.length, ...(cols.length === 2 ? { rho: pairs[1][0].r } : {}) }
    const matrix = cols.map((_, i) => cols.map((_, j) => pairs[Math.max(i, j)][Math.min(i, j)][covariance ? 'cov' : 'r']))
    if (matrix.every(row => row.every(value => value !== null))) output[0].matrices = { C: matrix as number[][] }
  }
  return output
}

function ttest(data: Data, command: Command, rows: number[]): Result {
  allowOptions(command, ['unpaired', 'unequal', 'welch'], ['by', 'level'])
  if (command.options.has('welch') && command.options.has('unequal')) throw new Error('unequal 与 welch 不能同时使用。')
  const cursor = new Cursor(command.arguments)
  const a = variable(data, cursor.name())
  if (isString(data.variables[a])) throw new Error('ttest 需要数值变量。')
  const group = command.options.get('by')
  const unpaired = command.options.has('unpaired')
  let left: number[]
  let right: number[] | undefined
  let paired: [number, number][] | undefined
  let nullMean = 0
  let title: string
  const groupNames: string[] = []
  if (group) {
    if (unpaired) throw new Error('by() 已指定独立两样本，不能同时指定 unpaired。')
    cursor.done()
    const by = new Cursor(group)
    const col = variable(data, by.name())
    by.done()
    const usable = rows.filter(index => !missing(data.rows[index][col]) && !numericMissing(data.rows[index][a]))
    const keys = [...new Set(usable.map(index => data.rows[index][col]))].sort(compare)
    if (keys.length !== 2) throw new Error('分组 t 检验需要恰好两个有效组。')
    ;[left, right] = keys.map(key => values(data, a, usable.filter(index => data.rows[index][col] === key)))
    groupNames.push(...keys.map(key => renderNumber(labels(data, col, key))))
    title = 'Two-sample t test'
  } else {
    cursor.expect('==')
    const token = cursor.peek()
    if (!token) throw new Error('ttest 缺少比较值。')
    if (token.kind === 'word') {
      const b = variable(data, cursor.name())
      if (unpaired) {
        left = values(data, a, rows)
        right = values(data, b, rows)
        groupNames.push(data.variables[a].name, data.variables[b].name)
        title = 'Two-sample t test'
      } else {
        paired = rows.flatMap((index): [number, number][] => {
          const x = numeric(data.rows[index][a]), y = numeric(data.rows[index][b])
          return x === null || y === null ? [] : [[x, y]]
        })
        left = paired.map(([x, y]) => x - y)
        title = 'Paired t test'
      }
    } else {
      const sign = cursor.accept('-') ? -1 : cursor.accept('+') ? 1 : 1
      const value = cursor.take()
      nullMean = sign * Number(value.text)
      if (value.kind !== 'number' || !Number.isFinite(nullMean) || unpaired) throw new Error('无效的单样本检验均值或选项。')
      left = values(data, a, rows)
      title = 'One-sample t test'
    }
    cursor.done()
  }
  const m = moments(left), other = right ? moments(right) : undefined
  const unequal = command.options.has('unequal') || command.options.has('welch')
  if (unequal && !other) throw new Error('unequal 和 welch 仅用于独立两样本。')
  if (m.n < 2 || (other && other.n < 2)) throw new Error('每组至少需要两条有效观测。')
  const va = m.variance! / m.n, vb = other ? other.variance! / other.n : 0
  const pooledDf = m.n + (other?.n ?? 1) - 2
  const se = Math.sqrt(!other || unequal ? va + vb : ((m.n - 1) * m.variance! + (other.n - 1) * other.variance!) / pooledDf * (1 / m.n + 1 / other.n))
  if (!(se > 0) || !Number.isFinite(se)) throw new Error('有效样本没有足够的变异。')
  const df = !other ? m.n - 1 : !unequal ? pooledDf :
    command.options.has('welch') ? (va + vb) ** 2 / (va ** 2 / (m.n + 1) + vb ** 2 / (other.n + 1)) - 2
      : (va + vb) ** 2 / (va ** 2 / (m.n - 1) + vb ** 2 / (other.n - 1))
  const estimate = m.mean! - (other?.mean ?? 0)
  const stat = (estimate - nullMean) / se
  const two = tTail(stat, df), low = stat < 0 ? two / 2 : 1 - two / 2, high = stat >= 0 ? two / 2 : 1 - two / 2
  const level = confidence(command)
  const width = critical(level, df) * se
  const sampleReturns = (sample: ReturnType<typeof moments>, index: 1 | 2) => {
    const sd = Math.sqrt(sample.variance!), se = sd / Math.sqrt(sample.n)
    const halfWidth = critical(level, sample.n - 1) * se
    return { ['N_' + index]: sample.n, ['mu_' + index]: sample.mean, ['sd_' + index]: sd,
      ['se_' + index]: se, ['lb_' + index]: sample.mean! - halfWidth, ['ub_' + index]: sample.mean! + halfWidth }
  }
  const returned = paired ? { ...sampleReturns(moments(paired.map(pair => pair[0])), 1),
    ...sampleReturns(moments(paired.map(pair => pair[1])), 2), sd_diff: Math.sqrt(m.variance!) }
    : { ...sampleReturns(m, 1), ...(other ? sampleReturns(other, 2) : {}) }
  return { title, lines: ['H0: ' + (right || title.startsWith('Paired') ? 'diff' : 'mean') + ' = ' + nullMean,
    ...(other ? groupNames.map((name, i) => name + ': N = ' + (i ? other.n : m.n) + ', mean = ' + renderNumber(i ? other.mean : m.mean)) : ['Number of obs = ' + m.n]),
    'Degrees of freedom = ' + renderNumber(df), 'Pr(T < t) = ' + renderNumber(low), 'Pr(T > t) = ' + renderNumber(high)],
    headers: ['Estimate', 'Std. err.', 't', 'P>|t|', '[' + level + '% conf.', 'interval]'],
    rows: [[estimate, se, stat, two, estimate - width, estimate + width]],
    numeric: { estimate, se, stat, df, p: two, interval: [estimate - width, estimate + width], n: m.n, n2: other?.n },
    returned: { ...returned, se, t: stat, df_t: df, p: two, p_l: low, p_u: high, level,
      ...(paired || other ? { mu_diff: estimate, lb_diff: estimate - width, ub_diff: estimate + width } : {}) },
  }
}

export const statistics = new Set(['describe', 'codebook', 'list', 'count', 'misstable', 'summarize', 'tabstat', 'tabulate', 'correlate', 'pwcorr', 'ttest', 'xtsum', 'ranksum', 'prtest', 'spearman', 'ktau', 'signrank'])
export function stats(data: Data, command: Command, rows: number[]): Result[] {
  switch (command.name) {
    case 'summarize': return summarize(data, command, rows)
    case 'tabstat': return tabstat(data, command, rows)
    case 'tabulate': return tabulate(data, command, rows)
    case 'correlate':
    case 'pwcorr': return correlations(data, command, rows)
    case 'prtest': return [proportionTest(data, command, rows)]
    case 'spearman':
    case 'ktau': return [rankCorrelation(data, command, rows)]
    case 'signrank': return [signedRanks(data, command, rows)]
    case 'ranksum': return [ranksum(data, command, rows)]
    case 'xtsum': return xtsum(data, command, rows)
    case 'ttest': return [ttest(data, command, rows)]
  }
  if (command.name === 'count') {
    allowOptions(command)
    new Cursor(command.arguments).done()
    return [{ title: 'Count', lines: [String(rows.length)], numeric: { N: rows.length }, returned: { N: rows.length } }]
  }
  const misstable = command.name === 'misstable'
  if (misstable) new Cursor(command.arguments).expect('summarize')
  const cols = varlist(data, misstable ? command.arguments.slice(1) : command.arguments, true)
  const variables = cols.map(col => data.variables[col])
  switch (command.name) {
    case 'describe':
      allowOptions(command, ['short'])
      return [{ title: 'Contains data', lines: [...(data.label ? [data.label] : []), 'Observations: ' + data.rows.length, 'Variables: ' + data.variables.length,
        'Sorted by: ' + data.sorted.join(' ')], ...(command.options.has('short') ? {} : {
          headers: ['Variable name', 'Storage type', 'Display format', 'Variable label'], rows: variables.map(v => [v.name, v.type, v.format ?? '', v.label]),
        }) }]
    case 'list': {
      allowOptions(command, ['noobs', 'nolabel'])
      const show = rows.slice(0, 1000)
      const hasObs = !command.options.has('noobs')
      return [{ title: 'List', headers: [...(hasObs ? ['Obs'] : []), ...names(data, cols)], rows: show.map(index =>
        [...(hasObs ? [index + 1] : []), ...cols.map(col => command.options.has('nolabel') ? formatValue(data.rows[index][col], data.variables[col].format) : labels(data, col, data.rows[index][col]))]),
        lines: show.length === rows.length ? undefined : ['仅在结果区显示前 1,000 条观测（共 ' + rows.length + ' 条）。'],
      }]
    }
    case 'codebook':
      allowOptions(command, ['compact'])
      return [{ title: 'Codebook', headers: ['Variable', 'Type', 'Unique', 'Missing', 'Min', 'Max', 'Label'],
        rows: cols.map((col, i) => {
          const vals = rows.map(row => data.rows[row][col])
          const distinct = [...new Set(vals.filter(v => !missing(v)))].sort(compare)
          return [variables[i].name, variables[i].type, distinct.length, vals.filter(missing).length, distinct[0] ?? null, distinct.at(-1) ?? null, variables[i].label]
        }) }]
    case 'misstable':
      allowOptions(command, ['all'])
      return [{ title: 'Missing-value patterns', headers: ['Variable', 'Obs=.', 'Obs>.', 'Obs<.', 'Unique', 'Min', 'Max'],
        rows: cols.filter(col => !isString(data.variables[col])).flatMap(col => {
          const vals = values(data, col, rows)
          const absent = rows.length - vals.length
          const system = rows.filter(i => data.rows[i][col] === null).length
          const m = moments(vals)
          return absent || command.options.has('all') ?
            [[data.variables[col].name, system, absent - system, vals.length, new Set(vals).size, m.min, m.max]] : []
        }) }]
  }
  throw new Error('当前兼容范围不支持 ' + command.name + '。')
}
