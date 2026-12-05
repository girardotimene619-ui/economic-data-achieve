import { create } from 'zustand'
import { loadDirectoryHandles, loadSetting, message, parent, saveDirectoryHandles, saveSetting,
  type DirectoryRegistry, type ImportedDirectory, type Snapshot } from '../services/filesystem/local'
import { availableDatasetPaths, emptyArchive, ownerOf, reconcile, type Archive, type Dataset } from '../services/metadata'
import { loadArchiveCache, loadCatalog, saveCatalog } from '../services/metadata/catalog'
import { scan } from '../services/filesystem/local'

type View = 'all' | 'favorites' | 'tags' | 'directory'
type Page = 'library' | 'cleaning' | 'analysis'
interface State extends Snapshot {
  root?: FileSystemDirectoryHandle
  indexFolder?: FileSystemDirectoryHandle
  importedDirectories: ImportedDirectory[]
  activeRootId: string
  rootRevision: number
  permission: boolean
  busy: boolean
  ready: boolean
  error: string
  archive: Archive
  page: Page
  activeView: View
  fileStatus: 'available' | 'missing'
  browseDirectory: string
  selectedDatasetId: string
  selectedFileId: string
  activeSheet: string
  header: number
  detail: boolean
  query: string
  tag: string
  layout: 'grid' | 'list'
  theme: 'light' | 'dark'
  dirty: boolean
  executing: boolean
  visit: (view: View, directory?: string) => void
  select: (id: string, path?: string, inTree?: boolean) => void
  navigate: (page: Page) => void
}
export const atPage = (): Page => location.hash === '#cleaning' ? 'cleaning' : location.hash === '#analysis' ? 'analysis' : 'library'

function chooseDatasetFile(item: Dataset | undefined, files: Snapshot['files'], preferred?: string) {
  if (!item) return ''
  const paths = availableDatasetPaths(item, files)
  if (preferred && paths.includes(preferred)) return preferred
  return paths.includes(item.primary) ? item.primary : paths[0] ?? ''
}

export const useArchive = create<State>((set, get) => ({
  archive: emptyArchive(), files: {}, dirs: [''], importedDirectories: [], activeRootId: '',
  rootRevision: 0, permission: false, busy: false, ready: false, error: '',
  page: atPage(), activeView: 'all', fileStatus: 'available', browseDirectory: '', selectedDatasetId: '', selectedFileId: '', activeSheet: '',
  header: 0, detail: false, query: '', tag: '', layout: 'grid', theme: 'light', dirty: false, executing: false,
  visit: (activeView, browseDirectory = '') => set({ activeView, browseDirectory, fileStatus: 'available', tag: '' }),
  select: (selectedDatasetId, path, inTree) => {
    const state = get()
    const item = state.archive.datasets.find(dataset => dataset.id === selectedDatasetId)
    if (!item) return
    const selectedFileId = chooseDatasetFile(item, state.files, path)
    const changed = selectedFileId !== state.selectedFileId
    if (changed && !allowSwitch()) return
    set({
      selectedDatasetId, selectedFileId, detail: true, fileStatus: selectedFileId ? 'available' : 'missing',
      ...(changed ? { activeSheet: '', header: 0, dirty: false } : {}),
      ...(inTree ? { activeView: 'directory', browseDirectory: parent(selectedFileId), tag: '', query: '' } : {}),
    })
  },
  navigate: page => {
    location.hash = page
    set({ page })
  },
}))

export const update = useArchive.setState
const current = useArchive.getState
export const allowSwitch = () => {
  const state = current()
  return !state.executing && (!state.dirty || window.confirm('当前清洗规则尚未保存。要放弃这些修改并切换吗？'))
}
export const selectFile = (path: string, inTree = false) => {
  const item = ownerOf(current().archive, path)
  if (item) current().select(item.id, path, inTree)
}

let pending: Promise<unknown> = Promise.resolve()
export function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const result = pending.then(() => navigator.locks ? navigator.locks.request('economic-archive-write', task) : task())
  pending = result.catch(() => {})
  return result
}

let handles: Record<string, FileSystemFileHandle> = Object.create(null)

function resetDirectoryView(): Partial<State> {
  handles = Object.create(null)
  return {
    rootRevision: current().rootRevision + 1, files: {}, dirs: [''], archive: emptyArchive(), selectedDatasetId: '',
    selectedFileId: '', activeSheet: '', header: 0, detail: false, dirty: false, activeView: 'all',
    fileStatus: 'available', browseDirectory: '', query: '', tag: '',
  }
}

function syncSelection(snapshot: Snapshot, archive: Archive) {
  const state = current()
  const dataset = archive.datasets.find(item => item.id === state.selectedDatasetId)
  const selectedFileId = chooseDatasetFile(dataset, snapshot.files, state.selectedFileId)
  let browseDirectory = state.browseDirectory
  while (!snapshot.dirs.includes(browseDirectory) && browseDirectory) browseDirectory = parent(browseDirectory)
  update({ ...snapshot, archive, browseDirectory, selectedDatasetId: dataset?.id ?? '', selectedFileId,
    detail: state.detail && !!dataset, ...(selectedFileId !== state.selectedFileId ? { activeSheet: '', header: 0, dirty: false } : {}) })
}

async function readDirectory(id: string, root: FileSystemDirectoryHandle, remembered: Record<string, FileSystemFileHandle>, options?: {
  change?: (archive: Archive) => Archive
  restore?: boolean
}) {
  if (await root.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new DOMException('Permission required', 'NotAllowedError')
  const project = current().indexFolder
  const { archive, warning, needsSave } = await loadCatalog(id, root, project)
  const snapshot = await scan(root)
  const scanned = await reconcile(archive, snapshot, remembered, handle => root.resolve(handle))
  const next = options?.change ? options.change(scanned) : scanned
  const saveWarning = needsSave || next !== archive || (options?.restore && project) ? await saveCatalog(id, next, project) : ''
  return { snapshot, next, warning: warning + saveWarning }
}

async function applyDirectory(id: string, { snapshot, next, warning }: Awaited<ReturnType<typeof readDirectory>>) {
  handles = Object.fromEntries(Object.values(snapshot.files).map(file => [file.path, file.handle]))
  syncSelection(snapshot, next)
  update({ error: warning, permission: true })
  try { await saveDirectoryHandles(id, handles) } catch (error) { update({ error: '无法保存文件关联设置。' + message(error) }) }
}

export async function synchronize(root: FileSystemDirectoryHandle, change?: (archive: Archive) => Archive) {
  const { root: activeRoot, activeRootId } = current()
  if (root !== activeRoot) throw new Error('当前目录已切换，请在对应目录重试。')
  await applyDirectory(activeRootId, await readDirectory(activeRootId, root, handles, { change }))
}

export function report(error: unknown) {
  update({ error: message(error), ...(error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name) ? { permission: false } : {}) })
}

export async function refresh() {
  const state = current()
  if (!state.root || state.busy || state.executing) return
  const root = state.root
  update({ busy: true })
  try { await exclusive(() => synchronize(root)) } catch (error) { report(error) }
  finally { update({ busy: false }) }
}

export async function mutate(change: (archive: Archive) => Archive) {
  const { root, permission } = current()
  if (!root || !permission || current().executing) return false
  try {
    await exclusive(() => synchronize(root, change))
    return true
  } catch (error) {
    report(error)
    return false
  }
}

export async function requestRoot(pick: boolean, directoryId = current().activeRootId) {
  const state = current()
  if (!state.ready || state.busy || !allowSwitch()) return
  const registered = state.importedDirectories.find(entry => entry.id === directoryId)
  update({ busy: true })
  try {
    if (pick && !window.showDirectoryPicker) throw new Error('此浏览器不支持目录授权。请使用 Chrome / Edge，并通过 HTTPS 或 localhost 访问。')
    const root = pick ? await window.showDirectoryPicker({ mode: 'readwrite' }) : registered?.handle
    if (!root) return
    if (await root.requestPermission({ mode: 'readwrite' }) !== 'granted') {
      if (!pick && directoryId === state.activeRootId) update({ permission: false })
      throw new Error('尚未获得目录读写权限。')
    }
    await exclusive(async () => {
      const registry = await loadSetting('directories')
      const entries = registry?.entries ?? state.importedDirectories
      const detached = registry?.detached ?? []
      let directory = entries.find(entry => entry.id === directoryId)
      if (pick) {
        directory = undefined
        for (const entry of [...entries, ...detached]) {
          if (await root.isSameEntry(entry.handle).catch(() => false)) { directory = entry; break }
        }
      } else if (!directory) {
        throw new Error('该目录已从列表移除，请重新导入。')
      }
      const id = directory?.id ?? crypto.randomUUID()
      const imported = { id, handle: root }
      const nextEntries = entries.some(entry => entry.id === id)
        ? entries.map(entry => entry.id === id ? imported : entry)
        : [...entries, imported]
      const changed = id !== state.activeRootId
      const cachedHandles = changed ? await loadDirectoryHandles(id) ?? {} : handles
      const restore = detached.some(entry => entry.id === id)
      const data = await readDirectory(id, root, cachedHandles, { restore })
      await saveSetting('directories', { activeId: id, entries: nextEntries, detached: detached.filter(entry => entry.id !== id) })
      update({ ...(changed ? resetDirectoryView() : {}), root, activeRootId: id, importedDirectories: nextEntries })
      await applyDirectory(id, data)
    })
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      if (!pick && directoryId === state.activeRootId) report(error)
      else update({ error: message(error) })
    }
  } finally { update({ busy: false }) }
}

export async function removeImportedDirectories(directoryId?: string) {
  const state = current()
  if (!state.ready || state.busy || state.executing) return
  const ids = new Set(state.importedDirectories
    .filter(entry => directoryId === undefined || entry.id === directoryId)
    .map(entry => entry.id))
  if (!ids.size || (ids.has(state.activeRootId) && !allowSwitch())) return
  if (directoryId === undefined && !window.confirm(`清空已导入的 ${ids.size} 个目录？重新导入后可继续使用已有的资料索引。`)) return

  update({ busy: true })
  try {
    await exclusive(async () => {
      const registry = await loadSetting('directories')
      if (!registry) return
      const removed = registry.entries.filter(entry => ids.has(entry.id))
      const entries = registry.entries.filter(entry => !ids.has(entry.id))
      const activeId = entries.some(entry => entry.id === registry.activeId) ? registry.activeId : ''
      const detached = [...(registry.detached ?? []), ...removed]
      if (removed.length) await saveSetting('directories', { activeId, entries, detached })
      const closedActiveDirectory = state.activeRootId && !entries.some(entry => entry.id === state.activeRootId)
      update({
        importedDirectories: entries,
        ...(closedActiveDirectory ? { ...resetDirectoryView(), root: undefined, activeRootId: '', permission: false, error: '' } : {}),
      })
    })
  } catch (error) {
    update({ error: '无法移除已导入目录。' + message(error) })
  } finally { update({ busy: false }) }
}

export async function selectIndexFolder() {
  if (!current().ready || current().busy || current().executing) return
  update({ busy: true })
  try {
    if (!window.showDirectoryPicker) throw new Error('请在 Chrome 或 Edge 中通过 HTTPS 或 localhost 选择项目文件夹。')
    const folder = await window.showDirectoryPicker({ mode: 'readwrite', id: 'economic-archive-project' })
    if (await folder.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('尚未获得项目文件夹的写入权限。')
    await exclusive(async () => {
      await saveSetting('indexFolder', folder)
      update({ indexFolder: folder })
      let warning = ''
      for (const { id } of current().importedDirectories) {
        const cached = await loadArchiveCache(id)
        if (cached) warning = await saveCatalog(id, cached.archive, folder) || warning
      }
      update({ error: warning })
    })
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'AbortError') {
      update({ error: '无法设置项目索引文件夹。' + message(error) })
    }
  } finally { update({ busy: false }) }
}

async function loadDirectoryRegistry(): Promise<DirectoryRegistry | undefined> {
  const registry = await loadSetting('directories')
  if (registry) return registry
  const root = await loadSetting('root')
  if (!root) return undefined
  return exclusive(async () => {
    const updated = await loadSetting('directories')
    if (updated) return updated
    const id = crypto.randomUUID()
    const entries = [{ id, handle: root }]
    const previous = await loadSetting('handles')
    if (previous) await saveDirectoryHandles(id, previous)
    const migrated = { activeId: id, entries }
    await saveSetting('directories', migrated)
    return migrated
  })
}

let initializing: Promise<void> | undefined
export function initialize() {
  return initializing ??= (async () => {
    try {
      const [registry, indexFolder, theme, layout] = await Promise.all([
        loadDirectoryRegistry(), loadSetting('indexFolder'), loadSetting('theme'), loadSetting('layout'),
      ])
      const active = registry?.entries.find(entry => entry.id === registry.activeId)
      const root = active?.handle
      if (active) handles = await loadDirectoryHandles(active.id) ?? Object.create(null)
      update({ root, indexFolder, importedDirectories: registry?.entries ?? [], activeRootId: active?.id ?? '',
        theme: theme ?? 'light', layout: layout ?? 'grid' })
      if (root && await root.queryPermission({ mode: 'readwrite' }) === 'granted') await refresh()
    } catch (error) { report(error) }
    finally { update({ ready: true }) }
  })()
}
