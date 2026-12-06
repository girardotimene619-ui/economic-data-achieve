import { absentValue, compare, isString, numeric, variable, varlist, type Data, type Value } from './dataset'
import { expression } from './expression'
import { confidence } from './models'
import { critical, moments, pValue, tTail, type Result } from './results'
import { allowOptions, Cursor, type Command } from './syntax'

function ranks(values: number[]) {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value)
  const ranked = Array<number>(values.length)
  const ties: number[] = []
  for (let first = 0; first < order.length;) {
    let end = first + 1
    while (end < order.length && order[end].value === order[first].value) end++
    for (let i = first; i < end; i++) ranked[order[i].index] = (first + 1 + end) / 2
    ties.push(end - first)
    first = end
  }
  return { ranked, ties }
}

export function rankCorrelation(data: Data, command: Command, rows: number[]): Result {
  allowOptions(command)
  const cols = varlist(data, command.arguments)
  if (cols.length !== 2 || cols.some(col => isString(data.variables[col]))) {
    throw new Error('当前秩相关仅支持显式指定两个数值变量。')
  }
  const pairs = rows.flatMap(row => {
    const [x, y] = cols.map(col => numeric(data.rows[row][col]))
    return x === null || y === null ? [] : [[x, y]]
  })
  const N = pairs.length
  if (N < 3) throw new Error('秩相关至少需要三对有效观测。')
  const [x, y] = [0, 1].map(col => ranks(pairs.map(pair => pair[col])))
  if (x.ties.length === 1 || y.ties.length === 1) throw new Error('至少一个秩变量为常数。')
  if (command.name === 'spearman') {
    const a = moments(x.ranked), b = moments(y.ranked)
    const cross = x.ranked.reduce((sum, xi, i) => sum + (xi - a.mean!) * (y.ranked[i] - b.mean!), 0)
    const rho = Math.max(-1, Math.min(1, cross / ((N - 1) * Math.sqrt(a.variance! * b.variance!))))
    const p = tTail(rho * Math.sqrt((N - 2) / (1 - rho ** 2)), N - 2)
    return { title: "Spearman's rank correlation", headers: ['N', 'rho', 'p'], rows: [[N, rho, p]],
      numeric: { N, rho, p }, returned: { N, rho, p } }
  }
  if (N > 5000) throw new Error('当前 ktau 最多支持 5,000 对观测。')
  let score = 0
  for (let i = 1; i < N; i++) for (let j = 0; j < i; j++) {
    score += Math.sign(x.ranked[i] - x.ranked[j]) * Math.sign(y.ranked[i] - y.ranked[j])
  }
  const total = N * (N - 1)
  const tieTerms = (groups: number[]) => groups.reduce(([a, b, c], t) => {
    const pairs = t * (t - 1)
    return [a + pairs, b + pairs * (t - 2), c + pairs * (2 * t + 5)]
  }, [0, 0, 0])
  const [ax, bx, cx] = tieTerms(x.ties), [ay, by, cy] = tieTerms(y.ties)
  const se_score = Math.sqrt((total * (2 * N + 5) - cx - cy) / 18 + bx * by / (9 * total * (N - 2)) + ax * ay / (2 * total))
  const tau_a = 2 * score / total, tau_b = 2 * score / Math.sqrt((total - ax) * (total - ay))
  const z = Math.max(0, Math.abs(score) - 1) / se_score, p = pValue(z)
  const returned = { N, tau_a, tau_b, score, se_score, p }
  return { title: "Kendall's rank correlation", headers: ['N', 'Tau-a', 'Tau-b', 'Score', 'SE', 'p'],
    rows: [[N, tau_a, tau_b, score, se_score, p]], numeric: { ...returned, z }, returned }
}

function tails(z: number) {
  const p = pValue(z)
  return { p, p_l: z < 0 ? p / 2 : 1 - p / 2, p_u: z >= 0 ? p / 2 : 1 - p / 2 }
}

export function signedRanks(data: Data, command: Command, rows: number[]): Result {
  allowOptions(command, ['exact', 'noexact'])
  if (command.options.size > 1) throw new Error('exact 与 noexact 互斥。')
  const args = new Cursor(command.arguments)
  const col = variable(data, args.name())
  args.expect('=')
  const evaluate = expression(data, command.arguments.slice(args.index))
  const diffs = rows.flatMap(index => {
    const a = numeric(data.rows[index][col]), b = numeric(evaluate({ index, position: index, size: data.rows.length }))
    return a === null || b === null ? [] : [a - b]
  })
  const N = diffs.length, exact = command.options.has('exact') || !command.options.has('noexact') && N <= 200
  if (!N) throw new Error('没有完整配对观测。')
  if (exact && N > 200) throw new Error('浏览器精确符号秩检验最多支持 200 对。可使用 noexact。')
  const { ranked } = ranks(diffs.map(Math.abs))
  let positiveRank = 0, negativeRank = 0, positive = 0, negative = 0, zero = 0, sumSquares = 0
  const scores: number[] = []
  diffs.forEach((diff, i) => {
    const rank = ranked[i]
    if (diff === 0) { zero++; return }
    scores.push(rank * 2)
    sumSquares += rank ** 2
    if (diff > 0) { positive++; positiveRank += rank }
    else { negative++; negativeRank += rank }
  })
  if (sumSquares === 0) throw new Error('配对差全部为零，无法计算标准化统计量。')
  const z = (positiveRank - negativeRank) / Math.sqrt(sumSquares)
  const returned: Record<string, number> = { N, N_pos: positive, N_neg: negative, N_tie: zero, sum_pos: positiveRank,
    sum_neg: negativeRank, Var_a: sumSquares / 4, z, ...tails(z) }
  if (exact) {
    const total = scores.reduce((sum, value) => sum + value, 0)
    const probs = new Float64Array(total + 1)
    probs[0] = 1
    let bound = 0
    for (const score of scores) {
      for (let j = bound + score; j >= 0; j--) probs[j] = (probs[j] + (j < score ? 0 : probs[j - score])) / 2
      bound += score
    }
    const observed = positiveRank * 2
    let low = 0, high = 0, two = 0
    for (let i = 0; i <= total; i++) {
      if (i <= observed) low += probs[i]
      if (i >= observed) high += probs[i]
      if (Math.abs(2 * i - total) >= Math.abs(2 * observed - total)) two += probs[i]
    }
    Object.assign(returned, { p_exact: Math.min(1, two), p_l_exact: Math.min(1, low), p_u_exact: Math.min(1, high) })
  }
  return { title: 'Wilcoxon signed-rank test', headers: ['Sign', 'Observations', 'Rank sum'],
    rows: [['Positive', positive, positiveRank], ['Negative', negative, negativeRank], ['Zero', zero, N * (N + 1) / 2 - positiveRank - negativeRank]],
    lines: ['z = ' + z, 'Prob > |z| = ' + returned.p, ...(exact ? ['Exact probability = ' + returned.p_exact] : [])],
    numeric: { ...returned, positive, negative, zero, positiveRank, negativeRank }, returned }
}

export function proportionTest(data: Data, command: Command, rows: number[]): Result {
  allowOptions(command, [], ['by', 'level'])
  const args = new Cursor(command.arguments)
  const col = variable(data, args.name())
  function summarize(index: number, selection: number[]) {
    const obs = selection.flatMap(i => {
      const value = numeric(data.rows[i][index])
      if (value === null) return []
      if (value !== 0 && value !== 1) throw new Error('prtest 需要 0/1 数值变量。')
      return [value]
    })
    if (!obs.length) throw new Error('没有可用的二元观测。')
    return { n: obs.length, p: obs.reduce((a, b) => a + b, 0) / obs.length }
  }
  const group = command.options.get('by')
  let a: ReturnType<typeof summarize>, b: ReturnType<typeof summarize> | undefined
  let hypothesis = 0
  if (group) {
    const terms = new Cursor(group), groupCol = variable(data, terms.name())
    terms.done()
    const valid = rows.filter(i => !absentValue(data.rows[i][groupCol]) && !absentValue(data.rows[i][col]))
    const keys = [...new Set(valid.map(i => data.rows[i][groupCol]))].sort(compare)
    if (keys.length !== 2) throw new Error('prtest by() 需要两个有效分组。')
    ;[a, b] = keys.map(key => summarize(col, valid.filter(i => data.rows[i][groupCol] === key)))
  } else {
    args.expect('==')
    a = summarize(col, rows)
    const token = args.take()
    if (token.kind === 'word') b = summarize(variable(data, token.text), rows)
    else if (token.kind === 'number') hypothesis = Number(token.text)
    else throw new Error('prtest 需要一个概率或第二个二元变量。')
    if (!b && !(hypothesis > 0 && hypothesis < 1)) throw new Error('假定比例必须在 0 和 1 之间。')
  }
  args.done()
  const pooled = b ? (a.p * a.n + b.p * b.n) / (a.n + b.n) : hypothesis
  const nullSE = Math.sqrt(pooled * (1 - pooled) * (1 / a.n + (b ? 1 / b.n : 0)))
  if (!nullSE) throw new Error('合并样本没有二元变异，无法计算 z。')
  const estimate = a.p - (b?.p ?? 0)
  const z = (estimate - hypothesis) / nullSE
  const level = confidence(command), q = critical(level)
  const error = (group: typeof a) => Math.sqrt(group.p * (1 - group.p) / group.n)
  const se = Math.hypot(error(a), b ? error(b) : 0)
  const interval = [estimate - q * se, estimate + q * se]
  const values = tails(z)
  const returned: Record<string, Value> = { N_1: a.n, P_1: a.p, lb1: a.p - q * error(a), ub1: a.p + q * error(a),
    z, level, ...values, ...(b ? { N_2: b.n, P_2: b.p, lb2: b.p - q * error(b), ub2: b.p + q * error(b), lb_diff: interval[0], ub_diff: interval[1] }
      : { P: a.p, N: a.n, lb: interval[0], ub: interval[1], p_0: hypothesis }) }
  return { title: b ? 'Two-sample test of proportions' : 'One-sample test of proportion',
    headers: ['Estimate', 'Std. err.', 'z', 'P>|z|', '[' + level + '% conf.', 'interval]'],
    rows: [[estimate, se, z, values.p, ...interval]], numeric: { n: a.n, n2: b?.n, p1: a.p, p2: b?.p, z, se, ...values, interval }, returned }
}
