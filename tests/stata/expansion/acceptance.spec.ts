import { expect, test, type Browser, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')) as { id: string; batch: string; command: string; expected: string; kind: string }[]
import type { Reply } from '../../../src/analysis/analysis.worker'

const fixtures = 'tests/stata/expansion/fixtures/'
const output = process.env.EDA_EXPANSION_LOG ?? 'test-results/stata-expansion-traces'
const groups: [start: number, fixture: string, prep?: string[]][] = [
  [1, 'Q'], [2, 'T'], [9, 'P', ['replace t = 2*t-5', 'replace t = t+1 if p>=4']], [11, 'D'],
  [21, 'D'], [32, 'D'], [41, 'M'], [50, 'D', ['label define groupname 1 "甲" 2 "乙"', 'label values g groupname']], [59, 'D'],
  [61, 'Q', ['ttest x == y']], [68, 'R', ['generate byte g2 = (g==2)']], [80, 'Q'],
  [81, 'R'], [91, 'R', ['generate double xdup = 2*x']], [96, 'R', ['regress y x z if id<=12']],
  [101, 'R'], [113, 'R', ['probit b x z']],
  [121, 'R', ['regress y c.x##i.g z']], [137, 'R', ['regress y c.x##c.x z']],
  [141, 'V'], [158, 'V', ['ivregress 2sls y c (d=z1)']], [159, 'V', ['replace y = . in 1', 'ivregress 2sls y c (d=z1 z2)']],
  [161, 'P', ['xtset p t']], [173, 'P', ['xtset p t', 'xtreg y x z, fe']], [179, 'P', ['drop if p==1 & t==4', 'xtset p t']],
  [181, 'R', ['generate double lnexpo = ln(expo)']], [192, 'R'],
  [201, 'D', ['local nums "2 4 6 8"', 'local total = 0']], [216, 'D'],
  [221, 'S', ['tsset t']], [227, 'S', ['tsset t']],
  ...[235, 236, 237, 238, 239, 240].map((n): [number, string] => [n, 'R']),
]
const dataProbes = new Set([
  1, 3, 4, 5, 6, 7, 8, 10, 21, 22, 27, 28, 29, 31, 32, 33, 41, 42, 43, 44, 45, 46, 47, 48, 49, 53,
  54, 55, 56, 58, 59, 60, 96, 97, 98, 99, 100, 109, 110, 113, 114, 144, 145, 160, 166, 167, 168, 169,
  173, 174, 175, 176, 182, 183, 189, 190, 194, 195, 196, 198, 228, 229, 230,
])
const probes: Record<number, string> = {
  50: 'describe', 51: 'label list groupcopy groupname', 52: 'label list groupcopy groupname',
  85: 'matrix list BB', 86: 'matrix list VV', 89: 'matrix list CC', 94: 'matrix list BO', 95: 'matrix list VO',
  136: 'matrix list MG', 148: 'matrix list IVB', 149: 'matrix list IVV', 209: 'matrix list K', 210: 'matrix list KI',
  211: 'matrix list KI2', 214: 'matrix list K', 215: 'matrix list K',
}
type Trace = { reply: Extract<Reply, { kind: 'run' | 'error' }>; ui: string[] }
declare global {
  interface Window { acceptanceReplies: Reply[] }
}

async function openFixture(browser: Browser, baseURL: string, code: string) {
  const ctx = await browser.newContext({ baseURL, acceptDownloads: true })
  const page = await ctx.newPage()
  await page.addInitScript(() => {
    window.acceptanceReplies = []
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts)
        if (String(url).includes('analysis.worker')) this.addEventListener('message', ({ data }) => {
          if (data.kind !== 'export') window.acceptanceReplies.push(data)
        })
      }
    }
    Object.defineProperty(FileSystemHandle.prototype, 'queryPermission', { value: async () => 'granted' })
    Object.defineProperty(FileSystemHandle.prototype, 'requestPermission', { value: async () => 'granted' })
    window.showDirectoryPicker = async opts => (await navigator.storage.getDirectory())
      .getDirectoryHandle(opts?.id === 'economic-archive-project' ? '验收索引' : '验收夹具', { create: true })
  })
  await page.goto('/')
  const { readFile } = await import('node:fs/promises')
  const content = await readFile(fixtures + code + '.csv', 'utf8')
  await page.evaluate(async ({ code, content }) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('验收夹具', { create: true })
    const file = await root.getFileHandle(code + '.csv', { create: true })
    const stream = await file.createWritable()
    await stream.write(content)
    await stream.close()
  }, { code, content })
  await page.getByRole('button', { name: '选择本地文件夹' }).click()
  await page.getByRole('button', { name: code + '.csv', exact: true }).click()
  await page.getByRole('button', { name: '数据分析', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Stata 命令' })).toBeEnabled()
  return { page, ctx }
}

async function run(page: Page, input: string): Promise<Trace> {
  const editor = page.getByRole('textbox', { name: 'Stata 命令' })
  const original = await page.evaluate(() => window.acceptanceReplies.length)
  const articles = page.getByRole('log', { name: '分析结果' }).locator('article')
  const prior = await articles.count()
  await editor.fill(input)
  await editor.press('F5')
  await page.waitForFunction(n => window.acceptanceReplies.length > n, original)
  const reply = await page.evaluate(() => window.acceptanceReplies.at(-1)!)
  if (reply.kind !== 'run' && reply.kind !== 'error') throw new Error('unexpected Worker reply: ' + reply.kind)
  if (reply.kind === 'run' && reply.entries.length) await expect(articles).toHaveCount(prior + reply.entries.length)
  return { reply, ui: (await articles.allTextContents()).slice(prior) }
}

for (let batch = 1; batch <= 12; batch++) {
  const tag = String(batch).padStart(2, '0')
  test('batch ' + tag, async ({ browser, baseURL }) => {
    const records: unknown[] = []
    let session: Awaited<ReturnType<typeof openFixture>> | undefined
    let preparation: Record<string, unknown> | undefined
    mkdirSync(output, { recursive: true })
    try {
      for (const item of manifest.filter(spec => spec.batch === tag)) {
        const n = Number(item.id.slice(1))
        const group = groups.find(([start]) => start === n)
        if (group) {
          if (session) await session.ctx.close()
          session = undefined
          preparation = { fixture: group[1], commands: [], imports: [] }
          try {
            session = await openFixture(browser, baseURL!, group[1])
            const picker = session.page.getByLabel('导入分析文件')
            for (const filename of n === 41 ? ['M.dta', 'U.dta', 'A.dta', 'B.dta'] : n === 216 ? ['round_args.do'] : []) {
              await picker.setInputFiles(fixtures + filename)
              await expect(session.page.getByText('已导入 ' + filename)).toBeVisible()
              ;(preparation.imports as string[]).push(filename)
            }
            for (const cmd of group[2] ?? []) (preparation.commands as unknown[]).push(await run(session.page, cmd))
          } catch (error) { preparation.error = String(error) }
        }
        const record: Record<string, unknown> = { id: item.id, batch: tag, command: item.command, preparation }
        records.push(record)
        if (!session) { record.environmentError = '未打开分析会话'; continue }
        const { page } = session
        try {
          if (n >= 44 && n <= 49) record.reset = await run(page, 'use "M.dta", clear')
          const actual = await run(page, item.command)
          record.actual = actual
          if (n === 139 && actual.reply.kind === 'run' && !actual.reply.entries.some(entry => entry.error)) {
            const plot = page.getByRole('img', { name: /预测边际/ })
            await expect(plot).toBeVisible()
            record.renderedPoints = await plot.locator('[data-margins-point]').count()
          }
          if (n === 140) record.probe = await run(page, 'margins if x>=0, dydx(x)')
          if (actual.reply.kind === 'run' && actual.reply.entries.every(entry => !entry.error)) {
            const probe = probes[n] ?? (dataProbes.has(n) ? 'list, noobs nolabel' : undefined)
            if (probe) record.probe = await run(page, probe)
            if (n === 43) record.probe = await run(page, 'list, noobs nolabel')
            if (n === 202) record.probe = await run(page, "display \""+String.fromCharCode(96)+"second'\"")
            if (n === 204) record.probe = await run(page, "display \""+String.fromCharCode(96)+"fields'\"")
            if (n === 207) record.probe = await run(page, 'display ' + String.fromCharCode(96) + "total'")
            if (n === 219) record.probe = await run(page, 'round_avg x')
            if (n === 30 || n === 57) {
              const name = n === 30 ? 'ext_round.dta' : 'meta_round.dta'
              await page.getByLabel('会话数据文件').selectOption(name)
              const downloaded = page.waitForEvent('download')
              await page.getByRole('button', { name: '下载 DTA' }).click()
              await (await downloaded).saveAs(output + '/' + name)
              record.download = name
            }
          } else if ([1, 46, 164].includes(n)) {
            record.probe = await run(page, n === 164 ? 'display e(N)\ndisplay e(clustvar)' : n === 1 ? 'tsset' : 'list, noobs nolabel')
          }
        } catch (error) { record.environmentError = String(error) }
        writeFileSync(output + '/batch-' + tag + '.json', JSON.stringify(records, null, 2) + '\n')
      }
    } finally {
      await session?.ctx.close()
      writeFileSync(output + '/batch-' + tag + '.json', JSON.stringify(records, null, 2) + '\n')
    }
    expect(records).toHaveLength(20)
  })
}
