export const INTERNAL = '.economic-archive'
export const parent = (path: string) => path.split('/').slice(0, -1).join('/')
export const basename = (path: string) => path.split('/').at(-1) ?? ''
export const extension = (name: string) => /\.([^./]+)$/.exec(name)?.[1]?.toUpperCase() ?? ''
export const isUnder = (path: string, directory: string) => !directory || path.startsWith(directory + '/')
const internalNames = new Set([INTERNAL, 'node_modules', '.git'])
export const excludedFromScan = (path: string) => path.split('/').some(part => internalNames.has(part.toLowerCase()))

export interface LocalFile {
  path: string
  name: string
  size: number
  modified: number
  handle: FileSystemFileHandle
}

export interface Snapshot {
  files: Record<string, LocalFile>
  dirs: string[]
}

export async function scan(root: FileSystemDirectoryHandle): Promise<Snapshot> {
  const files: Record<string, LocalFile> = Object.create(null)
  const dirs = ['']
  async function visit(directory: FileSystemDirectoryHandle, prefix: string) {
    let reads: Promise<void>[] = []
    async function inspect(entry: FileSystemFileHandle, path: string) {
      try {
        const file = await entry.getFile()
        files[path] = { path, name: entry.name, size: file.size, modified: file.lastModified, handle: entry }
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    }
    for await (const entry of directory.values()) {
      if (internalNames.has(entry.name.toLowerCase())) continue
      const path = prefix ? prefix + '/' + entry.name : entry.name
      if (entry.kind === 'directory') {
        await flush()
        try {
          await visit(entry, path)
          dirs.push(path)
        } catch (error) {
          if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
        }
      } else {
        // Observe rejection while directory enumeration is still in progress.
        const read = inspect(entry, path)
        void read.catch(() => {})
        reads.push(read)
        if (reads.length === 24) await flush()
      }
    }
    await flush()

    async function flush() {
      const batch = reads
      reads = []
      await Promise.all(batch)
    }
  }
  await visit(root, '')
  return { files, dirs: dirs.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })) }
}

export async function directoryAt(root: FileSystemDirectoryHandle, path: string) {
  let directory = root
  for (const part of path.split('/').filter(Boolean)) directory = await directory.getDirectoryHandle(part)
  return directory
}

export async function fileIfPresent(directory: FileSystemDirectoryHandle, name: string) {
  try {
    return await directory.getFileHandle(name)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined
    throw error
  }
}

export async function directoryIfPresent(directory: FileSystemDirectoryHandle, name: string) {
  try {
    return await directory.getDirectoryHandle(name)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined
    throw error
  }
}

export async function writeFile(handle: FileSystemFileHandle, data: FileSystemWriteChunkType) {
  const stream = await handle.createWritable()
  try {
    await stream.write(data)
    await stream.close()
  } catch (error) {
    await stream.abort().catch(() => {})
    throw error
  }
}

export function message(error: unknown) {
  if (error instanceof DOMException) {
    if (['NotAllowedError', 'SecurityError'].includes(error.name)) return '本地目录权限无效，请在设置中重新授权。'
    if (error.name === 'NotFoundError') return '文件或目录已移走或删除，请刷新资料库。'
  }
  return error instanceof Error ? error.message : String(error)
}

export function fileSize(size: number) {
  if (size < 1024) return size + ' B'
  if (size < 1024 ** 2) return (size / 1024).toFixed(1) + ' KB'
  return (size / 1024 ** 2).toFixed(1) + ' MB'
}

export interface ImportedDirectory {
  id: string
  handle: FileSystemDirectoryHandle
}

export interface DirectoryRegistry {
  activeId: string
  entries: ImportedDirectory[]
  // Keep the handle solely to match the same directory if the user imports it again.
  detached?: ImportedDirectory[]
}

export interface BrowserSettings {
  directories?: DirectoryRegistry
  indexFolder?: FileSystemDirectoryHandle
  // Previous versions stored the active directory and its handles as separate settings.
  root?: FileSystemDirectoryHandle
  handles?: Record<string, FileSystemFileHandle>
  theme?: 'light' | 'dark'
  layout?: 'grid' | 'list'
}

export async function settingsOperation<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('economic-archive', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('settings')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('settings', mode)
      const request = run(transaction.objectStore('settings'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export const loadSetting = <K extends keyof BrowserSettings>(key: K) =>
  settingsOperation<BrowserSettings[K]>('readonly', store => store.get(key))
export const saveSetting = <K extends keyof BrowserSettings>(key: K, value: BrowserSettings[K]) =>
  settingsOperation('readwrite', store => store.put(value, key))

export const loadDirectoryHandles = (id: string) =>
  settingsOperation<BrowserSettings['handles']>('readonly', store => store.get('file-handles:' + id))
export const saveDirectoryHandles = (id: string, handles: NonNullable<BrowserSettings['handles']>) =>
  settingsOperation('readwrite', store => store.put(handles, 'file-handles:' + id))
