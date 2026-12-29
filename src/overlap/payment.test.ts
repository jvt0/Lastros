import { beforeEach, expect, it, vi } from 'vitest'
import { decodeBackup, encodeBackup } from '../backup/format'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { serializeTransactionsToCsv } from '../utils/export'
import { decisionsKey } from './ledger'

const file = (name: string, ...rows: string[]) => new File([
  ['Data,Valor,Identificador,Descrição', ...rows.map(row => '01/04/2026,-50.00,' + row)].join('\n'),
], name)
const bank = file('A', 'id1,Mercado')
const anonymous = file('B', ',Mercado')
const target = (id: string) => ({ kind: 'transaction' as const, id })
const group = (id: string) => ({ kind: 'counterparty' as const, id: 'cp:' + id })
let store: ReturnType<typeof createFinanceStore>

async function open() {
  const view = createFinanceStore()
  await vi.waitFor(() => expect(view.initialLoading).toBe(false), { interval: 5 })
  expect(view.dataError).toBeNull()
  return view
}

beforeEach(async () => {
  await clearAll()
  store = await open()
})

async function upload(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}

async function restore(text: string) {
  await store.restoreBackup(await store.inspectBackup(new File([text], 'copia.json')))
  expect(store.dataError).toBeNull()
}

it('edita a exceção da linha sem ID pelo pagamento bancário e, ao desfazer, conserva seu alvo', async () => {
  await upload(bank, anonymous)
  const identified = store.transactions.find(tx => tx.bankTransactionId)!
  const row = store.transactions.find(tx => !tx.bankTransactionId)!
  const standard = { category: 'Casa', tags: ['Feira'] }
  const exception = { category: null, excludedTags: ['Feira'], tags: ['Viagem'] }
  await store.updateClassification(group('mercado'), standard)
  await store.updateClassification(target(row.id), exception)
  const suggestion = store.overlaps[0]
  expect(suggestion.pairs[0].result).toMatchObject({ id: identified.id, category: undefined, tags: ['Viagem'] })
  await store.reviewOverlap(suggestion, 'merge')
  await restore(await store.exportBackup())
  const edit = target(identified.id)
  expect(store.classificationDraft(edit)).toMatchObject({ rule: exception, inherited: standard })
  const next = { category: 'Lazer' }
  await store.updateClassification(edit, next, exception)
  expect(store.transactions).toMatchObject([{ id: identified.id, category: 'Lazer', tags: ['Feira'] }])
  expect(serializeTransactionsToCsv(store.transactions)).toEqual(serializeTransactionsToCsv([identified]))
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.classificationDraft(target(row.id)).rule).toEqual(next)
  expect(store.classificationDraft(edit).rule).toEqual({})
  expect(store.transactions.find(tx => tx.id === identified.id)).toMatchObject(standard)
})

it('não grava sobre uma exceção que mudou de origem noutra aba', async () => {
  await upload(bank, anonymous)
  const row = store.transactions.find(tx => !tx.bankTransactionId)!
  await store.updateClassification(target(row.id), { category: 'Casa' })
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const other = await open()
  const edit = target(store.transactions[0].id)
  await store.updateClassification(edit, {})
  await store.updateClassification(edit, { category: 'Saúde' })
  await expect(other.updateClassification(edit, { category: 'Lazer' })).rejects.toThrow(/outra aba/)
  expect((await open()).transactions).toMatchObject([{ category: 'Saúde' }])
})

it('atualiza todas as exceções iguais e preserva a edição após promoção e desfazer', async () => {
  await upload(bank, anonymous)
  const identified = store.transactions.find(tx => tx.bankTransactionId)!
  for (const tx of store.transactions) await store.updateClassification(target(tx.id), { category: 'Casa' })
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await store.updateClassification(target(identified.id), { category: 'Feira', tags: ['Semanal'] })
  await upload(file('C', 'id1,Descrição retificada'))
  expect(await store.removeFile(identified.fileId)).toBe(true)
  await restore(await store.exportBackup())
  expect(store.transactions).toMatchObject([{ id: identified.id, description: 'Descrição retificada', category: 'Feira' }])
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.transactions).toHaveLength(2)
  for (const tx of store.transactions) expect(tx).toMatchObject({ category: 'Feira', tags: ['Semanal'] })
})

it('exige nova conferência se a classificação da prévia mudou na mesma aba', async () => {
  await upload(bank, anonymous)
  const previous = store.overlaps[0]
  await store.updateClassification(group('mercado'), { category: 'Casa' })
  await expect(store.reviewOverlap(previous, 'merge')).rejects.toThrow(/desatualizada/)
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect(store.transactions).toMatchObject([{ category: 'Casa' }])
})

it('aceita e sinaliza uma confirmação antiga com titularidade divergente sem misturar ID e fingerprint', async () => {
  await upload(file('A', 'id1,Pix enviado - João'), file('B', ',Pix enviado - João - mesma titularidade'))
  expect(store.overlaps).toEqual([])
  const row = store.transactions.find(tx => tx.ownTransfer)!
  const identified = store.transactions.find(tx => tx.bankTransactionId)!
  await store.updateClassification(target(row.id), { category: 'Casa' })
  const data = decodeBackup(await store.exportBackup()).data
  const pairs = [[identified.id, row.id, identified.fileId, row.fileId]]
  data.settings.push({ key: decisionsKey, value: [{ id: 'antiga', action: 'merge', pairs }] })
  await restore(encodeBackup(data))
  expect(store.ownershipConflict).toBe(true)
  expect(store.manualOwnershipConflict).toBe(true)
  expect(store.transactions).toMatchObject([{ id: identified.id, category: 'Casa', fingerprint: identified.fingerprint }])
  const csv = serializeTransactionsToCsv([identified])
  expect(serializeTransactionsToCsv(store.transactions)).toBe(csv)
  await store.updateClassification(target(identified.id), {})
  await restore(await store.exportBackup())
  expect(serializeTransactionsToCsv(store.transactions)).toBe(csv)
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.ownershipConflict).toBe(false)
  expect(store.manualOwnershipConflict).toBe(false)
  expect(store.transactions).toHaveLength(2)
  expect(store.overlaps).toEqual([])
})

it('confere a titularidade até nas origens secundárias sem separar o ID confiável', async () => {
  await upload(file('A', 'id1,Pix enviado - João'), file('B', 'id1,Pix enviado - João - mesma titularidade'),
    file('C', ',Pix enviado - João'))
  expect(store.transactions).toHaveLength(2)
  expect(store.overlaps).toEqual([])
})

it('não recomenda desfazer uma união quando só a reexportação do ID diverge sobre titularidade', async () => {
  await upload(file('A', 'id1,Pix enviado - João'), file('B', ',Pix enviado - João'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await upload(file('C', 'id1,Pix enviado - João - mesma titularidade'))
  await restore(await store.exportBackup())
  expect(store.transactions).toHaveLength(1)
  expect(store.ownershipConflict).toBe(true)
  expect(store.manualOwnershipConflict).toBe(false)
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.ownershipConflict).toBe(true)
  expect(store.transactions).toHaveLength(2)
  expect(await store.removeFile(store.arquivos.find(f => f.nome === 'C')!.id)).toBe(true)
  expect(store.ownershipConflict).toBe(false)
  expect(store.overlaps).toHaveLength(1)
})

it('exibe os pagamentos classificados, bloqueia apenas o conflito e permite separar', async () => {
  const others = [',Cinema', ',Teatro', ',Passagem']
  await upload(bank, file('B', 'id1,Farmácia', ...others), file('C', ',Farmácia', ...others))
  await store.updateClassification(group('mercado'), { category: 'Casa' })
  await store.updateClassification(group('farmacia'), { category: 'Saúde' })
  const conflict = store.overlaps.find(g => g.conflict)!
  const [pair] = conflict.pairs
  expect([pair.left.counterparty, pair.right.counterparty]).toEqual(['Farmácia', 'Farmácia'])
  expect([pair.leftPayment, pair.rightPayment]).toEqual(expect.arrayContaining([
    expect.objectContaining({ counterparty: 'Mercado', category: 'Casa' }),
    expect.objectContaining({ counterparty: 'Farmácia', category: 'Saúde' }),
  ]))
  await expect(store.reviewOverlap(conflict, 'merge', pair)).rejects.toThrow(/classifica/)
  expect(store.overlaps.find(g => g.sequence)?.pairs).toHaveLength(3)
  await store.reviewOverlap(conflict, 'separate')
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect(store.transactions).toHaveLength(5)
  expect(store.transactions.filter(tx => tx.category).map(tx => tx.category).sort()).toEqual(['Casa', 'Saúde'])
})

it('a prévia impede que uma exceção combinada com o padrão de outra contraparte produza novas etiquetas', async () => {
  await upload(bank, file('B', 'id1,Farmácia'), file('C', ',Farmácia'))
  await store.updateClassification(group('mercado'), { tags: ['Casa'] })
  const other = store.transactions.find(tx => !tx.bankTransactionId)!
  await store.updateClassification(target(other.id), { tags: ['Viagem'] })
  expect(store.overlaps[0].conflict).toBeTruthy()
  await expect(store.reviewOverlap(store.overlaps[0], 'merge')).rejects.toThrow(/classifica/)
  expect(store.transactions.find(tx => tx.id === other.id)?.tags).toEqual(['Viagem'])
})
