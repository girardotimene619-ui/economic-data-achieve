import { expect, it } from 'vitest'
import { clean, defaultRules, prepareCleaning, type Rules } from '../../src/engines/cleaning/clean'
import { fieldRef, type Structure } from '../../src/engines/cleaning/structure'
import { makeTable, openBook, serialize, type Cell } from '../../src/services/tabular/table'

function fixture(rows: Cell[][], header = 0) {
  const width = Math.max(...rows.map(row => row.length))
  const data = makeTable({ name: '经济统计', rows, width }, header)
  return { data, header, raw: rows[header] }
}

function transform(input: ReturnType<typeof fixture>, configuration: Structure, rules: Partial<Rules> = {}, retain = Infinity) {
  return clean(input.data, { ...defaultRules([]), columns: 'all', structure: configuration, ...rules }, input.header, retain, input.raw)
}

const observations: Structure = { mode: 'observations', labelColumn: 0, outputLabel: '年份' }
const timeline: Structure = { mode: 'timeline', labelColumn: 0, outputLabel: '项目' }
const headings = (result: ReturnType<typeof clean>) =>
  result.table.columns.map(column => column.serializedHeading ?? column.label)

it('横向转纵向保持源字段顺序、缺失、零、负数、精度与文本', () => {
  const input = fixture([['项目', 2017, 2015, 2016], ['国内生产总值', 0, -0.012345678912345, null], ['居民消费指数', '估算', 103.125, 105]])
  const result = transform(input, observations)
  expect(headings(result)).toEqual(['年份', '国内生产总值', '居民消费指数'])
  expect(result.table.columns.map(column => column.type)).toEqual(['integer', 'number', 'text'])
  expect(result.table.rows).toEqual([[2017, 0, '估算'], [2015, -0.012345678912345, 103.125], [2016, null, 105]])
  expect(input.data.rows).toEqual([['国内生产总值', 0, -0.012345678912345, null], ['居民消费指数', '估算', 103.125, 105]])
})

it('纵向转横向可使用非第一列作为时间列，并保持季度、月份和选中字段顺序', () => {
  const input = fixture([
    ['总量', '期间', '说明', '数量'],
    [1.5, '2024Q2', 'A', 0], [2.5, '2023-12', 'B', -2], [3.5, '2024年01月', 'C', '未公布'],
  ])
  const result = transform(input, { ...timeline, labelColumn: 1, fields: [3, 0], outputLabel: '指标' })
  expect(headings(result)).toEqual(['指标', '2024Q2', '2023-12', '2024年01月'])
  expect(result.table.rows).toEqual([['总量', 1.5, 2.5, 3.5], ['数量', 0, -2, '未公布']])
})

it('不在首行的表头与不在首列的指标名称可一起使用，手动选行先排除分类标题', () => {
  const input = fixture([['报告标题'], ['2017Q4', '项目', '2016Q1', '备注'], [null, null, null, '分组标题'], [' 3.00 ', '货物（净额）', 2, '注释'], [0, '服務', null, '注释']], 1)
  const config = { ...observations, labelColumn: 1, fields: [0, 2], outputLabel: '季度' }
  expect(() => transform(input, config)).toThrow('第 3 行第 2 列的指标名称为空')
  const result = transform(input, config, { rows: { mode: 'include', indices: [2, 1] } })
  expect(headings(result)).toEqual(['季度', '货物（净额）', '服務'])
  expect(result.table.rows).toEqual([['2017Q4', ' 3.00 ', 0], ['2016Q1', 2, null]])
  expect(result.stats.unselected).toBe(1)
})

it('结构转换经 XLSX 写入和重读后可反向恢复，包括数字标题、标签文本及原字段位置', async () => {
  const input = fixture([[2019, '项目分类', 2015, '2015-01'], [-0.12345678901234, ' 出口（总额） ', null, 0], [0, 'Import rate', '有效数值文本', -5]])
  const forward = transform(input, { ...observations, labelColumn: 1, outputLabel: '期间' })
  const resultFile = new File([serialize(forward.table, 'xlsx', '转换', false)], '转换.xlsx')
  const workbook = await openBook(resultFile)
  const worksheet = workbook.readSheet('转换')
  expect(worksheet.rows).toEqual([['期间', ' 出口（总额） ', 'Import rate'], [2019, -0.12345678901234, 0], [2015, null, '有效数值文本'], ['2015-01', 0, -5]])
  const backward = transform(fixture(worksheet.rows), { ...timeline, outputLabel: '项目分类', outputPosition: 2 })
  expect([headings(backward), ...backward.table.rows]).toEqual([input.raw, ...input.data.rows])
})

it('报告重复时间标题、重复指标和无效标题的物理位置，可排除或重命名', () => {
  const input = fixture([['抬头'], ['项目', '2015', 2015, ''], ['GDP', 1, 2, 3], ['GDP', 4, 5, 6]], 1)
  expect(() => transform(input, observations)).toThrow('第 2 行第 4 列的时间列标题为空')
  expect(() => transform(input, { ...observations, fields: [1, 2] })).toThrow('第 2 行第 2 列与第 2 行第 3 列的时间列标题「2015」重复')
  expect(() => transform(input, { ...observations, fields: [1] })).toThrow('第 3 行第 1 列与第 4 行第 1 列的指标名称「GDP」重复')
  const renamed = transform(input, { ...observations, renames: [
    { axis: 'row', index: 1, label: 'GDP（修订）' },
    { axis: 'column', index: 2, label: '2016' },
    { axis: 'column', index: 3, label: '2017' },
  ] })
  expect(headings(renamed)).toEqual(['年份', 'GDP', 'GDP（修订）'])
  expect(renamed.table.rows).toEqual([['2015', 1, 4], ['2016', 2, 5], ['2017', 3, 6]])
  expect(transform(input, { ...observations, fields: [2] }, { rows: { mode: 'exclude', indices: [0] } }).table.rows).toEqual([[2015, 5]])
})

it('检测重复时间、空白时间及新字段冲突，不聚合或丢弃观测', () => {
  const input = fixture([['年份', 'GDP'], [2016, 1], ['2016', 2], [null, 3]])
  expect(() => transform(input, timeline)).toThrow('第 4 行第 1 列的时间值为空')
  expect(() => transform(input, timeline, { rows: { mode: 'exclude', indices: [2] } })).toThrow('第 2 行第 1 列与第 3 行第 1 列的时间值「2016」重复')
  const options = { ...timeline, renames: [{ axis: 'row', index: 1, label: '2017' }] } as const
  const renamed = transform(input, { ...options, renames: [...options.renames] }, { rows: { mode: 'exclude', indices: [2] } })
  expect(headings(renamed)).toEqual(['项目', 2016, '2017'])
  expect(renamed.table.rows).toEqual([['GDP', 1, 2]])
  const conflict = fixture([['项目', 2016], ['年份', 7]])
  expect(() => transform(conflict, observations)).toThrow('新字段与第 2 行第 1 列的输出字段名称「年份」冲突')
  expect(() => transform(fixture([[' ', 2018], ['GDP', 1]]), observations)).toThrow('表头为空')
  expect(() => transform(input, { ...timeline, fields: [] })).toThrow('至少一个待转换字段')
  expect(() => transform(input, timeline, { rows: { mode: 'include', indices: [] } })).toThrow('没有可转换的数据行')
})

it('后续规则绑定转换后的字段，依次填充、转换、去重、筛选及投影', () => {
  const input = fixture([['项目', '2020', '2021', '2022', '2023', '2024'], ['经济总量', null, 0, '9.00', '3.00', 9], ['指数', 1, 2, 3, 4, 5]])
  const [period, gdp, index] = prepareCleaning(input.data, { structure: observations }, input.header, input.raw).table.columns.map(fieldRef)
  const result = transform(input, observations, {
    missing: { mode: 'fill', value: '0', columns: [gdp] },
    conversions: [{ type: 'number', column: gdp }],
    duplicates: { enabled: true, columns: [gdp] },
    filters: [{ column: period, operator: 'ge', value: '2022' }],
    columns: [gdp, index],
  })
  expect(headings(result)).toEqual(['经济总量', '指数'])
  expect(result.table.rows).toEqual([[9, 3], [3, 4]])
  expect(result.stats).toEqual({ unselected: 0, filled: 1, missingRemoved: 0, converted: 3, duplicateRemoved: 2, filtered: 1 })
})

it('拒绝将旧字段规则自动绑定到新结构的相同位置或改名后的字段', () => {
  const input = fixture([['项目', 2015, 2016], ['GDP', 5, 6], ['CPI', 2, 3]])
  expect(() => transform(input, observations, { conversions: [{ column: 1, type: 'text' }] })).toThrow('数据类型转换（原表第 2 列）')
  const gdp = fieldRef(transform(input, observations).table.columns[1])
  const changed: Structure = { ...observations, renames: [{ axis: 'row', index: 0, label: '产值' }] }
  expect(() => transform(input, changed, { columns: [gdp] })).toThrow('输出字段（GDP）')
  const rules = defaultRules([1, 2])
  rules.conversions = [{ column: 1, type: 'text' }]
  const original = clean(input.data, rules)
  expect(original.table.rows).toEqual([['5', 6], ['2', 3]])
  expect(clean(input.data, { ...rules, structure: undefined })).toEqual(original)
})

it('预览只截取展示，结构字段类型与完整数据始终一致', () => {
  const years = Array.from({ length: 13 }, (_, i) => 2000 + i)
  const input = fixture([['项目', ...years], ['量', ...years.map((_, i) => i === 12 ? '临时值' : i + 0.5)]])
  const full = transform(input, observations)
  const preview = transform(input, observations, {}, 10)
  expect(preview.rowCount).toBe(13)
  expect(preview.table.columns).toEqual(full.table.columns)
  expect(preview.table.columns[1].type).toBe('text')
  expect(preview.table.rows).toEqual(full.table.rows.slice(0, 10))
  expect(full.table.rows.at(-1)).toEqual([2012, '临时值'])
})
