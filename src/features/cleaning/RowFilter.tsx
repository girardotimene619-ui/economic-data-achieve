import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { Button } from '../../components/ui'
import type { RowSelection } from '../../engines/cleaning/clean'
import { message } from '../../services/filesystem/local'
import type { TableSession } from '../../services/tabular/useTable'
import type { WorkerTasks } from '../../workers/table.worker'

type RowResults = WorkerTasks['rows']['output']

export function RowFilter({ session, rowCount, selection, onChange, disabled }: {
  session: TableSession
  rowCount: number
  selection: RowSelection | undefined
  onChange: (selection?: RowSelection) => void
  disabled: boolean
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<{ query: string; page: number; data?: RowResults; error?: string }>()
  const current = result?.query === query && result.page === page ? result : undefined
  const pages = result?.query === query ? result.data?.pages ?? 0 : 0
  const rows = current?.data?.rows ?? []
  const mode = selection?.mode ?? 'exclude'
  const indices = new Set(selection?.indices)
  const kept = mode === 'include' ? indices.size : rowCount - indices.size
  const isKept = (index: number) => indices.has(index) === (mode === 'include')
  const keptOnPage = rows.filter(row => isKept(row.index)).length

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      void session.call('rows', { header: session.header, query, page })
        .then(data => { if (active) setResult({ query, page, data }) })
        .catch(error => { if (active) setResult({ query, page, error: message(error) }) })
    }, 120)
    return () => { active = false; window.clearTimeout(timer) }
  }, [session.token, query, page])

  function selectRows(changed: number[], keep: boolean) {
    for (const index of changed) {
      if (keep === (mode === 'include')) indices.add(index)
      else indices.delete(index)
    }
    const count = mode === 'include' ? indices.size : rowCount - indices.size
    onChange(count === rowCount ? undefined : count === 0 ? { mode: 'include', indices: [] } :
      { mode, indices: [...indices].sort((a, b) => a - b) })
  }

  return <fieldset className="row-filter" aria-label="行筛选" disabled={disabled}>
    <legend className="sr-only">行筛选</legend>
    <label className="field-search">
      <Search size={17} /><input aria-label="搜索行" placeholder="搜索内容或 #行号…" value={query}
        onChange={event => { setQuery(event.target.value); setPage(0) }} />
    </label>
    <p className="muted" role="status">保留 {kept} / {rowCount} 行{query.trim() && current?.data ? ` · 匹配 ${current.data.total} 行` : ''}</p>
    <div className="row-filter-actions">
      <Button disabled={kept === rowCount} onClick={() => onChange()}>保留全部</Button>
      <Button disabled={!kept} onClick={() => onChange({ mode: 'include', indices: [] })}>清空选择</Button>
    </div>
    {current?.error ? <p className="form-error" role="alert">{current.error}</p> :
      !current ? <p className="muted" role="status">正在读取行…</p> :
        !rows.length ? <p className="muted">{query.trim() ? '没有匹配的数据行。' : '当前工作表没有数据行。'}</p> :
          <>
            <label className="row-select-page">
              <input type="checkbox" checked={keptOnPage === rows.length}
                ref={input => { if (input) input.indeterminate = keptOnPage > 0 && keptOnPage < rows.length }}
                onChange={event => selectRows(rows.map(row => row.index), event.target.checked)} />保留本页
            </label>
            <div className="field-list row-list" key={page}>
              {rows.map(row => <label key={row.index} title={row.summary || '空行'}>
                <input type="checkbox" checked={isKept(row.index)} aria-label={`保留第 ${row.number} 行`}
                  onChange={event => selectRows([row.index], event.target.checked)} />
                <span className="row-number">第 {row.number} 行</span>
                <span className="row-values">{row.summary || '空行'}</span>
              </label>)}
            </div>
          </>}
    {pages > 1 && <div className="row-filter-pages">
      <Button disabled={page === 0} aria-label="上一页" onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></Button>
      <small>第 {page + 1} / {pages} 页</small>
      <Button disabled={page + 1 >= pages} aria-label="下一页" onClick={() => setPage(page + 1)}><ChevronRight size={16} /></Button>
    </div>}
  </fieldset>
}
