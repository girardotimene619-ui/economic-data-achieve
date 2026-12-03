import { expect, it } from 'vitest'
import { utils, write } from 'xlsx'
import { chartData, chartIndicators, periodColumns } from '../../src/services/tabular/chart'
import { makeTable, openBook, serialize } from '../../src/services/tabular/table'

it('从横排表头绘制指标，按年份排序并保留零值和缺口', () => {
  const table = makeTable({
    name: '国际收支表', width: 6,
    rows: [['报表标题'], ['单位说明'], [], ['项目', 2024, '2015', '2019年', '备注', '2015'],
      ['经常账户'], [' 经常账户余额 ', null, '-17,518.74', 0, '说明', '−12,345.00']],
  }, 3)
  expect(chartIndicators(table, 0)).toEqual([{ index: 1, label: '经常账户余额' }])
  const config = {
    path: 'book.xlsx', sheet: '国际收支表', header: 3, type: 'line',
    layout: 'period-columns', labelColumn: 0, row: 1, rowLabel: '经常账户余额',
  } as const
  expect(chartData(table, config)).toMatchObject({
    categories: ['2015', '2015 (2)', '2019年', '2024'], yLabel: '经常账户余额',
    values: [-17518.74, -12345, 0, null], points: [[0, -17518.74], [1, -12345], [2, 0]], skipped: 1,
  })
  expect(() => chartData(table, { ...config, row: 0 })).toThrow('请选择当前工作表中的指标')
})

it('识别横排季度、月份和具体日期，忽略无效日期与备注列', () => {
  const headings = ['2025年1季度', '2024-Q4', '2024/11', '2024年2月29日', '2024-09', '2024-13', '2023-02-29', '备注']
  const table = makeTable({ name: '数据', width: headings.length, rows: [headings] }, 0)
  expect(periodColumns(table.columns).map(period => period.label)).toEqual(
    ['2024年2月29日', '2024-09', '2024-Q4', '2024/11', '2025年1季度'],
  )
})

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
