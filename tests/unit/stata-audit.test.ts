import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { loadData, variable } from '../../src/analysis/dataset'
import { AnalysisEngine } from '../../src/analysis/engine'
import { makeTable, openBook } from '../../src/services/tabular/table'

const fixtures = 'tests/stata/fixtures/'
const reference = JSON.parse(readFileSync(fixtures + 'audit-reference.json', 'utf8'))

async function engine(name: string, content: BlobPart, sheet: string) {
  const book = await openBook(new File([content], name))
  return new AnalysisEngine(loadData(makeTable(book.readSheet(sheet), 0)))
}
const workbook = () => engine('bop.xlsx', readFileSync(fixtures + 'indonesia-bop-2015-2024.xlsx'), '国际收支表')
const csv = (content: string) => engine('audit.csv', content, 'CSV')
const column = (e: AnalysisEngine, name: string) => e.data.rows.map(row => row[variable(e.data, name)])
const run = (e: AnalysisEngine, commands: string) => {
  const entries = e.run(commands)
  expect(entries.filter(entry => entry.error)).toEqual([])
  return entries.at(-1)!.results!
}
function near(actual: unknown, expected: unknown, abs = 1e-8, rel = 2e-7) {
  if (Array.isArray(expected)) {
    expect(actual).toHaveLength(expected.length)
    expected.forEach((item, i) => near((actual as unknown[])[i], item, abs, rel))
  } else {
    expect(typeof actual).toBe('number')
    expect(Math.abs((actual as number) - (expected as number))).toBeLessThanOrEqual(abs + rel * Math.abs(expected as number))
  }
}

it('RE robust/cluster 使用 GLS 分数、簇自由度修正和正态／卡方推断', async () => {
  const e = await csv(readFileSync(fixtures + 'synthetic-panel.csv', 'utf8'))
  run(e, 'generate byte aggregate = ceil(id/2)\nxtset id time')
  const classic = run(e, 'xtreg y x, re')[0].numeric as Record<string, unknown>
  expect(run(e, 'display e(vce)')[0].numeric).toBe('conventional')
  const robust = run(e, 'xtreg y x, re vce(robust)')[0].numeric as Record<string, unknown>
  near(robust.coefficients, classic.coefficients)
  expect(robust.covariance).not.toEqual(classic.covariance)
  const action = run(e, 'estimates store re_robust\ndisplay e(vce)')[0]
  expect(action.numeric).toBe('robust')
  for (const [command, ref] of [
    ['xtreg y x, re vce(robust)', reference.panel],
    ['xtreg y x, re vce(cluster id)', reference.panel],
    ['xtreg y x, re vce(cluster aggregate)', reference.coarser],
  ]) {
    const result = run(e, command)[0]
    expect(result.headers).toContain('z')
    const actual = result.numeric as Record<string, unknown>
    for (const key of ['coefficients', 'covariance', 'standardErrors', 'pValues', 'intervals', 'statistic', 'p', 'n', 'clusters']) {
      near(actual[key], ref[key])
    }
    expect(actual.df).toBeUndefined()
    for (const [key, field] of [['sigma_u', 'sigmaU'], ['sigma_e', 'sigmaE'], ['N_clust', 'clusters']]) {
      near(run(e, 'display e(' + key + ')')[0].numeric, ref[field])
    }
    near(run(e, 'display e(chi2)')[0].numeric, ref.statistic)
  }
  expect(run(e, 'display e(clustvar)')[0].numeric).toBe('aggregate')
  expect(run(e, 'display e(vce)')[0].numeric).toBe('cluster')
  expect(e.run('xtreg y x, re vce(cluster time)')[0].error).toContain('完全位于同一聚类')
  near(run(e, 'estimates restore re_robust\ndisplay el(e(V),1,1)')[0].numeric, reference.panel.covariance[0][0])
})

it('工作簿 IV 第一阶段与结构残差，普通、稳健及聚类相关 F 检验', async () => {
  const e = await workbook()
  const command = 'ivregress 2sls v2 v6 (v3 = v1)'
  run(e, 'generate byte grp = floor((v1-2015)/2)+1\n' + command + '\nestimates store iv')
  const plain = run(e, 'estat firststage')[0]
  near(plain.matrices?.singleresults, reference.iv.plain.single)
  near(plain.returned?.mineig, reference.iv.plain.mineig)
  near(run(e, 'display el(r(singleresults),1,4)')[0].numeric, reference.iv.plain.single[0][3])
  run(e, 'predict double uhat, residuals')
  near(column(e, 'uhat'), reference.iv.residual)
  for (const [vce, ref] of [['robust', reference.iv.robust], ['cluster grp', reference.iv.cluster]]) {
    const result = run(e, command + ', vce(' + vce + ')\nestat firststage')[0]
    near(result.matrices?.singleresults, ref.single)
    expect(result.returned?.mineig).toBeUndefined()
    near(run(e, 'estat firststage, forcenonrobust')[0].returned?.mineig, ref.mineig)
  }
  expect(e.run('estat firststage, bogus')[0].error).toContain('bogus')
  run(e, 'estimates restore iv\npredict double u2 if e(sample), residuals')
  near(column(e, 'u2'), reference.iv.residual)
  run(e, 'regress v2 v3')
  expect(e.run('estat firststage')[0].error).toContain('IV 2SLS')
})

it('多内生第一阶段的 Shea R²、联合统计及最小特征值', async () => {
  const e = await workbook()
  run(e, 'ivregress 2sls v2 (v3 v6 = v1 v4 v8)')
  const normal = run(e, 'estat firststage')[0]
  expect(normal.matrices?.singleresults).toBeUndefined()
  near(normal.matrices?.multiresults, reference.iv.multi.multi)
  near(normal.returned?.mineig, reference.iv.multi.mineig)
  const full = run(e, 'estat firststage, all')[0]
  near(full.matrices?.singleresults, reference.iv.multi.single)
  near(full.matrices?.multiresults, reference.iv.multi.multi)
})

it('margins 线性因子预测、连续交互梯度与 Delta 法矩阵', async () => {
  const e = await workbook()
  run(e, 'gen byte after = v1>=2020\ngen double trend = v1-2019.5\nregress v2 i.after##c.trend')
  const prevalence = run(e, 'margins after')[0]
  const dydx = run(e, 'margins, dydx(after trend)')[0]
  expect(prevalence.rows?.map(r => r[0])).toEqual(['0.after', '1.after'])
  expect(dydx.rows?.map(r => r[0])).toEqual(['1.after', 'trend'])
  near([...prevalence.matrices!.b[0], ...dydx.matrices!.b[0]], reference.linear.estimates)
  near([...prevalence.matrices!.Jacobian, ...dydx.matrices!.Jacobian], reference.linear.jacobian)
  near(dydx.matrices!.V, reference.linear.covariance.slice(2).map((row: number[]) => row.slice(2)))
  near(run(e, 'display el(r(V),1,2)')[0].numeric, reference.linear.covariance[2][3])
  const withBase = run(e, 'regress v2 ib1.after##c.trend\nmargins, dydx(after)')[0]
  near(withBase.rows?.[0][1], -reference.linear.estimates[2])
  expect(withBase.rows?.[0][0]).toBe('0.after')
  expect(e.run('margins, at(after=9)')[0].error).toContain('未在估计样本中出现')
})

it('margins 分类组合全部重建，拒绝存在空单元而不可安全识别的模型', async () => {
  const observations = ['y,a,b', '0,0,0', '2,0,0', '3,0,1', '5,0,1', '7,1,0', '9,1,0', '17,1,1', '19,1,1'].join('\n')
  const e = await csv(observations)
  run(e, 'regress y i.a##i.b')
  const table = run(e, 'margins a#b')[0]
  near(table.matrices?.b[0], [1, 4, 8, 18])
  near(run(e, 'margins a, at(b=1)')[0].matrices?.b[0], [4, 18])
  run(e, 'regress y i.a##i.b if !(a==1 & b==1)')
  expect(e.run('margins a#b')[0].error).toContain('可估性')
})

for (const model of ['logit', 'probit']) {
  it(model + ' 离散差分、连续交互和独立有限差分雅可比', async () => {
    const y = [0,0,1,0,0,1,1,0, 1,0,0,1,0,1,1,1, 0,1,0,1,1,0,1,0, 0,1,1,0,1,1,0,1]
    const x = [-1.5, -1, -.5, 0, .5, 1, 1.5, 2]
    const e = await csv(['y,f,x', ...y.map((value, i) => [value, Math.floor(i / 16), x[i % 8]].join(','))].join('\n'))
    run(e, model + ' y i.f##c.x c.x#c.x')
    const result = run(e, 'margins, dydx(f x) at(x=.5)')[0]
    const mean = run(e, 'margins, dydx(*)')[0]
    const ref = reference.binary[model]
    near([...mean.matrices!.b[0], ...result.matrices!.b[0]], ref.estimates, 5e-8, 2e-7)
    near([...mean.matrices!.Jacobian, ...result.matrices!.Jacobian], ref.jacobian, 2e-7, 2e-6)
    near(result.matrices?.V, ref.covariance.slice(2).map((row: number[]) => row.slice(2)), 2e-7, 2e-6)
  })
}

it('oneway 工作簿分组汇总、F、Bartlett 与 r(ANOVA)，保留现有估计', async () => {
  const e = await workbook()
  run(e, 'gen byte group3=floor((v1-2015)/4)+1\nregress v2 v3 v6')
  const [summary, test] = run(e, 'oneway v2 group3, tabulate')
  const result = test.numeric as Record<string, number>
  for (const key of ['N', 'F', 'p', 'chi2bart', 'pBartlett', 'mss', 'rss', 'df_m', 'df_r', 'df_bart']) near(result[key], reference.oneway[key])
  near(summary.rows?.slice(0, 3).map(row => row.slice(1)), reference.oneway.groups)
  near(run(e, 'display el(r(ANOVA),1,4)')[0].numeric, reference.oneway.F)
  expect(run(e, 'display e(cmd)')[0].numeric).toBe('regress')
  expect(e.run('oneway v2 group3, scheffe')[0].error).toContain('scheffe')
  const subset = run(e, 'oneway v2 group3 in 1/5, tabulate').at(-1)!
  expect(subset.returned?.N).toBe(5)
  expect(subset.returned?.chi2bart).toBeNull()
})

it('oneway 匹配官方 Example 1 的苹果树 F、平方和和 Bartlett 检验', async () => {
  const e = await csv('treatment,weight\n1,117.5\n1,113.8\n1,104.4\n2,48.9\n2,50.4\n2,58.9\n3,70.4\n3,86.9\n4,87.7\n4,67.3')
  const [summary, result] = run(e, 'oneway weight treatment, tabulate')
  near(result.returned?.F, 21.46, .005, 0)
  near(result.returned?.mss, 5295.54433, .000005, 0)
  near(result.returned?.chi2bart, 1.3900, .00005, 0)
  near(summary.rows?.at(-1)?.slice(1), [80.62, 25.362124, 10], 1e-6, 0)
})

it.skipIf(!process.env.EDA_STATA_HSNG)('IV firststage 与 Stata hsng 手册 Example 3 一致', async () => {
  const e = await csv(readFileSync(process.env.EDA_STATA_HSNG!, 'utf8'))
  run(e, 'ivregress 2sls rent pcturban (hsngval = faminc region2 region3 region4)')
  const result = run(e, 'estat firststage')[0]
  const stats = result.rows?.[0]
  near(stats?.slice(1, 5), [.6908, .6557, .5473, 13.2978], .000051, 0)
  near(result.returned?.mineig, 13.2978, .000051, 0)
  expect(result.matrices?.singleresults[0].slice(4, 6)).toEqual([4, 44])
})

it.skipIf(!process.env.EDA_STATA_MARGEX)('margins 与 Stata margex 手册 Example 16 的分类离散效应一致', async () => {
  const e = await csv(readFileSync(process.env.EDA_STATA_MARGEX!, 'utf8'))
  run(e, 'logit outcome i.treatment##i.group age c.age#c.age i.treatment#c.age')
  const result = run(e, 'margins, dydx(treatment)')[0]
  near(result.rows?.[0]?.slice(1, 3), [.0385625, .0162848], 5.1e-8, 0)
})
