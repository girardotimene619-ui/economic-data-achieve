import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AnalysisEngine } from '../../src/analysis/engine'
import { extendedMissing, loadData, type Data, type Storage } from '../../src/analysis/dataset'
import { readDta, writeDta } from '../../src/analysis/dta'
import { doFile, sourceCsv } from '../../src/analysis/replay'
import { makeTable, openBook } from '../../src/services/tabular/table'

const source = { path: 'fixture.csv', sheet: '', header: 1, first: 2, last: 26 }

async function data(csv: string) {
  const book = await openBook(new File([csv], 'fixture.csv'))
  return new AnalysisEngine(loadData(makeTable(book.readSheet('CSV'), 0)))
}

async function fixture(name: string) {
  return data(await readFile(resolve('tests/stata/expansion/fixtures', name + '.csv'), 'utf8'))
}

function run(engine: AnalysisEngine, line: string) {
  const entries = engine.run(line)
  expect(entries.map(entry => entry.error).filter(Boolean), line).toEqual([])
  return entries.flatMap(entry => entry.results ?? []).at(-1)!
}

function column(engine: AnalysisEngine, name: string) {
  const index = engine.data.variables.findIndex(variable => variable.name === name)
  expect(index).toBeGreaterThanOrEqual(0)
  return engine.data.rows.map(row => row[index])
}

describe('Stata 扩展边界回归', () => {
  it('支持负时间及跨期组合算符，非法周期不覆盖活动声明', async () => {
    const engine = await data('t,x\n-5,10\n-3,13\n1,20\n3,25\n5,27\n')
    run(engine, 'tsset t, delta(2)')
    expect(engine.run('tsset t, delta(3)')[0].error).toContain('delta')
    expect(engine.data.time).toEqual({ time: 't', panel: undefined, delta: 2 })
    run(engine, 'gen double ld = LD.x\ngen double lag = L2.x\ngen double season = S2.x')
    expect(column(engine, 'ld')).toEqual([null, null, null, null, 5])
    expect(column(engine, 'lag')).toEqual([null, null, 13, null, 20])
    expect(column(engine, 'season')).toEqual([null, null, 7, null, 7])
  })

  it('保留五种 DTA 数值存储的扩展缺失及数据标签，区分字符串 .a', () => {
    const types: Storage[] = ['byte', 'int', 'long', 'float', 'double', 'str2']
    const input: Data = { label: '缺失往返', variables: types.map((type, i) => ({ name: 'v' + i, type, label: '' })),
      rows: [[null, null, null, null, null, '.a'],
        [...types.slice(0, -1).map(() => extendedMissing(1)), '.a'],
        [...types.slice(0, -1).map(() => extendedMissing(26)), '']], sorted: [] }
    const restored = readDta(writeDta(input))
    expect(restored.rows).toEqual(input.rows)
    expect(restored.label).toBe(input.label)
    expect(restored.variables.map(v => v.type)).toEqual(types)
    expect(sourceCsv(input)).toContain('.a,.a,.a,.a,.a,v')
    expect(doFile(source, input, [])).toMatch(/replace .* = \.a if v0 == "\.a"/)
  })

  it('从同一对完整观测计算配对返回，制表合并相同扩展缺失类别', async () => {
    const engine = await data('a,b\n2,1\n4,1\n9,8\n.a,3\n7,.\n.z,2\n.a,9\n')
    const output = run(engine, 'ttest a == b')
    expect(output.returned).toMatchObject({ N_1: 3, N_2: 3, mu_1: 5, mu_2: 10/3, df_t: 2 })
    expect(output.returned!.mu_diff).toBeCloseTo(5/3, 13)
    expect(output.returned!.sd_diff).toBeCloseTo(2 / Math.sqrt(3), 13)
    const tab = run(engine, 'tabulate a, missing')
    const missing = tab.rows!.filter(row => typeof row[0] === 'object')
    expect(missing.map(row => row.slice(0, 2))).toEqual([[extendedMissing(1), 2], [extendedMissing(26), 1]])
    expect(missing[0][2]).toBeCloseTo(200/7, 12)
    expect(missing[1][3]).toBeCloseTo(100, 12)
    expect(run(engine, 'misstable summarize a').rows?.[0].slice(1, 4)).toEqual([0, 3, 4])
  })

  it('排序后按身份预测，相同协变量的行不能共享 e(sample)', async () => {
    const engine = await data('id,x,y\n1,1,3\n2,1,8\n3,2,3\n4,3,7\n5,4,9\n')
    run(engine, 'regress y x if id != 2\ngsort -id\ngenerate byte in_sample = e(sample)\npredict double yhat, xb')
    expect(column(engine, 'in_sample')).toEqual([1, 1, 1, 0, 1])
    expect(column(engine, 'yhat')[3]).toBe(column(engine, 'yhat')[4])
    run(engine, 'replace y = 30 if id==2')
    expect(engine.run('predict double unsafe, xb')[0].error).toContain('更改')
    expect(engine.data.variables.some(v => v.name === 'unsafe')).toBe(false)
  })

  it('失败 merge assert 留下诊断状态且阻止生成不完整的 do 文件', async () => {
    const engine = await fixture('D')
    for (const filename of ['M.dta', 'U.dta']) {
      const bytes = await readFile(resolve('tests/stata/expansion/fixtures', filename))
      engine.files.import(filename, Uint8Array.from(bytes))
    }
    run(engine, 'use "M.dta", clear')
    expect(engine.run('merge 1:1 id using "U.dta", assert(match) keep(match)')[0].error).toContain('断言失败')
    expect(column(engine, '_merge')).toEqual([1, 3, 3, 1, 2])
    expect(run(engine, 'display _rc').numeric).toBe(9)
    expect(() => engine.replay()).toThrow(/merge assert/)
  })

  it('导出原生程序块且不重复内部命令，do 参数不泄漏', async () => {
    const engine = await fixture('D')
    const definition = ['program define avg, rclass', 'args v', "quietly summarize " + String.fromCharCode(96) + "v'",
      'return scalar avg = r(mean)', 'end'].join('\n')
    run(engine, definition)
    run(engine, 'avg x')
    expect(run(engine, 'display r(avg)').numeric).toBeCloseTo(7.2, 12)
    const tick = String.fromCharCode(96)
    engine.importScript('args.do', 'args a b\ndisplay ' + tick + "a' + " + tick + "b'")
    expect(run(engine, 'do "args.do" 4 7').numeric).toBe(11)
    expect(run(engine, 'display "' + tick + "a'\"").numeric).toBe('')
    const script = doFile(source, engine.initial, engine.replay())
    expect(script).toContain(definition + '\navg x')
    expect(script).toContain('display 4 + 7')
    expect(script).not.toContain('quietly summarize x')
  })
})
