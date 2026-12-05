import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AnalysisEngine } from '../../src/analysis/engine'
import { loadData } from '../../src/analysis/dataset'
import { doFile, sourceCsv } from '../../src/analysis/replay'
import { makeTable, openBook } from '../../src/services/tabular/table'
import { parse } from '../../src/analysis/syntax'

type Raw = {
  n: number; df?: number | null; modelDf: number; names: string[]; coefficients: number[]; standardErrors: number[];
  covariance: number[][]; statistic: number; p: number; r2?: number | null; adjR2?: number | null;
  intervals: number[][]; pValues: number[];
}
const reference = JSON.parse(readFileSync('tests/stata/expected-numpy.json', 'utf8')) as Record<string, Raw>

async function load(csv: string) {
  const book = await openBook(new File([csv], 'reference.csv'))
  return new AnalysisEngine(loadData(makeTable(book.readSheet('CSV'), 0)))
}
const fixture = (name = 'synthetic') => load(readFileSync('tests/stata/' + name + '.csv', 'utf8'))

function close(actual: number, expected: number, absolute = 3e-8, relative = 2e-7) {
  expect(Math.abs(actual - expected), String(actual) + ' vs ' + expected).toBeLessThanOrEqual(absolute + relative * Math.abs(expected))
}
function results(engine: AnalysisEngine, command: string) {
  const entries = engine.run(command)
  expect(entries.map(item => item.error)).toEqual(entries.map(() => undefined))
  return entries.at(-1)!.results!
}
function compareModel(actual: Raw, expected: Raw) {
  expect(actual.names).toEqual(expected.names)
  expect(actual.n).toBe(expected.n)
  expect(actual.df ?? null).toBe(expected.df ?? null)
  expect(actual.modelDf).toBe(expected.modelDf)
  if (expected.r2 !== null && expected.r2 !== undefined) close(actual.r2!, expected.r2)
  if (expected.adjR2 !== null && expected.adjR2 !== undefined) close(actual.adjR2!, expected.adjR2)
  close(actual.statistic, expected.statistic)
  close(actual.p, expected.p)
  actual.coefficients.forEach((value, i) => {
    close(value, expected.coefficients[i])
    close(actual.standardErrors[i], expected.standardErrors[i])
    close(actual.pValues[i], expected.pValues[i])
    actual.covariance[i].forEach((entry, j) => close(entry, expected.covariance[i][j]))
    actual.intervals[i].forEach((entry, j) => close(entry, expected.intervals[i][j]))
  })
}

describe('Stata 公布的基准结果', () => {
  it('重现 regress 手册示例 1 的普通最小二乘结果', async () => {
    const engine = await fixture('auto-regress')
    const actual = results(engine, 'regress mpg weight foreign')[0].numeric as Raw
    expect(actual.n).toBe(74)
    expect(actual.df).toBe(71)
    expect(actual.modelDf).toBe(2)
    close(actual.statistic, 69.75, .005, 0)
    close(actual.r2!, .6627, .00005, 0)
    close(actual.adjR2!, .6532, .00005, 0)
    ;[-.0065879, -1.650029, 41.6797].forEach((coef, i) => close(actual.coefficients[i], coef, [.00000005, .0000005, .00005][i], 0))
    ;[.0006371, 1.075994, 2.165547].forEach((se, i) => close(actual.standardErrors[i], se, [.00000005, .0000005, .0000005][i], 0))
    close(actual.pValues[1], .130, .0005, 0)
    close(actual.intervals[1][1], .4954422, .00000005, 0)
  })

  it('重现 regress 手册示例 5 的稳健标准误与默认 float 变量', async () => {
    const engine = await fixture('auto-regress')
    const actual = results(engine, 'generate gpmw = ((1/mpg)/weight)*100*1000\nregress gpmw foreign, vce(robust)')[0].numeric as Raw
    expect(engine.data.variables.at(-1)?.type).toBe('float')
    expect(actual.n).toBe(74)
    expect(actual.df).toBe(72)
    ;[.2461526, 1.609004].forEach((coef, i) => close(actual.coefficients[i], coef, [.00000005, .0000005][i], 0))
    ;[.0679238, .0234535].forEach((se, i) => close(actual.standardErrors[i], se, .00000005, 0))
    close(actual.statistic, 13.13, .005, 0)
    close(actual.intervals[0][0], .1107489, .00000005, 0)
    close(actual.intervals[0][1], .3815563, .00000005, 0)
  })
})

describe('与 NumPy/SciPy 独立数值参考对照', () => {
  it.each([
    ['ols', 'regress y x z'],
    ['robust', 'regress y x z, vce(robust)'],
    ['cluster', 'regress y x z, vce(cluster id)'],
    ['analytic', 'regress y x z [aweight=weight]'],
    ['frequency', 'regress y x z [fweight=freq]'],
    ['did', 'gen byte post = year >= 2003\nregress y i.group##i.post x'],
    ['logit', 'logit binary x z'],
    ['probit', 'probit binary x z'],
    ['iv', 'ivregress 2sls y (x = z)'],
  ])('%s 校验样本、矩阵、推断与模型统计量', async (name, commands) => {
    const engine = await fixture()
    const actual = results(engine, commands)[0].numeric as Raw
    compareModel(actual, reference[name])
  })
})

describe('结构化解析与工作数据', () => {
  it('解析分组、限定、权重、选项，并拒绝重复和非法子句', () => {
    const command = parse('bysort id (year): reg y i.group##c.x if x > 0 in 1/7 [aw=weight], vce(cluster id) level(90)')
    expect(command.name).toBe('regress')
    expect(command.by).toEqual({ keys: ['id'], order: ['year'], sort: true })
    expect(command.range?.map(token => token.text)).toEqual(['1', '/', '7'])
    expect(command.weight?.map(token => token.text)).toEqual(['[', 'aw', '=', 'weight', ']'])
    expect(command.options.get('vce')?.map(token => token.text)).toEqual(['cluster', 'id'])
    expect(() => parse('reg y x, vce(robust) vce(cluster id)')).toThrow()
    expect(() => parse('reg y x in 1/5 if x > 0')).toThrow()
  })

  it('缺失、范围、按组生成、宏、两种排序及类型转换', async () => {
    const engine = await load('grp,t,value,spelled\nB,1,1,07\nA,4,2,NA\nA,2,.,03\nB,2,3,04\n')
    expect(engine.summary().missing).toBe(1)
    const before = structuredClone(engine.data)
    results(engine, 'local col value\ncount if missing(`col\')')
    expect(results(engine, 'count if value > 2 in 2/4')[0].numeric).toEqual({ N: 2 })
    results(engine, 'sort grp t, stable\nby grp: generate byte pos = _n\negen double av = mean(value), by(grp)\nencode grp, generate(g)\ndecode g, generate(again)\ndestring spelled, ignore("NA") generate(num)\nrename pos rank\nkeep if g == 1')
    expect(engine.data.rows).toEqual([['A', 2, null, '03', 1, 2, 1, 'A', 3], ['A', 4, 2, 'NA', 2, 2, 1, 'A', null]])
    expect(engine.initial).toEqual(before)
    expect(engine.data.variables.map(item => item.name)).toEqual(['grp', 't', 'value', 'spelled', 'rank', 'av', 'g', 'again', 'num'])
  })

  it('使用非平衡面板的真实时间间隔计算滞后、超前及差分', async () => {
    const engine = await fixture()
    results(engine, 'xtset id year\ngenerate double lag = L.x\ngenerate double lead = F.x\ngenerate double change = D.x')
    expect(engine.data.rows.slice(0, 5).map(row => row.slice(-3))).toEqual([
      [null, 3, null], [1, null, 2], [null, null, null], [null, null, null], [null, 4, null],
    ])
    const duplicate = await load('id,t,x\n1,1,5\n1,1,6\n')
    expect(duplicate.run('xtset id t')[0].error).toContain('重复')
  })

  it('处理小样本、共线性和错误选项，失败命令不改数据、不进入 do 文件', async () => {
    const engine = await fixture()
    const invalid = engine.run('merge 1:1 id using other.dta\nregress y x, noheader\nregress y x in 1/2\ngenerate double xcopy = x\nregress y x xcopy\ndrop if x > 0, unknown\nregress y x if x < 0\ngenerate byte too_big = 500')
    expect(invalid.map(entry => entry.error)).toEqual([
      expect.stringContaining('找不到文件'), expect.stringContaining('选项'), expect.stringContaining('自由度'), undefined, undefined,
      expect.stringContaining('选项'), expect.stringContaining('有效观测'), expect.stringContaining('存储范围'),
    ])
    expect(invalid[4].results?.[0].rows).toContainEqual(['xcopy', '0 (omitted)', '', '', '', '', ''])
    expect(engine.data.variables.at(-1)?.name).toBe('xcopy')
    expect(engine.data.rows).toHaveLength(engine.initial.rows.length)
    results(engine, 'count if x > 2')
    const script = doFile({ path: 'folder/reference.csv', sheet: 'CSV', header: 2, first: 3, last: 16 }, engine.initial, engine.replay())
    expect(script).toContain('folder/reference.csv')
    expect(script).toContain('local data_root "."')
    expect(script).toContain('stringcols(_all)')
    expect(script).toContain('count if x > 2')
    expect(script).not.toContain('noheader')
    expect(sourceCsv(engine.initial)).toContain('2,2004,4,2,.,1,2,0,1')
  })

  it('生成模型检验及预测，允许恢复已存储模型', async () => {
    const engine = await fixture()
    const result = results(engine, 'regress y x z\nestimates store baseline\nlincom x-z')[0]
    const base = reference.ols
    close((result.numeric as { coefficient: number }).coefficient, base.coefficients[0] - base.coefficients[1])
    const hypothesis = results(engine, 'test x z')[0].numeric as { value: number }
    close(hypothesis.value, base.statistic)
    results(engine, 'estat vif\nestat hettest\npredict double residual, residuals')
    expect(engine.data.variables.at(-1)?.name).toBe('residual')
    expect(engine.data.rows[5].at(-1)).toBeNull()
    results(engine, 'regress y x, vce(cluster id)\nestimates store clustered\nestimates restore baseline')
    const table = results(engine, 'estimates table baseline clustered, se stats(N r2)')[0]
    expect(table.rows?.find(row => row[0] === 'N')).toEqual(['N', 13, 13])
  })
})

describe('面板与回归后处理', () => {
  it('复现 areg 手册示例 1 的吸收固定效应与自由度', async () => {
    const engine = await fixture('auto-areg')
    const actual = results(engine, 'areg mpg weight gear_ratio, absorb(rep78)')[0].numeric as Raw
    expect(actual.n).toBe(69)
    expect(actual.df).toBe(62)
    close(actual.statistic, 41.64, .005, 0)
    close(actual.r2!, .6734, .00005, 0)
    close(actual.adjR2!, .6418, .00005, 0)
    ;[-.0051031, .901478, 34.05889].forEach((coef, i) => close(actual.coefficients[i], coef, [.00000005, .0000005, .000005][i], 0))
    ;[.0009206, 1.565552, 7.056383].forEach((se, i) => close(actual.standardErrors[i], se, [.00000005, .0000005, .0000005][i], 0))
  })
  it('非平衡面板的固定效应斜率与虚拟变量回归等价', async () => {
    const engine = await fixture()
    const dummy = results(engine, 'regress y x z i.id')[0].numeric as Raw
    const within = results(engine, 'xtset id year\nxtreg y x z, fe')[0].numeric as Raw
    expect(within.n).toBe(dummy.n)
    expect(within.df).toBe(dummy.df)
    within.names.slice(0, 2).forEach((_, i) => {
      close(within.coefficients[i], dummy.coefficients[i])
      close(within.standardErrors[i], dummy.standardErrors[i])
    })
  })
  it('logit 平均预测及边际效应使用实际样本与模型导数', async () => {
    const engine = await fixture()
    results(engine, 'logit binary x z')
    const average = results(engine, 'margins')[0].rows?.[0][1] as number
    close(average, engine.data.rows.reduce((sum, row) => sum + Number(row[8]), 0) / engine.data.rows.length)
    const effect = results(engine, 'margins, dydx(x)')[0].rows?.[0][1] as number
    const [b, c, a] = reference.logit.coefficients
    const shift = 1e-5
    const at = (delta: number) => engine.data.rows.reduce((sum, row) => sum + 1 / (1 + Math.exp(-(b * (Number(row[2]) + delta) + c * Number(row[3]) + a))), 0) / engine.data.rows.length
    close(effect, (at(shift) - at(-shift)) / (2 * shift))
  })
  it.skipIf(!process.env.EDA_STATA_REGSMPL)('复现 regress 手册示例 6 的聚类与固定、随机效应', async () => {
    const path = process.env.EDA_STATA_REGSMPL!
    const engine = await load(readFileSync(path, 'utf8'))
    const clustered = results(engine, 'regress ln_wage age c.age#c.age tenure, vce(cluster idcode)')[0].numeric as Raw
    expect(clustered.n).toBe(28101)
    expect(clustered.df).toBe(4698)
    close(clustered.statistic, 748.82, .005, 0)
    ;[.0045711, .0000778, .0014425, .0641918].forEach((se, i) => close(clustered.standardErrors[i], se, .00000005, 0))
    results(engine, 'xtset idcode')
    const fixed = results(engine, 'xtreg ln_wage age c.age#c.age tenure, fe')[0].numeric as Raw & { panel: { sigmaU: number; sigmaE: number } }
    expect(fixed.df).toBe(23399)
    close(fixed.statistic, 1243, .005, 0)
    close(fixed.panel.sigmaU, .38743138, .000000005, 0)
    close(fixed.panel.sigmaE, .29674679, .000000005, 0)
    const random = results(engine, 'xtreg ln_wage age c.age#c.age tenure, re')[0].numeric as typeof fixed
    expect(random.n).toBe(28101)
    close(random.statistic, 4717.05, .005, 0)
    ;[.0568296, -.0007566, .0260135, .6136792].forEach((coef, i) => close(random.coefficients[i], coef, .00000005, 0))
    ;[.0026958, .0000447, .0007477, .0394611].forEach((se, i) => close(random.standardErrors[i], se, .00000005, 0))
    close(random.panel.sigmaU, .33542449, .000000005, 0)
  })
})

it.skipIf(!process.env.EDA_STATA_ACTUAL)('写出未舍入的浏览器引擎结果供原生 Stata 对照', async () => {
  const models: Record<string, unknown> = {}
  const commands = {
    ols: 'regress y x z', robust: 'regress y x z, vce(robust)', cluster: 'regress y x z, vce(cluster id)',
    analytic: 'regress y x z [aweight=weight]', frequency: 'regress y x z [fweight=freq]',
    did: 'gen byte post = year >= 2003\nregress y i.group##i.post x', logit: 'logit binary x z',
    probit: 'probit binary x z', iv: 'ivregress 2sls y (x = z)',
  }
  for (const [name, command] of Object.entries(commands)) {
    const engine = await fixture()
    models[name] = results(engine, command)[0].numeric
  }
  const engine = await fixture()
  results(engine, 'xtset id year\ngenerate double lag = L.x\ngenerate double lead = F.x\ngenerate double change = D.x\nrename year t\nkeep id t lag lead change')
  const ordering = ['id', 't', 'lag', 'lead', 'change']
  const index = ordering.map(name => engine.data.variables.findIndex(variable => variable.name === name))
  const data = { variables: ordering, rows: engine.data.rows.map(row => index.map(i => row[i])) }
  writeFileSync(process.env.EDA_STATA_ACTUAL!, JSON.stringify({ models, data }, null, 2))
})

it('原生 reshape 语法支持宽表转长表并按期间恢复', async () => {
  const engine = await load('id,trade2019,trade2021\n2,4,.\n1,2,7\n')
  results(engine, 'reshape long trade, i(id) j(year)')
  expect(engine.data.variables.map(column => column.name)).toEqual(['id', 'year', 'trade'])
  expect(engine.data.rows).toEqual([[1, 2019, 2], [1, 2021, 7], [2, 2019, 4], [2, 2021, null]])
  results(engine, 'reshape wide trade, i(id) j(year)')
  expect(engine.data.variables.map(column => column.name)).toEqual(['id', 'trade2019', 'trade2021'])
  expect(engine.data.rows).toEqual([[1, 2, 7], [2, 4, null]])
})

it('复现 ttest 手册中的等方差与 Welch 自由度、p 值和区间', async () => {
  const fuel = [[20, 23, 21, 25, 18, 17, 18, 24, 20, 24, 23, 19], [24, 25, 21, 22, 23, 18, 17, 28, 24, 27, 21, 23]]
  const engine = await load('treated,mpg\n' + fuel.flatMap((group, treated) => group.map(mpg => treated + ',' + mpg)).join('\n'))
  const paired = results(engine, 'ttest mpg, by(treated)')[0].numeric as { df: number; p: number; estimate: number; se: number; interval: number[] }
  expect(paired.df).toBe(22)
  close(paired.estimate, -1.75)
  close(paired.se, 1.225518, .0000005, 0)
  close(paired.p, .1673, .00005, 0)
  close(paired.interval[0], -4.291568, .0000005, 0)
  const welch = results(engine, 'ttest mpg, by(treated) welch')[0].numeric as typeof paired
  close(welch.df, 23.2465, .00005, 0)
  close(welch.p, .1666, .00005, 0)
  close(welch.interval[1], .7836902, .00000005, 0)
})

it('区分成对样本与共同样本，并核对缺失值、分位数和列联表', async () => {
  const engine = await load('x,y,z,a,b\n1,2,9,0,0\n2,4,8,0,1\n3,6,7,1,0\n4,8,.,1,1\n.,5,6,1,1\n')
  const details = results(engine, 'summarize x, detail')[0]
  expect(details.rows?.find(row => row[0] === 50)?.[1]).toBe(2.5)
  const miss = results(engine, 'misstable summarize x z')[0]
  expect(miss.rows?.map(row => row.slice(0, 4))).toEqual([['x', 1, 0, 4], ['z', 1, 0, 4]])
  const [correlation, , cases] = results(engine, 'pwcorr x y z, sig obs')
  expect(cases.rows?.map(row => row.slice(1))).toEqual([[4], [4, 5], [3, 4, 4]])
  close(correlation.rows![1][1] as number, 1)
  const listwise = results(engine, 'correlate x y z')[0]
  expect(listwise.lines).toEqual(['Number of obs = 3'])
  const tabulated = results(engine, 'tabulate a b, row chi2')
  expect(tabulated[0].rows).toEqual([[0, 1, 1, 2], [1, 1, 2, 3], ['Total', 2, 3, 5]])
  close(tabulated[2].rows![0][0] as number, 5 / 36)
})
