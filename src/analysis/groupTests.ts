import { absentValue, compare, numericMissing, isString, numeric, variable, type Data, type Value } from './dataset'
import { fit } from './models'
import { chisqTail, fTail, moments, pValue, renderNumber, tTail, type Result } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

function observations(data: Data, outcome: number, group: number, sample: number[]) {
  if (isString(data.variables[outcome])) throw new Error('结果变量必须为数值。')
  return sample.flatMap(i => {
    const value = numeric(data.rows[i][outcome]), key = data.rows[i][group]
    return value === null || absentValue(key) ? [] : [{ value, key }]
  })
}

export function ranksum(data: Data, command: Command, sample: number[]): Result {
  allowOptions(command, ['porder'], ['by'])
  const cursor = new Cursor(command.arguments)
  const outcome = variable(data, cursor.name())
  cursor.done()
  const by = new Cursor(command.options.get('by') ?? [])
  if (!by.peek()) throw new Error('ranksum 必须指定 by(groupvar)。')
  const group = variable(data, by.name())
  by.done()
  const input = observations(data, outcome, group, sample).sort((a, b) => a.value - b.value)
  const groups = [...new Set(input.map(row => row.key))].sort(compare)
  if (groups.length !== 2) throw new Error('ranksum 需要恰好两个有效组。')
  const n = input.length, n1 = input.filter(row => row.key === groups[0]).length, n2 = n - n1
  let ties = 0, rankSum = 0
  for (let start = 0; start < n;) {
    let end = start + 1, members = Number(input[start].key === groups[0])
    while (end < n && input[start].value === input[end].value) {
      members += Number(input[end].key === groups[0])
      end++
    }
    const size = end - start
    ties += size ** 3 - size
    rankSum += members * (start + 1 + end) / 2
    start = end
  }
  const expected = n1 * (n + 1) / 2
  const variance = n1 * n2 / 12 * (n + 1 - ties / (n * (n - 1)))
  if (!(variance > 0)) throw new Error('全部观测并列，秩和检验方差为零。')
  const z = (rankSum - expected) / Math.sqrt(variance), p = pValue(z)
  const u = rankSum - n1 * (n1 + 1) / 2
  const porder = u / (n1 * n2)
  return { title: 'Wilcoxon rank-sum test', lines: ['z = ' + z, 'Prob > |z| = ' + p,
    ...(command.options.has('porder') ? ['P(group 1 > group 2) + 0.5 P(tie) = ' + porder] : [])],
    headers: [data.variables[group].name, 'Obs', 'Rank sum', 'Expected'],
    rows: [[groups[0], n1, rankSum, expected], [groups[1], n2, n * (n + 1) / 2 - rankSum, n2 * (n + 1) / 2]],
    numeric: { n1, n2, z, p, u, porder }, returned: { N: n, N_1: n1, N_2: n2, z, p, Var_a: variance, group1: groups[0], sum_obs: rankSum, sum_exp: expected,
      p_l: z < 0 ? p / 2 : 1 - p / 2, p_u: z >= 0 ? p / 2 : 1 - p / 2,
      ...(command.options.has('porder') ? { porder } : {}) } }
}

export function anova(data: Data, command: Command, sample: number[]) {
  allowOptions(command)
  const cursor = new Cursor(command.arguments)
  const outcome = variable(data, cursor.name())
  const term = cursor.take()
  if (term.kind !== 'word') throw new Error('anova 需要一个分类变量。')
  const group = variable(data, term.text.replace(/^i\./, ''))
  cursor.done()
  const input = observations(data, outcome, group, sample)
  const groups = new Map<Value, number[]>()
  for (const { value, key } of input) {
    if (typeof key !== 'number' || !Number.isSafeInteger(key) || key < 0) {
      throw new Error('当前单因素 anova 要求非负整数的组编码。')
    }
    const values = groups.get(key) ?? []
    values.push(value)
    groups.set(key, values)
  }
  const n = input.length, df1 = groups.size - 1, df2 = n - groups.size
  if (df1 < 1 || df2 < 1) throw new Error('anova 至少需要两个非空组及正的残差自由度。')
  const total = moments(input.map(row => row.value))
  let between = 0, within = 0
  for (const values of groups.values()) {
    const m = moments(values)
    between += m.n * (m.mean! - total.mean!) ** 2
    within += (m.n - 1) * (m.variance ?? 0)
  }
  if (!(within > 0)) throw new Error('组内变异为零，无法进行 ANOVA 推断。')
  const statistic = between / df1 / (within / df2), p = fTail(statistic, df1, df2)
  const model = fit(data, { ...command, name: 'regress', arguments: [
    { kind: 'word', text: data.variables[outcome].name },
    { kind: 'word', text: 'i.' + data.variables[group].name },
  ] }, sample)
  model.method = 'anova'
  const result: Result = { title: 'One-way analysis of variance',
    headers: ['Source', 'SS', 'df', 'MS', 'F', 'Prob > F'],
    rows: [[data.variables[group].name, between, df1, between / df1, statistic, p],
      ['Residual', within, df2, within / df2, '', ''], ['Total', between + within, n - 1, (between + within) / (n - 1), '', '']],
    numeric: { n, df1, df2, between, within, statistic, p } }
  return { model, result }
}

export function oneway(data: Data, command: Command, sample: number[]): Result[] {
  allowOptions(command, ['tabulate', 'missing', 'nolabel', 'noanova', 'bonferroni'])
  const args = new Cursor(command.arguments)
  const outcome = variable(data, args.name())
  const factor = variable(data, args.name())
  args.done()
  if (isString(data.variables[outcome]) || isString(data.variables[factor])) throw new Error('oneway 需要数值响应与分组变量。')
  const includeMissing = command.options.has('missing')
  const groups = new Map<Value, number[]>()
  const all: number[] = []
  for (const i of sample) {
    const value = numeric(data.rows[i][outcome]), key = data.rows[i][factor]
    if (value === null || numericMissing(key) && !includeMissing) continue
    all.push(value)
    const group = groups.get(key) ?? []
    group.push(value)
    groups.set(key, group)
  }
  const dfm = groups.size - 1, dfr = all.length - groups.size
  if (dfm < 1 || dfr < 1) throw new Error('oneway 至少需要两个非空组及正的残差自由度。')
  const total = moments(all)
  const summaries = [...groups.keys()].sort(compare).map(key => ({ key, ...moments(groups.get(key)!) }))
  const mss = summaries.reduce((sum, group) => sum + group.n * (group.mean! - total.mean!) ** 2, 0)
  const rss = summaries.reduce((sum, group) => sum + (group.n - 1) * (group.variance ?? 0), 0)
  const ms = rss / dfr
  const F = ms > 0 ? (mss / dfm) / ms : null
  const p = F === null ? null : fTail(F, dfm, dfr)
  let chi2bart: number | null = null
  if (summaries.every(group => group.variance !== null && group.variance > 0)) {
    const correction = 1 + (summaries.reduce((sum, m) => sum + 1 / (m.n - 1), 0) - 1 / dfr) / (3 * dfm)
    chi2bart = Math.max(0, (dfr * Math.log(ms) - summaries.reduce((sum, m) => sum + (m.n - 1) * Math.log(m.variance!), 0)) / correction)
  }
  const pBartlett = chi2bart === null ? null : chisqTail(chi2bart, dfm)
  const values = [[mss, dfm, mss / dfm, F, p], [rss, dfr, ms, null, null],
    [mss + rss, all.length - 1, (mss + rss) / (all.length - 1), null, null]]
  const results: Result[] = []
  if (command.options.has('tabulate')) {
    const label = (key: Value) => command.options.has('nolabel') ? key : data.variables[factor].labels?.[String(key)] ?? key
    results.push({ title: 'Summary of ' + (data.variables[outcome].label || data.variables[outcome].name),
      headers: [data.variables[factor].label || data.variables[factor].name, 'Mean', 'Std. dev.', 'Freq.'],
      rows: summaries.map(group => [label(group.key), group.mean, group.variance === null ? null : Math.sqrt(group.variance), group.n])
        .concat([['Total', total.mean, Math.sqrt(total.variance!), total.n]]) })
  }
  const stats = { N: all.length, F, df_m: dfm, df_r: dfr, mss, rss, chi2bart, df_bart: dfm }
  results.push({
    title: 'One-way analysis of variance',
    ...(!command.options.has('noanova') ? { headers: ['Source', 'SS', 'df', 'MS', 'F', 'Prob > F'],
      rows: values.map((row, i) => [['Between groups', 'Within groups', 'Total'][i], ...row]) } : {}),
    lines: command.options.has('noanova') ? [] : [chi2bart === null ? '至少一个组的样本方差不可用，无法计算 Bartlett 检验。' :
      'Bartlett equal-variances test: chi2(' + dfm + ') = ' + renderNumber(chi2bart) + ' · Prob > chi2 = ' + renderNumber(pBartlett)],
    numeric: { ...stats, p, pBartlett }, returned: stats, matrices: { ANOVA: values },
  })
  if (command.options.has('bonferroni')) {
    if (!ms) throw new Error('组内平方均值为零，无法进行 Bonferroni 检验。')
    if (summaries.length > 100) throw new Error('Bonferroni 比较最多支持 100 组。')
    const pairs = summaries.length * dfm / 2
    const contrasts = summaries.flatMap((a, i) => summaries.slice(0, i).map(b => {
      const diff = a.mean! - b.mean!
      const se = Math.sqrt(ms * (1 / a.n + 1 / b.n))
      return [a.key, b.key, diff, se, Math.min(1, pairs * tTail(diff / se, dfr))]
    }))
    results.push({ title: 'Pairwise comparisons (Bonferroni)', headers: ['Group', 'Reference', 'Mean difference', 'Std. err.', 'Adjusted p'],
      rows: contrasts, returned: stats })
  }
  return results
}
