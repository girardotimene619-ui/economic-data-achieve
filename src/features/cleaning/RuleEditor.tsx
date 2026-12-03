import { ClipboardCheck, Copy, Filter, Plus, Settings2, Trash2, Type } from 'lucide-react'
import { Button, PanelTitle } from '../../components/ui'
import { operators, type Conversion, type Operator, type Rules } from '../../engines/cleaning/clean'
import { typeLabels, type Column } from '../../services/tabular/table'

function ColumnOptions({ fields }: { fields: Column[] }) {
  return <>{fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</>
}

function ColumnScope({ name, fields, ids, onChange }: { name: string; fields: Column[]; ids: number[]; onChange: (columns: number[]) => void }) {
  return <details className="column-scope"><summary>{ids.length ? `${name} · ${ids.length} 个字段` : name + ' · 全部字段'}</summary>
    <div>
      <Button type="button" disabled={!ids.length} onClick={() => onChange([])}>使用全部字段</Button>
      {fields.map(field => <label key={field.id}><input type="checkbox" checked={ids.includes(field.id)} onChange={event =>
        onChange(event.target.checked ? [...ids, field.id] : ids.filter(id => id !== field.id))} />{field.label}</label>)}
    </div>
  </details>
}

export function RuleEditor({ fields, rules, onChange, disabled }: { fields: Column[]; rules: Rules; onChange: (rules: Rules) => void; disabled: boolean }) {
  const { missing, duplicates, conversions, filters } = rules
  const conversionFields = fields.filter(field => !conversions.some(rule => rule.column === field.id))
  return <fieldset className="rule-grid" disabled={disabled || !fields.length} aria-label="清洗规则">
    <div className="rule-box">
      <PanelTitle icon={<Settings2 size={16} />}>缺失值处理</PanelTitle>
      <select aria-label="缺失值处理" value={missing.mode} onChange={event => onChange({ ...rules, missing: { ...missing, mode: event.target.value as Rules['missing']['mode'] } })}>
        <option value="keep">保留缺失值</option><option value="fill">用指定值填充</option><option value="remove">删除包含缺失值的行</option>
      </select>
      {missing.mode !== 'keep' && <ColumnScope name="缺失值目标字段" fields={fields} ids={missing.columns}
        onChange={columns => onChange({ ...rules, missing: { ...missing, columns } })} />}
      {missing.mode === 'fill' && <label className="inline-field">填充值<input value={missing.value} onChange={event => onChange({ ...rules, missing: { ...missing, value: event.target.value } })} /></label>}
    </div>
    <div className="rule-box">
      <PanelTitle icon={<Copy size={16} />}>重复行处理</PanelTitle>
      <select aria-label="重复行处理" value={duplicates.enabled ? 'remove' : 'keep'} onChange={event => onChange({ ...rules, duplicates: { ...duplicates, enabled: event.target.value === 'remove' } })}>
        <option value="keep">保留重复行</option><option value="remove">删除重复行（保留第一条）</option>
      </select>
      {duplicates.enabled && <ColumnScope name="判定字段" fields={fields} ids={duplicates.columns}
        onChange={columns => onChange({ ...rules, duplicates: { ...duplicates, columns } })} />}
    </div>
    <div className="rule-box">
      <div className="between"><PanelTitle icon={<Type size={16} />}>数据类型转换</PanelTitle>
        <Button variant="active" disabled={!conversionFields.length} onClick={() => onChange({ ...rules, conversions: [...conversions, { column: conversionFields[0].id, type: 'text' }] })}><Plus size={14} />添加转换</Button></div>
      {conversions.length === 0 && <p className="muted">保留原始类型</p>}
      {conversions.map((rule, index) => <div className="rule-line" key={index}>
        <select aria-label={`转换字段 ${index + 1}`} value={rule.column} onChange={event => onChange({ ...rules, conversions: conversions.map((value, i) => i === index ? { ...value, column: Number(event.target.value) } : value) })}>
          <ColumnOptions fields={fields.filter(field => field.id === rule.column || conversionFields.includes(field))} />
        </select>
        <select aria-label={`转换类型 ${index + 1}`} value={rule.type} onChange={event => onChange({ ...rules, conversions: conversions.map((value, i) => i === index ? { ...value, type: event.target.value as Conversion } : value) })}>
          {(['text', 'integer', 'number', 'date'] as const).map(type => <option key={type} value={type}>{typeLabels[type]}</option>)}
        </select>
        <Button variant="ghost" aria-label={`移除转换 ${index + 1}`} onClick={() => onChange({ ...rules, conversions: conversions.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>
      </div>)}
    </div>
    <div className="rule-box">
      <div className="between"><PanelTitle icon={<Filter size={16} />}>筛选条件</PanelTitle>
        <Button variant="active" disabled={!fields.length} onClick={() => onChange({ ...rules, filters: [...filters, { column: fields[0].id, operator: 'eq', value: '' }] })}><Plus size={14} />添加条件</Button></div>
      <p className="muted">{filters.length ? '同时满足全部条件（AND）' : '无附加筛选条件'}</p>
      {filters.map((rule, index) => <div className="rule-line filter-line" key={index}>
        <select aria-label={`筛选字段 ${index + 1}`} value={rule.column} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, column: Number(event.target.value) } : value) })}><ColumnOptions fields={fields} /></select>
        <select aria-label={`运算符 ${index + 1}`} value={rule.operator} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, operator: event.target.value as Operator } : value) })}>{Object.entries(operators).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        <input aria-label={`筛选值 ${index + 1}`} value={rule.value} onChange={event => onChange({ ...rules, filters: filters.map((value, i) => i === index ? { ...value, value: event.target.value } : value) })} />
        <Button variant="ghost" aria-label={`移除条件 ${index + 1}`} onClick={() => onChange({ ...rules, filters: filters.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>
      </div>)}
    </div>
  </fieldset>
}

export function RuleSummary({ rules, fields, rowCount }: { rules: Rules; fields: Column[]; rowCount: number }) {
  const scope = (ids: number[]) => ids.length ? ids.map(id => fields.find(field => field.id === id)?.label ?? id).join('、') : '全部字段'
  return <ul className="rule-summary">
    {rules.rows && <li><Filter size={15} />手动选行 · {rules.rows.mode === 'include' ? rules.rows.indices.length : rowCount - rules.rows.indices.length} / {rowCount}</li>}
    <li><Settings2 size={15} />缺失值处理 · {rules.missing.mode === 'keep' ? '保留' : rules.missing.mode === 'remove' ? `删除行（${scope(rules.missing.columns)}）` : `填充「${rules.missing.value}」（${scope(rules.missing.columns)}）`}</li>
    <li><Copy size={15} />重复行处理 · {rules.duplicates.enabled ? `去重（${scope(rules.duplicates.columns)}）` : '保留'}</li>
    <li><Type size={15} />类型转换 · {rules.conversions.length ? rules.conversions.map(rule => `${scope([rule.column])} → ${typeLabels[rule.type]}`).join('、') : '无'}</li>
    <li><Filter size={15} />筛选条件 · {rules.filters.length ? rules.filters.map(rule => `${scope([rule.column])} ${operators[rule.operator]} ${rule.value || '空值'}`).join(' 且 ') : '无'}</li>
    <li><ClipboardCheck size={15} />输出字段 · {rules.columns.length} / {fields.length}</li>
  </ul>
}
