import { expect, test, type Download, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { CFB, utils, write } from 'xlsx'
import type { Archive } from '../../src/services/metadata'

declare global {
  interface Window {
    fixture: {
      put(path: string, value: string | number[]): Promise<void>
      text(path: string): Promise<string>
      remove(path: string): Promise<void>
      list(path: string): Promise<string[]>
      cachedArchive(): Promise<Archive>
      projectArchive(): Promise<Archive>
      breakProjectArchive(): Promise<void>
    }
  }
}

async function readWordDocument(download: Download) {
  const archive = CFB.read(await readFile(await download.path()), { type: 'buffer' })
  expect(archive.FullPaths).toEqual(expect.arrayContaining([
    expect.stringMatching(/\/\[Content_Types\]\.xml$/),
    expect.stringMatching(/\/_rels\/\.rels$/),
  ]))
  const index = archive.FullPaths.findIndex((path: string) => path.endsWith('/word/document.xml'))
  expect(index).toBeGreaterThan(0)
  return Buffer.from(archive.FileIndex[index].content).toString('utf8')
}

// OPFS uses real Chromium file handles and IndexedDB cloning. The directory
// picker and permission transitions are adapted because these require native UI.
async function openFixture(page: Page) {
  await page.addInitScript(() => {
    async function grant(this: FileSystemHandle) {
      return localStorage.getItem('deny-test-permission') === 'yes' ||
        (this.name === '项目目录' && localStorage.getItem('deny-project-permission') === 'yes') ? 'denied' : 'granted'
    }
    Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { value: grant, configurable: true })
    Object.defineProperty(FileSystemHandle.prototype, 'requestPermission', { value: grant, configurable: true })
    const root = async () => (await navigator.storage.getDirectory())
      .getDirectoryHandle(sessionStorage.getItem('fixture-root') ?? '经济资料', { create: true })
    const project = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('项目目录', { create: true })
    window.showDirectoryPicker = async options => {
      if (sessionStorage.getItem('cancel-picker') === 'yes') throw new DOMException('Picker canceled', 'AbortError')
      return options?.id === 'economic-archive-project' ? project() : root()
    }
    const values = FileSystemDirectoryHandle.prototype.values
    Object.defineProperty(FileSystemDirectoryHandle.prototype, 'values', {
      configurable: true,
      value: function (this: FileSystemDirectoryHandle) {
        if (this.name === sessionStorage.getItem('unreadable-fixture-root')) throw new DOMException('无法读取测试目录', 'NotReadableError')
        return values.call(this)
      },
    })
    async function directory(parts: string[]) {
      let current = await root()
      for (const part of parts) current = await current.getDirectoryHandle(part, { create: true })
      return current
    }
    async function setting<T>(name: string): Promise<T> {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('economic-archive', 1)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const result = await new Promise<T>((resolve, reject) => {
        const request = db.transaction('settings').objectStore('settings').get(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      db.close()
      return result
    }
    const activeId = async () => (await setting<{ activeId: string }>('directories')).activeId
    async function projectIndex() {
      const storage = await (await project()).getDirectoryHandle('.economic-archive')
      const active = await storage.getDirectoryHandle(await activeId())
      return active.getFileHandle('index.json')
    }
    window.fixture = {
      async put(path, value) {
        const parts = path.split('/')
        const name = parts.pop()!
        const handle = await (await directory(parts)).getFileHandle(name, { create: true })
        const stream = await handle.createWritable()
        await stream.write(typeof value === 'string' ? value : Uint8Array.from(value))
        await stream.close()
      },
      async text(path) {
        const parts = path.split('/')
        const name = parts.pop()!
        return (await (await (await directory(parts)).getFileHandle(name)).getFile()).text()
      },
      async remove(path) {
        const parts = path.split('/')
        const name = parts.pop()!
        await (await directory(parts)).removeEntry(name)
      },
      async list(path) {
        const current = await directory(path.split('/').filter(Boolean))
        const names: string[] = []
        for await (const name of current.keys()) names.push(name)
        return names.sort()
      },
      async cachedArchive() {
        return (await setting<{ archive: Archive }>('catalog:' + await activeId())).archive
      },
      async projectArchive() {
        return JSON.parse(await (await (await projectIndex()).getFile()).text())
      },
      async breakProjectArchive() {
        const stream = await (await projectIndex()).createWritable()
        await stream.write('{invalid')
        await stream.close()
        const id = await activeId()
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('economic-archive', 1)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        })
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction('settings', 'readwrite')
          transaction.objectStore('settings').delete('catalog:' + id)
          transaction.oncomplete = () => resolve()
          transaction.onabort = () => reject(transaction.error)
        })
        db.close()
      },
    }
  })
  await page.goto('/')
  await expect(page.getByRole('button', { name: '选择本地文件夹' })).toBeVisible()
}

test('保留已导入的目录，刷新后可切回，重复导入不产生副本', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('原目录资料.txt', '原目录'))
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  const importDirectory = sidebar.getByRole('button', { name: '导入本地目录' })
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '原目录资料.txt' })).toBeVisible()
  await sidebar.getByRole('button', { name: '收起本地文件夹' }).click()
  await expect(importDirectory).toBeVisible()

  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '新资料目录')
    await window.fixture.put('新目录资料.txt', '新目录')
  })
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '新资料目录', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '新目录资料.txt' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '经济资料', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^原目录资料 / })).toHaveCount(0)

  await page.evaluate(() => sessionStorage.setItem('cancel-picker', 'yes'))
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '新目录资料.txt' })).toBeVisible()
  await page.reload()
  await expect(sidebar.getByRole('button', { name: '新目录资料.txt' })).toBeVisible()
  await sidebar.getByRole('button', { name: '经济资料', exact: true }).click()
  await expect(sidebar.getByRole('button', { name: '原目录资料.txt' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '新资料目录', exact: true })).toBeVisible()
  await page.evaluate(() => {
    sessionStorage.removeItem('cancel-picker')
    sessionStorage.removeItem('fixture-root')
  })
  await importDirectory.click()
  await expect(importDirectory).toBeEnabled()
  await expect(sidebar.getByRole('button', { name: /^经济资料/ })).toHaveCount(1)
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await expect(importDirectory).toBeEnabled()
})

test('移除单个已导入目录，重新导入可恢复原资料索引', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('原始资料.csv', 'x,y\n1,2'))
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  const importDirectory = sidebar.getByRole('button', { name: '导入本地目录' })
  await importDirectory.click()
  await sidebar.getByRole('button', { name: '原始资料.csv', exact: true }).click()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  await detail.getByRole('button', { name: '收藏资料' }).click()
  await expect(detail.getByRole('button', { name: '取消收藏' })).toBeVisible()

  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '其他资料')
    await window.fixture.put('其他资料.csv', 'x,y\n3,4')
  })
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '其他资料.csv', exact: true })).toBeVisible()
  await sidebar.getByRole('button', { name: '移除目录 经济资料' }).click()
  await expect(sidebar.getByRole('button', { name: '经济资料', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: '其他资料.csv', exact: true })).toBeVisible()
  await page.reload()
  await expect(sidebar.getByRole('button', { name: '其他资料.csv', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '经济资料', exact: true })).toHaveCount(0)

  await page.evaluate(() => sessionStorage.removeItem('fixture-root'))
  await importDirectory.click()
  await sidebar.getByRole('button', { name: '原始资料.csv', exact: true }).click()
  await expect(detail.getByRole('button', { name: '取消收藏' })).toBeVisible()
  expect(await page.evaluate(() => window.fixture.text('原始资料.csv'))).toBe('x,y\n1,2')
  await sidebar.getByRole('button', { name: '移除目录 经济资料' }).click()
  await expect(detail).toHaveCount(0)
  await expect(page.getByRole('main').getByText('从左侧打开已导入的目录，或选择新的本地文件夹。')).toBeVisible()
  await sidebar.getByRole('button', { name: '其他资料', exact: true }).click()
  await expect(sidebar.getByRole('button', { name: '其他资料.csv', exact: true })).toBeVisible()
})

test('清空已导入目录需要确认，清空后刷新仍为空', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('原资料.txt', '原资料'))
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  const importDirectory = sidebar.getByRole('button', { name: '导入本地目录' })
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '原资料.txt', exact: true })).toBeVisible()
  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '另一目录')
    await window.fixture.put('另一资料.txt', '另一资料')
  })
  await importDirectory.click()
  await expect(sidebar.getByRole('button', { name: '另一资料.txt', exact: true })).toBeVisible()

  const clear = sidebar.getByRole('button', { name: '清空已导入目录' })
  page.once('dialog', dialog => dialog.dismiss())
  await clear.click()
  await expect(sidebar.getByRole('button', { name: /^移除目录 / })).toHaveCount(2)
  page.once('dialog', dialog => dialog.accept())
  await clear.click()
  await expect(sidebar.getByText('尚未连接本地目录')).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '全部资料 0' })).toBeVisible()
  await page.reload()
  await expect(importDirectory).toBeEnabled()
  await expect(sidebar.getByRole('button', { name: /^移除目录 / })).toHaveCount(0)
  expect(await page.evaluate(() => window.fixture.text('另一资料.txt'))).toBe('另一资料')
})

test('设置仅保留目录维护，侧栏导入失败时保留已打开的工作簿', async ({ page }) => {
  const browserErrors: string[] = []
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('crash', () => browserErrors.push('renderer crashed'))
  await openFixture(page)
  const book = utils.book_new()
  utils.book_append_sheet(book, utils.aoa_to_sheet([['年份', '金额'], [2019, 3], [2024, 4]]), '数据')
  const bytes = Array.from(new Uint8Array(write(book, { bookType: 'xlsx', type: 'array' })))
  await page.evaluate(data => window.fixture.put('工作簿.xlsx', data), bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^工作簿 / }).click()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  await detail.getByLabel('X 轴').selectOption({ label: '年份' })
  await detail.getByLabel('Y 轴').selectOption({ label: '金额' })
  await detail.getByRole('button', { name: '生成图表' }).click()
  await expect(detail.getByRole('img', { name: '年份与金额的折线图' })).toBeVisible()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '目录设置' })
  await expect(settings.getByRole('button', { name: '选择数据根目录' })).toHaveCount(0)
  await expect(settings.getByRole('button', { name: '刷新目录' })).toBeEnabled()
  const select = page.getByRole('complementary', { name: '资料导航' }).getByRole('button', { name: '导入本地目录' })

  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '损坏的目录')
    await window.fixture.put('无法读取.csv', 'x,y\n1,2')
    sessionStorage.setItem('unreadable-fixture-root', '损坏的目录')
  })
  await select.click()
  await expect(page.getByRole('alert')).toContainText('无法读取测试目录')
  await expect(detail.getByRole('img', { name: '年份与金额的折线图' })).toBeVisible()
  await expect(settings.getByText('经济资料', { exact: true })).toBeVisible()

  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '新建文件夹 (2)')
    await window.fixture.put('新资料.csv', 'x,y\n1,2')
  })
  await select.click()
  await expect(settings.getByText('新建文件夹 (2)', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^新资料 / })).toBeVisible()
  await expect(detail).toHaveCount(0)
  expect(browserErrors).toEqual([])
})

test('升级时保留旧版已授权的目录', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(async () => {
    await window.fixture.put('旧版资料.csv', 'x,y\n1,2')
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('经济资料')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('economic-archive', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('settings', 'readwrite')
      transaction.objectStore('settings').put(root, 'root')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
    db.close()
  })
  await page.reload()
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  await expect(sidebar.getByRole('button', { name: '旧版资料.csv' })).toBeVisible()
  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '追加目录')
    await window.fixture.put('新增资料.csv', 'x,y\n2,3')
  })
  await sidebar.getByRole('button', { name: '导入本地目录' }).click()
  await expect(sidebar.getByRole('button', { name: '新增资料.csv' })).toBeVisible()
  await sidebar.getByRole('button', { name: '经济资料', exact: true }).click()
  await expect(sidebar.getByRole('button', { name: '旧版资料.csv' })).toBeVisible()
})

test('用第 4 行的横排年份绘制指标，跨越表格预览行数并导出图片', async ({ page }) => {
  await openFixture(page)
  const workbook = utils.book_new()
  const rows = [
    ['印尼国际收支'], ['单位：百万美元'], [], ['项目', '2024', 2015, '2019', '备注'],
    ['一、经常账户'], ...Array.from({ length: 12 }, (_, index) => [`明细 ${index + 1}`, index, index + 1, index + 2]),
    ['经常账户余额', '-8,583.49', '-17,518.74', null, '年度统计'],
  ]
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), '国际收支表')
  const bytes = Array.from(new Uint8Array(write(workbook, { bookType: 'xlsx', type: 'array' })))
  await page.evaluate(data => window.fixture.put('国际收支.xlsx', data), bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^国际收支 / }).click()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  const indicator = detail.getByRole('combobox', { name: '指标', exact: true })
  await detail.getByLabel('表头行').fill('4')
  await expect(detail.getByLabel('数据布局')).toHaveValue('period-columns')
  await expect(detail.getByLabel('名称列')).toHaveValue('0')
  await indicator.selectOption({ label: '经常账户余额（第 18 行）' })
  await expect(indicator.getByRole('option', { name: /一、经常账户/ })).toHaveCount(0)
  await detail.getByRole('button', { name: '生成图表' }).click()
  const figure = detail.getByRole('img', { name: '期间与经常账户余额的折线图' })
  await expect(figure.locator('canvas')).toBeVisible()
  await expect(figure).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(detail.getByText('1 个期间没有有效数值，已留空。')).toBeVisible()
  await expect(detail.getByRole('button', { name: '导出图片' })).toBeEnabled()
  const downloadPromise = page.waitForEvent('download')
  await detail.getByRole('button', { name: '导出图片' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('国际收支.png')
  expect((await readFile(await download.path())).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  for (const [type, label] of [['bar', '柱状图'], ['scatter', '散点图']]) {
    await detail.getByLabel('图表类型').selectOption(type)
    await detail.getByRole('button', { name: '生成图表' }).click()
    await expect(detail.getByRole('img', { name: `期间与经常账户余额的${label}` })).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  }

  await expect.poll(async () => {
    const index = await page.evaluate(() => window.fixture.cachedArchive())
    const chart = index.datasets[0].chart
    return chart?.layout === 'period-columns' ? [chart.rowLabel, chart.type] : undefined
  }).toEqual(['经常账户余额', 'scatter'])
  await page.reload()
  await page.getByRole('button', { name: /^国际收支 / }).click()
  await detail.getByLabel('表头行').fill('4')
  await expect(indicator).toHaveValue('13')
  await detail.getByLabel('图表类型').selectOption('table')
  await detail.getByRole('button', { name: '生成三线表' }).click()
  const paper = detail.getByRole('region', { name: '三线表预览' })
  await expect(paper.getByRole('columnheader')).toHaveText(['期间', '经常账户余额'])
  await expect(paper.getByRole('row').nth(1)).toContainText('2015')
  await expect(paper.getByRole('row').nth(2).getByRole('cell', { name: '—', exact: true })).toBeVisible()
  await expect(paper.getByRole('row').nth(3)).toContainText('2024')

  await detail.getByText('指标（已选 1 项）', { exact: true }).click()
  const picker = detail.getByRole('group', { name: '选择要导出的指标' })
  await expect(picker.getByRole('checkbox', { name: '经常账户余额（第 18 行）' })).toBeChecked()
  await picker.getByRole('checkbox', { name: '明细 12（第 17 行）' }).check()
  await expect(detail.getByRole('button', { name: '导出 Word' })).toBeDisabled()
  await detail.getByRole('button', { name: '生成三线表' }).click()
  await expect(picker).toBeHidden()
  await expect(paper.getByRole('columnheader')).toHaveText(['期间', '明细 12', '经常账户余额'])
  await expect(paper.getByRole('row').nth(1).getByRole('cell')).toHaveText(['2015', '12', '-17518.74'])
  await expect(paper.getByRole('row').nth(2).getByRole('cell')).toHaveText(['2019', '13', '—'])
  const tableDownload = page.waitForEvent('download')
  await detail.getByRole('button', { name: '导出 Word' }).click()
  const xml = await readWordDocument(await tableDownload)
  expect(xml).toContain('明细 12')
  expect(xml).toContain('经常账户余额')
  expect(xml).toContain('-17518.74')

  await detail.getByLabel('图表类型').selectOption('line')
  await expect(indicator).toHaveValue('13')
  await detail.getByLabel('数据布局').selectOption('columns')
  await expect(picker).toHaveCount(0)
  await expect(detail.getByText(/已识别到横排期间/)).toBeVisible()
  await detail.getByLabel('X 轴').selectOption({ label: '项目' })
  await detail.getByLabel('Y 轴').selectOption({ label: '2015' })
  await detail.getByRole('button', { name: '生成图表' }).click()
  await expect(detail.getByRole('img', { name: '项目与2015的折线图' }).locator('canvas')).toBeVisible()
})

test('按列生成三线表并导出包含完整数据的可编辑 Word 表格', async ({ page }) => {
  await openFixture(page)
  const rows = Array.from({ length: 24 }, (_, index) =>
    `${index === 23 ? '最后 <一&行>' : `观测${index}`},${index === 0 ? '' : index},内部备注`)
  await page.evaluate(text => window.fixture.put('样本统计.csv', text), ['样本,金额,备注', ...rows].join('\n'))
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^样本统计 / }).click()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  await detail.getByLabel('图表类型').selectOption('table')
  await detail.getByText('导出字段（3 / 3）', { exact: true }).click()
  await detail.getByRole('checkbox', { name: '备注', exact: true }).uncheck()
  await detail.getByRole('button', { name: '生成三线表' }).click()
  const paper = detail.getByRole('region', { name: '三线表预览' })
  await expect(paper.getByRole('columnheader')).toHaveText(['样本', '金额'])
  await expect(paper.getByRole('table')).toHaveCSS('border-top-width', '2px')
  await expect(paper.locator('thead')).toHaveCSS('border-bottom-width', '1px')
  await expect(paper.getByRole('row')).toHaveCount(21)
  await expect(paper.getByRole('cell', { name: '观测0' })).toHaveCSS('text-align', 'center')
  await expect(paper.getByRole('cell', { name: '—', exact: true })).toHaveCSS('vertical-align', 'middle')
  const downloadPromise = page.waitForEvent('download')
  await detail.getByRole('button', { name: '导出 Word' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('样本统计.docx')
  const xml = await readWordDocument(download)
  expect(xml).toContain('<w:tbl>')
  expect(xml).toContain('<w:tblHeader')
  expect(xml).toContain('最后 &lt;一&amp;行&gt;')
  expect(xml).not.toContain('内部备注')
  const borders = xml.match(/<w:tblBorders>(.*?)<\/w:tblBorders>/)?.[1] ?? ''
  expect(borders).toMatch(/<w:top w:val="single"/)
  expect(borders).toMatch(/<w:bottom w:val="single"/)
  expect(borders).toMatch(/<w:insideH w:val="none"/)
  expect(borders).toMatch(/<w:insideV w:val="none"/)
  expect(xml).toMatch(/<w:tcBorders><w:bottom w:val="single"/)
  const cells = xml.match(/<w:tc>.*?<\/w:tc>/g) ?? []
  expect(cells).toHaveLength(50)
  for (const cell of cells) {
    expect(cell).toContain('<w:jc w:val="center"/>')
    expect(cell).toContain('<w:vAlign w:val="center"/>')
  }
})

test('编辑、收藏、检索、图表导出、完整清洗与刷新恢复', async ({ page }, info) => {
  const original = '年份,数值,地区\n' + Array.from({ length: 14 }, (_, index) => `${2000 + index},${index === 0 ? '' : index},东部`).join('\n') + '\n'
  await openFixture(page)
  await page.evaluate(text => window.fixture.put('年度/经济统计.csv', text), original)
  await page.evaluate(() => window.fixture.put('季度/资料.txt', '资料'))
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '年度', exact: false }).filter({ hasText: '年度' }).first().click()
  await page.getByRole('button', { name: /^经济统计 / }).click()
  await page.getByRole('button', { name: '编辑数据来源' }).click()
  await page.getByRole('textbox', { name: '数据来源', exact: true }).fill('统计部门')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('统计部门', { exact: true })).toBeVisible()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  await detail.getByRole('button', { name: '收藏资料' }).click()
  await expect(detail.getByRole('button', { name: '取消收藏' })).toBeVisible()
  await detail.getByRole('textbox', { name: '新增标签' }).fill('年度统计')
  await detail.getByRole('button', { name: '添加标签' }).click()
  await expect(detail.getByText('年度统计', { exact: true })).toBeVisible()
  await detail.getByLabel('X 轴').selectOption({ label: '年份' })
  await detail.getByLabel('Y 轴').selectOption({ label: '数值' })
  await detail.getByRole('button', { name: '生成图表' }).click()
  await expect(detail.getByRole('img', { name: '年份与数值的折线图' })).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await detail.getByRole('button', { name: '导出图片' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('经济统计.png')
  expect(await download.failure()).toBeNull()
  await page.screenshot({ path: info.outputPath('library.png') })
  const search = page.getByRole('textbox', { name: '搜索资料' })
  await search.fill('找不到')
  await expect(page.getByText('没有匹配的资料')).toBeVisible()
  await search.fill('统计部门')
  await expect(page.getByRole('button', { name: /^经济统计 / })).toBeVisible()
  await page.getByRole('button', { name: '清除搜索' }).click()

  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await expect(page.getByRole('heading', { name: '经济统计.csv' })).toBeVisible()
  await page.getByLabel('缺失值处理', { exact: true }).selectOption('fill')
  await page.getByLabel('填充值').fill('0')
  await page.getByRole('button', { name: '添加条件' }).click()
  await page.getByLabel('运算符 1').selectOption('ge')
  await page.getByLabel('筛选值 1').fill('2002')
  await expect(page.getByText('共 12 行 × 3 列')).toBeVisible()
  const before = await page.evaluate(() => window.fixture.list('年度'))
  expect(before).toEqual(['经济统计.csv'])
  expect(await page.evaluate(() => window.fixture.text('年度/经济统计.csv'))).toBe(original)
  await page.screenshot({ path: info.outputPath('cleaning.png') })
  await page.getByRole('button', { name: '执行清洗（保存到指定目录）' }).click()
  await expect(page.getByText('已保存 年度/经济统计_cleaned.csv')).toBeVisible()
  const output = await page.evaluate(() => window.fixture.text('年度/经济统计_cleaned.csv'))
  expect(output).toContain('2013,13,东部')
  expect(output).not.toContain('2001,')
  expect(await page.evaluate(() => window.fixture.text('年度/经济统计.csv'))).toBe(original)
  await page.getByRole('button', { name: '执行清洗（保存到指定目录）' }).click()
  await expect(page.getByRole('dialog', { name: '输出文件已存在' })).toBeVisible()
  await page.getByRole('button', { name: '生成版本副本' }).click()
  await expect(page.getByText('已保存 年度/经济统计_cleaned_2.csv')).toBeVisible()
  await page.getByRole('button', { name: '执行清洗（保存到指定目录）' }).click()
  await page.getByRole('button', { name: '覆盖已有输出' }).click()
  await expect(page.getByText('已保存 年度/经济统计_cleaned.csv')).toBeVisible()
  expect(await page.evaluate(() => window.fixture.list('年度'))).toEqual(['经济统计.csv', '经济统计_cleaned.csv', '经济统计_cleaned_2.csv'])
  const index = await page.evaluate(() => window.fixture.cachedArchive())
  expect(index.history).toHaveLength(3)
  expect(index.history[0].after).toEqual([12, 3])
  await page.getByRole('button', { name: '在资料库中查看' }).click()
  await expect(page.getByRole('button', { name: /^经济统计_cleaned / })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: /^经济统计 / }).click()
  await expect(page.getByText('统计部门', { exact: true })).toBeVisible()
  await expect(page.getByRole('complementary', { name: '资料详情' }).getByRole('button', { name: '取消收藏' })).toBeVisible()
})

test('Excel 多工作表、放弃规则确认与无效转换', async ({ page }) => {
  await openFixture(page)
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['标题'], ['年份', '值'], [2024, 0], [2025, '无效']]), 'Data')
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['序号'], [8]]), 'Other')
  const bytes = Array.from(new Uint8Array(write(workbook, { bookType: 'xlsx', type: 'array' })))
  await page.evaluate(async value => {
    await window.fixture.put('统计.xlsx', value)
    await window.fixture.put('备用.csv', 'x,y\n1,2')
    await window.fixture.put('输出/说明.txt', '输出目录')
  }, bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^统计 / }).click()
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByLabel('表头行').fill('2')
  await expect(page.getByRole('region', { name: '清洗前数据' }).getByRole('columnheader', { name: '年份' })).toBeVisible()
  await page.getByRole('button', { name: '添加转换' }).click()
  await page.getByLabel('转换字段 1').selectOption({ label: '值' })
  await page.getByLabel('转换类型 1').selectOption('integer')
  await expect(page.getByText('第 4 行的「值」无法转换为目标类型。').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '执行清洗（保存到指定目录）' })).toBeDisabled()
  page.once('dialog', dialog => dialog.dismiss())
  await page.getByRole('button', { name: '备用.csv', exact: true }).click()
  await expect(page.getByRole('heading', { name: '统计.xlsx' })).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await page.getByLabel('工作表').selectOption('Other')
  await expect(page.getByRole('region', { name: '清洗前数据' }).getByRole('columnheader', { name: '序号' })).toBeVisible()
  await page.getByLabel('保存目录').selectOption('输出')
  await page.getByRole('button', { name: '执行清洗（保存到指定目录）' }).click()
  await expect(page.getByText('已保存 输出/统计_cleaned.xlsx')).toBeVisible()
  expect(await page.evaluate(() => window.fixture.list('输出'))).toContain('统计_cleaned.xlsx')
})

test('在字段旁筛选预览以外的数据行，清洗并保存所选行和列', async ({ page }) => {
  await openFixture(page)
  const original = '年份,指标,值\n' + Array.from({ length: 45 }, (_, index) =>
    `2024,${index === 42 ? '货物收支' : '经常账户'},${index}`).join('\n')
  await page.evaluate(data => window.fixture.put('行筛选.csv', data), original)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^行筛选 / }).click()
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByRole('button', { name: '行筛选', exact: true }).click()
  const rowFilter = page.getByRole('group', { name: '行筛选', exact: true })
  await expect(rowFilter.getByText('保留 45 / 45 行')).toBeVisible()
  await rowFilter.getByRole('button', { name: '下一页' }).click()
  await expect(rowFilter.getByRole('checkbox', { name: '保留第 44 行' })).toBeChecked()
  await rowFilter.getByRole('button', { name: '清空选择' }).click()
  await expect(rowFilter.getByText('保留 0 / 45 行')).toBeVisible()
  await rowFilter.getByRole('textbox', { name: '搜索行' }).fill('货物收支')
  await expect(rowFilter.getByText(/匹配 1 行/)).toBeVisible()
  await rowFilter.getByRole('checkbox', { name: '保留本页' }).check()
  await rowFilter.getByRole('textbox', { name: '搜索行' }).fill('#44')
  await expect(rowFilter.getByRole('checkbox', { name: '保留第 44 行' })).toBeChecked()

  await page.getByRole('button', { name: /^字段列表/ }).click()
  await page.getByRole('checkbox', { name: /^年份/ }).uncheck()
  const after = page.getByRole('region', { name: '清洗后数据' })
  await expect(after.getByRole('row')).toHaveCount(2)
  await expect(after.getByRole('columnheader', { name: '年份' })).toHaveCount(0)
  await expect(after.getByRole('cell', { name: '货物收支' })).toBeVisible()
  await expect(page.getByText(/未勾选 44 行/)).toBeVisible()
  await page.getByRole('button', { name: '执行清洗（保存到指定目录）' }).click()
  await expect(page.getByText('已保存 行筛选_cleaned.csv')).toBeVisible()
  expect(await page.evaluate(() => window.fixture.text('行筛选_cleaned.csv'))).toBe('指标,值\r\n货物收支,42')
  expect(await page.evaluate(() => window.fixture.text('行筛选.csv'))).toBe(original)
})

test('返回页面后移除已删除的资料卡和计数，失联信息仍可查看', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(async () => {
    await window.fixture.put('收支.csv', 'x,y\n1,2')
    await window.fixture.put('收支_cleaned.csv', 'x,y\n1,2')
  })
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  const detail = page.getByRole('complementary', { name: '资料详情' })
  const deletedCard = page.getByRole('button', { name: /^收支_cleaned / })
  await expect(sidebar.getByRole('button', { name: '全部资料 2' })).toBeVisible()
  await deletedCard.click()
  await detail.getByRole('button', { name: '收藏资料' }).click()
  await expect(sidebar.getByRole('button', { name: '收藏 1' })).toBeVisible()

  await page.evaluate(async () => {
    await window.fixture.remove('收支_cleaned.csv')
    window.dispatchEvent(new Event('focus'))
  })
  await expect(sidebar.getByRole('button', { name: '全部资料 1' })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: '收藏 0' })).toBeVisible()
  await expect(page.getByRole('button', { name: '全部 1', exact: true })).toBeVisible()
  await expect(deletedCard).toHaveCount(0)
  await expect(detail).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^收支 / })).toBeVisible()

  await page.reload()
  await expect(sidebar.getByRole('button', { name: '全部资料 1' })).toBeVisible()
  await expect(deletedCard).toHaveCount(0)
  await page.getByRole('button', { name: '筛选', exact: true }).click()
  await page.getByLabel('文件状态').selectOption('missing')
  await deletedCard.click()
  await expect(detail.getByRole('tab', { name: '文件列表 (0)' })).toHaveAttribute('aria-selected', 'true')
  await expect(detail.getByText('收支_cleaned.csv · 文件失联')).toBeVisible()
  await expect(detail.getByRole('button', { name: '取消收藏' })).toBeVisible()
  await page.getByRole('button', { name: '全部 1', exact: true }).click()
  await expect(deletedCard).toHaveCount(0)
})

test('权限撤销、外部改名后保留失联信息并可重新关联', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('旧.csv', 'x,y\n1,2'))
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^旧 / }).click()
  await page.getByRole('button', { name: '编辑数据来源' }).click()
  await page.getByRole('textbox', { name: '数据来源', exact: true }).fill('来源说明')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('来源说明', { exact: true })).toBeVisible()
  await page.evaluate(async () => {
    await window.fixture.remove('旧.csv')
    await window.fixture.put('新.csv', 'x,y\n1,2')
    localStorage.setItem('deny-test-permission', 'yes')
  })
  await page.getByRole('button', { name: '刷新目录', exact: true }).click()
  await expect(page.getByText('本地目录权限无效，请在设置中重新授权。')).toBeVisible()
  await page.evaluate(() => localStorage.removeItem('deny-test-permission'))
  await page.getByRole('button', { name: '重新授权', exact: true }).click()
  await expect(page.getByRole('button', { name: /^新 / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^旧 / })).toHaveCount(0)
  await page.getByRole('button', { name: '筛选', exact: true }).click()
  await page.getByLabel('文件状态').selectOption('missing')
  await page.getByRole('button', { name: /^旧 / }).click()
  await page.getByRole('tab', { name: '文件列表 (0)' }).click()
  await page.getByLabel('替换失联路径').selectOption('旧.csv')
  await page.getByLabel('选择要关联的文件').selectOption('新.csv')
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '重新关联', exact: true }).click()
  await expect(page.getByRole('tab', { name: '文件列表 (1)' })).toBeVisible()
  await page.getByRole('tab', { name: '资料信息' }).click()
  await expect(page.getByText('来源说明', { exact: true })).toBeVisible()
  await expect(page.getByText('有失联文件')).toHaveCount(0)
})

test('从单一旧索引迁移资料，后续索引写入独立项目目录', async ({ page }) => {
  await openFixture(page)
  const dataset = (path: string, title: string, metadata: Archive['datasets'][number]['metadata'] = {}) =>
    ({ id: path, paths: [path], primary: path, title, metadata, tags: [], favorite: false, related: [] })
  const legacy = JSON.stringify({ schemaVersion: 1, history: [], datasets: [
    dataset('研究.csv', '研究', { source: '旧资料来源' }),
    dataset('node_modules/a/index.js', 'index'),
    dataset('project/.git/config', 'config'),
  ] } satisfies Archive)
  await page.evaluate(async contents => {
    await window.fixture.put('研究.csv', 'x,y\n1,2')
    await window.fixture.put('node_modules/a/index.js', '')
    await window.fixture.put('project/.git/config', '')
    await window.fixture.put('.economic-archive/index.json', contents)
  }, legacy)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await expect(page.getByRole('button', { name: '全部资料 1' })).toBeVisible()
  await expect(page.getByRole('button', { name: /node_modules/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /\.git/ })).toHaveCount(0)
  await page.getByRole('button', { name: /^研究 / }).click()
  await expect(page.getByText('旧资料来源', { exact: true })).toBeVisible()
  expect((await page.evaluate(() => window.fixture.cachedArchive())).datasets).toHaveLength(1)

  await page.getByRole('button', { name: '设置', exact: true }).click()
  const chooseProject = page.getByRole('button', { name: '选择项目索引文件夹' })
  await chooseProject.click()
  await expect(chooseProject).toBeEnabled()
  expect((await page.evaluate(() => window.fixture.projectArchive())).datasets[0].metadata.source).toBe('旧资料来源')
  await page.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('button', { name: '编辑数据来源' }).click()
  await page.getByRole('textbox', { name: '数据来源', exact: true }).fill('更新来源')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('更新来源', { exact: true })).toBeVisible()
  expect((await page.evaluate(() => window.fixture.projectArchive())).datasets[0].metadata.source).toBe('更新来源')
  await page.evaluate(() => localStorage.setItem('deny-project-permission', 'yes'))
  await page.getByRole('button', { name: '编辑数据来源' }).click()
  await page.getByRole('textbox', { name: '数据来源', exact: true }).fill('未授权时编辑')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('索引已保存在浏览器')
  expect((await page.evaluate(() => window.fixture.projectArchive())).datasets[0].metadata.source).toBe('更新来源')
  await page.evaluate(() => localStorage.removeItem('deny-project-permission'))
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await chooseProject.click()
  await expect(chooseProject).toBeEnabled()
  expect((await page.evaluate(() => window.fixture.projectArchive())).datasets[0].metadata.source).toBe('未授权时编辑')
  await page.getByRole('button', { name: '关闭设置' }).click()
  expect(await page.evaluate(() => window.fixture.text('.economic-archive/index.json'))).toBe(legacy)
  expect(await page.evaluate(() => window.fixture.list('.economic-archive'))).toEqual(['index.json'])

  await page.evaluate(async () => {
    sessionStorage.setItem('fixture-root', '新增资料目录')
    await window.fixture.put('另一个.csv', 'x,y\n2,3')
  })
  await page.getByRole('button', { name: '导入本地目录' }).click()
  await expect(page.getByRole('button', { name: /^另一个 / })).toBeVisible()
  expect((await page.evaluate(() => window.fixture.projectArchive())).datasets[0].primary).toBe('另一个.csv')
  expect(await page.evaluate(() => window.fixture.list(''))).toEqual(['另一个.csv'])
})

test('大型资料清单分页展现，损坏的旧索引不会阻塞目录读取', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(async () => {
    await window.fixture.put('.economic-archive/index.json', '{invalid')
    await Promise.all(Array.from({ length: 51 }, (_, index) => window.fixture.put(`资料${index}.txt`, '经济资料')))
  })
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await expect(page.getByRole('alert')).toContainText('旧索引和备份无法读取')
  await expect(page.getByRole('button', { name: '全部资料 51' })).toBeVisible()
  await expect(page.locator('.dataset-card')).toHaveCount(48)
  await page.getByRole('navigation', { name: '资料分页' }).getByRole('button', { name: '下一页' }).click()
  await expect(page.locator('.dataset-card')).toHaveCount(3)
  expect(await page.evaluate(() => window.fixture.text('.economic-archive/index.json'))).toBe('{invalid')
})

test('项目主索引损坏时从项目备份恢复', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('资料.csv', 'x,y\n1,2'))
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '选择项目索引文件夹' }).click()
  await expect(page.getByText('项目目录/.economic-archive/', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: /^资料 / }).click()
  await page.getByRole('button', { name: '编辑数据来源' }).click()
  await page.getByRole('textbox', { name: '数据来源', exact: true }).fill('备份中的来源')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText('备份中的来源', { exact: true })).toBeVisible()
  const detail = page.getByRole('complementary', { name: '资料详情' })
  await detail.getByRole('button', { name: '收藏资料' }).click()
  await expect(detail.getByRole('button', { name: '取消收藏' })).toBeVisible()
  await page.evaluate(() => window.fixture.breakProjectArchive())
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('已从备份恢复资料索引')
  await page.getByRole('button', { name: /^资料 / }).click()
  await expect(detail.getByText('备份中的来源', { exact: true })).toBeVisible()
  const valid = await page.evaluate(() => window.fixture.projectArchive())
  expect(valid.schemaVersion).toBe(1)
})

test('数据分析读取工作表，连续执行命令，导出复现包且源文件保持一致', async ({ page }) => {
  await openFixture(page)
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['示例数据'], ['x', 'y', 'group'], [1, 2, 'A'], [2, 3, 'A'], [3, 7, 'B'], [4, 7, 'B'], [5, 11, 'B'], [6, 13, 'C']]), '调查')
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['x', 'y'], [1, 6], [2, 9]]), '另一表')
  const original = Array.from(new Uint8Array(write(workbook, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer))
  await page.evaluate(value => window.fixture.put('研究/调查.xlsx', value), original)
  await page.getByRole('button', { name: '导入本地目录' }).click()
  const sidebar = page.getByRole('complementary', { name: '资料导航' })
  await sidebar.getByRole('button', { name: '展开 研究' }).click()
  await sidebar.getByRole('button', { name: '调查.xlsx' }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(page).toHaveURL(/#analysis$/)
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await expect(editor).toBeEnabled()
  await page.getByRole('spinbutton', { name: '分析表头行' }).fill('2')
  await page.getByRole('textbox', { name: '分析数据行范围' }).fill('3:8')
  await page.getByRole('button', { name: '应用', exact: true }).click()
  await expect(page.getByText('观测值 6', { exact: true })).toBeVisible()
  await editor.fill('generate double xx = x^2\nregress y x, vce(robust)\nregress y x, unknown')
  await editor.press('F5')
  await expect(editor).toBeFocused()
  await expect(editor).toBeEmpty()
  const log = page.getByRole('log')
  await expect(log.getByText('Linear regression')).toBeVisible()
  await expect(log.getByText(/选项 unknown/)).toBeVisible()
  await expect(page.getByRole('heading', { name: '变量列表 (4)' })).toBeVisible()
  await expect(page.getByRole('button', { name: '复制第 3 条命令' })).toBeVisible()
  await editor.fill('count if group == "B"')
  await page.getByRole('button', { name: '运行 (F5)' }).click()
  await expect(log.getByText('Count', { exact: true })).toBeVisible()
  await expect(log.getByText('Linear regression')).toHaveCount(1)
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(log.getByText('Count', { exact: true })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(log.getByText('Count', { exact: true })).toBeVisible()
  const doDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '生成 do 文件' }).click()
  const script = await readFile(await (await doDownload).path(), 'utf8')
  expect(script).toContain('研究/调查.xlsx')
  expect(script).toContain('* Worksheet: 调查')
  expect(script).toContain('* Header row: 2')
  expect(script).toContain('* Data rows: 3/8')
  expect(script).toContain('generate double xx = x^2')
  expect(script).toContain('regress y x, vce(robust)')
  expect(script).not.toContain('unknown')
  await page.getByRole('button', { name: '导出结果' }).click()
  const zipDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: '复现包（ZIP）' }).click()
  const zip = CFB.read(await readFile(await (await zipDownload).path()), { type: 'buffer' })
  expect(zip.FullPaths.filter((path: string) => /\/(analysis\.do|analysis-input\.csv|results\.txt)$/.test(path))).toHaveLength(3)
  const files = await page.evaluate(() => window.fixture.list('研究'))
  expect(files).toEqual(['调查.xlsx'])
  const content = await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('经济资料')
    const location = await root.getDirectoryHandle('研究')
    const handle = await location.getFileHandle('调查.xlsx')
    return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()))
  })
  expect(content).toEqual(original)
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('combobox', { name: '分析工作表' }).selectOption('另一表')
  await expect(page.getByRole('combobox', { name: '分析工作表' })).toHaveValue('另一表')
  await expect(log.getByText('Linear regression')).toHaveCount(0)
})

test('表结构转换可预览完整维度、双向保存，并从资料库载入数据分析', async ({ page }) => {
  await openFixture(page)
  const years = ['2017', '2015', ...Array.from({ length: 10 }, (_, i) => String(2019 + i))]
  const sourceHeader = [years[0], '项目', ...years.slice(1)].join(',')
  const gdp = ['0', '-0.123456789012345', ...years.slice(2).map((_, i) => String(80 + i))]
  const cpi = ['100', '', ...years.slice(2).map((_, i) => String(102 + i))]
  const indicators = [[gdp[0], '国内生产总值', ...gdp.slice(1)].join(','), [cpi[0], '消费指数', ...cpi.slice(1)].join(',')]
  const original = ['统计公报', sourceHeader, ',,分类标题', ...indicators].join('\n')
  await page.evaluate(value => window.fixture.put('国际统计.csv', value), original)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '国际统计.csv', exact: true }).click()
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByLabel('表头行').fill('2')
  const result = page.getByRole('region', { name: '清洗后数据', exact: true })
  await expect(result.getByRole('columnheader', { name: '项目', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '添加转换' }).click()
  await page.getByLabel('转换字段 1').selectOption({ label: '2017' })
  await page.getByLabel('转换方式').selectOption({ label: '横向转纵向' })
  await expect(page.getByLabel('指标名称列')).toHaveValue('0')
  await page.getByLabel('指标名称列').selectOption({ label: '第 2 列 · 项目' })
  await expect(page.getByText(/第 3 行第 2 列的指标名称为空/).first()).toBeVisible()
  await page.getByRole('button', { name: '行筛选', exact: true }).click()
  await page.getByRole('checkbox', { name: '保留第 3 行', exact: true }).uncheck()
  await expect(page.getByText(/以下规则引用了失效字段.*数据类型转换/).first()).toBeVisible()
  const save = page.getByRole('button', { name: '执行清洗（保存到指定目录）' })
  await expect(save).toBeDisabled()
  await page.getByRole('button', { name: '移除转换 1' }).click()
  await expect(result.getByRole('columnheader', { name: '国内生产总值', exact: true })).toBeVisible()
  await expect(result.getByRole('row')).toHaveCount(11)
  await expect(page.getByText('已转换 12 行 × 3 列', { exact: false }).first()).toBeVisible()
  await page.getByRole('button', { name: '字段列表（3）', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: /^国内生产总值/ })).toBeChecked()
  await save.click()
  await expect(page.getByText('已保存 国际统计_cleaned.csv')).toBeVisible()

  const expected = ['年份,国内生产总值,消费指数', ...years.map((year, i) => [year, gdp[i], cpi[i]].join(','))].join('\r\n')
  expect(await page.evaluate(() => window.fixture.text('国际统计_cleaned.csv'))).toBe(expected)
  expect(await page.evaluate(() => window.fixture.text('国际统计.csv'))).toBe(original)
  await page.getByRole('button', { name: '在资料库中查看' }).click()
  await expect(page.getByRole('button', { name: /^国际统计_cleaned / })).toBeVisible()
  await page.getByRole('button', { name: '国际统计_cleaned.csv', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(page.getByText('观测值 12', { exact: true })).toBeVisible()
  await expect(page.getByText('变量数 3', { exact: true })).toBeVisible()
  await expect(page.getByText(/^缺失值 1 /)).toBeVisible()
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await editor.fill('list in -1')
  await editor.press('F5')
  await expect(page.getByRole('log').getByRole('cell', { name: years.at(-1) })).toBeVisible()

  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByLabel('转换方式').selectOption({ label: '纵向转横向' })
  await expect(page.getByLabel('时间列')).toHaveValue('0')
  await page.getByText('标签与位置', { exact: true }).click()
  await page.getByRole('spinbutton', { name: '新字段位置' }).fill('2')
  await expect(result.getByRole('columnheader', { name: '项目', exact: true })).toBeVisible()
  expect(await result.getByRole('columnheader').allTextContents()).toEqual([years[0], '项目', ...years.slice(1)])
  await save.click()
  await expect(page.getByText('已保存 国际统计_cleaned_cleaned.csv')).toBeVisible()
  expect(await page.evaluate(() => window.fixture.text('国际统计_cleaned_cleaned.csv'))).toBe([sourceHeader, ...indicators].join('\r\n'))
})

test('可在结构卡片按源行重命名重复标签，关闭转换后恢复原清洗规则', async ({ page }) => {
  await openFixture(page)
  await page.evaluate(() => window.fixture.put('指标重复.csv', '项目,2017,2015\nGDP,3,8\nGDP,4,9'))
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '指标重复.csv', exact: true }).click()
  await page.getByRole('button', { name: '数据清洗', exact: true }).click()
  await page.getByRole('checkbox', { name: /^2015/ }).uncheck()
  const result = page.getByRole('region', { name: '清洗后数据', exact: true })
  await expect(result.getByRole('columnheader', { name: '2015' })).toHaveCount(0)
  await page.getByLabel('转换方式').selectOption({ label: '横向转纵向' })
  await expect(page.getByText(/第 2 行第 1 列与第 3 行第 1 列的指标名称「GDP」重复/).first()).toBeVisible()
  await page.getByText('标签与位置', { exact: true }).click()
  await page.getByRole('button', { name: '添加标签重命名' }).click()
  await page.getByRole('spinbutton', { name: '重命名源行 1' }).fill('3')
  await page.getByRole('textbox', { name: '替换标签 1' }).fill('GDP（调整）')
  await expect(page.getByText(/^失效的输出字段：/)).toBeVisible()
  await page.getByRole('button', { name: '移除失效的输出字段' }).click()
  await page.getByRole('checkbox', { name: /^年份/ }).check()
  await page.getByRole('checkbox', { name: /^GDP（调整）/ }).check()
  await expect(result.getByRole('columnheader', { name: 'GDP（调整）' })).toBeVisible()
  await page.getByLabel('转换方式').selectOption({ label: '不转换' })
  await expect(page.getByLabel('新时间字段名称')).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: /^2015/ })).not.toBeChecked()
  await expect(result.getByRole('columnheader', { name: '2017' })).toBeVisible()
  await expect(result.getByRole('columnheader', { name: '2015' })).toHaveCount(0)
})

test('数据分析以完整验收工作簿执行连续预测并导出原生复现命令', async ({ page }) => {
  await openFixture(page)
  const data = [...await readFile('tests/stata/fixtures/indonesia-bop-2015-2024.xlsx')]
  await page.evaluate(bytes => window.fixture.put('国际收支核验.xlsx', bytes), data)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '国际收支核验.xlsx', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(page.getByText('变量数 30', { exact: true })).toBeVisible()
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await editor.fill([
    'rename v2 current_account',
    'gen double goods2 = 2*v3',
    'regress current_account v3 goods2 v6',
    'predict double fitted, xb',
    'predict double residual, residuals',
    'estat hettest, iid',
    'label variable current_account "经常账户余额（百万美元）"',
    'format current_account %12.2f',
    'assert current_account > 1e10',
    'list current_account in 1/2, noobs',
  ].join('\n'))
  await editor.press('F5')
  const results = page.getByRole('log')
  await expect(results.getByRole('cell', { name: '0 (omitted)', exact: true })).toBeVisible()
  await expect(results.getByRole('cell', { name: '-17518.74', exact: true })).toBeVisible()
  await expect(results.getByText(/断言失败/)).toBeVisible()
  await expect(page.getByText('变量数 33', { exact: true })).toBeVisible()
  const exported = page.waitForEvent('download')
  await page.getByRole('button', { name: '生成 do 文件' }).click()
  const script = await readFile(await (await exported).path(), 'utf8')
  expect(script).toContain('analysis-input.csv')
  expect(script).toContain('predict double fitted, xb\npredict double residual, residuals\nestat hettest, iid')
  expect(script).toContain('label variable current_account "经常账户余额（百万美元）"')
  expect(script).toContain('format current_account %12.2f')
  expect(script).not.toContain('assert current_account > 1e10')
})

test('工作簿快照跨次提交与失败保持，去重后可恢复原数据和元数据', async ({ page }) => {
  await openFixture(page)
  const bytes = [...await readFile('tests/stata/fixtures/indonesia-bop-2015-2024.xlsx')]
  await page.evaluate(data => window.fixture.put('快照.xlsx', data), bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '快照.xlsx', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  const run = async (input: string, status: 'done' | 'error') => {
    await editor.fill(input)
    await editor.press('F5')
    await expect(page.locator('[data-status="' + status + '"]')).toBeVisible()
  }
  const result = page.getByRole('log', { name: '分析结果' })
  await expect(page.getByText('变量数 30', { exact: true })).toBeVisible()
  await run('label variable v2 "快照标签"\nformat v2 %12.2f\ntsset v1\npreserve\ngenerate byte dup_test = unknown(_n, 2)', 'error')
  await expect(result.getByText(/不支持的函数/)).toBeVisible()
  await run('generate byte dup_test = (_n<=5)\nduplicates report dup_test\nduplicates list dup_test\nduplicates tag dup_test, generate(tag)\nduplicates drop dup_test, force', 'done')
  await expect(page.getByText('观测值 2', { exact: true })).toBeVisible()
  await run('restore, preserve\nassert _N == 10\ntsset\nlist v2 in 1, noobs', 'done')
  await expect(page.getByText('观测值 10', { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: '快照标签', exact: true })).toBeVisible()
  await expect(result.getByRole('cell', { name: '-17518.74', exact: true })).toBeVisible()
  await expect(result.getByText('v1 · delta = 1', { exact: true })).toHaveCount(2)
  await run('gen byte odd = mod(_n, 2)\nrestore\nassert _N == 10', 'done')
  await expect(page.getByText('变量数 30', { exact: true })).toBeVisible()
})

test('导入本地 do、运行脚本、取消无限循环、下载原生 DTA', async ({ page }) => {
  await openFixture(page)
  const bytes = [...await readFile('tests/stata/fixtures/indonesia-bop-2015-2024.xlsx')]
  await page.evaluate(data => window.fixture.put('脚本.xlsx', data), bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '脚本.xlsx', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(page.getByText('变量数 30', { exact: true })).toBeVisible()
  const picker = page.getByLabel('导入分析文件')
  await picker.setInputFiles('tests/stata/fixtures/phase2-pandas-118.dta')
  await expect(page.getByText('已导入 phase2-pandas-118.dta')).toBeVisible()
  await picker.setInputFiles({ name: 'script.do', mimeType: 'text/plain', buffer: Buffer.from(
    'use "phase2-pandas-118.dta", clear\nforvalues i = 1/2 {\n  quietly count\n}\nsave "browser.dta"') })
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await expect(editor).toHaveValue('do "script.do"')
  await editor.press('F5')
  await expect(page.getByText('观测值 3', { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: '数值标签', exact: true })).toBeVisible()
  const selector = page.getByLabel('会话数据文件')
  const downloadDta = page.getByRole('button', { name: '下载 DTA' })
  const exportResults = page.getByRole('button', { name: '导出结果' })
  await selector.selectOption('')
  await expect(downloadDta).toBeDisabled()
  await selector.selectOption('browser.dta')
  await expect(downloadDta).toBeEnabled()
  await exportResults.hover()
  const hoveredColor = await exportResults.evaluate(el => getComputedStyle(el).color)
  for (const control of [selector, downloadDta]) {
    await control.hover()
    await expect(control).toHaveCSS('color', hoveredColor)
  }
  await editor.hover()
  for (const property of ['background-color', 'border-color', 'border-radius', 'color', 'font-size', 'height']) {
    const reference = await exportResults.evaluate((el, prop) => getComputedStyle(el).getPropertyValue(prop), property)
    await expect(selector).toHaveCSS(property, reference)
    await expect(downloadDta).toHaveCSS(property, reference)
  }
  await exportResults.focus()
  await page.keyboard.press('Tab')
  await expect(selector).toBeFocused()
  await expect(selector).toHaveCSS('outline-style', 'solid')
  const downloaded = page.waitForEvent('download')
  await downloadDta.click()
  const file = await readFile(await (await downloaded).path())
  expect(file.subarray(0, 64).toString()).toContain('<release>118</release>')
  const generated = page.waitForEvent('download')
  await page.getByRole('button', { name: '生成 do 文件' }).click()
  const script = await readFile(await (await generated).path(), 'utf8')
  expect(script).toContain('use "phase2-pandas-118.dta", clear\ncount\ncount\nsave "browser.dta"')
  expect(script).not.toContain('do "script.do"')
  await editor.fill('while 1 {\n}')
  await editor.press('F5')
  await page.getByRole('button', { name: '取消运行' }).click()
  await expect(page.getByRole('log').getByText('已取消脚本。')).toBeVisible()
  await expect(page.getByText('观测值 3', { exact: true })).toBeVisible()
})

test('历史序号准确定位重复命令、错误命令和跨批次结果', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openFixture(page)
  const csv = 'year,value\n' + Array.from({ length: 60 }, (_, i) => (1980 + i) + ',' + (i * 2)).join('\n')
  await page.evaluate(value => window.fixture.put('命令历史.csv', value), csv)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '命令历史.csv', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await expect(editor).toBeEnabled()
  await editor.fill('list\nassert 0\nquietly count\nlist')
  await editor.press('F5')
  await expect(page.getByRole('button', { name: '定位第 4 条命令结果' })).toBeVisible()
  await editor.fill('list\ncount')
  await editor.press('F5')
  await expect(page.getByRole('button', { name: '定位第 6 条命令结果' })).toBeVisible()

  const log = page.getByRole('log', { name: '分析结果' })
  const targets = []
  for (const [ordinal, command] of [[1, '. list'], [2, '. assert 0'], [3, '. quietly count'], [4, '. list'], [5, '. list']] as const) {
    const number = page.getByRole('button', { name: '定位第 ' + ordinal + ' 条命令结果' })
    const id = await number.getAttribute('aria-controls')
    expect(id).toBeTruthy()
    targets.push(id)
    const target = log.locator('[id=' + JSON.stringify(id) + ']')
    await expect(target.locator('code')).toHaveText(command)
    if (ordinal === 3) await expect(target.getByRole('heading')).toHaveCount(0)
    if (ordinal === 4) await number.press('Enter')
    else await number.click()
    await expect.poll(() => target.evaluate(article =>
      Math.abs(article.getBoundingClientRect().top - article.parentElement!.getBoundingClientRect().top),
    )).toBeLessThanOrEqual(3)
  }
  expect(new Set(targets).size).toBe(5)
  await page.getByRole('button', { name: '复制第 2 条命令' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('assert 0')
})

test('工作簿在生产 Worker 中执行 RE 聚类、IV 后估计、交互边际效应和 oneway', async ({ page }) => {
  await openFixture(page)
  const bytes = [...await readFile('tests/stata/fixtures/indonesia-bop-2015-2024.xlsx')]
  await page.evaluate(data => window.fixture.put('审计.xlsx', data), bytes)
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: '审计.xlsx', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  await expect(editor).toBeEnabled()
  await editor.fill([
    'generate byte panel = floor((v1-2015)/2)+1',
    'xtset panel v1',
    'xtreg v2 v3 v6, re vce(cluster panel)',
    'estimates store re_cluster',
    'ivregress 2sls v2 v6 (v3 = v1)',
    'estat firststage',
    'predict double iv_error, residuals',
    'generate byte group3 = floor((v1-2015)/4)+1',
    'regress v2 i.group3##c.v3',
    'margins, dydx(group3 v3)',
    'oneway v2 group3, tabulate',
  ].join('\n'))
  await editor.press('F5')
  const log = page.getByRole('log', { name: '分析结果' })
  await expect(log.getByText('Number of clusters = 5 (panel)', { exact: true })).toBeVisible()
  await expect(log.getByRole('heading', { name: 'First-stage regression summary statistics' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'iv_error', exact: true })).toBeVisible()
  await expect(log.getByRole('heading', { name: 'Average marginal effects' })).toBeVisible()
  await expect(log.getByRole('heading', { name: 'One-way analysis of variance' })).toBeVisible()
  await expect(log.getByText(/Bartlett equal-variances test/)).toBeVisible()
  await expect(page.locator('[data-status="done"]')).toBeVisible()
})
