import { expect, it } from 'vitest'
import { clean, defaultRules } from '../../src/engines/cleaning/clean'
import { searchRows } from '../../src/services/tabular/rows'
import { makeTable, type Cell } from '../../src/services/tabular/table'

const table = (...rows: Cell[][]) => makeTable({ name: 'Test', width: 3, rows: [['年', '值', '分类'], ...rows] }, 0)

it('按固定顺序处理完整输入，输出投影可省略规则引用列', () => {
  const input = table(...Array.from({ length: 12 }, () => ['2024', '', '经济']), ['2024', 0, '经济'], ['2023', 10, '经济'], ['2025', 1, '贸易'])
  const rules = defaultRules([1])
  rules.missing = { mode: 'fill', columns: [1], value: '0' }
  rules.conversions = [{ column: 1, type: 'number' }]
  rules.duplicates = { enabled: true, columns: [0, 1, 2] }
  rules.filters = [{ column: 0, operator: 'ge', value: '2024' }, { column: 2, operator: 'contains', value: '经' }]
  const result = clean(input, rules)
  expect(result.table.rows).toEqual([[0]])
  expect(result.stats).toEqual({ unselected: 0, filled: 12, missingRemoved: 0, converted: 12, duplicateRemoved: 12, filtered: 2 })
  expect(input.rows[0][1]).toBe('')
})

it('删除目标字段缺失行并保留零值，默认无启用规则', () => {
  const input = table([1, 0, ''], [2, ' ', 'A'], [3, null, 'B'])
  const rules = defaultRules([0, 1, 2])
  expect(clean(input, rules).table.rows).toEqual(input.rows)
  rules.missing = { mode: 'remove', columns: [1], value: '' }
  expect(clean(input, rules).table.rows).toEqual([[1, 0, '']])
})

it('报告类型错误、无效日期和无效筛选值', () => {
  const rules = defaultRules([1])
  rules.conversions = [{ column: 1, type: 'integer' }]
  expect(() => clean(table([1, 'bad', 'A']), rules, 3)).toThrow('第 5 行')
  expect(() => clean(table([1, 2.7, 'A']), rules)).toThrow('无法转换')
  rules.conversions = [{ column: 1, type: 'date' }]
  expect(() => clean(table([1, '2025-02-29', 'A']), rules)).toThrow('无法转换')
  expect(clean(table([1, '2024/2/29', 'A']), rules).table.rows).toEqual([['2024-02-29']])
  rules.conversions = []
  rules.filters = [{ column: 1, operator: 'gt', value: 'bad' }]
  expect(() => clean(table([1, 3, 'A']), rules)).toThrow('筛选值无效')
})

it('手动选行先于转换并保留原始顺序，条件筛选继续生效', () => {
  const input = table([2020, '无法转换', '标题'], [2021, '2', '经济'], [2022, '9', '贸易'], [2023, '0', '经济'])
  const rules = defaultRules([1])
  rules.rows = { mode: 'include', indices: [3, 2, 1] }
  rules.conversions = [{ column: 1, type: 'integer' }]
  rules.filters = [{ column: 2, operator: 'eq', value: '经济' }]
  const result = clean(input, rules)
  expect(result.table.rows).toEqual([[2], [0]])
  expect(result.stats).toMatchObject({ unselected: 1, converted: 3, filtered: 1 })

  rules.rows = { mode: 'exclude', indices: [0] }
  expect(clean(input, rules)).toEqual(result)
  rules.rows = { mode: 'include', indices: [] }
  expect(clean(input, rules).rowCount).toBe(0)
  rules.rows.indices.push(4)
  expect(() => clean(input, rules)).toThrow('不存在的行')
})

it('行搜索覆盖完整输入，并按表头位置计算行号', () => {
  const input = table(...Array.from({ length: 45 }, (_, index) => [2024, index, index === 42 ? '货物收支' : '经常账户']))
  expect(searchRows(input, { header: 3, query: '', page: 1 })).toMatchObject({ total: 45, pages: 2 })
  const expected = [{ index: 42, number: 47, summary: '2024 · 42 · 货物收支' }]
  expect(searchRows(input, { header: 3, query: '货物', page: 0 }).rows).toEqual(expected)
  expect(searchRows(input, { header: 3, query: '#47', page: 0 }).rows).toEqual(expected)
  expect(searchRows(input, { header: 3, query: '#4', page: 0 }).rows).toEqual([])
})
