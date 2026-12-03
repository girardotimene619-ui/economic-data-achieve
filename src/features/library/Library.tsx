import { useState, type FormEvent, type ReactNode } from 'react'
import { BarChart3, Database, ExternalLink, FileSpreadsheet, FileText, Filter, Folder, Info, LayoutGrid, List, Pencil, Plus, Star, Tag, X } from 'lucide-react'
import { Breadcrumb, ConnectPanel } from '../../components/shell'
import { Button, PanelTitle } from '../../components/ui'
import { basename, extension, fileSize, isUnder, parent, saveSetting } from '../../services/filesystem/local'
import { availableDatasetPaths, fields, newDataset, ownerOf, transferFile, type Dataset, type MetadataField } from '../../services/metadata'
import { allowSwitch, mutate, report, selectFile, update, useArchive } from '../../stores/archive'

const compare = new Intl.Collator('zh-CN', { numeric: true }).compare
const date = (time: number) => time ? new Intl.DateTimeFormat('sv-SE').format(time) : '—'
const pageSize = 48
export const edit = (id: string, change: (item: Dataset) => Dataset) =>
  mutate(archive => ({ ...archive, datasets: archive.datasets.map(item => item.id === id ? change(item) : item) }))

function Favorite({ item }: { item: Dataset }) {
  return <Button variant="ghost" aria-label={item.favorite ? '取消收藏' : '收藏资料'} aria-pressed={item.favorite}
    className={item.favorite ? 'favorite-on' : 'favorite'} onClick={() => void edit(item.id, dataset => ({ ...dataset, favorite: !dataset.favorite }))}><Star size={18} /></Button>
}

export function Library({ preview }: { preview?: (item: Dataset) => ReactNode }) {
  const state = useArchive()
  const { archive, files, dirs, activeView, fileStatus, browseDirectory, selectedDatasetId, selectedFileId, detail, layout, permission, query, tag, visit, select } = state
  const [sort, setSort] = useState('recent')
  const [filterOpen, setFilterOpen] = useState(false)
  const [pagination, setPagination] = useState<{ scope: string; page: number }>()
  const directory = activeView === 'directory' ? browseDirectory : ''
  const children = dirs.filter(path => path && parent(path) === directory)
  const entries = archive.datasets.map(item => ({ item, paths: availableDatasetPaths(item, files) }))
  const available = entries.filter(entry => entry.paths.length > 0)
  const source = fileStatus === 'available' ? available : entries.filter(entry => entry.paths.length === 0)
  const selected = source.find(({ item }) => item.id === selectedDatasetId)?.item
  const tags = [...new Set(source.flatMap(({ item }) => item.tags))].sort(compare)
  const term = query.trim().toLocaleLowerCase()
  const modified = (paths: string[]) => paths.reduce((latest, path) => Math.max(latest, files[path].modified), 0)
  const matching = (entry: typeof entries[number], location: string, tagFilter = tag) => {
    const { item } = entry
    const paths = entry.paths.length ? entry.paths : item.paths
    return (activeView !== 'favorites' || item.favorite) && (activeView !== 'tags' || item.tags.length > 0) &&
      (!tagFilter || item.tags.includes(tagFilter)) && (!location || paths.some(path => isUnder(path, location))) &&
      (!term || [item.title, ...paths, ...item.tags, ...Object.values(item.metadata)].some(value => value.toLocaleLowerCase().includes(term)))
  }
  const items = source.filter(entry => matching(entry, directory)).sort((a, b) => {
    const byTitle = compare(a.item.title, b.item.title)
    if (sort === 'name') return byTitle
    const delta = modified(b.paths) - modified(a.paths)
    return (sort === 'oldest' ? -delta : delta) || byTitle
  })
  const pageCount = Math.ceil(items.length / pageSize)
  const pageScope = JSON.stringify([state.activeRootId, activeView, directory, fileStatus, tag, term, sort, selectedDatasetId])
  const selectedIndex = items.findIndex(({ item }) => item.id === selectedDatasetId)
  const defaultPage = selectedIndex < 0 ? 0 : Math.floor(selectedIndex / pageSize)
  const currentPage = Math.min(Math.max(0, pageCount - 1), pagination?.scope === pageScope ? pagination.page : defaultPage)
  const setPage = (page: number) => setPagination({ scope: pageScope, page })
  const heading = activeView === 'directory' ? basename(directory) || state.root?.name || '本地文件夹' :
    activeView === 'favorites' ? '收藏' : activeView === 'tags' ? '标签' : '全部资料'
  if (!permission) return <main className="panel library-main"><ConnectPanel /></main>
  return <div className={'library-layout ' + (detail && selected ? 'with-detail' : '')}>
    <main className="panel library-main">
      <Breadcrumb file={selected ? selectedFileId : ''} directory={directory} />
      <div className="library-heading">
        <div className="headline-icon"><BarChart3 size={28} /></div><h1>{heading}</h1>
        <div className="segmented">{(['grid', 'list'] as const).map(mode => <Button key={mode} variant={mode === layout ? 'active' : 'ghost'} aria-label={mode === 'grid' ? '网格视图' : '列表视图'}
          aria-pressed={mode === layout} onClick={() => { update({ layout: mode }); void saveSetting('layout', mode).catch(report) }}>{mode === 'grid' ? <LayoutGrid /> : <List />}</Button>)}</div>
      </div>
      <div className="library-filters">
        <div className="pills">
          <Button variant={!tag && fileStatus === 'available' ? 'active' : 'outline'} onClick={() => update({ tag: '', fileStatus: 'available' })}>全部 <small>{available.filter(entry => matching(entry, directory, '')).length}</small></Button>
          {activeView !== 'favorites' && activeView !== 'tags' && children.slice(0, 12).map(path => <Button key={path} onClick={() => visit('directory', path)}>{basename(path)} <small>{available.filter(entry => matching(entry, path, '')).length}</small></Button>)}
          {activeView === 'tags' && tags.map(value => <Button key={value} variant={tag === value ? 'active' : 'outline'} onClick={() => update({ tag: tag === value ? '' : value })}>{value}</Button>)}
        </div>
        <label className="sort"><span>排序</span><select aria-label="排序" value={sort} onChange={event => setSort(event.target.value)}><option value="recent">更新时间 ↓</option><option value="oldest">更新时间 ↑</option><option value="name">标题</option></select></label>
        <Button variant={filterOpen || fileStatus === 'missing' ? 'active' : 'outline'} aria-expanded={filterOpen} onClick={() => setFilterOpen(!filterOpen)}><Filter size={16} />筛选</Button>
      </div>
      {filterOpen && <div className="filter-row">
        {children.length > 0 && <label>子目录<select value="" onChange={event => visit('directory', event.target.value)}><option value="">当前目录</option>{children.map(path => <option key={path} value={path}>{basename(path)}</option>)}</select></label>}
        <label>文件状态<select value={fileStatus} onChange={event => update({ fileStatus: event.target.value === 'missing' ? 'missing' : 'available', tag: '' })}>
          <option value="available">有可用文件</option><option value="missing">失联资料</option>
        </select></label>
        <label>标签<select value={tag} onChange={event => update({ tag: event.target.value })}><option value="">全部</option>{tags.map(value => <option key={value}>{value}</option>)}</select></label>
      </div>}
      {items.length ? <div className={'dataset-cards ' + layout}>
        {items.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({ item, paths }) => {
          return <article key={item.id} className={'dataset-card ' + (item.id === selectedDatasetId ? 'card-selected' : '')}>
            <button className="card-body" onClick={() => select(item.id)} title={item.title}>
              <strong>{item.title}</strong>
              <span><Folder size={17} />{paths.length} 个文件 <i>·</i> {date(modified(paths))}{item.missing?.length ? <em>有失联文件</em> : null}</span>
            </button>
            <Favorite item={item} />
          </article>
        })}
      </div> : <div className="empty-state compact"><div className="empty-icon"><Database size={28} /></div>
        <h2>{term || tag ? '没有匹配的资料' : fileStatus === 'missing' ? '没有失联资料' : '这里还没有资料'}</h2>
        {fileStatus === 'available' && <p>{term || tag ? '试试其他关键词或清除筛选。' : '通过系统文件管理器整理文件后，刷新目录即可查看。'}</p>}
      </div>}
      {pageCount > 1 && <nav className="library-pagination" aria-label="资料分页">
        <Button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button>
        <span role="status">第 {currentPage + 1} / {pageCount} 页</span>
        <Button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button>
      </nav>}
    </main>
    {detail && selected && <Details key={selected.id} item={selected} preview={preview?.(selected)} />}
  </div>
}

function Editable({ label, value, onSave, type = 'text', options, children }: {
  label: string; value: string; onSave: (value: string) => Promise<boolean>; type?: string; options?: string[]; children?: ReactNode
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (draft === null || saving) return
    setSaving(true)
    if (await onSave(draft.trim())) setDraft(null)
    setSaving(false)
  }
  return <div className={'editable ' + (type === 'textarea' ? 'editable-large' : '')}>
    <span className="field-label">{label}</span>
    {draft === null ? <>
      <div className={'value ' + (!value ? 'muted' : '')}>{children ?? (value || '—')}</div>
      <Button variant="ghost" aria-label={'编辑' + label} onClick={() => setDraft(value)}><Pencil size={14} /></Button>
    </> : <form onSubmit={event => void submit(event)}>
      {options ? <select autoFocus aria-label={label} value={draft} onChange={event => setDraft(event.target.value)}><option value="">请选择</option>{[...new Set([...options, ...(value ? [value] : [])])].map(option => <option key={option}>{option}</option>)}</select> :
        type === 'textarea' ? <textarea autoFocus aria-label={label} value={draft} onChange={event => setDraft(event.target.value)} /> :
          <input autoFocus aria-label={label} required={label === '展示标题'} type={type} value={draft} onChange={event => setDraft(event.target.value)} />}
      <div><Button variant="default" disabled={saving}>保存</Button><Button type="button" disabled={saving} onClick={() => setDraft(null)}>取消</Button></div>
    </form>}
  </div>
}

function Details({ item, preview }: { item: Dataset; preview?: ReactNode }) {
  const { files, archive, selectedFileId, select, navigate } = useArchive()
  const paths = availableDatasetPaths(item, files)
  const [tab, setTab] = useState(paths.length ? 'info' : 'files')
  const [tag, setTag] = useState('')
  const [related, setRelated] = useState('')
  const [linkPath, setLinkPath] = useState('')
  const [replace, setReplace] = useState('')
  const formats = [...new Set(paths.map(extension).filter(Boolean))]
  const count = paths.length
  const link = item.metadata.link ?? ''
  const official = /^https?:\/\//i.test(link)
  const ownedPaths = new Set(paths)
  const candidates = tab === 'files' ? Object.keys(files).filter(path => !ownedPaths.has(path)).sort(compare) : []
  function meta(key: MetadataField, type?: string, options?: string[]) {
    return <Editable key={key} label={fields[key]} value={item.metadata[key] ?? ''} onSave={value => edit(item.id, dataset => ({ ...dataset, metadata: { ...dataset.metadata, [key]: value } }))} type={type} options={options}>
      {key === 'link' && official ? <a href={link} target="_blank" rel="noreferrer">{link}<ExternalLink size={13} /></a> : undefined}
    </Editable>
  }
  async function addTag(event: FormEvent) {
    event.preventDefault()
    const value = tag.trim()
    if (value && await edit(item.id, dataset => ({ ...dataset, tags: [...new Set([...dataset.tags, value])] }))) setTag('')
  }
  async function linkFile() {
    const owner = ownerOf(archive, linkPath)
    if (!linkPath || !window.confirm(owner?.paths.length === 1
      ? `将文件从「${owner.title}」转入当前资料？原条目及其独立元数据将移除。`
      : `将「${linkPath}」归入当前资料？物理文件路径保持原样。`)) return
    if (await mutate(current => {
      const latest = ownerOf(current, linkPath)
      const target = current.datasets.find(dataset => dataset.id === item.id)
      if (!latest || !target || latest.id !== owner?.id || latest.paths.length !== owner.paths.length ||
        (replace && !target.missing?.includes(replace))) throw new Error('文件归属已变化，请检查后重试。')
      return transferFile(current, item.id, linkPath, replace || undefined)
    })) {
      select(item.id, linkPath)
      setLinkPath('')
      setReplace('')
    }
  }
  async function detach(path: string) {
    if (!allowSwitch() || !window.confirm('解除后，该文件将成为独立资料条目。要继续吗？')) return
    await mutate(current => {
      const dataset = ownerOf(current, path)
      if (dataset?.id !== item.id || dataset.paths.length < 2) throw new Error('文件归属已变化，请检查后重试。')
      const paths = dataset.paths.filter(value => value !== path)
      const primary = dataset.primary === path ? paths.find(value => !dataset.missing?.includes(value)) ?? paths[0] : dataset.primary
      return { ...current, datasets: [...current.datasets.map(value => value.id === item.id
        ? { ...value, paths, primary, chart: value.chart?.path === path ? undefined : value.chart } : value), newDataset(path)] }
    })
  }
  return <aside className="panel detail" aria-label="资料详情">
    <div className="detail-heading"><h2>{item.title}</h2><Button variant="ghost" aria-label="关闭详情" onClick={() => update({ detail: false })}><X size={19} /></Button></div>
    <div className="detail-star"><Favorite item={item} /></div>
    <div className="tabs" role="tablist" aria-label="资料详情栏目">
      {[['info', '资料信息'], ['files', `文件列表 (${count})`], ['notes', '备注与关联']].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {tab === 'info' && <>
      <PanelTitle icon={<Info size={17} />}>基本信息</PanelTitle>
      <Editable label="展示标题" value={item.title} onSave={value => value ? edit(item.id, dataset => ({ ...dataset, title: value })) : Promise.resolve(false)} />
      {meta('source')}{meta('range')}{meta('frequency', 'text', ['年度', '季度', '月度', '周度', '日度', '不定期'])}
      <div className="editable"><span>数据格式</span><div className="value chips">{formats.length ? formats.map(format => <span key={format}>{format}</span>) : '—'}</div></div>
      {meta('acquired', 'date')}{meta('link', 'url')}
      <PanelTitle icon={<FileText size={17} />}>内容简介</PanelTitle>{meta('description', 'textarea')}
      <PanelTitle icon={<Tag size={18} />}>标签</PanelTitle>
      <div className="tags">
        {item.tags.map(value => <span className="tag-pill" key={value}>{value}<button aria-label={'移除标签 ' + value} onClick={() => void edit(item.id, dataset => ({ ...dataset, tags: dataset.tags.filter(tag => tag !== value) }))}><X size={12} /></button></span>)}
        <form onSubmit={event => void addTag(event)}><input aria-label="新增标签" placeholder="添加标签…" value={tag} onChange={event => setTag(event.target.value)} /><Button variant="ghost" aria-label="添加标签" disabled={!tag.trim()}><Plus size={15} /></Button></form>
      </div>
      <PanelTitle icon={<BarChart3 size={17} />}>数据预览</PanelTitle>
      {preview ?? <p className="muted">请选择表格文件。</p>}
    </>}
    {tab === 'files' && <>
      <div className="file-list">
        {item.paths.map(path => {
          const file = item.missing?.includes(path) ? undefined : files[path]
          return <div key={path} className={'attached-file ' + (file && selectedFileId === path ? 'card-selected' : '')}>
            <button className="attached-name" disabled={!file} onClick={() => selectFile(path)}><FileSpreadsheet size={19} /><span><strong>{basename(path)}</strong><small>{path}{file ? ' · ' + fileSize(file.size) : ' · 文件失联'}</small></span></button>
            {item.primary === path ? <span className="tag-pill">主要文件</span> : file && <Button onClick={() => void edit(item.id, dataset => ({ ...dataset, primary: path }))}>设为主要</Button>}
            {file && item.paths.length > 1 && <Button aria-label={'解除关联 ' + basename(path)} onClick={() => void detach(path)}><X size={14} /></Button>}
          </div>
        })}
      </div>
      <PanelTitle icon={<Plus size={17} />}>关联目录中的文件</PanelTitle>
      {item.missing?.length ? <label className="stack">替换失联路径<select value={replace} onChange={event => setReplace(event.target.value)}><option value="">仅添加文件</option>{item.missing.map(path => <option key={path}>{path}</option>)}</select></label> : null}
      <div className="inline-form"><select aria-label="选择要关联的文件" value={linkPath} onChange={event => setLinkPath(event.target.value)}><option value="">请选择文件</option>{candidates.map(path => <option key={path}>{path}</option>)}</select><Button disabled={!linkPath} onClick={() => void linkFile()}>{replace ? '重新关联' : '关联文件'}</Button></div>
      <Button disabled={!selectedFileId || !files[selectedFileId] || item.missing?.includes(selectedFileId)} onClick={() => navigate('cleaning')}>在数据清洗中打开</Button>
    </>}
    {tab === 'notes' && <>
      <PanelTitle icon={<FileText size={17} />}>备注</PanelTitle>{meta('notes', 'textarea')}
      <PanelTitle icon={<Plus size={17} />}>关联资料</PanelTitle>
      {item.related.map(id => {
        const target = archive.datasets.find(dataset => dataset.id === id)
        return target && <div className="related-item" key={id}><Button variant="ghost" onClick={() => select(id)}>{target.title}</Button><Button variant="ghost" aria-label={'移除关联 ' + target.title} onClick={() => void edit(item.id, dataset => ({ ...dataset, related: dataset.related.filter(value => value !== id) }))}><X size={14} /></Button></div>
      })}
      <div className="inline-form"><select aria-label="选择关联资料" value={related} onChange={event => setRelated(event.target.value)}><option value="">请选择资料</option>{archive.datasets.filter(dataset => dataset.id !== item.id && !item.related.includes(dataset.id)).sort((a, b) => compare(a.title, b.title)).map(dataset => <option key={dataset.id} value={dataset.id}>{dataset.title}</option>)}</select>
        <Button disabled={!related} onClick={() => { void edit(item.id, dataset => ({ ...dataset, related: [...new Set([...dataset.related, related])] })).then(ok => { if (ok) setRelated('') }) }}>关联</Button></div>
    </>}
  </aside>
}
