import { directoryIfPresent, INTERNAL, message, settingsOperation } from '../filesystem/local'
import { emptyArchive, readArchive, saveArchive, type Archive } from './index'

interface CachedArchive {
  archive: Archive
  needsProjectCopy: boolean
}

const permissionWarning = '索引已保存在浏览器，重新授权项目文件夹后可同步。'
const cacheKey = (id: string) => 'catalog:' + id
export const loadArchiveCache = (id: string) =>
  settingsOperation<CachedArchive | undefined>('readonly', store => store.get(cacheKey(id)))

const cacheArchive = (id: string, value: CachedArchive) =>
  settingsOperation('readwrite', store => store.put(value, cacheKey(id)))

async function projectIndex(project: FileSystemDirectoryHandle, id: string) {
  const directory = await directoryIfPresent(project, INTERNAL)
  return directory && directoryIfPresent(directory, id)
}

export async function loadCatalog(id: string, root: FileSystemDirectoryHandle, project?: FileSystemDirectoryHandle) {
  const cached = await loadArchiveCache(id)
  if (cached) {
    if (!project || !cached.needsProjectCopy) return { archive: cached.archive, warning: '', needsSave: false }
    const granted = await project.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') === 'granted'
    return { archive: cached.archive, warning: granted ? '' : permissionWarning, needsSave: granted }
  }
  let warning = ''
  if (project) {
    try {
      if (await project.queryPermission({ mode: 'readwrite' }) === 'granted') {
        const result = await readArchive(await projectIndex(project, id))
        if (result.archive) return { ...result, archive: result.archive, needsSave: true }
      }
    } catch {
      warning = '项目中的索引无法读取。'
    }
  }
  try {
    const legacy = await readArchive(await directoryIfPresent(root, INTERNAL))
    return { archive: legacy.archive ?? emptyArchive(), warning: warning + legacy.warning, needsSave: true }
  } catch {
    return { archive: emptyArchive(), warning: warning + '旧索引和备份无法读取，已按现有文件重新建立索引。', needsSave: true }
  }
}

async function syncProjectCopy(id: string, archive: Archive, project: FileSystemDirectoryHandle) {
  try {
    if (await project.queryPermission({ mode: 'readwrite' }) !== 'granted') return permissionWarning
    const storage = await project.getDirectoryHandle(INTERNAL, { create: true })
    await saveArchive(await storage.getDirectoryHandle(id, { create: true }), archive)
    await cacheArchive(id, { archive, needsProjectCopy: false })
    return ''
  } catch (error) {
    return '索引已保存在浏览器，项目文件夹同步失败。' + message(error)
  }
}

export async function saveCatalog(id: string, archive: Archive, project?: FileSystemDirectoryHandle) {
  await cacheArchive(id, { archive, needsProjectCopy: true })
  return project ? syncProjectCopy(id, archive, project) : ''
}
