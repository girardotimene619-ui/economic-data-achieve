import { extendedMissing, isString, numericMissing, storeValue, utf8Length, type Data, type Storage, type Value, type Variable } from './dataset'
import { isVariableName } from './syntax'

const tags = ['map', 'variable_types', 'varnames', 'sortlist', 'formats', 'value_label_names', 'variable_labels',
  'characteristics', 'data', 'strls', 'value_labels']
const codes = { byte: 65530, int: 65529, long: 65528, float: 65527, double: 65526 } as const
type NumericStorage = keyof typeof codes
const widths = { byte: 1, int: 2, long: 4, float: 4, double: 8 }
const missing = { byte: 101, int: 32741, long: 2147483621, float: 2 ** 127, double: 2 ** 1023 }
const missingIncrement = { byte: 1, int: 1, long: 1, float: 2 ** 115, double: 2 ** 1011 }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const open = (name: string) => '<' + name + '>'
const close = (name: string) => '</' + name + '>'
const wrap = (name: string, value: string) => open(name) + value + close(name)
const invalid = () => new Error('DTA 118 文件的结构或偏移量无效。')
const defaultFormat = (v: Variable) => isString(v) ? '%' + v.type.slice(3) + 's' : '%10.0g'

class Bytes {
  readonly bytes: Uint8Array<ArrayBuffer>
  private readonly view: DataView
  private position = 0
  constructor(value: number | Uint8Array<ArrayBuffer>, private readonly le = true) {
    this.bytes = typeof value === 'number' ? new Uint8Array(value) : value
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength)
  }
  get offset() { return this.position }
  seek(position: number) {
    if (!Number.isSafeInteger(position) || position < 0 || position > this.bytes.length) throw invalid()
    this.position = position
  }
  take(length: number) {
    const start = this.position
    this.seek(start + length)
    return this.bytes.subarray(start, this.position)
  }
  read(width: number) {
    const p = this.offset
    this.take(width)
    if (width === 8) return Number(this.view.getBigUint64(p, this.le))
    if (width === 4) return this.view.getUint32(p, this.le)
    if (width === 2) return this.view.getUint16(p, this.le)
    return this.view.getUint8(p)
  }
  write(width: number, value: number) {
    const p = this.offset
    this.take(width)
    if (width === 8) this.view.setBigUint64(p, BigInt(value), this.le)
    else if (width === 4) this.view.setUint32(p, value, this.le)
    else if (width === 2) this.view.setUint16(p, value, this.le)
    else this.view.setUint8(p, value)
  }
  num(type: NumericStorage, value?: number) {
    const p = this.offset
    this.take(widths[type])
    switch (type) {
      case 'byte': if (value !== undefined) this.view.setInt8(p, value); return this.view.getInt8(p)
      case 'int': if (value !== undefined) this.view.setInt16(p, value, this.le); return this.view.getInt16(p, this.le)
      case 'long': if (value !== undefined) this.view.setInt32(p, value, this.le); return this.view.getInt32(p, this.le)
      case 'float': if (value !== undefined) this.view.setFloat32(p, value, this.le); return this.view.getFloat32(p, this.le)
      case 'double': if (value !== undefined) this.view.setFloat64(p, value, this.le); return this.view.getFloat64(p, this.le)
    }
  }
  text(width: number) { return decoder.decode(this.take(width)) }
  field(width: number) {
    const block = this.take(width)
    const end = block.indexOf(0)
    return decoder.decode(end < 0 ? block : block.subarray(0, end))
  }
  put(text: string, width = utf8Length(text)) {
    const block = encoder.encode(text)
    if (block.length > width || text.includes('\0')) throw new Error('DTA 字段过长或含有 NUL 字符。')
    this.take(width).set(block)
  }
  expect(text: string) { if (this.text(text.length) !== text) throw invalid() }
}

function integerLabels(values: Record<string, string>) {
  const pairs = Object.entries(values).map(([key, value]) => [Number(key), value] as const).sort((a, b) => a[0] - b[0])
  if (pairs.some(([key]) => !Number.isInteger(key) || key < -2147483647 || key > 2147483620)) {
    throw new Error('当前 DTA 值标签只支持普通 Stata long 代码。')
  }
  return pairs
}

export function writeDta(data: Data) {
  const k = data.variables.length
  if (k < 1 || k > 32767) throw new Error('DTA 118 要求 1 到 32767 个变量。')
  const header = open('stata_dta') + open('header') + wrap('release', '118') + wrap('byteorder', 'LSF') + open('K')
  const labels = { ...data.valueLabels }
  const varWidths = data.variables.map(v => {
    if (!isVariableName(v.name)) throw new Error('DTA 变量名不受支持：' + v.name)
    if (v.type === 'strL') throw new Error('当前 DTA 写入不支持 strL。')
    return isString(v) ? Number(v.type.slice(3)) : widths[v.type as NumericStorage]
  })
  const dictionaries = Object.entries(labels).map(([name, values]) => {
    const pairs = integerLabels(values)
    const size = 8 + pairs.length * 8 + pairs.reduce((sum, [, label]) => sum + utf8Length(label) + 1, 0)
    return { name, pairs, size }
  })
  const rowWidth = varWidths.reduce((a, b) => a + b, 0)
  const sizes = [14 * 8, k * 2, k * 129, (k + 1) * 2, k * 57, k * 129, k * 321, 0,
    data.rows.length * rowWidth, 0, dictionaries.reduce((sum, row) => sum + 5 + 4 + 129 + 3 + row.size + 6, 0)]
  const label = data.label ?? '', labelSize = utf8Length(label)
  if (Array.from(label).length > 80) throw new Error('数据标签不能超过 80 个字符。')
  const headerSize = header.length + 2 + (close('K') + open('N')).length + 8 +
    (close('N') + open('label')).length + 2 + labelSize + (close('label') + open('timestamp')).length +
    1 + (close('timestamp') + close('header')).length
  const offsets = [0, headerSize]
  tags.forEach((tag, i) => offsets.push(offsets.at(-1)! + tag.length * 2 + 5 + sizes[i]))
  offsets.push(offsets.at(-1)! + close('stata_dta').length)
  if (offsets.at(-1)! > 64 * 1024 * 1024 || data.rows.length > 1_000_000 || data.rows.length * k > 5_000_000) {
    throw new Error('DTA 数据超过浏览器支持的大小。')
  }
  const writer = new Bytes(offsets.at(-1)!)
  writer.put(header)
  writer.write(2, k)
  writer.put(close('K') + open('N'))
  writer.write(8, data.rows.length)
  writer.put(close('N') + open('label'))
  writer.write(2, labelSize)
  writer.put(label)
  writer.put(close('label') + open('timestamp'))
  writer.write(1, 0)
  writer.put(close('timestamp') + close('header'))
  function section(name: string, body: () => void) { writer.put(open(name)); body(); writer.put(close(name)) }
  section('map', () => offsets.forEach(offset => writer.write(8, offset)))
  section('variable_types', () => data.variables.forEach((v, i) => writer.write(2, isString(v) ? varWidths[i] : codes[v.type as NumericStorage])))
  section('varnames', () => data.variables.forEach(v => writer.put(v.name, 129)))
  section('sortlist', () => {
    data.sorted.forEach(name => writer.write(2, data.variables.findIndex(v => v.name === name) + 1))
    writer.take((k + 1 - data.sorted.length) * 2)
  })
  section('formats', () => data.variables.forEach(v => writer.put(v.format ?? defaultFormat(v), 57)))
  section('value_label_names', () => data.variables.forEach(v => writer.put(v.valueLabel ?? '', 129)))
  section('variable_labels', () => data.variables.forEach(v => writer.put(v.label, 321)))
  section('characteristics', () => {})
  section('data', () => data.rows.forEach(row => {
    if (row.length !== k) throw new Error('DTA 数据列数不一致。')
    row.forEach((value, i) => {
      const { type } = data.variables[i]
      const stored = storeValue(value, type)
      if (typeof stored === 'string') writer.put(stored, varWidths[i])
      else {
        const storage = type as NumericStorage
        writer.num(storage, numericMissing(stored) ? missing[storage] + (stored?.missing ?? 0) * missingIncrement[storage] : stored)
      }
    })
  }))
  section('strls', () => {})
  section('value_labels', () => dictionaries.forEach(({ name, pairs, size }) => section('lbl', () => {
    writer.write(4, size)
    writer.put(name, 129)
    writer.take(3)
    writer.write(4, pairs.length)
    writer.write(4, size - 8 - 8 * pairs.length)
    let offset = 0
    pairs.forEach(([, label]) => { writer.write(4, offset); offset += utf8Length(label) + 1 })
    pairs.forEach(([key]) => writer.write(4, key))
    pairs.forEach(([, label]) => writer.put(label, utf8Length(label) + 1))
  })))
  writer.put(close('stata_dta'))
  if (writer.offset !== writer.bytes.length) throw invalid()
  return writer.bytes
}

export function readDta(input: Uint8Array<ArrayBuffer>): Data {
  const probe = new Bytes(input)
  probe.expect(open('stata_dta') + open('header') + open('release'))
  if (probe.text(3) !== '118') throw new Error('当前只支持 Stata DTA 118 版本。')
  probe.expect(close('release') + open('byteorder'))
  const order = probe.text(3)
  if (order !== 'LSF' && order !== 'MSF') throw invalid()
  const reader = new Bytes(input, order === 'LSF')
  reader.seek(probe.offset)
  reader.expect(close('byteorder') + open('K'))
  const k = reader.read(2)
  reader.expect(close('K') + open('N'))
  const n = reader.read(8)
  reader.expect(close('N') + open('label'))
  const label = reader.text(reader.read(2))
  reader.expect(close('label') + open('timestamp'))
  reader.take(reader.read(1))
  reader.expect(close('timestamp') + close('header'))
  const mapOffset = reader.offset
  reader.expect(open('map'))
  const offsets = Array.from({ length: 14 }, () => reader.read(8))
  reader.expect(close('map'))
  if (!k || k > 32767 || !Number.isSafeInteger(n) || offsets[0] !== 0 || offsets[1] !== mapOffset ||
      offsets[2] !== reader.offset || offsets[13] !== input.length || offsets.some((offset, i) => offset <= (offsets[i - 1] ?? -1))) throw invalid()
  reader.seek(offsets[12])
  reader.expect(close('stata_dta'))
  function section<T>(name: string, read: (end: number) => T) {
    const index = tags.indexOf(name) + 1
    reader.seek(offsets[index])
    reader.expect(open(name))
    const end = offsets[index + 1] - close(name).length
    const value = read(end)
    if (reader.offset !== end) throw invalid()
    reader.expect(close(name))
    return value
  }
  const fields = (name: string, width: number) => section(name, () => Array.from({ length: k }, () => reader.field(width)))
  const typeCodes = section('variable_types', () => Array.from({ length: k }, () => reader.read(2)))
  const names = fields('varnames', 129)
  if (new Set(names).size !== k || names.some(name => !isVariableName(name))) throw new Error('文件包含重复或暂不支持的变量名。')
  const sorting = section('sortlist', () => Array.from({ length: k + 1 }, () => reader.read(2)))
  const zero = sorting.indexOf(0)
  if (zero < 0 || sorting.slice(0, zero).some(i => i > k) || new Set(sorting.slice(0, zero)).size !== zero) throw invalid()
  const formats = fields('formats', 57), references = fields('value_label_names', 129), varLabels = fields('variable_labels', 321)
  const valueLabels: NonNullable<Data['valueLabels']> = Object.create(null)
  section('value_labels', end => {
    while (reader.offset < end) {
      reader.expect(open('lbl'))
      const size = reader.read(4)
      const name = reader.field(129)
      reader.take(3)
      const finish = reader.offset + size
      const count = reader.read(4), textWidth = reader.read(4)
      if (size !== 8 + count * 8 + textWidth || finish > end || Object.hasOwn(valueLabels, name)) throw invalid()
      const positions = Array.from({ length: count }, () => reader.read(4))
      const keys = Array.from({ length: count }, () => reader.num('long'))
      const start = reader.offset
      const labels: Record<string, string> = Object.create(null)
      keys.forEach((key, i) => {
        if (positions[i] >= textWidth || key > 2147483620) throw new Error('DTA 值标签包含暂不支持的扩展缺失值。')
        reader.seek(start + positions[i])
        const bytes = reader.bytes.subarray(reader.offset, finish)
        const end = bytes.indexOf(0)
        if (end < 0) throw invalid()
        labels[key] = decoder.decode(bytes.subarray(0, end))
      })
      valueLabels[name] = labels
      reader.seek(finish)
      reader.expect(close('lbl'))
    }
  })
  const variables: Variable[] = typeCodes.map((code, i) => {
    const numeric = Object.entries(codes).find(([, key]) => key === code)?.[0] as NumericStorage | undefined
    const type: Storage | undefined = numeric ?? (code > 0 && code <= 2045 ? `str${code}` : undefined)
    if (!type) throw new Error('DTA 变量 ' + names[i] + ' 含暂不支持的存储类型（如 strL）。')
    const valueLabel = references[i]
    return { name: names[i], type, label: varLabels[i], format: formats[i],
      ...(valueLabel ? { valueLabel, labels: valueLabels[valueLabel] } : {}) }
  })
  const rowWidth = typeCodes.reduce((sum, code, i) => sum + (isString(variables[i]) ? code : widths[variables[i].type as NumericStorage]), 0)
  const rows = section('data', end => {
    if (n * rowWidth !== end - reader.offset || n > 1_000_000 || n * k > 5_000_000) throw new Error('DTA 行数、大小或偏移量超出浏览器支持范围。')
    return Array.from({ length: n }, () => variables.map(({ type }, i): Value => {
      if (typeCodes[i] <= 2045) return reader.field(typeCodes[i])
      const storage = type as NumericStorage
      const value = reader.num(storage)
      if (value === missing[storage]) return null
      if (value > missing[storage]) {
        const code = (value - missing[storage]) / missingIncrement[storage]
        if (Number.isInteger(code) && code >= 1 && code <= 26) return extendedMissing(code)
      }
      if (!Number.isFinite(value) || value > missing[storage]) throw new Error('DTA 文件含超出 Stata 范围的数值。')
      return storeValue(value, storage)
    }))
  })
  return { variables, rows, ...(label ? { label } : {}), sorted: sorting.slice(0, zero).map(i => names[i - 1]), valueLabels }
}
