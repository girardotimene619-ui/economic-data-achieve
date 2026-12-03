import { describe, expect, it } from 'vitest'
import { emptyArchive, newDataset, ownerOf, parseArchive, reconcile, transferFile } from '../../src/services/metadata'
import type { Snapshot } from '../../src/services/filesystem/local'

function snapshot(...entries: Array<[string, string]>): Snapshot {
  const files = Object.fromEntries(entries.map(([path, identity]) => {
    const handle = { identity, isSameEntry: async (other: { identity: string }) => identity === other.identity } as unknown as FileSystemFileHandle
    return [path, { path, handle, name: path, size: 4, modified: 1 }]
  }))
  return { files, dirs: [''] }
}

describe('资料索引', () => {
  it('恢复稳定 ID 和编辑后的元数据', async () => {
    const first = await reconcile(emptyArchive(), snapshot(['a.csv', 'a']))
    first.datasets[0].metadata.notes = '备注'
    expect(await reconcile(parseArchive(JSON.stringify(first)), snapshot(['a.csv', 'a']))).toEqual(first)
  })
  it('校验移动的文件句柄，并保留失联记录', async () => {
    const previous = snapshot(['a.csv', 'a'], ['b.csv', 'b'])
    const first = await reconcile(emptyArchive(), previous)
    const next = await reconcile(first, snapshot(['renamed.csv', 'a'], ['new.csv', 'new']), {
      'a.csv': previous.files['a.csv'].handle, 'b.csv': previous.files['b.csv'].handle,
    })
    expect(ownerOf(next, 'renamed.csv')?.id).toBe(first.datasets[0].id)
    expect(next.datasets[1].missing).toEqual(['b.csv'])
    const replacement = await reconcile(next, snapshot(['b.csv', 'replacement']))
    expect(ownerOf(replacement, 'b.csv')?.id).not.toBe(first.datasets[1].id)
  })
  it('关联移动归属，文件只计入一个资料条目', () => {
    const a = newDataset('a.csv')
    const b = newDataset('b.csv')
    const result = transferFile({ ...emptyArchive(), datasets: [a, b] }, a.id, 'b.csv')
    expect(result.datasets).toHaveLength(1)
    expect(result.datasets[0].paths).toEqual(['a.csv', 'b.csv'])
    expect(parseArchive(JSON.stringify(result))).toEqual(result)
  })
})
