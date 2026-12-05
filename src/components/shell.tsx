import { useEffect, useRef, useState } from 'react'
import { ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, Database, FileSpreadsheet, Folder, FolderInput, FolderOpen, Home, Moon, RefreshCw, Search, Settings, Star, Sun, Tag, WandSparkles, X } from 'lucide-react'
import { basename, isUnder, parent, saveSetting } from '../services/filesystem/local'
import { availableDatasetPaths, ownerOf } from '../services/metadata'
import { atPage, initialize, refresh, removeImportedDirectories, report, requestRoot, selectFile, selectIndexFolder, update, useArchive } from '../stores/archive'
import { Button } from './ui'

export function Topbar() {
  const { page, navigate, theme, query, root, indexFolder, permission, ready, busy, executing } = useArchive()
  const [settings, setSettings] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        search.current?.focus()
      }
      if (event.key === 'Escape') setSettings(false)
    }
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [])
  return <header className="topbar">
    <div className="brand"><Database size={34} /><div><strong>经济数据资料库</strong><small>Economic Data Archive</small></div></div>
    <nav aria-label="页面">
      <Button variant={page === 'library' ? 'active' : 'ghost'} onClick={() => navigate('library')}><Database size={19} />资料库</Button>
      <Button variant={page === 'cleaning' ? 'active' : 'ghost'} onClick={() => navigate('cleaning')}><WandSparkles size={19} />数据清洗</Button>
      <Button variant={page === 'analysis' ? 'active' : 'ghost'} onClick={() => navigate('analysis')}><ChartNoAxesColumnIncreasing size={19} />数据分析</Button>
    </nav>
    <form className="top-search" onSubmit={event => { event.preventDefault(); navigate('library'); useArchive.getState().visit('all') }}>
      <Search size={17} /><input ref={search} aria-label="搜索资料" placeholder="搜索文件、资料、标签…" value={query} onChange={event => update({ query: event.target.value })} />
      {query ? <Button type="button" variant="ghost" aria-label="清除搜索" onClick={() => update({ query: '' })}><X size={15} /></Button> : <kbd>Ctrl K</kbd>}
    </form>
    <div className="top-tools">
      <Button variant="ghost" aria-label="切换主题" onClick={() => {
        const next = theme === 'light' ? 'dark' : 'light'
        update({ theme: next })
        void saveSetting('theme', next).catch(report)
      }}>{theme === 'light' ? <Sun /> : <Moon />}</Button>
      <Button variant={settings ? 'active' : 'ghost'} aria-label="设置" aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings /></Button>
    </div>
    {settings && <section className="settings panel" aria-label="目录设置">
      <div className="between"><strong>本地目录设置</strong><Button variant="ghost" aria-label="关闭设置" onClick={() => setSettings(false)}><X size={16} /></Button></div>
      <p>{root?.name ?? '尚未选择目录'}</p>
      {root && !permission && <Button disabled={busy} onClick={() => void requestRoot(false)}>重新授权</Button>}
      {permission && <Button disabled={busy || executing} onClick={() => void refresh()}><RefreshCw size={16} />刷新目录</Button>}
      <div className="index-settings">
        <strong>索引保存位置</strong>
        <p>{indexFolder ? indexFolder.name + '/.economic-archive/' : '当前保存在浏览器中'}</p>
        <Button disabled={!ready || busy || executing} onClick={() => void selectIndexFolder()}><FolderOpen size={16} />选择项目索引文件夹</Button>
      </div>
    </section>}
  </header>
}

export function Sidebar() {
  const { archive, files, dirs, importedDirectories, activeRootId, rootRevision, permission, ready, busy, executing, activeView,
    browseDirectory, selectedFileId, selectedDatasetId, visit } = useArchive()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [treeLimits, setTreeLimits] = useState<Record<string, number>>({})
  const [showRoot, setShowRoot] = useState(true)
  const selected = selectedFileId && ownerOf(archive, selectedFileId)?.id === selectedDatasetId ? selectedFileId : ''
  useEffect(() => {
    setExpanded({})
    setTreeLimits({})
    setShowRoot(true)
  }, [rootRevision])
  useEffect(() => {
    if (!selected) return
    const ancestors: Record<string, boolean> = {}
    for (let path = parent(selected); path; path = parent(path)) ancestors[path] = true
    setExpanded(previous => ({ ...previous, ...ancestors }))
    setShowRoot(true)
  }, [selected])
  const listed = archive.datasets.filter(item => availableDatasetPaths(item, files).length)
  const favorites = listed.filter(item => item.favorite).length
  const tags = new Set(listed.flatMap(item => item.tags)).size
  const folders = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  const counts = new Map<string, number>()
  function add(map: Map<string, string[]>, path: string) {
    const prefix = parent(path)
    const group = map.get(prefix)
    if (group) group.push(path)
    else map.set(prefix, [path])
  }
  for (const directory of dirs.slice(1)) add(folders, directory)
  const paths = Object.keys(files).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
  for (const path of paths) {
    add(children, path)
    for (let prefix = parent(path); prefix; prefix = parent(prefix)) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  const directoryNameCounts = new Map<string, number>()
  for (const { handle } of importedDirectories) {
    directoryNameCounts.set(handle.name, (directoryNameCounts.get(handle.name) ?? 0) + 1)
  }
  const directoryNameIndexes = new Map<string, number>()
  function branch(directory: string, depth: number) {
    const childFolders = folders.get(directory) ?? []
    const childFiles = children.get(directory) ?? []
    const limit = treeLimits[directory] ?? 100
    const visibleFolders = childFolders.slice(0, limit)
    const relevantFolder = childFolders.find(path => isUnder(selected, path) || isUnder(browseDirectory, path) || browseDirectory === path)
    if (relevantFolder && !visibleFolders.includes(relevantFolder)) visibleFolders.push(relevantFolder)
    const visibleFiles = childFiles.slice(0, limit)
    if (selected && childFiles.includes(selected) && !visibleFiles.includes(selected)) visibleFiles.push(selected)
    return <>
      {visibleFolders.map(path => {
        const open = expanded[path] ?? (isUnder(selected, path) || isUnder(browseDirectory, path) || browseDirectory === path)
        return <div key={path}>
          <div className={'tree-row ' + (activeView === 'directory' && browseDirectory === path ? 'current-directory' : '')} style={{ paddingLeft: 3 + depth * 15 }}>
            <button className="tree-toggle" aria-label={(open ? '收起 ' : '展开 ') + basename(path)} onClick={() => setExpanded({ ...expanded, [path]: !open })}>{open ? <ChevronDown /> : <ChevronRight />}</button>
            <button className="tree-entry" onClick={() => { visit('directory', path); setExpanded({ ...expanded, [path]: true }) }}><Folder size={17} /><span title={path}>{basename(path)}</span><small>{counts.get(path) ?? 0}</small></button>
          </div>
          {open && branch(path, depth + 1)}
        </div>
      })}
      {visibleFiles.map(path => <button key={path} className={'tree-file ' + (selected === path ? 'selected-file' : '')} style={{ paddingLeft: 25 + depth * 15 }} title={path} onClick={() => selectFile(path, true)}><FileSpreadsheet size={15} /><span>{basename(path)}</span></button>)}
      {(visibleFolders.length < childFolders.length || visibleFiles.length < childFiles.length) &&
        <Button variant="ghost" onClick={() => setTreeLimits({ ...treeLimits, [directory]: limit + 100 })}>显示更多</Button>}
    </>
  }
  return <aside className="sidebar" aria-label="资料导航">
    <div className="sidebar-global">
      {([{ id: 'all', label: '全部资料', count: listed.length, icon: Database },
        { id: 'favorites', label: '收藏', count: favorites, icon: Star },
        { id: 'tags', label: '标签', count: tags, icon: Tag }] as const).map(({ id, label, count, icon: Icon }) =>
        <button key={id} className={activeView === id ? 'sidebar-active' : ''} onClick={() => { visit(id); useArchive.getState().navigate('library') }}><Icon size={18} />{label}<small>{count}</small></button>)}
    </div>
    <div className="tree-heading">
      <button className="tree-toggle" aria-label={showRoot ? '收起本地文件夹' : '展开本地文件夹'} onClick={() => setShowRoot(!showRoot)}>{showRoot ? <ChevronDown /> : <ChevronRight />}</button>
      <button onClick={() => { visit('directory'); setShowRoot(true) }}>本地文件夹</button>
      {permission && <Button variant="ghost" aria-label="刷新目录" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} /></Button>}
    </div>
    <div className="directory-actions">
      <Button className="import-directory" variant="active" disabled={!ready || busy || executing}
        onClick={() => void requestRoot(true)}><FolderInput size={16} />导入本地目录</Button>
      {importedDirectories.length > 0 && <Button className="clear-directories" variant="ghost"
        aria-label="清空已导入目录" title="清空已导入目录" disabled={!ready || busy || executing}
        onClick={() => void removeImportedDirectories()}>清空</Button>}
    </div>
    {showRoot && <div className="tree">
      {importedDirectories.map(({ id, handle }) => {
        const active = id === activeRootId
        const index = (directoryNameIndexes.get(handle.name) ?? 0) + 1
        directoryNameIndexes.set(handle.name, index)
        const name = (directoryNameCounts.get(handle.name) ?? 0) > 1 ? `${handle.name}（${index}）` : handle.name
        return <div key={id}>
          <div className="imported-directory">
            <button className={'root-name ' + (active && activeView === 'directory' && !browseDirectory ? 'current-directory' : '')}
              aria-current={active || undefined} disabled={busy || executing}
              onClick={() => { if (active && permission) visit('directory'); else void requestRoot(false, id) }}>
              {active && permission ? <FolderOpen size={17} /> : <Folder size={17} />}<span title={name}>{name}</span>
            </button>
            <Button className="remove-directory" variant="ghost" aria-label={`移除目录 ${name}`} title={`移除目录 ${name}`}
              disabled={!ready || busy || executing} onClick={() => void removeImportedDirectories(id)}><X size={15} /></Button>
          </div>
          {active && (permission ? branch('', 0) : <p className="sidebar-empty">需要重新授权</p>)}
        </div>
      })}
      {!importedDirectories.length && <p className="sidebar-empty">尚未连接本地目录</p>}
    </div>}
  </aside>
}

export function Breadcrumb({ file = '', directory }: { file?: string; directory?: string }) {
  const { root, visit, navigate } = useArchive()
  const parts = (file ? parent(file) : directory ?? '').split('/').filter(Boolean)
  const open = (path: string) => { visit('directory', path); navigate('library') }
  return <div className="breadcrumb" aria-label="文件路径">
    <button onClick={() => open('')}><Home size={16} />{root?.name ?? '本地文件夹'}</button>
    {parts.map((name, index) => <span key={index}><ChevronRight size={13} /><button onClick={() => open(parts.slice(0, index + 1).join('/'))}>{name}</button></span>)}
    {file && <span><ChevronRight size={13} /><b>{basename(file)}</b></span>}
  </div>
}

export function ConnectPanel() {
  const { root, importedDirectories, busy, ready } = useArchive()
  return <div className="empty-state">
    <div className="empty-icon"><FolderOpen size={29} /></div>
    <h2>{!ready || busy ? '正在读取本地目录' : root ? '重新授权本地目录' : '选择数据根目录'}</h2>
    <p>{!root && importedDirectories.length ? '从左侧打开已导入的目录，或选择新的本地文件夹。' : '连接本地文件夹，以浏览和管理其中的经济数据。'}</p>
    {ready && !busy && <Button variant="default" onClick={() => void requestRoot(!root)}><FolderOpen size={17} />{root ? '重新授权' : '选择本地文件夹'}</Button>}
  </div>
}

export function useShell() {
  const theme = useArchive(state => state.theme)
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    void initialize()
    const refreshVisible = () => {
      if (useArchive.getState().ready && document.visibilityState === 'visible') void refresh()
    }
    const hash = () => update({ page: atPage() })
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('hashchange', hash)
    return () => {
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
      window.removeEventListener('hashchange', hash)
    }
  }, [])
}
