import { describe, expect, it } from 'vitest'

import { EMBED_BATCH, EMBED_BATCH_MAX_CHARS, packEmbeddingBatches } from '../worker'

function makeItem(id: string, chars: number): { id: string; text: string } {
  return { id, text: '文'.repeat(chars) }
}

describe('packEmbeddingBatches', () => {
  it('returns empty array for empty input', () => {
    expect(packEmbeddingBatches([])).toEqual([])
  })

  it('caps short items at EMBED_BATCH (32) per batch while preserving order', () => {
    expect(EMBED_BATCH).toBe(32)
    expect(EMBED_BATCH_MAX_CHARS).toBe(24_000)

    const items = Array.from({ length: 65 }, (_, idx) => makeItem(`short-${idx}`, 100))
    const batches = packEmbeddingBatches(items)

    expect(batches.map((b) => b.length)).toEqual([32, 32, 1])
    expect(batches.flat().map((item) => item.id)).toEqual(items.map((item) => item.id))
  })

  it('splits long items by EMBED_BATCH_MAX_CHARS (24,000) budget', () => {
    // 恰好 3 条 8,000 字合并为一批，第 4 条开启下一批
    const exactFit = Array.from({ length: 4 }, (_, idx) => makeItem(`exact-${idx}`, 8_000))
    const exactBatches = packEmbeddingBatches(exactFit)
    expect(exactBatches.map((b) => b.length)).toEqual([3, 1])

    // 混合长度按字符预算紧凑拆批，每批累计字符数不超过 24,000
    const mixed = [
      makeItem('first', 10_000),
      makeItem('second', 10_000),
      makeItem('third', 5_000),
      makeItem('fourth', 19_000),
      makeItem('fifth', 1_000),
    ]
    const mixedBatches = packEmbeddingBatches(mixed)
    expect(mixedBatches.map((b) => b.map((item) => item.id))).toEqual([
      ['first', 'second'],
      ['third', 'fourth'],
      ['fifth'],
    ])
    for (const batch of mixedBatches) {
      const totalChars = batch.reduce((sum, item) => sum + item.text.length, 0)
      expect(totalChars).toBeLessThanOrEqual(EMBED_BATCH_MAX_CHARS)
    }
  })

  it('isolates single oversized items exceeding char budget into solo batches without looping', () => {
    const items = [
      makeItem('before', 200),
      makeItem('oversized-first', 25_000),
      makeItem('oversized-second', 30_000),
      makeItem('after', 300),
    ]
    const batches = packEmbeddingBatches(items)

    expect(batches.map((b) => b.map((item) => item.id))).toEqual([
      ['before'],
      ['oversized-first'],
      ['oversized-second'],
      ['after'],
    ])
  })

  it('clamps non-positive custom limits safely without looping', () => {
    const items = [makeItem('alpha', 50), makeItem('beta', 50)]
    expect(packEmbeddingBatches(items, 0, 0).map((b) => b.map((item) => item.id))).toEqual([
      ['alpha'],
      ['beta'],
    ])
  })
})
