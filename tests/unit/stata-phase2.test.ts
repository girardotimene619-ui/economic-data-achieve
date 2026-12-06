import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CFB } from 'xlsx'
import { loadData, variable } from '../../src/analysis/dataset'
import { readDta, writeDta } from '../../src/analysis/dta'
import { AnalysisEngine } from '../../src/analysis/engine'
import { doFile, replayZip } from '../../src/analysis/replay'
import { makeTable, openBook } from '../../src/services/tabular/table'

const fixtures = 'tests/stata/fixtures/'
const source = { path: '印度尼西亚.xlsx', sheet: '国际收支表', header: 1, first: 2, last: 11 }
const ref = JSON.parse(readFileSync(fixtures + 'phase2-reference.json', 'utf8'))
const first = JSON.parse(readFileSync(fixtures + 'indonesia-reference.json', 'utf8'))
const model = 'regress v2 v3 v6'
const dta = () => new Uint8Array(readFileSync(fixtures + 'phase2-pandas-118.dta'))
const ok = (engine: AnalysisEngine, command: string, script = false) => {
  const entries = engine.run(command, script)
  expect(entries.filter(entry => entry.error), command).toEqual([])
  return entries
}
const last = (engine: AnalysisEngine, command: string) => ok(engine, command).at(-1)!.results![0]
const fail = (engine: AnalysisEngine, command: string, message: string) => expect(engine.run(command)[0].error).toContain(message)
const col = (engine: AnalysisEngine, name: string) => engine.data.rows.map(row => row[variable(engine.data, name)])
const close = (actual: number, expected: number, absolute = 1e-10, relative = 1e-9) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(absolute + relative * Math.abs(expected))
function numeric(actual: unknown, expected: unknown) {
  if (Array.isArray(expected)) {
    expect(actual).toHaveLength(expected.length)
    expected.forEach((item, i) => numeric((actual as unknown[])[i], item))
  } else close(actual as number, expected as number)
}
async function book() {
  const file = new File([readFileSync(fixtures + 'indonesia-bop-2015-2024.xlsx')], 'workbook.xlsx')
  const workbook = await openBook(file)
  return new AnalysisEngine(loadData(makeTable(workbook.readSheet(source.sheet), 0)))
}
async function csv(text: string) {
  const workbook = await openBook(new File([text], 'fixture.csv'))
  return new AnalysisEngine(loadData(makeTable(workbook.readSheet('CSV'), 0)))
}

describe('第二阶段完整工作簿', () => {
  it('跨批次非法命令、duplicates 和完整 preserve 快照；模型独立保留', async () => {
    const e = await book()
    ok(e, ['label variable v2 "账户"', 'format v2 %12.2f', 'tsset v1', model].join('\n'))
    const original = structuredClone(e.data)
    ok(e, 'preserve')
    fail(e, 'generate byte dup_test = unknown(_n,2)', '不支持的函数')
    expect(e.data).toEqual(original)
    ok(e, 'generate byte dup_test = (_n <= 5)')
    expect(last(e, 'duplicates report dup_test').rows).toEqual([[5, 10, 8]])
    expect(last(e, 'duplicates list dup_test').rows).toHaveLength(10)
    ok(e, 'duplicates tag dup_test, generate(tag)\nassert tag == 4\nduplicates drop dup_test, force\nassert _N == 2')
    ok(e, 'restore, preserve')
    expect(e.data).toEqual(original)
    ok(e, 'generate byte even = mod(_n, 2)\nassert even == (_n - 2*int(_n/2))\nrestore')
    expect(e.data).toEqual(original)
    close(last(e, 'display _b[v3]').numeric as number, first.ols.b[0])
    ok(e, 'preserve\nkeep in 1/5\nrestore, not')
    expect(e.data.rows).toHaveLength(5)
    fail(e, 'restore', '没有可还原')
    expect(e.replay()).not.toContain('generate byte dup_test = unknown(_n,2)')
  })

  it('模型切换、系数/标准误和显式因子基准及交互项', async () => {
    const e = await book()
    ok(e, model + '\nestimates store OLS\ngen byte early = v1 < 2020\nregress v2 ib1.early##c.v3\nestimates store Factor')
    close(last(e, 'display _b[0.early#c.v3]+_b[_cons]').numeric as number, ref.factor[2] + ref.factor[3])
    expect(last(e, 'estimates dir').rows).toEqual([['OLS', 'regress', 10], ['Factor', 'regress', 10]])
    ok(e, 'estimates restore OLS')
    close(last(e, 'display abs(_se[v3]) + _b[v3]').numeric as number, first.ols.se[0] + first.ols.b[0])
    fail(e, 'display _b[bad]', '没有系数')
    fail(e, 'regress v2 v3 [pw=v1], vce(ols)', 'pweight 需要稳健')
    close(last(e, 'display _b[v3]').numeric as number, first.ols.b[0])
    ok(e, 'estimates drop Factor\nestimates clear')
    expect(last(e, 'estimates dir').rows).toEqual([])
  })

  it('模型专属组数、组内外 R² 与方差分量，普通 r2 保持缺失', async () => {
    const e = await book()
    ok(e, ['generate byte panel = floor((v1 - 2015)/2)+1', 'xtset panel v1', 'xtreg v2 v3 v6, fe',
      'estimates store FE', 'xtreg v2 v3 v6, re', 'estimates store RE', model, 'estimates store OLS'].join('\n'))
    const rows = last(e, 'estimates table FE RE OLS, stats(N r2 r2_w r2_b r2_o N_g sigma_u sigma_e rho)').rows!
    const stats = Object.fromEntries(rows.slice(-9).map(([name, ...values]) => [name, values]))
    expect(stats.N).toEqual([10, 10, 10])
    expect(stats.r2.slice(0, 2)).toEqual([null, null])
    close(stats.r2[2] as number, first.ols.r2)
    expect(stats.N_g).toEqual([5, 5, null])
    for (const name of ['r2_w', 'r2_b', 'r2_o', 'sigma_u', 'sigma_e', 'rho']) {
      for (const [i, key] of ['FE', 'RE'].entries()) {
        ok(e, 'estimates restore ' + key)
        expect(last(e, 'display e(' + name + ')').numeric).toEqual(stats[name][i])
      }
      expect(stats[name][2]).toBeNull()
    }
  })

  it('工作簿各观测 stdp/stdf，以及 e(b)、e(V)、r(C) 和矩阵运算', async () => {
    const e = await book()
    ok(e, model + '\npredict double sefit, stdp\npredict double seforecast, stdf\nmatrix B = e(b)\nmatrix V = e(V)')
    numeric(col(e, 'sefit'), ref.stdp)
    numeric(col(e, 'seforecast'), ref.stdf)
    numeric(last(e, 'matrix list V').rows!, first.ols.V)
    close(last(e, 'display B[1,1] + el(e(V),1,1)').numeric as number, first.ols.b[0] + first.ols.V[0][0])
    ok(e, 'correlate v2 v3\nmatrix C = r(C)\nmatrix A = (1,2\\3,4)\nmatrix D = A*A + A\nscalar answer = D[2,1]')
    expect(last(e, 'display scalar(answer)').numeric).toBe(18)
    close(last(e, 'display C[1,2]').numeric as number, ref.corr)
    fail(e, 'matrix A = V + A', '相同尺寸')
    expect(last(e, 'display A[2,1]').numeric).toBe(3)
  })

  for (const kind of ['hc2', 'hc3']) {
    it('独立 NumPy/SciPy 对照完整 OLS ' + kind, async () => {
      const e = await book()
      const result = last(e, model + ', vce(' + kind + ')').numeric as Record<string, unknown>
      const expected = ref.hc.find((value: { kind: string }) => value.kind === kind)
      for (const key of ['coefficients', 'covariance', 'standardErrors', 'pValues', 'intervals', 'n', 'df', 'statistic', 'p']) {
        numeric(result[key], expected[key])
      }
      expect(last(e, 'display e(vce)').numeric).toBe(kind)
      fail(e, model + ' [aw=v1], vce(' + kind + ')', '仅支持无权')
    })
  }

  it('验证全部 290 个 reshape 值、键和数值存储', async () => {
    const e = await book()
    const original = structuredClone(e.data)
    ok(e, 'rename v1 year\nreshape long v, i(year) j(item)')
    expect(e.data.rows).toHaveLength(290)
    expect(e.data.variables.map(v => v.type)).toEqual(['double', 'byte', 'double'])
    e.data.rows.forEach(([year, item, amount], index) => {
      const row = original.rows[Math.floor(index / 29)]
      expect(year).toBe(row[0])
      expect(amount).toBe(row[Number(item) - 1])
    })
    ok(e, 'reshape wide')
    expect(e.data.rows).toEqual(original.rows)
    expect(e.data.variables.map(v => v.type)).toEqual(original.variables.map(v => v.type))
  })
})

describe('数据操作及文件事务', () => {
  it('egen 行统计、缺失、组合组号、tag、rank 和通配符', async () => {
    const e = await csv('id,x1,x2,g\n1,1,3,2\n2,.,.,1\n3,2,.,2\n4,3,1,.\n5,3,1,2')
    ok(e, ['rowtotal', 'rowmean', 'rowmin', 'rowmax', 'rowsd', 'rowmedian', 'rowmiss', 'rownonmiss']
      .map((fn, i) => 'egen ' + (i === 4 ? 'double' : 'float') + ' e' + i + ' = ' + fn + '(x?)').join('\n'))
    expect(col(e, 'e0')).toEqual([4, 0, 2, 4, 4])
    expect(col(e, 'e1')).toEqual([2, null, 2, 2, 2])
    expect(col(e, 'e2')).toEqual([1, null, 2, 1, 1])
    expect(col(e, 'e3')).toEqual([3, null, 2, 3, 3])
    expect(col(e, 'e4')).toEqual([Math.sqrt(2), null, null, Math.sqrt(2), Math.sqrt(2)])
    expect(col(e, 'e5')).toEqual(col(e, 'e1'))
    expect(col(e, 'e6')).toEqual([0, 2, 1, 0, 0])
    expect(col(e, 'e7')).toEqual([2, 0, 1, 2, 2])
    ok(e, 'egen miss = rowtotal(x*), missing\negen gr = group(g x2), missing\negen tag = tag(g x2), missing\negen ranked = rank(x1), by(g)')
    expect(col(e, 'miss')).toEqual([4, null, 2, 4, 4])
    expect(col(e, 'gr')).toEqual([3, 1, 4, 5, 2])
    expect(col(e, 'tag')).toEqual([1, 1, 1, 1, 1])
    expect(col(e, 'ranked')).toEqual([1, null, 2, 1, 3])
  })

  it('recode 的先匹配规则、缺失和回滚；isid 与 collapse 存储', async () => {
    const e = await csv('id,x,g\n4,5,2\n2,.,1\n1,-2,1\n3,3,2')
    ok(e, 'isid id, sort\nrecode x (min/0=0) (1/4=1) (missing=9) (else=2), gen(bucket)')
    expect(col(e, 'bucket')).toEqual([0, 9, 1, 2])
    const before = structuredClone(e.data)
    fail(e, 'isid g, sort', '不能唯一')
    fail(e, 'recode x (3/1=0)', '顺序无效')
    expect(e.data).toEqual(before)
    ok(e, 'gen byte small=_n\ngen float ratio=small/3\ncollapse (mean) mean=small (count) n=small (first) start=small (sum) subtotal=ratio (median) md=x, by(g)')
    expect(e.data.variables.map(v => v.type)).toEqual(['double', 'float', 'long', 'byte', 'float', 'double'])
    expect(e.data.rows.map(row => row.slice(0, 4))).toEqual([[1, 1.5, 2, 1], [2, 3.5, 2, 3]])
  })

  it('读写 pandas release 118 的真实二进制和标签，拒绝截断或未知版本', () => {
    const data = readDta(dta())
    expect(data.rows).toEqual([[1, 1.25, '中国', 5.5], [2, null, '', -2], [3, -.5, 'é', 0]])
    expect(data.variables.map(v => v.type)).toEqual(['byte', 'double', 'str6', 'float'])
    expect(data.variables[1].label).toBe('数值标签')
    expect(data.variables[0].labels?.[2]).toBe('二')
    const exported = writeDta(data)
    expect(readDta(exported)).toEqual(data)
    if (process.env.EDA_PHASE2_DTA) writeFileSync(process.env.EDA_PHASE2_DTA, exported)
    expect(() => readDta(dta().slice(0, 78))).toThrow()
    const bad = dta()
    bad[27] = 57
    expect(() => readDta(bad)).toThrow()
  })

  it('save/use/append/merge 权限、重复键、复现包和回滚', async () => {
    const e = await csv('id,x\n1,101\n3,303\n4,404')
    e.files.import('external.dta', dta())
    ok(e, 'save "master.dta"\nmerge 1:1 id using "external.dta", generate(status)')
    expect(col(e, 'id')).toEqual([1, 2, 3, 4])
    expect(col(e, 'x')).toEqual([101, null, 303, 404])
    expect(col(e, 'status')).toEqual([3, 2, 3, 1])
    expect(col(e, 'note')).toEqual(['中国', '', 'é', ''])
    fail(e, 'use "master.dta"', '未保存')
    fail(e, 'save "master.dta"', '已存在')
    fail(e, 'use "../external.dta", clear', '不能使用目录')
    ok(e, 'save "merged.dta"\nuse "master.dta"\nappend using "external.dta", generate(src)')
    expect(col(e, 'src')).toEqual([0, 0, 0, 1, 1, 1])
    const before = structuredClone(e.data)
    fail(e, 'merge 1:1 id using "external.dta"', '不能唯一')
    expect(e.data).toEqual(before)
    ok(e, 'merge m:1 id using "external.dta", keep(match) nogen')
    expect(col(e, 'id')).toEqual([1, 1, 2, 3, 3])
    ok(e, 'tempfile temp\nsave "`temp\'"\nuse "master.dta", clear\nmerge 1:m id using "`temp\'", keep(3)')
    expect(col(e, '_merge')).toEqual([3, 3, 3, 3])
    const replay = doFile(source, e.initial, e.replay())
    expect(replay).toContain('tempfile __eda_internal_file_1')
    expect(replay).toContain('save "`__eda_internal_file_1\'"')
    expect(replay).not.toContain('../external.dta')
    const zip = await replayZip(replay, e.initial, e.output(), e.files.inputs, e.files.outputs())
    const paths = CFB.read(new Uint8Array(await zip.arrayBuffer()), { type: 'array' }).FullPaths
    expect(paths).toEqual(expect.arrayContaining(['Root Entry/external.dta', 'Root Entry/outputs/merged.dta', 'Root Entry/analysis.do']))
  })

  it.each([
    ['match', [2016, 2017, 2018], ' nogen', [3, 3, 3]],
    ['master', [2015], '', [1]],
    ['using', [2019], '', [2]],
  ] as const)('merge keep(%s) 和 keepusing(v3) 使用现有工作簿数据', async (keep, years, options, codes) => {
    const e = await book()
    const rows = e.data.rows
    const master = 'compat_merge_master.dta'
    const using = 'compat_merge_using.dta'
    ok(e, [
      'preserve',
      'keep v1 v2 v4',
      'keep if inrange(v1,2015,2018)',
      'save "' + master + '"',
      'restore',
      'keep v1 v3 v4-v6',
      'keep if inrange(v1,2016,2019)',
      'save "' + using + '"',
      'use "' + master + '", clear',
    ].join('\n'))
    const command = 'merge 1:1 v1 using "' + using + '", keep(' + keep + ') keepusing(v3)' + options
    const entries = ok(e, [command, 'count', 'describe', 'list'].join('\n'))
    const names = ['v1', 'v2', 'v4', 'v3', ...(options ? [] : ['_merge'])]
    expect(entries[1].results?.[0].returned?.N).toBe(years.length)
    expect(entries[2].results?.[0].rows?.map(row => row[0])).toEqual(names)
    expect(entries[3].results?.[0].headers).toEqual(['Obs', ...names])
    expect(entries[3].results?.[0].rows).toHaveLength(years.length)
    expect(e.data.rows).toEqual(years.map((year, i) => {
      const original = rows.find(row => row[0] === year)!
      return [
        year, keep === 'using' ? null : original[1], keep === 'using' ? null : original[3],
        keep === 'master' ? null : original[2], ...(options ? [] : [codes[i]]),
      ]
    }))
    expect(e.replay()).toContain(command)
  })

  it('merge keepusing() 解析字段范围与通配符，并保留匹配键和基数检查', async () => {
    const e = await csv('id,x\n1,100\n2,200')
    const using = await csv('id,x,extra1,extra2,note,end\n1,ignored,30,31,a,11\n1,ignored,40,41,b,12\n3,ignored,50,51,c,13')
    e.files.import('details.dta', writeDta(using.data))
    const before = structuredClone(e.data)
    fail(e, 'merge 1:m id using details.dta, keepusing(unknown)', '找不到变量')
    fail(e, 'merge 1:1 id using details.dta, keepusing(extra*)', '不能唯一')
    expect(e.data).toEqual(before)
    ok(e, 'merge 1:m id using details.dta, keepusing(extra* note-end) keep(2 3) generate(status)')
    expect(e.data.variables.map(v => v.name)).toEqual(['id', 'x', 'extra1', 'extra2', 'note', 'end', 'status'])
    expect(e.data.rows).toEqual([[1, 100, 30, 31, 'a', 11, 3], [1, 100, 40, 41, 'b', 12, 3], [3, null, 50, 51, 'c', 13, 2]])
    const other = await csv('id,kept,excluded\n1,12,1000\n3,34,2000')
    e.files.import('lookup.dta', writeDta(other.data))
    ok(e, 'merge m:1 id using lookup.dta, keep(match) keepusing(kept) nogen')
    expect(col(e, 'kept')).toEqual([12, 12, 34])
    expect(e.data.variables.some(v => v.name === 'excluded' || v.name === '_merge')).toBe(false)
  })

  it('合并保留一份系统缺失键，append 类型冲突只在 force 下丢弃使用方冲突值', async () => {
    const e = await csv('id,x\n.,1\n2,2')
    const using = await csv('id,x\n.,text\n3,other')
    e.files.import('using.dta', writeDta(using.data))
    fail(e, 'merge 1:1 id using "using.dta"', '类型冲突')
    fail(e, 'append using "using.dta"', '类型冲突')
    ok(e, 'preserve\nappend using "using.dta", force')
    expect(col(e, 'x')).toEqual([1, 2, null, null])
    ok(e, 'restore')
    const sameType = await csv('id,x\n.,50\n3,60')
    e.files.import('same.dta', writeDta(sameType.data))
    ok(e, 'merge 1:1 id using "same.dta"')
    expect(e.data.rows).toEqual([[2, 2, 1], [3, 60, 2], [null, 1, 3]])
    fail(e, 'isid id', '缺失值')
    ok(e, 'isid id, missok')
  })
})

describe('本地 do 脚本', () => {
  it('块、循环、脚本隔离、全局宏、注释、续行和 capture', async () => {
    const e = await book()
    ok(e, 'local k 99\nlocal n 2')
    const steps = [
      '* comment',
      'local k 0',
      'local count : word count "a b c"',
      'quietly forvalues i=1(1)3 {',
      '    foreach v in v2 v3 {',
      "        local k = `k' + 1",
      '    }',
      '}',
      "if `k' == 6 {",
      '  generate double total = v2 /* middle */ + ///',
      '    v3 // trailing',
      '} else {',
      '  generate double total = -1',
      '}',
      'while `count\' > 0 {',
      "    local count = `count' - 1",
      '}',
      'capture assert 0',
      'generate byte rc = _rc',
      'global phase "done"',
    ].join('\n')
    e.importScript('commands.do', steps)
    const entries = ok(e, 'do "commands.do"')
    expect(entries.filter(entry => entry.command.startsWith('local k =')).every(entry => entry.results === undefined)).toBe(true)
    ok(e, 'assert total == v2 + v3\nassert rc == 9')
    expect(last(e, "display `k'").numeric).toBe(99)
    expect(last(e, 'display "$phase"').numeric).toBe('done')
    const output = e.replay().join('\n')
    expect(output).not.toMatch(/do "commands.do"|capture assert|total = -1/)
    expect(output).toContain('generate byte rc = 9')
    const isolated = ok(e, "local item2 42\ndisplay `item`n''" )
    expect(isolated.at(-1)?.results?.[0].numeric).toBe(42)
  })

  it('未捕获错误终止 do，普通提交继续；步数限制和取消可恢复', async () => {
    const e = await book()
    e.importScript('failing.do', 'gen byte done=1\nassert 0\ngen byte should_not_run=1')
    const entries = e.run('do "failing.do"\ngen byte continued=2')
    expect(entries.filter(entry => entry.error)).toHaveLength(1)
    expect(col(e, 'continued')).toEqual(Array(10).fill(2))
    expect(e.data.variables.some(v => v.name === 'should_not_run')).toBe(false)
    const steps = e.runSteps('while 1 {\n}', false, () => cancel)
    let cancel = false
    expect(steps.next().done).toBe(false)
    cancel = true
    expect(steps.next().value).toEqual([expect.objectContaining({ error: '已取消脚本。' })])
    expect(e.run('while 1 {\n}').at(-1)?.error).toContain('10,000')
    expect(last(e, 'count').returned?.N).toBe(10)
  })

  it('变量下标、字符串、种子和失败后的随机流回滚', async () => {
    const e = await book()
    ok(e, 'generate double previous = v2[_n-1]\nassert previous == . in 1\nassert previous == v2[_n-1]\nset seed 52\ngenerate double first = runiform()')
    expect(col(e, 'previous').slice(1)).toEqual(col(e, 'v2').slice(0, -1))
    ok(e, 'set seed 52')
    fail(e, 'generate byte fail = runiform()', '超出 byte')
    ok(e, 'generate double second = runiform()')
    expect(col(e, 'first')).toEqual(col(e, 'second'))
    expect(new Set(col(e, 'first')).size).toBe(10)
    expect(last(e, 'display mod(-5,3)').numeric).toBe(1)
    expect(last(e, 'display strlen("中文") + ustrlen("中文")').numeric).toBe(8)
    expect(last(e, 'display c(N)+c(k)').numeric).toBe(43)
  })
})

it('tabstat 分组、casewise、缺失类别和原生返回矩阵', async () => {
  const e = await csv('g,x,y\n1,2,5\n1,4,7\n2,9,.\n.,1,3')
  const a = ok(e, 'tabstat x y, by(g) stat(mean sd n) save missing')
  expect(a[0].results).toHaveLength(4)
  expect(last(e, 'display r(name1)').numeric).toBe('1')
  expect(last(e, 'display el(r(Stat1),1,2)').numeric).toBe(6)
  expect(last(e, 'display el(r(Stat2),2,2)').numeric).toBeNull()
  expect(last(e, 'matrix list r(StatTotal)').rows?.[2]).toEqual([4, 3])
  expect(last(e, 'tabstat x y, by(g) casewise nototal stat(n) save').rows).toEqual([['x', 2], ['y', 2]])
})

it('转换选项、标签互操作、批量改名、缺失值降序及顺序替换', async () => {
  const e = await csv('time,note,g,x\n2001,中国,1,10.5\n2002,é,1,.\n2003,中国,2,.\n2004,A,.,20\n2006,A,.,.')
  ok(e, 'label define words 8 "中国" 10 "é" 17 "A"\nencode note, generate(code) label(words) noextend' +
    '\ndecode code, generate(decoded)\ntostring x, generate(text) format(%10.2f)')
  expect(col(e, 'code')).toEqual([8, 10, 8, 17, 17])
  expect(col(e, 'decoded')).toEqual(col(e, 'note'))
  expect(col(e, 'text')).toEqual(['10.50', '.', '.', '20.00', '.'])
  expect(last(e, 'label list words').rows).toEqual([[8, '中国'], [10, 'é'], [17, 'A']])
  ok(e, 'label drop words\ngsort -g time')
  expect(col(e, 'time')).toEqual([2003, 2001, 2002, 2004, 2006])
  ok(e, 'tsset time\nrename (time x) (year original)\nreplace original = L.original if missing(original)')
  expect(col(e, 'original')).toEqual([10.5, 10.5, 10.5, 20, null])
  ok(e, 'generate byte promote=1\nreplace promote=200 if year==2001')
  expect(e.data.variables.find(v => v.name === 'promote')?.type).toBe('int')
  ok(e, 'destring note, generate(number) force')
  expect(col(e, 'number')).toEqual(Array(5).fill(null))
})

it.runIf(process.env.EDA_PHASE2_BENCH === '1')('测量多变量大表与长脚本', () => {
  const variables = Array.from({ length: 12 }, (_, i) => ({ name: 'v' + (i + 1), type: 'double' as const, label: '' }))
  const rows = Array.from({ length: 50000 }, (_, i) =>
    variables.map((_, j) => j ? Math.sin((i + 1) * (j + 1) / 111) + Math.cos(i * j / 17) : i + 1))
  const data = { variables, rows, sorted: [] }
  const timings: Record<string, number> = {}
  const stages = (name: string, callback: () => void) => {
    const start = performance.now()
    callback()
    timings[name] = Math.round(performance.now() - start)
  }
  const e = new AnalysisEngine(data)
  stages('50000×12 summarize + OLS HC3 + predict + DTA roundtrip', () => {
    ok(e, 'summarize v1-v12\nregress v2 v3 v4 v5 v6 v7 v8 v9 v10 v11 v12, vce(hc3)\npredict double fitted, stdp\nsave "benchmark.dta"\nuse "benchmark.dta", clear')
  })
  expect(e.summary().observations).toBe(50000)
  expect(e.summary().variables).toHaveLength(13)
  stages('3000 iteration / 6002 step scalar script', () => {
    ok(e, 'scalar counter = 0\nforvalues i=1/3000 {\nquietly scalar counter = counter+1\n}')
  })
  expect(last(e, 'display counter').numeric).toBe(3000)
  if (process.env.EDA_PHASE2_BENCH_REPORT) writeFileSync(process.env.EDA_PHASE2_BENCH_REPORT, JSON.stringify(timings) + '\n')
}, 20000)
