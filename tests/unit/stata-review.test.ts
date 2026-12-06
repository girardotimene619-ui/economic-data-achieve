import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AnalysisEngine } from '../../src/analysis/engine'
import { loadData, variable, type Value } from '../../src/analysis/dataset'
import { doFile, sourceCsv } from '../../src/analysis/replay'
import { pValue, type Result } from '../../src/analysis/results'
import { makeTable, openBook } from '../../src/services/tabular/table'

const file = 'tests/stata/fixtures/indonesia-bop-2015-2024.xlsx'
const ref = JSON.parse(readFileSync('tests/stata/fixtures/indonesia-reference.json', 'utf8'))
const reviewSource = { path: '测试/国际收支.xlsx', sheet: '国际收支表', header: 1, first: 2, last: 11 }
const grouped = 'generate byte grp = floor((v1 - 2015)/2) + 1'
const model = 'regress current_account v3 v6'

async function load() {
  const book = await openBook(new File([readFileSync(file)], '国际收支.xlsx'))
  return new AnalysisEngine(loadData(makeTable(book.readSheet(reviewSource.sheet), 0)))
}
async function synthetic(csv: string) {
  const book = await openBook(new File([csv], 'test.csv'))
  return new AnalysisEngine(loadData(makeTable(book.readSheet('CSV'), 0)))
}
async function indonesia() {
  const engine = await load()
  run(engine, 'rename v2 current_account\n' + grouped)
  return engine
}
const col = (engine: AnalysisEngine, name: string) => engine.data.rows.map(row => row[variable(engine.data, name)])

function run(engine: AnalysisEngine, commands: string) {
  const entries = engine.run(commands)
  for (const entry of entries) expect(entry.error, entry.command).toBeUndefined()
  return entries
}
function last(engine: AnalysisEngine, command: string): Result {
  return run(engine, command).at(-1)!.results![0]
}
function close(actual: number, expected: number, abs = 2e-8, rel = 2e-7) {
  expect(Math.abs(actual - expected), actual + ' ≈ ' + expected).toBeLessThanOrEqual(abs + rel * Math.abs(expected))
}
function values(actual: (Value | undefined)[], expected: (number | null)[]) {
  expect(actual).toHaveLength(expected.length)
  expected.forEach((value, i) => {
    if (value === null) expect(actual[i]).toBeNull()
    else close(actual[i] as number, value)
  })
}

function compareModel(result: Result, reference: { b: number[]; V: number[][]; se: number[]; ci: number[][]; df: number | null; p: number[]; r2: number }, includeR2 = true) {
  const actual = result.numeric as { coefficients: number[]; covariance: number[][]; standardErrors: number[];
    intervals: number[][]; df?: number; pValues: number[]; r2?: number }
  expect(actual.df ?? null).toBe(reference.df)
  values(actual.coefficients, reference.b)
  actual.covariance.forEach((row, i) => values(row, reference.V[i]))
  values(actual.standardErrors, reference.se)
  values(actual.pValues, reference.p)
  actual.intervals.forEach((row, i) => values(row, reference.ci[i]))
  if (includeR2) close(actual.r2!, reference.r2)
}

describe('使用附件完整工作簿复核首轮测试', () => {
  it('001–011：完整载入附件，检查元数据、样本、分组统计及排序', async () => {
    const engine = await load()
    expect(engine.summary()).toMatchObject({ observations: 10, missing: 0 })
    expect([engine.data.rows.length, engine.data.variables.length]).toEqual(ref.shape)
    expect(engine.data.variables[1]).toMatchObject({ name: 'v2', label: '经常账户余额', type: 'double' })
    expect(last(engine, 'describe').rows).toHaveLength(30)
    run(engine, 'rename v2 current_account\n' + grouped +
      '\ngenerate double work = current_account\nreplace work = . if v1 < 2018\nassert missing(work) if v1 < 2018\n' +
      'egen double group_mean = mean(current_account), by(grp)')
    values(col(engine, 'group_mean'), ref.groups.flatMap((group: { mean: number }) => [group.mean, group.mean]))
    close(last(engine, 'summarize current_account').rows![0][2] as number, ref.mean)
    expect(last(engine, 'count if missing(work)').numeric).toEqual({ N: 3 })
    expect(last(engine, 'count if inrange(v1,2015,2016) | (v1 == 2017 & !missing(current_account))').numeric).toEqual({ N: 3 })
    run(engine, 'gsort -v1\nassert v1 == 2025 - _n\nsort v1\nassert v1 == 2014 + _n')
    expect(last(engine, 'list v1 current_account in 1/2, noobs').rows).toEqual([[2015, -17518.74], [2016, -16952.26]])
  })

  it('012、030–033、077–079：对角线、成对和整行删除、时间差分与面板边界', async () => {
    const engine = await indonesia()
    run(engine, 'tsset v1\ngen double l_ca=L.current_account\ngen double f_ca=F.current_account\n' +
      'gen double d_ca=D.current_account\ngen double d2_ca=D2.current_account')
    values(col(engine, 'l_ca'), ref.lag)
    values(col(engine, 'f_ca'), ref.lead)
    values(col(engine, 'd_ca'), ref.difference)
    values(col(engine, 'd2_ca'), ref.difference2)
    const pairwise = run(engine, 'pwcorr current_account l_ca f_ca, sig obs')[0].results!
    for (const [i, j, reference] of [[1, 0, 0], [2, 0, 1], [2, 1, 2]]) {
      close(pairwise[0].rows![i][j + 1] as number, ref.pairwise[reference][1])
      close(pairwise[1].rows![i][j + 1] as number, ref.pairwise[reference][2])
      expect(pairwise[2].rows![i][j + 1]).toBe(ref.pairwise[reference][0])
    }
    expect(pairwise[1].rows!.map((row, i) => row[i + 1])).toEqual(['', '', ''])
    const whole = last(engine, 'correlate current_account l_ca f_ca')
    expect(whole.returned).toEqual({ N: 8 })
    ;[[1, 0], [2, 0], [2, 1]].forEach(([i, j], a) => close(whole.rows![i][j + 1] as number, ref.listwise[a][1]))
    expect(last(engine, 'count if l_ca > 1e8 & l_ca == .').numeric).toEqual({ N: 1 })
    run(engine, 'xtset grp v1\ngen double panel_lag=L.current_account')
    values(col(engine, 'panel_lag'), ref.panelLag)
    expect(engine.run('xtset grp grp')[0].error).toContain('必须不同')
    expect(engine.data.time).toEqual({ panel: 'grp', time: 'v1', delta: 1 })
  })

  it('013–021、051：OLS、稳健、共线省略、预测及异方差三种定义', async () => {
    const engine = await indonesia()
    const t = last(engine, 'ttest current_account == 0').rows![0]
    close(t[2] as number, ref.ttest[0])
    close(t[3] as number, ref.ttest[1])
    compareModel(last(engine, model + ', vce(robust)'), ref.robust)
    compareModel(last(engine, model + ', vce(cluster grp)'), ref.cluster)
    run(engine, 'gen double goods2=2*v3')
    const fitted = last(engine, 'regress current_account v3 goods2 v6')
    compareModel(fitted, ref.ols)
    expect(fitted.rows).toContainEqual(['goods2', '0 (omitted)', '', '', '', '', ''])
    expect(engine.run('test goods2')[0].error).toContain('共线性')
    const [vif] = run(engine, 'estat vif\nlincom v3+v6\ntest v3=v6\ntest v3 v6')
    values(vif.results![0].rows!.map(row => row[1]), ref.vif)
    for (const [index, suffix] of ['', ', iid', ', fstat'].entries()) {
      const result = last(engine, 'estat hettest' + suffix)
      values(result.rows![0], ref.hettest[index])
    }
    run(engine, 'estat ovtest\nestat ic\npredict double fitted, xb\npredict double residual, residuals\n' +
      'predict double err_mean if e(sample), stdp\ngen byte unrelated = 8\nreplace unrelated = 3\npredict double fitted_again, xb')
    values(col(engine, 'fitted'), ref.prediction)
    values(col(engine, 'fitted_again'), ref.prediction)
    values(col(engine, 'residual'), ref.residuals)
    values(col(engine, 'err_mean'), ref.stdp)
    expect(engine.run('replace v3 = 0 in 1\npredict ybad, xb')[1].error).toContain('工作数据')
    expect(engine.data.variables.some(v => v.name === 'ybad')).toBe(false)
    close(last(engine, 'display e(N)').numeric as number, 10)
  })

  it('022–029、082–084：模型表采用原生格式，中文标签和 format 不覆盖数据', async () => {
    const engine = await indonesia()
    run(engine, model + '\nestimates store ols1\n' + model + ', vce(robust)\nestimates store robust1')
    expect(last(engine, 'estimates table ols1 robust1, b se stats(N r2)').rows?.some(row => row[0] === '  se')).toBe(true)
    const table = last(engine, 'estimates table ols1 robust1, b(%9.3f) se(%9.4f) stats(N r2) stfmt(%9.3f)')
    expect(table.rows![0]).toEqual(['v3', ref.ols.b[0].toFixed(3), ref.robust.b[0].toFixed(3)])
    expect(table.rows![1]).toEqual(['  se', ref.ols.se[0].toFixed(4), ref.robust.se[0].toFixed(4)])
    expect(table.rows?.find(row => row[0] === 'N')).toEqual(['N', '10.000', '10.000'])
    const details = last(engine, 'estimates table ., b(%9.3f) se(%9.4f) p(%9.4f) stats(ll aic)')
    expect(details.rows?.map(row => row[0])).toContain('  p')
    expect(details.rows?.find(row => row[0] === 'll')?.[1]).toEqual(expect.any(Number))
    run(engine, 'estimates restore ols1\nlabel variable current_account "经常账户余额（百万美元）"\n' +
      'label define groups 1 "第一组" 2 "第二组"\nlabel values grp groups\nformat current_account %12.2f\norder grp current_account v1')
    expect(engine.data.variables.slice(0, 3).map(variable => variable.name)).toEqual(['grp', 'current_account', 'v1'])
    expect(engine.data.variables[1]).toMatchObject({ type: 'double', format: '%12.2f', label: '经常账户余额（百万美元）' })
    expect(col(engine, 'current_account')[0]).toBe(-17518.74)
    expect(last(engine, 'list grp current_account in 1, noobs').rows).toEqual([['第一组', '-17518.74']])
    expect(last(engine, 'list grp current_account in 1, noobs nolabel').rows).toEqual([[1, '-17518.74']])
    expect(last(engine, 'display %12.2f e(N)').lines).toEqual(['10.00'])
  })

  it('038–043、059–065：HAC、Fisher、稳健 IV 与固定效应聚类', async () => {
    const engine = await indonesia()
    run(engine, 'tsset v1')
    compareModel(last(engine, 'newey current_account v3 v6, lag(2)'), ref.hac)
    compareModel(last(engine, 'newey current_account v3 v6, lag(0)'), ref.robust)
    expect(engine.run('newey current_account v3 v6 if v1 != 2019, lag(1)')[0].error).toContain('不连续')
    compareModel(last(engine, 'ivregress 2sls current_account v6 (v3 = v4), vce(robust)'), ref.iv.robust)
    compareModel(last(engine, 'ivregress 2sls current_account v6 (v3 = v4), vce(cluster grp)'), ref.iv.cluster)
    compareModel(last(engine, 'ivregress 2sls current_account v6 (v3 = v4), vce(robust) small'), ref.iv.small)
    const iv = 'ivregress 2sls current_account v6 (v3 = v4), vce(cluster grp)'
    const plain = last(engine, iv).numeric as { n: number; clusters: number; covariance: number[][] }
    const corrected = last(engine, iv + ' small').numeric as typeof plain & { df: number }
    expect(corrected.df).toBe(plain.clusters - 1)
    const correction = plain.n / (plain.n - plain.covariance.length) * plain.clusters / (plain.clusters - 1)
    corrected.covariance.forEach((row, i) => row.forEach((value, j) =>
      expect(value).toBeCloseTo(plain.covariance[i][j] * correction, 8)))
    run(engine, 'xtset grp v1')
    compareModel(last(engine, 'xtreg current_account v3 v6, fe vce(cluster grp)'), ref.panel.feCluster, false)
    compareModel(last(engine, 'xtreg current_account v3 v6, fe vce(robust)'), ref.panel.feCluster, false)
    compareModel(last(engine, 'areg current_account v3 v6, absorb(grp) vce(cluster grp)'), ref.panel.aregCluster)
    expect(engine.run('xtreg current_account v3 v6, fe vce(cluster v1)')[0].error).toContain('同一聚类')
    const exact = await synthetic('a,b\n' + [
      ...Array(1).fill('0,0'), ...Array(9).fill('0,1'), ...Array(11).fill('1,0'), ...Array(3).fill('1,1'),
    ].join('\n'))
    const tab = run(exact, 'tabulate a b, col exact')[0].results!
    close(tab[1].rows![0][1] as number, 100 / 12)
    close(tab[2].rows![0][0] as number, ref.fisher, 1e-13)
  })

  it('055–058、063：似然和极小尾概率，分离及失败后的模型状态', async () => {
    const engine = await indonesia()
    run(engine, 'gen byte positive = current_account >= 0\ngen double trend = v1 - 2015')
    for (const model of ['logit', 'probit']) {
      const fitted = last(engine, model + ' positive trend')
      const raw = fitted.numeric as { ll: number; ll0: number; statistic: number; coefficients: number[] }
      close(raw.ll, ref[model].ll)
      close(raw.ll0, ref[model].ll0)
      close(raw.statistic, ref[model].lr)
      values(raw.coefficients, ref[model].llCoefficients)
      expect(fitted.lines?.some(line => line.startsWith('Log likelihood'))).toBe(true)
      run(engine, 'margins, dydx(trend)\nestat ic')
    }
    expect(ref.separated).toBe(true)
    expect(engine.run('logit positive v3 v6')[0].error).toMatch(/分离|收敛/)
    close(last(engine, 'display e(ll)').numeric as number, ref.probit.ll)
    for (const [z, expected] of ref.normalTails) close(pValue(z), expected, 0, 2e-11)
  })

  it('066–076、080–081：累计、组内 _N、collapse、面板摘要和数据保护', async () => {
    const engine = await indonesia()
    run(engine, 'bysort grp (v1): gen double cum_ca = sum(current_account)\nby grp: gen byte group_n = _N\n' +
      'egen double sd_ca = sd(current_account), by(grp)\negen double total_ca=total(current_account), by(grp)')
    values(col(engine, 'group_n'), Array(10).fill(2))
    values(col(engine, 'cum_ca').filter((_, i) => i % 2), ref.groups.map((group: { sum: number }) => group.sum))
    values(col(engine, 'sd_ca').filter((_, i) => i % 2), ref.groups.map((group: { sd: number }) => group.sd))
    const before = structuredClone(engine.data)
    run(engine, 'preserve\nduplicates tag grp, generate(dup)\nassert dup==1')
    expect(last(engine, 'duplicates report grp').rows).toEqual([[2, 10, 5]])
    expect(last(engine, 'duplicates list grp').rows).toHaveLength(10)
    expect(engine.run('duplicates drop grp')[0].error).toContain('force')
    run(engine, 'duplicates drop grp, force\nassert _N == 5\nrestore\npreserve\n' +
      'collapse (mean) ca=current_account (sum) total=current_account (count) n=current_account (sd) s=current_account (min) low=current_account (max) high=current_account, by(grp)')
    expect(engine.data.variables.map(v => v.name)).toEqual(['grp', 'ca', 'total', 'n', 's', 'low', 'high'])
    values(col(engine, 'ca'), ref.groups.map((group: { mean: number }) => group.mean))
    expect(() => last(engine, 'restore')).not.toThrow()
    expect(engine.data).toEqual(before)
    run(engine, 'xtset grp v1\nxtreg current_account v3 v6, fe\nestimates store fe1\nxtreg current_account v3 v6, re\nestimates store re1')
    expect(last(engine, 'xtsum current_account').returned).toMatchObject({ N: 10, n: 5, Tbar: 2 })
    values(last(engine, 'xttest0').rows![0], [ref.panel.lm, ref.panel.lm_p])
    const comparison = engine.run('hausman fe1 re1')[0]
    if (comparison.error) expect(comparison.error).toContain('正定')
    else expect(comparison.results![0].numeric).toMatchObject({ df: 2 })
  })

  it('成功命令、数据依赖与 do 文件顺序，失败命令只进历史', async () => {
    const engine = await indonesia()
    run(engine, 'count if v1 < 2020\nreturn list\nlocal picked = r(N)\ndisplay `picked\'\n' + model +
      '\nereturn list\npredict double fit, xb\npreserve\nkeep if v1 < 2020')
    expect(engine.run('assert v1 > 3000')[0].error).toContain('断言失败')
    expect(engine.run('preserve')[0].error).toContain('尚未 restore')
    const script = doFile(reviewSource, engine.initial, engine.replay())
    expect(script).toContain('using "`data_root\'/analysis-input.csv"')
    expect(script).toContain('label variable v2 "经常账户余额"')
    expect(script).toContain('local picked = r(N)\ndisplay `picked\'\nregress current_account v3 v6\nereturn list')
    expect(script).toContain('predict double fit, xb\npreserve\nkeep if v1 < 2020\nrestore, not\n')
    expect(script).not.toContain('v1 > 3000')
    expect(sourceCsv(engine.initial).trim().split('\r\n')).toHaveLength(11)
    run(engine, 'restore')
    expect(engine.summary().observations).toBe(10)
    expect(doFile(reviewSource, engine.initial, engine.replay())).not.toContain('restore, not')
  })
})

it('非平衡面板的正 LM、Hausman 与组内组间统计对照独立 GLS', async () => {
  const engine = await synthetic(readFileSync('tests/stata/fixtures/synthetic-panel.csv', 'utf8'))
  run(engine, 'xtset id time\nxtreg y x, fe\nestimates store fixed\nxtreg y x, re\nestimates store random')
  const expected = ref.syntheticPanel
  const test = last(engine, 'xttest0')
  values(test.rows![0], expected.lm)
  const result = last(engine, 'hausman fixed random')
  const raw = result.numeric as { statistic: number; p: number; df: number }
  expect(raw.df).toBe(1)
  values([raw.statistic, raw.p], expected.hausman)
  const { mean, sd, sd_b, sd_w } = last(engine, 'xtsum y').returned!
  values([mean, sd, sd_b, sd_w], expected.xtsum)
  expect(last(engine, 'display e(N)').numeric).toBe(expected.n)
  close(last(engine, 'display e(sigma_u)').numeric as number, expected.sigmaU)
})

it('无连续性修正的秩和检验、单因素 ANOVA、配对及不等方差检验', async () => {
  const engine = await synthetic('x,group,left,right\n0,1,2,1\n1,1,4,2\n2,1,5,7\n2,1,8,.\n2,2,.,10\n5,2,.,.\n6,2,.,.\n9,2,.,.')
  const rank = last(engine, 'ranksum x, by(group) porder').numeric as { z: number; p: number; porder: number }
  values([rank.z, rank.p, rank.porder], [ref.rank.z, ref.rank.p, ref.rank.u / 16])
  const anova = last(engine, 'anova x i.group').numeric as { statistic: number; p: number }
  values([anova.statistic, anova.p], ref.anova)
  expect(last(engine, 'display e(cmd)').numeric).toBe('anova')
  const paired = last(engine, 'ttest left == right').numeric as { stat: number; p: number }
  values([paired.stat, paired.p], ref.paired)
  const unequal = last(engine, 'ttest left == right, unpaired unequal').numeric as { stat: number; p: number }
  values([unequal.stat, unequal.p], ref.unequal)
  expect(engine.run('ranksum x, by(group) exact')[0].error).toContain('不支持')
  expect(engine.run('anova x group left')[0].error).toContain('参数')
})

it('margins at() 在给定协变量值下预测，拒绝重复、空及无效场景', async () => {
  const engine = await indonesia()
  run(engine, model)
  const first = last(engine, 'margins, at(v3=(0 10000) v6=-5000)').rows!
  const b = ref.ols.b, matrix: number[][] = ref.ols.V
  for (const [i, goods] of [0, 10000].entries()) {
    const vector = [goods, -5000, 1]
    const expected = vector.reduce((total, value, j) => total + value * b[j], 0)
    const variance = vector.reduce((total, value, j) =>
      total + value * vector.reduce((sum, other, k) => sum + other * matrix[j][k], 0), 0)
    values(first[i].slice(1, 3), [expected, Math.sqrt(variance)])
  }
  const binary = ref.logit.llCoefficients
  run(engine, 'gen byte positive = current_account >= 0\ngen double trend = v1 - 2015\nlogit positive trend')
  const probabilities = last(engine, 'margins, at(trend=(1 4 7))').rows!
  values(probabilities.map(row => row[1]), [1, 4, 7].map(value => 1 / (1 + Math.exp(-(binary[0] * value + binary[1])))))
  expect(engine.run('margins, at(trend=() )')[0].error).toContain('需要数值')
  expect(engine.run('margins, at(trend=1 trend=2)')[0].error).toContain('重复')
})

it('组内累计、时间断档、失败排序和标签修改的边界', async () => {
  const engine = await synthetic('id,time,x,y\n2,1,4,0\n1,4,.,1\n1,1,2,8\n1,2,3,4\n2,3,0,3')
  run(engine, 'xtset id time\ngen double lag=L.x\ngen double future=F.x\ngen double d2=D2.x\nby id: gen double total=sum(x)')
  expect(col(engine, 'lag')).toEqual([null, 2, null, null, null])
  expect(col(engine, 'future')).toEqual([3, null, null, null, null])
  expect(col(engine, 'd2')).toEqual([null, null, null, null, null])
  expect(col(engine, 'total')).toEqual([2, 5, 5, 4, 4])
  const old = structuredClone(engine.data)
  expect(engine.run('bysort y: assert y==0')[0].error).toContain('断言失败')
  expect(engine.data).toEqual(old)
  run(engine, 'format id %6.0f\nlabel define labelid 1 "un" 2 "二"\nlabel values id x labelid, nofix\n' +
    'label define labelid 1 "较长的标签文本123" 3 "three", modify')
  expect(engine.data.variables.find(v => v.name === 'id')?.format).toBe('%10.0f')
  expect(last(engine, 'list id x in 1, noobs').rows).toEqual([['较长的标签文本123', '二']])
  run(engine, 'label define labelid 1 "", modify\nlabel values id x .')
  expect(engine.data.variables[0].labels).toBeUndefined()
})

it.skipIf(!process.env.EDA_STATA_NLSWORK)('核对官方 FE 聚类、含时间不变项的 RE 及 LM 示例', async () => {
  const engine = await synthetic(readFileSync(process.env.EDA_STATA_NLSWORK!, 'utf8'))
  run(engine, 'xtset idcode')
  const result = last(engine, 'xtreg ln_wage grade age c.age#c.age ttl_exp c.ttl_exp#c.ttl_exp tenure c.tenure#c.tenure black not_smsa south, fe vce(robust)')
  const raw = result.numeric as { n: number; df: number; standardErrors: number[]; statistic: number; omitted: string[];
    panel: { corr: number; within: number; between: number; overall: number } }
  expect(raw.n).toBe(28091)
  expect(raw.df).toBe(4696)
  expect(raw.omitted).toEqual(['grade', 'black'])
  close(raw.statistic, 273.86, .00501, 0)
  close(raw.panel.corr, .1936, .0000501, 0)
  close(raw.panel.within, .1727, .0000501, 0)
  close(raw.panel.between, .3505, .0000501, 0)
  close(raw.panel.overall, .2625, .0000501, 0)
  const printed = [.0052407, .0000845, .004069, .0001763, .0024683, .0001696, .0137629, .0163366, .0739644]
  printed.forEach((value, i) => close(raw.standardErrors[i], value, i === 2 ? 5.01e-7 : 5.01e-8, 0))
  const re = last(engine, 'xtreg ln_wage grade age c.age#c.age ttl_exp c.ttl_exp#c.ttl_exp tenure c.tenure#c.tenure black not_smsa south, re')
  const random = re.numeric as { statistic: number; coefficients: number[]; standardErrors: number[];
    panel: { sigmaU: number; sigmaE: number; within: number; between: number; overall: number } }
  close(random.statistic, 9244.74, .00501, 0)
  close(random.coefficients[0], .0646499, .000000051, 0)
  close(random.standardErrors[0], .0017812, .000000051, 0)
  close(random.panel.sigmaU, .25790526, .0000000051, 0)
  close(random.panel.sigmaE, .29068923, .0000000051, 0)
  close(random.panel.within, .1715, .0000501, 0)
  close(random.panel.between, .4784, .0000501, 0)
  close(random.panel.overall, .3708, .0000501, 0)
  close(last(engine, 'xttest0').rows![0][0] as number, 14779.98, .00501, 0)
})

it('cw、tabstat、返回值和非法权重不会静默改变样本', async () => {
  const engine = await synthetic('g,x,y,w\n1,1,3,1\n1,2,4,0\n1,3,.,2\n2,2,7,1\n2,4,8,2\n2,9,10,1')
  const result = last(engine, 'tabstat x, stat(n mean min max) columns(variables)')
  expect(result.rows?.map(row => row[0])).toEqual(['n', 'mean', 'min', 'max'])
  values(result.rows!.map(row => row[1]), [6, 3.5, 1, 9])
  run(engine, 'summarize x, detail\nlocal m = r(mean)\nassert x < 100\npreserve\ncollapse (mean) mx=x my=y (count) ny=y, cw by(g)')
  expect(engine.data.rows).toEqual([[1, 1.5, 3.5, 2], [2, 5, 25 / 3, 3]])
  run(engine, 'restore\nregress y x [fw=w]')
  expect(last(engine, 'display e(N)').numeric).toBe(5)
  run(engine, 'generate double bad = w-.5')
  expect(engine.run('regress y x [fw=bad]')[0].error).toContain('无效')
  expect(last(engine, 'display e(N)').numeric).toBe(5)
  run(engine, 'set seed 2718')
  expect(engine.replay()).toContain('set seed 2718')
})
