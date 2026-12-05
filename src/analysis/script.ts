export type Statement = { line: string; body?: Statement[]; otherwise?: Statement[] }

export function program(input: string): Statement[] {
  const normalized: string[] = []
  let current = '', blockComment = false, continuation = false
  for (const line of input.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!blockComment && /^\s*\*/.test(line)) continue
    let quoted = false
    let continued = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i], pair = line.slice(i, i + 2)
      if (blockComment) {
        if (pair === '*/') { blockComment = false; i++; current += ' ' }
      } else if (!quoted && pair === '/*') {
        blockComment = true
        i++
      } else if (!quoted && pair === '//') {
        continued = line[i + 2] === '/'
        break
      } else {
        current += ch
        if (ch === '"') quoted = !quoted
      }
    }
    if (quoted) throw new Error('脚本的字符串引号未闭合。')
    if (continued || blockComment) {
      current += ' '
      continuation = continued
      continue
    }
    if (current.trim()) normalized.push(current.trim())
    current = ''
    continuation = false
  }
  if (blockComment || continuation) throw new Error('脚本末尾的注释或续行未结束。')
  let index = 0
  function block(level: number): Statement[] {
    if (level > 32) throw new Error('脚本块最多嵌套 32 层。')
    const statements: Statement[] = []
    while (index < normalized.length) {
      const source = normalized[index++]
      if (/^}/.test(source)) {
        if (!level || !/^}\s*(?:else\s*\{)?$/.test(source)) throw new Error('意外的右花括号：' + source)
        return statements
      }
      const match = /^(.*?)\s*\{$/.exec(source)
      if (!match) { statements.push({ line: source }); continue }
      const line = match[1].trim()
      if (!/^(?:(?:capture|cap|quietly|qui|noisily|noi)\s+)*(?:foreach|forvalues|forv|if|while)\s+/.test(line)) {
        throw new Error('不支持的脚本块：' + line)
      }
      const body = block(level + 1)
      let otherwise: Statement[] | undefined
      if (/^}\s*else\s*\{$/.test(normalized[index - 1]) || /^else\s*\{$/.test(normalized[index] ?? '')) {
        if (!/^(?:(?:capture|cap|quietly|qui|noisily|noi)\s+)*if\s+/.test(line)) throw new Error('else 必须与 if 块配对。')
        if (/^else/.test(normalized[index] ?? '')) index++
        otherwise = block(level + 1)
      }
      statements.push({ line, body, otherwise })
    }
    if (level) throw new Error('脚本块缺少右花括号。')
    return statements
  }
  return block(0)
}

export function* values(range: string) {
  const match = /^(-?\d+)\s*(?:\/\s*|\(\s*(-?\d+)\s*\)\s*)(-?\d+)$/.exec(range.trim())
  if (!match) throw new Error('forvalues 支持首/尾或首(步长)尾的整数范围。')
  const first = Number(match[1]), last = Number(match[3]), step = Number(match[2] ?? 1)
  if (![first, last, step].every(value => Number.isSafeInteger(value) && Math.abs(value) <= 2147483620) || !step) throw new Error('forvalues 的整数范围或步长无效。')
  for (let n = first; step > 0 ? n <= last : n >= last; n += step) yield String(n)
}
