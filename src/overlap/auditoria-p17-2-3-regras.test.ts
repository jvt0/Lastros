import { beforeEach, expect, it, vi } from 'vitest'
import { buildSummaryAnalytics } from '../analytics/summary'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { serializeTransactionsToCsv } from '../utils/export'

type Store = ReturnType<typeof createFinanceStore>
let view: Store
const item = (id: string) => ({ kind: 'transaction' as const, id })
const group = (name: string) => ({ kind: 'counterparty' as const, id: 'cp:' + name })
const csv = (file: string, description: string, id = 'id1', amount = '-50.00') =>
  new File(['Data,Valor,Identificador,Descrição\n30/04/2026,' + amount + ',' + id + ',' + description], file + '.csv')

async function open() {
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  expect(store.dataError).toBeNull()
  return store
}

async function load(store: Store, ...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}

async function restore() {
  const backup = new File([await view.exportBackup()], 'backup.json')
  await view.restoreBackup(await view.inspectBackup(backup))
  expect(view.dataError).toBeNull()
}

beforeEach(async () => {
  await clearAll()
  view = await open()
})

it('controle — unir e editar uma exceção, promover outra origem, restaurar e desfazer preservam a regra individual', async () => {
  await load(view, csv('A', 'Mercado'), csv('B', 'Mercado', ''), csv('C', 'Mercado '))
  await view.updateClassification(group('mercado'), { category: 'Casa', tags: ['Compras'] })
  const secondary = view.transactions.find(tx => !tx.bankTransactionId)!
  const primary = view.transactions.find(tx => tx.bankTransactionId)!
  await view.updateClassification(item(secondary.id), { category: null, excludedTags: ['Compras'] })
  await view.reviewOverlap(view.overlaps[0], 'merge')
  const statement = serializeTransactionsToCsv(view.transactions)
  await view.updateClassification(item(primary.id), { category: 'Feira', tags: ['Semana'] })
  expect(serializeTransactionsToCsv(view.transactions)).toBe(statement)
  expect(await view.removeFile(primary.fileId)).toBe(true)
  await restore()
  expect(view.transactions).toMatchObject([{ category: 'Feira', tags: ['Compras', 'Semana'] }])
  await view.undoOverlap(view.overlapHistory[0])
  expect(view.transactions.find(t => t.id === secondary.id)).toMatchObject({ category: 'Feira', tags: ['Compras', 'Semana'] })
  expect(view.transactions.find(t => t.id === primary.id)).toMatchObject({ category: 'Casa', tags: ['Compras'] })
})

it('controle — novas etiquetas coletivas de uma contraparte diferente impedem a confirmação da prévia antiga', async () => {
  await load(view, csv('A', 'Mercado'), csv('B', 'Farmácia'), csv('C', 'Farmácia', ''))
  const proposal = view.overlaps[0]
  expect(proposal.conflict).toBeFalsy()
  const other = await open()
  await other.updateClassification(group('farmacia'), { tags: ['Saúde'] })
  await expect(view.reviewOverlap(proposal, 'merge')).rejects.toThrow()
  view = await open()
  expect(view.overlaps[0].conflict).toBeTruthy()
  expect(view.transactions).toHaveLength(2)
})

it.each([false, true])('avisa quando duas origens automáticas do mesmo ID discordam sobre titularidade, inversão = %s', async reverse => {
  const files = [csv('A', 'Pix enviado - João'), csv('B', 'Pix enviado - João - mesma titularidade')]
  if (reverse) files.reverse()
  await load(view, ...files)
  await restore()
  const before = buildSummaryAnalytics(view.transactions)
  expect(before).toMatchObject({ totalCount: 1, outgoingUnits: 5000n, externalOutgoingUnits: reverse ? 0n : 5000n })
  const warned = view.ownershipConflict
  expect(await view.removeFile(view.transactions[0].fileId)).toBe(true)
  const after = buildSummaryAnalytics(view.transactions)
  expect(after).toMatchObject({ totalCount: 1, outgoingUnits: 5000n, externalOutgoingUnits: reverse ? 5000n : 0n })
  expect(view.ownershipConflict).toBe(false)
  expect(warned, 'A titularidade da saída de R$ 50 depende da ordem dos arquivos sem aviso').toBe(true)
})

it('uma classificação aberta para Mercado não deve ser aplicada silenciosamente a Farmácia após promoção em outra aba', async () => {
  await load(view, csv('A', 'Mercado'), csv('B', 'Farmácia'))
  const tx = view.transactions[0]
  const draft = view.classificationDraft(item(tx.id))
  expect(draft.group?.target).toEqual(group('mercado'))
  const other = await open()
  expect(await other.removeFile(tx.fileId)).toBe(true)
  expect(other.transactions).toMatchObject([{ counterparty: 'Farmácia', id: tx.id }])
  const result = await view.updateClassification(item(tx.id), { category: 'Alimentação' }, draft.rule)
    .then(() => 'gravou', () => 'bloqueou')
  const current = await open()
  expect({ result, counterparty: current.transactions[0].counterparty, category: current.transactions[0].category })
    .toEqual({ result: 'bloqueou', counterparty: 'Farmácia', category: undefined })
})

it('uma edição obsoleta não deve alcançar outro valor após remoção e reimportação com o mesmo identificador', async () => {
  await load(view, csv('A', 'Mercado'))
  const tx = view.transactions[0]
  const draft = view.classificationDraft(item(tx.id))
  const other = await open()
  expect(await other.removeFile(tx.fileId)).toBe(true)
  await load(other, csv('B', 'Farmácia', 'id1', '-220.00'))
  expect(other.transactions).toMatchObject([{ counterparty: 'Farmácia', id: tx.id, amountInUnits: 22000 }])
  const result = await view.updateClassification(item(tx.id), { category: 'Alimentação' }, draft.rule)
    .then(() => 'gravou', () => 'bloqueou')
  const current = await open()
  expect({ result, amount: current.transactions[0].amountInUnits, category: current.transactions[0].category })
    .toEqual({ result: 'bloqueou', amount: 22000, category: undefined })
})
