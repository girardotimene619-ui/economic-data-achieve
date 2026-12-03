import { basename, excludedFromScan, fileIfPresent, INTERNAL, writeFile, type Snapshot } from '../filesystem/local'

export const fields = {
  source: '数据来源',
  range: '时间范围',
  frequency: '统计频率',
  acquired: '获取日期',
  link: '官方链接',
  description: '内容简介',
  notes: '备注',
}
export type MetadataField = keyof typeof fields
export type ChartLayout = 'columns' | 'period-columns'
export type ChartConfig = {
  path: string
  sheet: string
  header: number
  type: 'line' | 'bar' | 'scatter'
} & (
  | { layout?: 'columns'; x: number; y: number }
  | { layout: 'period-columns'; labelColumn: number; row: number; rowLabel: string }
)

export interface Dataset {
  id: string
  paths: string[]
  primary: string
  title: string
  metadata: Partial<Record<MetadataField, string>>
  tags: string[]
  favorite: boolean
  related: string[]
  chart?: ChartConfig
  missing?: string[]
}

export interface CleaningRecord {
  source: string
  output: string
  time: string
  rules: unknown
  before: [number, number]
  after: [number, number]
}

export interface Archive {
  schemaVersion: 1
  datasets: Dataset[]
  history: CleaningRecord[]
}

export const emptyArchive = (): Archive => ({ schemaVersion: 1, datasets: [], history: [] })
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(x => typeof x === 'string')
const validPath = (path: string) => path !== INTERNAL && !path.startsWith(INTERNAL + '/') && path.split('/').every(part => part && part !== '.' && part !== '..')
const validIndex = (value: number) => Number.isSafeInteger(value) && value >= 0

function validChart(chart: ChartConfig) {
  if (!['line', 'bar', 'scatter'].includes(chart.type) || typeof chart.path !== 'string' ||
    typeof chart.sheet !== 'string' || !validIndex(chart.header)) return false
  if (chart.layout === 'period-columns') {
    return validIndex(chart.labelColumn) && validIndex(chart.row) && typeof chart.rowLabel === 'string' && !!chart.rowLabel
  }
  return (chart.layout === undefined || chart.layout === 'columns') && validIndex(chart.x) && validIndex(chart.y)
}

export function parseArchive(text: string): Archive {
  const value = JSON.parse(text) as Archive
  const ids = new Set<string>()
  const owned = new Set<string>()
  if (value?.schemaVersion !== 1 || !Array.isArray(value.datasets) || !Array.isArray(value.history)) throw new Error('无法读取资料索引的版本或结构。')
  for (const item of value.datasets) {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.title !== 'string' ||
      !strings(item.paths) || !strings(item.tags) || !strings(item.related) || typeof item.favorite !== 'boolean' ||
      new Set(item.paths).size !== item.paths.length || !item.paths.includes(item.primary) || !item.metadata || typeof item.metadata !== 'object' ||
      Array.isArray(item.metadata) || Object.values(item.metadata).some(v => typeof v !== 'string') ||
      (item.missing !== undefined && (!strings(item.missing) || item.missing.some(path => !item.paths.includes(path))))) {
      throw new Error('资料索引包含无效的资料条目。')
    }
    if (item.chart && !validChart(item.chart)) {
      throw new Error('资料索引包含无效的图表配置。')
    }
    ids.add(item.id)
    for (const path of item.paths) {
      if (!validPath(path) || (!item.missing?.includes(path) && owned.has(path))) throw new Error('资料索引包含重复或无效的文件路径。')
      if (!item.missing?.includes(path)) owned.add(path)
    }
  }
  for (const record of value.history) {
    if (!record || typeof record.source !== 'string' || typeof record.output !== 'string' ||
      typeof record.time !== 'string' || ![record.before, record.after].every(pair =>
        Array.isArray(pair) && pair.length === 2 && pair.every(n => Number.isInteger(n) && n >= 0))) {
      throw new Error('资料索引包含无效的清洗记录。')
    }
  }
  return value
}

async function readIndex(directory: FileSystemDirectoryHandle, name: string) {
  const handle = await fileIfPresent(directory, name)
  return handle ? (await handle.getFile()).text() : undefined
}

export async function readArchive(directory: FileSystemDirectoryHandle | undefined) {
  if (!directory) return { archive: undefined, warning: '' }
  let warning = ''
  let invalidBackup = false
  for (const name of ['index.json', 'index.backup.json']) {
    const data = await readIndex(directory, name)
    if (data === undefined) {
      if (name === 'index.json') warning = '主索引缺失。'
      continue
    }
    try {
      return { archive: parseArchive(data), warning: name === 'index.json' ? '' : warning + '已从备份恢复资料索引。' }
    } catch {
      if (name === 'index.json') warning = '资料索引无法校验。'
      else invalidBackup = true
    }
  }
  if (invalidBackup || warning !== '主索引缺失。') throw new Error('资料索引和备份均无法读取。请检查根目录中的索引文件。')
  return { archive: undefined, warning: '' }
}

export async function saveArchive(directory: FileSystemDirectoryHandle, archive: Archive) {
  const data = JSON.stringify(archive, null, 2)
  parseArchive(data)
  const previous = await readIndex(directory, 'index.json')
  if (previous === data) return
  if (previous !== undefined) {
    let valid = true
    try { parseArchive(previous) } catch { valid = false }
    if (valid) await writeFile(await directory.getFileHandle('index.backup.json', { create: true }), previous)
  }
  await writeFile(await directory.getFileHandle('index.json', { create: true }), data)
}

function defaultTitle(path: string) {
  const name = basename(path)
  return name.replace(/\.[^.]+$/, '') || name
}

export function newDataset(path: string): Dataset {
  return {
    id: crypto.randomUUID(), paths: [path], primary: path, title: defaultTitle(path),
    metadata: {}, tags: [], favorite: false, related: [],
  }
}

export async function reconcile(
  archive: Archive,
  snapshot: Snapshot,
  handles: Record<string, FileSystemFileHandle> = {},
  resolve?: (handle: FileSystemFileHandle) => Promise<string[] | null>,
): Promise<Archive> {
  const existing = new Set(Object.keys(snapshot.files))
  const assigned = new Set<string>()
  const referenced = new Set(archive.datasets.flatMap(item => item.related))
  const retained = archive.datasets.filter(item => !(
    item.paths.length === 1 && excludedFromScan(item.primary) && item.title === defaultTitle(item.primary) &&
    !item.favorite && !item.tags.length && !item.chart && !Object.keys(item.metadata).length &&
    !item.related.length && !referenced.has(item.id)
  ))
  const datasets: Dataset[] = []
  let changed = retained.length !== archive.datasets.length

  async function locate(item: Dataset, path: string) {
    if (item.missing?.includes(path) || excludedFromScan(path)) return undefined
    const old = Object.hasOwn(handles, path) ? handles[path] : undefined
    if (existing.has(path) && (!old || await old.isSameEntry(snapshot.files[path].handle).catch(() => false))) return path
    if (!old || !resolve) return undefined
    // Ask the root for the handle's relative path instead of comparing against every scanned file.
    const candidate = (await resolve(old).catch(() => null))?.join('/')
    if (candidate && existing.has(candidate) && await old.isSameEntry(snapshot.files[candidate].handle).catch(() => false)) return candidate
  }

  for (let offset = 0; offset < retained.length; offset += 24) {
    const batch = retained.slice(offset, offset + 24)
    const candidates = await Promise.all(batch.map(item => Promise.all(item.paths.map(path => locate(item, path)))))
    for (const [index, item] of batch.entries()) {
      const paths: string[] = []
      const missing: string[] = []
      let primary = item.primary
      let chart = item.chart
      for (const [position, path] of item.paths.entries()) {
        const found = candidates[index][position]
        if (found && !assigned.has(found) && (found === path || !item.paths.includes(found))) {
          assigned.add(found)
          paths.push(found)
          if (path === primary) primary = found
          if (chart?.path === path && found !== path) chart = { ...chart, path: found }
        } else {
          paths.push(path)
          missing.push(path)
        }
      }
      const previousMissing = item.missing ?? []
      const updated = paths.some((path, i) => path !== item.paths[i]) ||
        missing.length !== previousMissing.length || missing.some((path, i) => path !== previousMissing[i])
      if (updated) changed = true
      datasets.push(updated ? { ...item, paths, primary, chart, missing: missing.length ? missing : undefined } : item)
    }
  }
  for (const path of existing) {
    if (assigned.has(path)) continue
    datasets.push(newDataset(path))
    changed = true
  }
  return changed ? { ...archive, datasets } : archive
}

export function ownerOf(archive: Archive, path: string) {
  return archive.datasets.find(item => item.paths.includes(path) && !item.missing?.includes(path))
}

export function availableDatasetPaths(item: Dataset, files: Snapshot['files']) {
  return item.paths.filter(path => Object.hasOwn(files, path) && !item.missing?.includes(path))
}

export function transferFile(archive: Archive, targetId: string, path: string, replace?: string): Archive {
  const owner = ownerOf(archive, path)
  if (owner?.id === targetId) return archive
  const datasets = archive.datasets.flatMap(item => {
    if (item.id === targetId) {
      const paths = replace ? item.paths.map(p => p === replace ? path : p) : [...item.paths.filter(p => p !== path), path]
      return [{ ...item, paths: [...new Set(paths)], missing: item.missing?.filter(p => p !== replace && p !== path), primary: item.primary === replace ? path : item.primary }]
    }
    if (item.id !== owner?.id) return [item]
    const paths = item.paths.filter(p => p !== path)
    return paths.length ? [{ ...item, paths, primary: item.primary === path ? paths.find(p => !item.missing?.includes(p)) ?? paths[0] : item.primary }] : []
  })
  const ids = new Set(datasets.map(item => item.id))
  return { ...archive, datasets: datasets.map(item => ({ ...item, related: [...new Set(item.related.map(id => id === owner?.id && !ids.has(id) ? targetId : id))].filter(id => ids.has(id) && id !== item.id) })) }
}
