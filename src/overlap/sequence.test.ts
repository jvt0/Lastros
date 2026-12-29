import { beforeEach, expect, it, vi } from 'vitest'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'

let store: ReturnType<typeof createFinanceStore>

beforeEach(async () => {
  await clearAll()
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.loading).toBe(false), { interval: 5 })
})

async function upload(...names: string[]) {
  const file = (name: string, rows: string[]) => new File([
    'Data Lançamento;Histórico;Descrição;Valor\n' + rows.map(n => '01/04/2026;Pix;' + n + ';-10,00').join('\n'),
  ], name)
  await store.processUpload([file('A', names), file('B', [...names, 'Extra'])] as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
}

const pending = () => store.overlaps.map(group => group.pairs.map(pair => pair.left.counterparty))

it('corta o alinhamento no extremo rejeitado e mantém o trecho independente', async () => {
  await upload('Início', 'João', 'João', 'Meio', 'Loja', 'Fim')
  const initial = store.overlaps[0]
  await store.reviewOverlap(initial, 'separate', initial.pairs[3])
  expect(pending()).toEqual([['Início'], ['Loja', 'Fim']])
  await expect(store.reviewOverlap(initial, 'merge')).rejects.toThrow(/desatualizada/)
  await store.undoOverlap(store.overlapHistory[0])
  expect(pending()).toEqual([['Início', 'João', 'João', 'Meio', 'Loja', 'Fim']])
})

it('considera extremos confirmados como referências e não oferece repetições sem os dois lados', async () => {
  await upload('Início', 'João', 'João', 'Fim')
  const first = store.overlaps[0]
  await store.reviewOverlap(first, 'merge', first.pairs[0])
  const next = store.overlaps[0]
  await store.reviewOverlap(next, 'separate', next.pairs[2])
  expect(pending()).toEqual([])
  await store.undoOverlap(store.overlapHistory[0])
  const restored = store.overlaps[0]
  await store.reviewOverlap(restored, 'merge', restored.pairs[2])
  expect(pending()).toEqual([['João', 'João']])
  expect(store.overlaps[0].sequence).toBe(true)
})

it('uma separação no interior deixa a comparação restante fora de qualquer lote', async () => {
  await upload('Início', 'João', 'João', 'Fim')
  const initial = store.overlaps[0]
  await store.reviewOverlap(initial, 'separate', initial.pairs[1])
  expect(store.overlaps.every(g => !g.sequence && g.pairs.length === 1)).toBe(true)
  expect(pending().flat().sort()).toEqual(['Fim', 'Início', 'João'])
})
