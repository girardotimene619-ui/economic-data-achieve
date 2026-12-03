import { useEffect, useRef, useState } from 'react'
import { message, type LocalFile } from '../filesystem/local'
import { update, useArchive } from '../../stores/archive'
import type { WorkerTasks } from '../../workers/table.worker'
import { supported, type TablePreview } from './table'

class Session {
  private worker = new Worker(new URL('../../workers/table.worker.ts', import.meta.url), { type: 'module' })
  private next = 0
  private jobs = new Map<number, { resolve: (value: never) => void; reject: (reason: Error) => void }>()
  private closed = false

  constructor() {
    this.worker.onmessage = event => {
      const { id, result, error } = event.data
      const job = this.jobs.get(id)
      this.jobs.delete(id)
      if (error) job?.reject(new Error(error))
      else job?.resolve(result as never)
    }
    this.worker.onerror = () => this.close('表格计算失败，无法继续处理此文件。')
  }

  call<K extends keyof WorkerTasks>(method: K, payload: WorkerTasks[K]['input']) {
    return new Promise<WorkerTasks[K]['output']>((resolve, reject) => {
      if (this.closed) {
        reject(new Error('表格会话已结束。'))
        return
      }
      const id = ++this.next
      this.jobs.set(id, { resolve, reject })
      this.worker.postMessage({ id, method, payload })
    })
  }

  close(reason = '表格会话已结束。') {
    this.closed = true
    this.worker.terminate()
    this.jobs.forEach(job => job.reject(new Error(reason)))
    this.jobs.clear()
  }
}

interface OpenState {
  key: string
  sheets: string[]
  error?: string
}
interface LoadedTable {
  token: string
  data?: TablePreview
  error?: string
}

export function useTable(file?: LocalFile) {
  const { activeSheet, header, rootRevision } = useArchive()
  const session = useRef<Session | null>(null)
  const [open, setOpen] = useState<OpenState>()
  const [loaded, setLoaded] = useState<LoadedTable>()
  const valid = !!file && supported(file.name)
  const key = valid ? JSON.stringify([rootRevision, file.path, file.size, file.modified]) : ''

  useEffect(() => {
    setOpen(undefined)
    setLoaded(undefined)
    if (!key || !file) return
    let active = true
    const worker = new Session()
    session.current = worker
    void file.handle.getFile().then(result => {
      if (result.size !== file.size || result.lastModified !== file.modified) throw new Error('源文件已修改，请刷新目录后重新预览。')
      return worker.call('open', result)
    }).then(sheets => {
      if (active) setOpen({ key, sheets })
    }).catch(error => { if (active) setOpen({ key, sheets: [], error: message(error) }) })
    return () => { active = false; session.current = null; worker.close() }
    // The scan refreshes file handles even when identity and content are unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const sheets = open?.key === key ? open.sheets : []
  const sheet = sheets.includes(activeSheet) ? activeSheet : sheets[0] ?? ''
  const token = JSON.stringify([key, sheet, header])
  useEffect(() => {
    if (!sheet || !session.current) return
    if (sheet !== activeSheet) update({ activeSheet: sheet })
    let active = true
    void session.current.call('sheet', { name: sheet, header }).then(data => {
      if (active) setLoaded({ token, data })
    }).catch(error => { if (active) setLoaded({ token, error: message(error) }) })
    return () => { active = false }
  }, [sheet, activeSheet, token, header])

  return {
    key, token, sheets, sheet, header,
    data: loaded?.token === token ? loaded.data : undefined,
    error: (open?.key === key ? open.error ?? (!open.sheets.length ? '文件内没有工作表。' : '') : '') ||
      (loaded?.token === token ? loaded.error ?? '' : ''),
    loading: !!key && (open?.key !== key || (!!sheet && loaded?.token !== token)),
    call<K extends keyof WorkerTasks>(method: K, payload: WorkerTasks[K]['input']) {
      return session.current?.call(method, payload) ?? Promise.reject(new Error('请先读取工作表。'))
    },
  }
}

export type TableSession = ReturnType<typeof useTable>
