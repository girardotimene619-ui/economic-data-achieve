import { ArrowDownUp, Plus, Trash2 } from 'lucide-react'
import { PanelTitle, Button } from '../../components/ui'
import { structureModes, type LabelRename, type Structure, type StructureMode } from '../../engines/cleaning/structure'
import type { Column } from '../../services/tabular/table'

export function StructureEditor({ columns, configuration, header, rowCount, maxPosition, onChange }: {
  columns: Column[]
  configuration?: Structure
  header: number
  rowCount: number
  maxPosition?: number
  onChange: (value?: Structure) => void
}) {
  const changeMode = (mode: 'none' | StructureMode) => {
    if (mode === 'none') { onChange(); return }
    onChange({ mode, labelColumn: columns[0].id, outputLabel: mode === 'observations' ? '年份' : '项目' })
  }
  return <fieldset className="rule-box structure-box" disabled={!columns.length}>
    <PanelTitle icon={<ArrowDownUp size={16} />}>表结构转换</PanelTitle>
    <label className="stack">转换方式<select value={configuration?.mode ?? 'none'}
      onChange={event => changeMode(event.target.value as 'none' | StructureMode)}>
      {Object.entries(structureModes).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {configuration && <Options key={configuration.mode} columns={columns} configuration={configuration} header={header} rowCount={rowCount}
      maxPosition={maxPosition} onChange={onChange} />}
  </fieldset>
}

function Options({ columns, configuration, header, rowCount, maxPosition, onChange }: {
  columns: Column[]
  configuration: Structure
  header: number
  rowCount: number
  maxPosition?: number
  onChange: (configuration: Structure) => void
}) {
  const { labelColumn, fields, mode, renames = [] } = configuration
  const horizontal = mode === 'observations'
  const candidates = columns.filter(column => column.id !== labelColumn)
  const picked = fields ?? candidates.map(column => column.id)
  const names = new Map(renames.filter(rename => rename.axis === 'column').map(rename => [rename.index, rename.label]))
  const columnName = (column: Column) => '第 ' + (column.id + 1) + ' 列 · ' + (names.get(column.id) ?? column.label)
  const change = (next: Partial<Structure>) => onChange({ ...configuration, ...next })
  const updateRename = (i: number, override: Partial<LabelRename>) => change({ renames: renames.map((value, index) => index === i ? { ...value, ...override } : value) })
  const openRows = new Set(renames.filter(rename => rename.axis === 'row').map(rename => rename.index))
  let nextRow = 0
  while (openRows.has(nextRow)) nextRow++

  return <>
    <div className="structure-options">
      <label className="stack">{horizontal ? '指标名称列' : '时间列'}
        <select value={labelColumn} onChange={event => {
          const labelColumn = Number(event.target.value)
          change({ labelColumn, fields: fields?.filter(key => key !== labelColumn) })
        }}>{columns.map(column => <option key={column.id} value={column.id}>{columnName(column)}</option>)}</select>
      </label>
      <label className="stack">{horizontal ? '新时间字段名称' : '新指标字段名称'}
        <input value={configuration.outputLabel} onChange={event => change({ outputLabel: event.target.value })} />
      </label>
    </div>
    <details className="column-scope structure-fields">
      <summary>待转换字段 · {fields === undefined ? '全部' : picked.length} {fields === undefined ? '' : '个'}</summary>
      <div role="group" aria-label="待转换字段">
        <Button type="button" disabled={fields === undefined} onClick={() => change({ fields: undefined })}>使用全部待转换字段</Button>
        {candidates.map(column => <label key={column.id}>
          <input type="checkbox" checked={picked.includes(column.id)} onChange={event => {
            const checked = event.target.checked
            const selected = candidates.filter(item => item.id === column.id ? checked : picked.includes(item.id)).map(item => item.id)
            change({ fields: selected.length === candidates.length ? undefined : selected })
          }} />{columnName(column)}</label>)}
      </div>
    </details>
    <details className="column-scope structure-labels">
      <summary>标签与位置{renames.length ? ' · ' + renames.length + ' 项重命名' : ''}</summary>
      <label className="structure-position">新字段位置<input type="number" min={1} max={maxPosition}
        value={configuration.outputPosition ?? 1} onChange={event => change({ outputPosition: Number(event.target.value) })} /></label>
      {renames.map((rename, i) => <div className="structure-rename" key={i}>
        <select aria-label={'重命名目标 ' + (i + 1)} value={rename.axis} onChange={event => {
          const axis = event.target.value as LabelRename['axis']
          updateRename(i, { axis, index: axis === 'row' ? nextRow : columns[0].id })
        }}><option value="row">{horizontal ? '指标名称' : '时间值'}</option><option value="column">列标题</option></select>
        {rename.axis === 'row' ? <input aria-label={'重命名源行 ' + (i + 1)} title="工作表行号" type="number" min={header + 2} max={header + rowCount + 1}
          value={rename.index + header + 2} onChange={event => updateRename(i, { index: Number(event.target.value) - header - 2 })} /> :
          <select aria-label={'重命名源列 ' + (i + 1)} value={rename.index} onChange={event => updateRename(i, { index: Number(event.target.value) })}>
            {columns.map(column => <option key={column.id} value={column.id}>{columnName(column)}</option>)}
          </select>}
        <input aria-label={'替换标签 ' + (i + 1)} placeholder="新标签" value={rename.label} onChange={event => updateRename(i, { label: event.target.value })} />
        <Button type="button" variant="ghost" aria-label={'移除标签重命名 ' + (i + 1)}
          onClick={() => change({ renames: renames.filter((_, index) => index !== i) })}><Trash2 size={14} /></Button>
      </div>)}
      <Button type="button" variant="active" onClick={() => change({ renames: [...renames, nextRow < rowCount ?
        { axis: 'row', index: nextRow, label: '' } : { axis: 'column', index: columns[0].id, label: '' }] })}><Plus size={14} />添加标签重命名</Button>
    </details>
  </>
}
