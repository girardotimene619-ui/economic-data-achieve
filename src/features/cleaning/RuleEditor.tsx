import { ClipboardCheck, Copy, Filter, Plus, Settings2, Trash2, Type } from 'lucide-react'
import { Button, PanelTitle } from '../../components/ui'
import { operators, type Conversion, type Operator, type Rules } from '../../engines/cleaning/clean'
import { fieldLabel, fieldRef, type CleaningColumn, type FieldRef } from '../../engines/cleaning/structure'
import { typeLabels } from '../../services/tabular/table'

function ColumnOptions({ fields }: { fields: CleaningColumn[] }) {
  return <>{fields.map(field => <option key={field.id} value={fieldRef(field)}>{field.label}</option>)}</>
}

function ColumnScope({ name, fields, ids, onChange }: { name: string; fields: CleaningColumn[]; ids: FieldRef[]; onChange: (columns: FieldRef[]) => void }) {
  return <details className="column-scope"><summary>{ids.length ? `${name} · ${ids.length} 个字段` : name + ' · 全部字段'}</summary>
    <div>
      <Button type="button" disabled={!ids.length} onClick={() => onChange([])}>使用全部字段</Button>
      {fields.map(field => <label key={field.id}><input type="checkbox" checked={ids.includes(fieldRef(field))} onChange={event =>
        onChange(event.target.checked ? [...ids, fieldRef(field)] : ids.filter(id => id !== fieldRef(field)))} />{field.label}</label>)}
      {ids.filter(id => !fields.some(field => fieldRef(field) === id)).map(id => <label className="form-error" key={id}>
        <input type="checkbox" checked onChange={() => onChange(ids.filter(value => value !== id))} />失效：{fieldLabel(id)}
      </label>)}
    </div>
  </details>
}

export function RuleEditor({ fields, rules, onChange, disabled, structure }: {
  fields: CleaningColumn[]; rules: Rules; onChange: (rules: Rules) => void; disabled: boolean; structure: React.ReactNode
}) {
  const { missing, duplicates, conversions, filters } = rules
  const conversionFields = fields.filter(field => !conversions.some(rule => rule.column === fieldRef(field)))
  const current = (id: FieldRef) => fields.some(field => fieldRef(field) === id)
  const selected = (value: string) => fieldRef(fields.find(field => String(fieldRef(field)) === value)!)
  return <fieldset className="rule-grid" disabled={disabled} aria-label="清洗规则">
    <fieldset className="rule-box" disabled={!fields.length}>
      <PanelTitle icon={<Settings2 size={16} />}>缺失值处理</PanelTitle>
      <select aria-label="缺失值处理" value={missing.mode} onChange={event => onChange({ ...rules, missing: { ...missing, mode: event.target.value as Rules['missing']['mode'] } })}>
        <option value="keep">保留缺失值</option><option value="fill">用指定值填充</option><option value="remove">删除包含缺失值的行</option>
      </select>
      {missing.mode !== 'keep' && <ColumnScope name="缺失值目标字段" fields={fields} ids={missing.columns}
        onChange={columns => onChange({ ...rules, missing: { ...missing, columns } })} />}
      {missing.mode === 'fill' && <label className="inline-field">填充值<input value={missing.value} onChange={event => onChange({ ...rules, missing: { ...missing, value: event.target.value } })} /></label>}
    </fieldset>
    <fieldset className="rule-box" disabled={!fields.length}>
      <PanelTitle icon={<Copy size={16} />}>重复行处理</PanelTitle>
      <select aria-label="重复行处理" value={duplicates.enabled ? 'remove' : 'keep'} onChange={event => onChange({ ...rules, duplicates: { ...duplicates, enabled: event.target.value === 'remove' } })}>
        <option value="keep">保留重复行</option><option value="remove">删除重复行（保留第一条）</option>
      </select>
      {duplicates.enabled && <ColumnScope name="判定字段" fields={fields} ids={duplicates.columns}
        onChange={columns => onChange({ ...rules, duplicates: { ...duplicates, columns } })} />}
    </fieldset>
    <fieldset className="rule-box" disabled={!fields.length}>
      <div className="between"><PanelTitle icon={<Type size={16} />}>数据类型转换</PanelTitle>
        <Button variant="active" disabled={!conversionFields.length} onClick={() => onChange({ ...rules, conversions: [...conversions, { column: fieldRef(conversionFields[0]), type: 'text' }] })}><Plus size={14} />添加转换</Button></div>
      {conversions.length === 0 && <p className="muted">保留原始类型</p>}
      {conversions.map((rule, index) => <div className="rule-line" key={index}>
        <select aria-label={`转换字段 ${index + 1}`} value={current(rule.column) ? rule.column : ''} onChange={event => onChange({ ...rules, conversions: conversions.map((value, i) => i === index ? { ...value, column: selected(event.target.value) } : value) })}>
          {!current(rule.column) && <option value="" disabled>失效：{fieldLabel(rule.column)}</option>}
          <ColumnOptions fields={fields.filter(field => fieldRef(field) === rule.column || conversionFields.includes(field))} />
        </select>
        <select aria-label={`转换类型 ${index + 1}`} value={rule.type} onChange={event => onChange({ ...rules, conversions: conversions.map((value, i) => i === index ? { ...value, type: event.target.value as Conversion } : value) })}>
          {(['text', 'integer', 'number', 'date'] as const).map(type => <option key={type} value={type}>{typeLabels[type]}</option>)}
        </select>
        <Button variant="ghost" aria-label={`移除转换 ${index + 1}`} onClick={() => onChange({ ...rules, conversions: conversions.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>
      </div>)}
    </fieldset>
    <fieldset className="rule-box" disabled={!fields.length}>
      <div className="between"><PanelTitle icon={<Filter size={16} />}>筛选条件</PanelTitle>
        <Button variant="active" disabled={!fields.length} onClick={() => onChange({ ...rules, filters: [...filters, { column: fieldRef(fields[0]), operator: 'eq', value: '' }] })}><Plus size={14} />添加条件</Button></div>
      <p className="muted">{filters.length ? '同时满足全部条件（AND）' : '无附加筛选条件'}</p>
      {filters.map((rule, index) => <div className="rule-line filter-line" key={index}>
        <select aria-label={`筛选字段 ${index + 1}`} value={current(rule.column) ? rule.column : ''} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, column: selected(event.target.value) } : value) })}>{!current(rule.column) && <option value="" disabled>失效：{fieldLabel(rule.column)}</option>}<ColumnOptions fields={fields} /></select>
        <select aria-label={`运算符 ${index + 1}`} value={rule.operator} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, operator: event.target.value as Operator } : value) })}>{Object.entries(operators).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <input aria-label={`筛选值 ${index + 1}`} value={rule.value} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, value: event.target.value } : value) })} />
        <Button variant="ghost" aria-label={`移除条件 ${index + 1}`} onClick={() => onChange({ ...rules, filters: filters.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>
      </div>)}
    </fieldset>
    {structure}
  </fieldset>
}

export function RuleSummary({ rules, fields, rowCount, structure }: {
  rules: Rules; fields: CleaningColumn[]; rowCount: number; structure?: React.ReactNode
}) {
  const scope = (ids: FieldRef[]) => ids.length ? ids.map(id => fields.find(field => fieldRef(field) === id)?.label ?? fieldLabel(id)).join('、') : '全部字段'
  return <ul className="rule-summary">
    {rules.rows && <li><Filter size={15} />手动选行 · {rules.rows.mode === 'include' ? rules.rows.indices.length : rowCount - rules.rows.indices.length} / {rowCount}</li>}
    {structure}
    <li><Settings2 size={15} />缺失值处理 · {rules.missing.mode === 'keep' ? '保留' : rules.missing.mode === 'remove' ? `删除行（${scope(rules.missing.columns)}）` : `填充「${rules.missing.value}」（${scope(rules.missing.columns)}）`}</li>
    <li><Copy size={15} />重复行处理 · {rules.duplicates.enabled ? `去重（${scope(rules.duplicates.columns)}）` : '保留'}</li>
    <li><Type size={15} />类型转换 · {rules.conversions.length ? rules.conversions.map(rule => `${scope([rule.column])} → ${typeLabels[rule.type]}`).join('、') : '无'}</li>
    <li><Filter size={15} />筛选条件 · {rules.filters.length ? rules.filters.map(rule => `${scope([rule.column])} ${operators[rule.operator]} ${rule.value || '空值'}`).join(' 且 ') : '无'}</li>
    <li><ClipboardCheck size={15} />输出字段 · {rules.columns === 'all' ? fields.length : rules.columns.length} / {fields.length}</li>
  </ul>
}
