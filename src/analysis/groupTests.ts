import { compare, isString, numeric, variable, type Data, type Value } from './dataset'
import { fit } from './models'
import { fTail, moments, pValue, type Result } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

function observations(data: Data, outcome: number, group: number, sample: number[]) {
  if (isString(data.variables[outcome])) throw new Error('结果变量必须为数值。')
  return sample.flatMap(i => {
    const value = numeric(data.rows[i][outcome]), key = data.rows[i][group]
    return value === null || key === null || key === '' ? [] : [{ value, key }]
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
