import { beforeEach, expect, it, vi } from 'vitest'
import { buildSummaryAnalytics } from '../analytics/summary'
import { clearAll } from '../db/repositories/transactions.repo'
import { parseCsvText } from '../importers/csv.utils'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { serializeTransactionsToCsv } from '../utils/export'

let store: ReturnType<typeof createFinanceStore>
const target = (id: string) => ({ kind: 'transaction' as const, id })
const fileId = (name: string) => store.arquivos.find(a => a.nome === name)!.id
const summary = () => buildSummaryAnalytics(store.transactions)
const csv = () => parseCsvText(serializeTransactionsToCsv(store.transactions)).rows.slice(1)
const inter = (name: string, history: string) => new File([
  'Data Lançamento;Histórico;Descrição;Valor\n01/04/2025;' + history + ';João;-100,00',
], name)
const nu = (name: string, id: string, text: string) => new File([
  'Data,Valor,Identificador,Descrição\n01/04/2025,-100.00,' + id + ',' + text,
], name)

async function open() {
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  expect(store.dataError).toBeNull()
}
async function upload(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}
beforeEach(async () => {
  await clearAll()
  await open()
})

it('controle — três origens, remoção da ponte, backup e desfazer preservam exceção e totais', async () => {
  await upload(inter('a', 'Pix'), inter('b', 'Pix enviado'), inter('c', 'Transferência'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const [first, second] = store.overlapHistory
  const bridge = [first.leftName, first.rightName].find(n => [second.leftName, second.rightName].includes(n))!
  await store.updateClassification(target(store.transactions[0].id), { category: 'Família' })
  expect(await store.removeFile(fileId(bridge))).toBe(true)
  const backup = new File([await store.exportBackup()], 'teste.json')
  await store.restoreBackup(await store.inspectBackup(backup))
  expect(summary()).toMatchObject({ outgoingUnits: 10000n, totalCount: 1 })
  expect(store.transactions[0].category).toBe('Família')
  await store.undoOverlap(store.overlapHistory[0])
  expect(summary()).toMatchObject({ outgoingUnits: 20000n, totalCount: 2 })
  expect(store.transactions.filter(tx => tx.category === 'Família')).toHaveLength(1)
})

it('limpar uma categoria não altera a titularidade nem as saídas para terceiros', async () => {
  await upload(inter('a', 'Pix'), inter('b', 'Transferência entre contas'))
  expect(summary()).toMatchObject({ outgoingUnits: 20000n, externalOutgoingUnits: 10000n })
  // Também é seguro bloquear a união quando a titularidade das duas linhas diverge.
  if (!store.overlaps.length || store.overlaps[0].conflict) return
  // Selecionar a segunda garante a mudança no representante, independentemente
  // da ordenação aleatória dos IDs dos extratos.
  const tx = store.transactions[1]
  await store.updateClassification(target(tx.id), { category: 'Casa' })
  if (!store.overlaps.length || store.overlaps[0].conflict) return
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const before = summary()
  const details = csv()
  expect(before.totalCount).toBe(1)
  await store.updateClassification(target(store.transactions[0].id), {})
  await open()
  expect(summary().externalOutgoingUnits).toBe(before.externalOutgoingUnits)
  expect(csv()).toEqual(details)
})

it('restaurar a categoria padrão preserva o fingerprint e a proveniência do CSV normalizado', async () => {
  await upload(nu('a', 'abc', 'João'), nu('b', '', 'João'))
  const withoutId = store.transactions.find(tx => !tx.bankTransactionId)!
  await store.updateClassification(target(withoutId.id), { category: 'Casa' })
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const details = csv()
  expect(store.transactions[0].category).toBe('Casa')
  expect(details).toHaveLength(1)
  expect(details[0][12]).toBe('abc')
  await store.updateClassification(target(store.transactions[0].id), {})
  await open()
  expect(store.transactions[0].category).toBeUndefined()
  expect(csv()).toEqual(details)
})

it('uma origem secundária não encobre conflito entre as categorias herdadas pelos pagamentos visíveis', async () => {
  await upload(nu('a', '123', 'Mercado'), nu('b', '123', 'Farmácia'), nu('c', '', 'Farmácia'))
  await store.updateClassification({ kind: 'counterparty', id: 'cp:mercado' }, { category: 'Casa' })
  await store.updateClassification({ kind: 'counterparty', id: 'cp:farmacia' }, { category: 'Saúde' })
  expect(store.transactions.map(tx => tx.category).sort()).toEqual(['Casa', 'Saúde'])
  // Uma implementação conservadora também pode descartar essa sugestão.
  for (const group of store.overlaps) {
    expect(group.conflict, 'Confrontar as categorias dos pagamentos visíveis antes de confirmar').toBeTruthy()
  }
})

it('controle — uma edição nova após promoção é preservada ao remover outra origem', async () => {
  await upload(nu('a', 'abc', 'Mercado'), nu('b', 'abc', 'Farmácia'), nu('c', 'abc', 'Farmácia '))
  const original = store.transactions[0].id
  expect(await store.removeFile(fileId('a'))).toBe(true)
  await open()
  expect(store.transactions[0]).toMatchObject({ id: original, counterparty: 'Farmácia' })
  const current = target(store.transactions[0].id)
  await store.updateClassification(current, { category: 'Saúde' }, store.classificationDraft(current).rule)
  expect(await store.removeFile(fileId('b'))).toBe(true)
  await open()
  expect(store.transactions).toHaveLength(1)
  expect(store.transactions[0]).toMatchObject({ id: original, category: 'Saúde', counterparty: 'Farmácia' })
  expect(summary().externalOutgoingUnits).toBe(10000n)
})
