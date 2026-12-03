import { expect, it } from 'vitest'
import { utils, write } from 'xlsx'
import { chartData } from '../../src/services/tabular/chart'
import { makeTable, openBook, serialize } from '../../src/services/tabular/table'

it('读取 CSV 引号、BOM、重复列名和零值', async () => {
  const book = await openBook(new File(['\uFEFF年,值,值\r\n2024,0,"含,逗号"\r\n'], 'stats.csv'))
  const data = makeTable(book.readSheet('CSV'), 0)
  expect(data.columns.map(column => column.label)).toEqual(['年', '值', '值 (2)'])
  expect(data.rows).toEqual([['2024', '0', '含,逗号']])
  expect(chartData(data, { path: 'stats.csv', sheet: 'CSV', header: 0, x: 0, y: 1, type: 'line' }).values).toEqual([0])
  const csv = serialize(data, 'csv', 'CSV', true)
  expect(new Uint8Array(await csv.arrayBuffer()).slice(0, 3)).toEqual(new Uint8Array([239, 187, 191]))
})

it('报告不合法的 CSV 编码与引号', async () => {
  await expect(openBook(new File([new Uint8Array([0xff])], 'bad.csv'))).rejects.toThrow('UTF-8')
  await expect(openBook(new File(['a,b\n1,"unfinished'], 'bad.csv'))).rejects.toThrow('CSV 解析失败')
})

it.each(['xlsx', 'xls'] as const)('读取多工作表 %s 和实际表头行，输出单工作表 XLSX', async bookType => {
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['ignored']]), 'Intro')
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['提示'], ['年份', '数值'], [2024, 0], [2025, 3.5]]), 'Data')
  const book = await openBook(new File([write(workbook, { type: 'array', bookType })], 'book.' + bookType))
  expect(book.sheets).toEqual(['Intro', 'Data'])
  const data = makeTable(book.readSheet('Data'), 1)
  expect(data.columns.map(column => column.type)).toEqual(['integer', 'number'])
  const output = await openBook(new File([serialize(data, 'xlsx', 'Data', false)], 'output.xlsx'))
  expect(output.sheets).toEqual(['Data'])
  expect(makeTable(output.readSheet('Data'), 0).rows).toEqual([[2024, 0], [2025, 3.5]])
})
