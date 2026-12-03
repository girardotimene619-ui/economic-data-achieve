import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, Circle, ClipboardCheck, FileSpreadsheet, Focus, Folder, Info, ListChecks, Play, Search } from 'lucide-react'
import { Breadcrumb, ConnectPanel } from '../../components/shell'
import { Button, PanelTitle } from '../../components/ui'
import { DataGrid, TableControls } from '../../components/TableControls'
import { defaultRules, processingOrder, type Rules } from '../../engines/cleaning/clean'
import { extension, fileSize, message, parent } from '../../services/filesystem/local'
import { inspectOutput, outputDirectory, outputFormat, writeOutput, type CollisionChoice, type OutputTarget } from '../../services/filesystem/output'
import type { CleaningRecord } from '../../services/metadata'
import { supported, typeLabels } from '../../services/tabular/table'
import type { TableSession } from '../../services/tabular/useTable'
import { exclusive, report, synchronize, update, useArchive } from '../../stores/archive'
import type { WorkerTasks } from '../../workers/table.worker'
import { RowFilter } from './RowFilter'
import { RuleEditor, RuleSummary } from './RuleEditor'

type Preview = WorkerTasks['clean']['output']
type Status = { kind: 'success' | 'error' | 'pending'; text: string; output?: string; record?: CleaningRecord; savedRules?: Rules }

export function Cleaning({ session }: { session: TableSession }) {
  const { root, permission, selectedDatasetId, selectedFileId, archive, files, dirs, executing, busy, navigate, visit } = useArchive()
  const item = archive.datasets.find(dataset => dataset.id === selectedDatasetId)
  const file = item?.missing?.includes(selectedFileId) ? undefined : files[selectedFileId]
  const [draft, setDraft] = useState<{ token: string; rules: Rules }>()
  const [destination, setDestination] = useState<{ key: string; path: string }>()
  const [encoding, setEncoding] = useState<{ key: string; bom: boolean }>()
  const [fieldSearch, setFieldSearch] = useState('')
  const [scope, setScope] = useState<'columns' | 'rows'>('columns')
  const [preview, setPreview] = useState<{ key: string; value?: Preview; error?: string }>()
  const [targetState, setTargetState] = useState<{ key: string; error?: string }>()
  const [status, setStatus] = useState<{ key: string; value: Status }>()
  const [collision, setCollision] = useState<OutputTarget>()
  const collisionDialog = useRef<HTMLDialogElement>(null)
  const baseline = useRef<Rules>(undefined)
  const resolveChoice = useRef<(choice?: CollisionChoice) => void>(undefined)
  const columns = session.data?.columns
  const defaults = useMemo(() => defaultRules(columns?.map(column => column.id) ?? []), [columns])
  const rules = draft?.token === session.token ? draft.rules : defaults
  const target = destination?.key === session.key ? destination.path : parent(selectedFileId)
  const bom = encoding?.key === session.key ? encoding.bom : false
  const ruleKey = JSON.stringify([session.token, rules])
  const targetKey = JSON.stringify([session.key, target, dirs.includes(target), permission])
  const after = preview?.key === ruleKey ? preview.value : undefined
  const ruleError = preview?.key === ruleKey ? preview.error : undefined
  const targetReady = targetState?.key === targetKey && !targetState.error
  const shownStatus = status?.key === session.key ? status.value : undefined

  useEffect(() => {
    setDraft(undefined)
    baseline.current = undefined
    setFieldSearch('')
    setScope('columns')
    update({ dirty: false })
  }, [session.token])

  useEffect(() => {
    if (!columns) return
    let active = true
    const wait = window.setTimeout(() => {
      void session.call('clean', { rules, header: session.header })
        .then(value => { if (active) setPreview({ key: ruleKey, value }) })
        .catch(error => { if (active) setPreview({ key: ruleKey, error: message(error) }) })
    }, 160)
    return () => { active = false; window.clearTimeout(wait) }
    // The token represents the current worksheet, header and rules.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleKey, columns])

  useEffect(() => {
    if (!root || !file || !permission) return
    let active = true
    void outputDirectory(root, target)
      .then(() => { if (active) setTargetState({ key: targetKey }) })
      .catch(error => { if (active) setTargetState({ key: targetKey, error: message(error) }) })
    return () => { active = false }
    // The target key changes with directory, selected file and permission.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, root])

  useEffect(() => {
    if (collision) collisionDialog.current?.showModal()
    else collisionDialog.current?.close()
  }, [collision])

  const setRules = (next: Rules) => {
    setDraft({ token: session.token, rules: next })
    update({ dirty: JSON.stringify(next) !== JSON.stringify(baseline.current ?? defaults) })
  }

  function choose(choice?: CollisionChoice) {
    resolveChoice.current?.(choice)
    resolveChoice.current = undefined
    setCollision(undefined)
  }

  async function save() {
    if (!root || !file || !session.data || !after || !targetReady || executing || busy || shownStatus?.record) return
    const before: [number, number] = [session.data.rowCount, session.data.columns.length]
    const key = session.key
    update({ executing: true })
    setStatus({ key, value: { kind: 'pending', text: '正在准备清洗结果…' } })
    let record: CleaningRecord | undefined
    try {
      const output = await inspectOutput(root, target, file)
      const choice = output.conflict ? await new Promise<CollisionChoice | undefined>(resolve => {
        resolveChoice.current = resolve
        setCollision(output)
      }) : undefined
      if (output.conflict && !choice) { setStatus(undefined); return }
      const contents = await session.call('export', { rules, header: session.header, format: outputFormat(file.path), bom })
      await exclusive(async () => {
        const currentDirectory = await outputDirectory(root, target)
        if (!await output.directory.isSameEntry(currentDirectory)) throw new Error('保存目录已变化，请重新选择。')
        const name = await writeOutput(output, file, contents, choice)
        const outputPath = target ? target + '/' + name : name
        record = {
          source: file.path, output: outputPath, time: new Date().toISOString(),
          rules: { ...rules, sheet: session.sheet, header: session.header + 1, bom }, before,
          after: [after.preview.rowCount, after.preview.columns.length],
        }
        await synchronize(root, index => ({ ...index, history: [...index.history, record!] }))
        setStatus({ key, value: { kind: 'success', text: '已保存 ' + outputPath, output: outputPath } })
        baseline.current = rules
        update({ dirty: false })
      })
    } catch (error) {
      report(error)
      setStatus({ key, value: { kind: 'error', text: record ? `文件已写入 ${record.output}，索引更新失败。` : message(error), record, savedRules: record ? rules : undefined } })
    } finally { update({ executing: false }) }
  }

  async function retryIndex(record: CleaningRecord) {
    if (!root || executing) return
    update({ executing: true })
    try {
      await exclusive(() => synchronize(root, index => index.history.some(entry =>
        entry.time === record.time && entry.output === record.output) ? index : { ...index, history: [...index.history, record] }))
      setStatus({ key: session.key, value: { kind: 'success', text: '已保存 ' + record.output, output: record.output } })
      baseline.current = shownStatus?.savedRules
      update({ dirty: JSON.stringify(rules) !== JSON.stringify(baseline.current ?? defaults) })
    } catch (error) { report(error) }
    finally { update({ executing: false }) }
  }

  if (!permission) return <main className="panel cleaning-shell"><ConnectPanel /></main>
  if (!file || !supported(file.name)) return <main className="panel cleaning-shell">
    <Breadcrumb file={selectedFileId} />
    <div className="empty-state"><div className="empty-icon"><FileSpreadsheet size={28} /></div><h2>选择数据文件</h2>
      <p>从左侧文件树选择 XLSX、XLS 或 CSV 文件。</p>
      {selectedFileId && <p className="form-error">{file ? '当前文件格式不支持清洗。' : '当前文件已失联，请在资料库中重新关联。'}</p>}
    </div>
  </main>

  const problem = session.error || ruleError || (targetState?.key === targetKey ? targetState.error : '')
  const disabledReason = problem || (busy ? '正在刷新资料索引。' : !targetReady ? '正在验证保存目录。' :
    !after ? '等待清洗预览完成。' : '')
  const stats = after?.stats

  return <main className="panel cleaning-shell">
    <Breadcrumb file={file.path} />
    <div className="clean-heading"><div className="file-format"><FileSpreadsheet size={28} /></div>
      <div><h1>{file.name}</h1><p>{extension(file.name)} · {fileSize(file.size)}{item?.metadata.range ? ' · ' + item.metadata.range : ''}{item?.metadata.source ? ' · 来源：' + item.metadata.source : ''}</p></div>
    </div>
    <div className="clean-grid">
      <section className="panel clean-fields">
        <PanelTitle icon={<ListChecks size={20} />}>文件与字段</PanelTitle>
        <strong className="control-label">数据文件</strong>
        <div className="source-file"><FileSpreadsheet size={23} /><span><strong>{file.name}</strong><small>{fileSize(file.size)}</small></span></div>
        <TableControls session={session} guard disabled={executing} />
        <div className="field-scope" role="group" aria-label="输出范围">
          <Button variant={scope === 'columns' ? 'active' : 'ghost'} aria-pressed={scope === 'columns'} onClick={() => setScope('columns')}>
            字段列表（{columns?.length ?? 0}）
          </Button>
          <Button variant={scope === 'rows' ? 'active' : 'ghost'} aria-pressed={scope === 'rows'} disabled={!session.data} onClick={() => setScope('rows')}>
            行筛选
          </Button>
        </div>
        {session.loading && <p className="muted" role="status">正在读取工作表…</p>}
        {scope === 'columns' && <>
          <label className="field-search"><Search size={17} /><input aria-label="搜索字段" placeholder="搜索字段…" value={fieldSearch} onChange={event => setFieldSearch(event.target.value)} /></label>
          <div className="field-list">{columns?.filter(column => column.label.toLocaleLowerCase().includes(fieldSearch.trim().toLocaleLowerCase())).map(column =>
            <label key={column.id}><input type="checkbox" disabled={executing} checked={rules.columns.includes(column.id)}
              onChange={event => {
                const checked = event.target.checked
                setRules({ ...rules, columns: columns.filter(value => value.id === column.id ? checked : rules.columns.includes(value.id)).map(value => value.id) })
              }} /><span>{column.label}</span><small className="tag-pill">{typeLabels[column.type]}</small></label>)}</div>
        </>}
        {scope === 'rows' && session.data && <RowFilter key={session.token} session={session} rowCount={session.data.rowCount}
          selection={rules.rows} onChange={rows => setRules({ ...rules, rows })} disabled={executing} />}
      </section>
      <section className="panel clean-configuration">
        <PanelTitle icon={<Focus size={20} />}>清洗配置</PanelTitle>
        <RuleEditor fields={columns ?? []} rules={rules} onChange={setRules} disabled={executing} />
        <p className="processing-order">{processingOrder.join(' → ')}</p>
        <div className="comparison">
          <section><div className="between"><h4><FileSpreadsheet size={14} />清洗前数据（前 10 行）</h4>{session.data && <small>共 {session.data.rowCount} 行 × {session.data.columns.length} 列</small>}</div>
            {session.data ? <DataGrid table={session.data} label="清洗前数据" /> : <p className="muted">等待读取工作表。</p>}</section>
          <div className="comparison-arrow"><ArrowRight size={18} /></div>
          <section><div className="between"><h4><FileSpreadsheet size={14} />清洗后数据（前 10 行）</h4>{after && <small>共 {after.preview.rowCount} 行 × {after.preview.columns.length} 列</small>}</div>
            {after ? <DataGrid table={after.preview} label="清洗后数据" /> : <p className={ruleError ? 'form-error' : 'muted'}>{ruleError || '等待清洗预览。'}</p>}</section>
        </div>
        {stats && <p className="rule-impact" role="status">{stats.unselected > 0 && `未勾选 ${stats.unselected} 行 · `}填充 {stats.filled} 个 · 转换 {stats.converted} 个 · 缺失删除 {stats.missingRemoved} 行 · 去重 {stats.duplicateRemoved} 行 · 筛除 {stats.filtered} 行</p>}
      </section>
      <aside className="panel clean-workflow">
        <PanelTitle icon={<Focus size={20} />}>清洗工作流</PanelTitle>
        <ol className="workflow-list">
          <li><CheckCircle2 /><div><strong>1　选择数据文件</strong><p>{file.path}</p></div></li>
          <li>{after ? <CheckCircle2 /> : <Circle />}<div><strong>2　配置清洗规则</strong><RuleSummary rules={rules} fields={columns ?? []} rowCount={session.data?.rowCount ?? 0} /></div></li>
          <li>{shownStatus?.kind === 'success' ? <CheckCircle2 /> : <Circle />}<div><strong>3　执行并保存</strong></div></li>
        </ol>
        <div className="save-directory">
          <label className="stack"><span><Folder size={16} /> 保存目录</span>
            <select value={target} disabled={executing} onChange={event => setDestination({ key: session.key, path: event.target.value })}>
              {!dirs.includes(target) && <option value={target}>目录已失联</option>}
              {dirs.map(path => <option key={path} value={path}>{root?.name}{path ? '/' + path : ''}</option>)}</select>
          </label>
          {outputFormat(file.path) === 'csv' && <label className="bom"><input type="checkbox" disabled={executing} checked={bom} onChange={event => setEncoding({ key: session.key, bom: event.target.checked })} />UTF-8 BOM（便于 Excel 打开）</label>}
        </div>
        <Button className="execute-button" variant="default" disabled={!!disabledReason || executing || !!shownStatus?.record} onClick={() => void save()}><Play size={18} />{executing ? '正在处理…' : '执行清洗（保存到指定目录）'}</Button>
        {disabledReason && <p className={problem ? 'form-error execution-status' : 'muted execution-status'} aria-live="polite">{disabledReason}</p>}
        {shownStatus && <div className={'execution-status ' + (shownStatus.kind === 'error' ? 'form-error' : '')} role="status">
          <p>{shownStatus.text}</p>
          {shownStatus.record && <Button disabled={executing} onClick={() => void retryIndex(shownStatus.record!)}>重试更新索引</Button>}
          {shownStatus.kind === 'success' && <Button onClick={() => { visit('directory', parent(shownStatus.output ?? '')); update({ query: '' }); navigate('library') }}>在资料库中查看</Button>}
        </div>}
        <div className="workflow-hint"><PanelTitle icon={<Info size={18} />}>提示</PanelTitle><p>{outputFormat(file.path) === 'xlsx'
          ? 'Excel 输出为当前工作表的新工作簿。其他工作表、复杂格式、宏和公式可能丢失。'
          : 'CSV 使用 UTF-8 输出。遇到同名结果时，可以生成版本副本或确认覆盖结果文件。'}</p></div>
      </aside>
    </div>
    <dialog ref={collisionDialog} className="panel collision-dialog" aria-labelledby="collision-title" onCancel={event => { event.preventDefault(); choose() }}>
      <PanelTitle icon={<ClipboardCheck size={19} />}><span id="collision-title">输出文件已存在</span></PanelTitle>
      <p>保存目录中已有「{collision?.name}」。请选择保存方式。</p>
      <div className="inline-form"><Button onClick={() => choose()}>取消</Button><Button onClick={() => choose('overwrite')}>覆盖已有输出</Button><Button variant="default" onClick={() => choose('version')}>生成版本副本</Button></div>
    </dialog>
  </main>
}
