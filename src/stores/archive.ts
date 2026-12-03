import { create } from 'zustand'
import { loadSetting, message, parent, saveSetting, type Snapshot } from '../services/filesystem/local'
import { emptyArchive, ownerOf, readArchive, reconcile, saveArchive, type Archive } from '../services/metadata'
import { scan } from '../services/filesystem/local'

type View = 'all' | 'favorites' | 'tags' | 'directory'
type Page = 'library' | 'cleaning'
interface State extends Snapshot {
  root?: FileSystemDirectoryHandle
  rootRevision: number
  permission: boolean
  busy: boolean
  ready: boolean
  error: string
  archive: Archive
  page: Page
  activeView: View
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
const atPage = (): Page => location.hash === '#cleaning' ? 'cleaning' : 'library'
export const useArchive = create<State>((set, get) => ({
  archive: emptyArchive(), files: {}, dirs: [''], rootRevision: 0, permission: false, busy: false, ready: false, error: '',
  page: atPage(), activeView: 'all', browseDirectory: '', selectedDatasetId: '', selectedFileId: '', activeSheet: '',
  header: 0, detail: false, query: '', tag: '', layout: 'grid', theme: 'light', dirty: false, executing: false,
  visit: (activeView, browseDirectory = '') => set({ activeView, browseDirectory, tag: '' }),
  select: (selectedDatasetId, path, inTree) => {
    const state = get()
    const item = state.archive.datasets.find(dataset => dataset.id === selectedDatasetId)
    const selectedFileId = path ?? item?.primary ?? ''
    const changed = selectedFileId !== state.selectedFileId
    if (changed && !allowSwitch()) return
    set({
      selectedDatasetId, selectedFileId, detail: true,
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
function syncSelection(snapshot: Snapshot, archive: Archive) {
  const state = current()
  const dataset = archive.datasets.find(item => item.id === state.selectedDatasetId)
  let selectedFileId = state.selectedFileId
  if (dataset && !dataset.paths.includes(selectedFileId)) selectedFileId = dataset.primary
  if (!dataset) selectedFileId = ''
  let browseDirectory = state.browseDirectory
  while (!snapshot.dirs.includes(browseDirectory) && browseDirectory) browseDirectory = parent(browseDirectory)
  update({ ...snapshot, archive, browseDirectory, selectedDatasetId: dataset?.id ?? '', selectedFileId,
    detail: state.detail && !!dataset, ...(selectedFileId !== state.selectedFileId ? { activeSheet: '', header: 0, dirty: false } : {}) })
}

export async function synchronize(root: FileSystemDirectoryHandle, change?: (archive: Archive) => Archive) {
  if (await root.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new DOMException('Permission required', 'NotAllowedError')
  const { archive, warning } = await readArchive(root)
  const snapshot = await scan(root)
  const scanned = await reconcile(archive, snapshot, handles)
  const next = change ? change(scanned) : scanned
  if (warning || JSON.stringify(next) !== JSON.stringify(archive)) await saveArchive(root, next)
  handles = Object.fromEntries(Object.values(snapshot.files).map(file => [file.path, file.handle]))
  syncSelection(snapshot, next)
  update({ error: warning, permission: true })
  try { await saveSetting('handles', handles) } catch (error) { update({ error: '无法保存局部设置。' + message(error) }) }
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

export async function requestRoot(pick: boolean) {
  if (current().busy || !allowSwitch()) return
  try {
    const old = current().root
    if (pick && !window.showDirectoryPicker) throw new Error('此浏览器不支持目录授权。请使用 Chrome / Edge，并通过 HTTPS 或 localhost 访问。')
    const root = pick ? await window.showDirectoryPicker({ mode: 'readwrite' }) : old
    if (!root) return
    if (await root.requestPermission({ mode: 'readwrite' }) !== 'granted') {
      if (!pick) update({ permission: false })
      throw new Error('尚未获得目录读写权限。')
    }
    update({ busy: true })
    await exclusive(async () => {
      const changed = !old || !await old.isSameEntry(root)
      if (changed) {
        handles = Object.create(null)
        update({ rootRevision: current().rootRevision + 1, files: {}, dirs: [''], archive: emptyArchive(), selectedDatasetId: '', selectedFileId: '', activeSheet: '', header: 0,
          detail: false, dirty: false, activeView: 'all', browseDirectory: '', query: '', tag: '' })
      }
      update({ root, permission: true })
      await synchronize(root)
      await saveSetting('root', root)
    })
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) report(error)
  } finally { update({ busy: false }) }
}

let initializing: Promise<void> | undefined
export function initialize() {
  return initializing ??= (async () => {
    try {
      const [root, previous, theme, layout] = await Promise.all([loadSetting('root'), loadSetting('handles'), loadSetting('theme'), loadSetting('layout')])
      handles = previous ?? Object.create(null)
      update({ root, theme: theme ?? 'light', layout: layout ?? 'grid' })
      if (root && await root.queryPermission({ mode: 'readwrite' }) === 'granted') await refresh()
    } catch (error) { report(error) }
    finally { update({ ready: true }) }
  })()
}
