import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Info, X } from 'lucide-react'
import { Topbar, Sidebar, useShell } from '../components/shell'
import { Button } from '../components/ui'
import { Library } from '../features/library/Library'
import { Cleaning } from '../features/cleaning/Cleaning'
import { useTable } from '../services/tabular/useTable'
const Analysis = lazy(() => import('../features/analysis/Analysis'))
const Preview = lazy(() => import('../features/library/Preview').then(module => ({ default: module.Preview })))
import { useArchive, update } from '../stores/archive'
import '../styles/app.css'

function App() {
  useShell()
  const { error, page, permission, files, selectedFileId, selectedDatasetId, archive } = useArchive()
  const item = archive.datasets.find(dataset => dataset.id === selectedDatasetId)
  const local = permission && item && !item.missing?.includes(selectedFileId) ? files[selectedFileId] : undefined
  const session = useTable(local)
  const [openedAnalysis, rememberAnalysis] = useState(page === 'analysis')
  useEffect(() => { if (page === 'analysis') rememberAnalysis(true) }, [page])
  return <><Topbar /><div className="workspace"><Sidebar /><div className="page-content">
    {page === 'library' && <Library preview={item => <Suspense fallback={<p className="muted">正在加载图表…</p>}><Preview item={item} session={session} /></Suspense>} />}
    <div hidden={page !== 'cleaning'}><Cleaning session={session} /></div>
    {(openedAnalysis || page === 'analysis') && <div hidden={page !== 'analysis'}>
      <Suspense fallback={<p className="muted">正在载入数据分析…</p>}><Analysis file={local} active={page === 'analysis'} /></Suspense>
    </div>}
  </div></div>
    {error && <div className="notice" role="alert"><Info size={18} />{error}<Button variant="ghost" aria-label="关闭通知" onClick={() => update({ error: '' })}><X size={16} /></Button></div>}
  </>
}
createRoot(document.getElementById('root')!).render(<App />)
