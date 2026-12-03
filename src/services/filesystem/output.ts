import { basename, directoryAt, extension, fileIfPresent, INTERNAL, writeFile, type LocalFile } from './local'

export type CollisionChoice = 'overwrite' | 'version'
export interface OutputTarget {
  directory: FileSystemDirectoryHandle
  name: string
  conflict?: FileSystemFileHandle
  original?: File
}

export function outputFormat(source: string): 'xlsx' | 'csv' {
  return extension(source) === 'CSV' ? 'csv' : 'xlsx'
}

export async function outputDirectory(root: FileSystemDirectoryHandle, target: string) {
  if (target && target.split('/').some(part => !part || part === '.' || part === '..' || part === INTERNAL)) throw new Error('保存位置必须在当前授权根目录中。')
  if (await root.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new DOMException('Permission required', 'NotAllowedError')
  const directory = await directoryAt(root, target)
  if (await directory.queryPermission({ mode: 'readwrite' }) !== 'granted') throw new DOMException('Permission required', 'NotAllowedError')
  return directory
}

async function entryAt(directory: FileSystemDirectoryHandle, name: string) {
  try { return await fileIfPresent(directory, name) }
  catch (error) {
    if (error instanceof DOMException && error.name === 'TypeMismatchError') throw new Error('输出文件名已被同名文件夹占用，请选择其他保存目录。')
    throw error
  }
}

export async function inspectOutput(root: FileSystemDirectoryHandle, target: string, source: LocalFile): Promise<OutputTarget> {
  const directory = await outputDirectory(root, target)
  const name = basename(source.path).replace(/\.[^.]+$/, '') + '_cleaned.' + outputFormat(source.path)
  const conflict = await entryAt(directory, name)
  return { directory, name, conflict, original: await conflict?.getFile() }
}

export async function writeOutput(target: OutputTarget, source: LocalFile, contents: Blob, choice?: CollisionChoice) {
  const sourceFile = await source.handle.getFile()
  if (sourceFile.lastModified !== source.modified || sourceFile.size !== source.size) throw new Error('源文件已修改，请刷新目录后重新预览。')
  let name = target.name
  let existing = await entryAt(target.directory, name)
  if (choice === 'version') {
    for (let version = 2; existing; version++) {
      name = target.name.replace(/(\.[^.]+)$/, `_${version}$1`)
      try { existing = await fileIfPresent(target.directory, name) }
      catch (error) {
        if (!(error instanceof DOMException && error.name === 'TypeMismatchError')) throw error
      }
    }
  } else if (existing) {
    if (choice !== 'overwrite' || !target.conflict || !await target.conflict.isSameEntry(existing)) throw new Error('同名文件已变化，请重新执行以确认。')
    const current = await existing.getFile()
    if (current.lastModified !== target.original?.lastModified || current.size !== target.original.size) throw new Error('同名文件在确认期间已修改，请重新执行。')
  }
  const handle = existing ?? await target.directory.getFileHandle(name, { create: true })
  if (await handle.isSameEntry(source.handle)) throw new Error('输出与源文件指向同一个文件，保存已停止。')
  await writeFile(handle, contents)
  return name
}
