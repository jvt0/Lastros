import { beforeEach, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { readClassifications } from '../db/repositories/classification.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from './financeStore.svelte'

const target = (id: string) => ({ kind: 'transaction' as const, id })
const group = { kind: 'counterparty' as const, id: 'cp:mercado' }
const purchase = '-50.00,id1,Mercado'
const csv = (name: string, ...rows: string[]) => new File([
  ['Data,Valor,Identificador,Descrição', ...rows.map(row => '30/04/2026,' + row)].join('\n'),
], name)
let store: ReturnType<typeof createFinanceStore>

async function open() {
  const view = createFinanceStore()
  await vi.waitFor(() => expect(view.loading).toBe(false), { interval: 5 })
  expect(view.dataError).toBeNull()
  return view
}

beforeEach(async () => {
  await clearAll()
  store = await open()
  await store.processUpload([csv('A', purchase)] as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
})

it('mantém o alvo da abertura mesmo após o store reler uma promoção de mesmo valor e contraparte', async () => {
  const tx = store.transactions[0]
  const item = target(tx.id)
  const draft = store.classificationDraft(item)
  const other = await open()
  await other.processUpload([csv('B', purchase, '-20.00,id2,Cinema')] as unknown as FileList)
  expect(await other.removeFile(tx.fileId)).toBe(true)
  await store.exportBackup()
  expect(store.transactions.find(row => row.id === tx.id)!.fileId).not.toBe(tx.fileId)
  await expect(store.updateClassification(item, { category: 'Casa' }, draft.rule)).rejects.toThrow(/Recarregue/)
  expect(store.stale).toBe(true)
  expect((await readClassifications()).transactions.size).toBe(0)
  const current = await open()
  await current.updateClassification(item, { category: 'Feira' }, current.classificationDraft(item).rule)
  expect((await readClassifications()).transactions.get(tx.id)).toEqual({ category: 'Feira' })
})

it.each([{ amountInUnits: 22000 }, { counterparty: 'Farmácia' }, { sourceRowId: 'row-5' }])(
  'recusa uma operação diferente com a mesma chave e o mesmo arquivo (%o)', async change => {
    const item = target(store.transactions[0].id)
    const draft = store.classificationDraft(item)
    await db.transactions.update(item.id, change)
    await expect(store.updateClassification(item, { category: 'Casa' }, draft.rule)).rejects.toThrow(/Recarregue/)
    expect((await readClassifications()).transactions.size).toBe(0)
  },
)

it('rejeita um arquivo substituído mesmo se as chaves da linha e da origem forem reutilizadas', async () => {
  const tx = store.transactions[0]
  const item = target(tx.id)
  const draft = store.classificationDraft(item)
  await db.files.update(tx.fileId, { hash: 'a'.repeat(64) })
  await expect(store.updateClassification(item, { category: 'Casa' }, draft.rule)).rejects.toThrow(/Recarregue/)
  expect((await readClassifications()).transactions.size).toBe(0)
})

it('não exclui etiquetas herdadas quando o padrão visto no editor mudou', async () => {
  await store.updateClassification(group, { tags: ['Compras'] })
  const item = target(store.transactions[0].id)
  const draft = store.classificationDraft(item)
  const other = await open()
  await other.updateClassification(group, { tags: ['Feira'] })
  await expect(store.updateClassification(item, { excludedTags: draft.inherited.tags }, draft.rule)).rejects.toThrow(/Recarregue/)
  const current = await open()
  expect(current.transactions[0].tags).toEqual(['Feira'])
  expect(current.classifications.transactions.size).toBe(0)
})

it('aceita uma edição independente de outra união e gravações equivalentes na exceção do grupo unido', async () => {
  const item = target(store.transactions[0].id)
  const draft = store.classificationDraft(item)
  const other = await open()
  await other.processUpload([csv('B', '-20.00,id2,Cinema'), csv('C', '-20.00,,Cinema')] as unknown as FileList)
  const secondary = other.transactions.find(row => !row.bankTransactionId)!
  await other.updateClassification(target(secondary.id), { category: 'Lazer' })
  await other.reviewOverlap(other.overlaps[0], 'merge')
  await store.updateClassification(item, { category: 'Casa' }, draft.rule)
  const current = await open()
  const cinema = target(current.transactions.find(row => row.bankTransactionId === 'id2')!.id)
  const original = current.classificationDraft(cinema).rule
  await other.updateClassification(cinema, { tags: ['Filme'] })
  await current.updateClassification(cinema, { tags: [' Filme '] }, original)
  expect((await readClassifications()).transactions).toEqual(new Map([
    [item.id, { category: 'Casa' }], [secondary.id, { tags: ['Filme'] }],
  ]))
})
