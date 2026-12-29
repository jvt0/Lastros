import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCategorySummary } from '../analytics/categorySummary'
import { buildCounterpartyAnalytics, buildCounterpartyHistory } from '../analytics/counterparties'
import { buildInsightsAnalytics } from '../analytics/insights'
import { buildSummaryAnalytics } from '../analytics/summary'
import { db } from '../db/db'
import { clearAll } from '../db/repositories/transactions.repo'
import { parseCsvText } from '../importers/csv.utils'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { serializeTransactionsToCsv } from '../utils/export'
import { decisionsKey } from './ledger'

type Store = ReturnType<typeof createFinanceStore>
let store: Store

async function openStore() {
  const instance = createFinanceStore()
  await vi.waitFor(() => expect(instance.loading).toBe(false), { interval: 5 })
  expect(instance.dataError).toBeNull()
  return instance
}

function inter(name: string, ...rows: string[]) {
  const lines = rows.map(row => '01/04/2025;Pix;' + row)
  return new File(['Data Lançamento;Histórico;Descrição;Valor\n' + lines.join('\n')], name)
}

function fileId(name: string) {
  return store.arquivos.find(f => f.nome === name)!.id
}

async function importFiles(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}

const payment = 'João;-100,00'
const common = ['Farmácia;-35,00', payment, payment, 'Uber;-23,00']
const first = inter('A.csv', 'Mercado;-82,00', ...common)
const second = inter('B.csv', ...common, 'Restaurante;-60,00')
const third = inter('C.csv', ...common, 'Salário;12,34')
const pair = [inter('curto.csv', payment), inter('longo.csv', payment, 'Salário;0,01')]
const target = (id: string) => ({ kind: 'transaction' as const, id })
const group = { kind: 'counterparty' as const, id: 'cp:joao' }

beforeEach(async () => {
  await clearAll()
  store = await openStore()
})
afterEach(() => vi.restoreAllMocks())

describe('revisão de extratos pelo store', () => {
  it('mantém as duas transferências para João na visão financeira, nos indicadores e no CSV', async () => {
    await importFiles(first, second)
    expect(buildSummaryAnalytics(store.transactions)).toMatchObject({ totalCount: 10, outgoingUnits: 65800n })
    expect(store.overlaps).toHaveLength(1)
    expect(store.overlaps[0]).toMatchObject({ sequence: true, unscoped: true, sourceLabel: 'Inter' })
    expect(store.overlaps[0].pairs).toHaveLength(4)
    await store.updateClassification(group, { category: 'Família', tags: ['Casa'] })
    const before = store.transactions
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(store.overlaps).toEqual([])
    expect(store.transactions).toHaveLength(6)
    expect(store.transacoes.reduce((sum, t) => sum + BigInt(t.valorEmCentavos), 0n)).toBe(-40000n)
    expect(buildSummaryAnalytics(store.transactions)).toMatchObject({ outgoingUnits: 40000n, netUnits: -40000n })
    expect(buildCounterpartyAnalytics(store.transactions).counterparties[0]).toMatchObject({
      key: group.id, transactionCount: 2, sentUnits: 20000n,
    })
    expect(buildCounterpartyHistory(store.transactions, group.id)).toMatchObject([
      { month: '2025-04', transactionCount: 2, sentUnits: 20000n },
    ])
    expect(buildCategorySummary(store.transactions)?.leader).toEqual({ category: 'Família', amountUnits: 20000n })
    const insights = buildInsightsAnalytics(store.transactions, store.fileScopes)
    expect(insights.topExpenseClusters[0]).toMatchObject({ key: group.id, count: 2, amountUnits: 20000n })
    expect(insights.monthlyCashflow).toMatchObject([{ transactionCount: 6, outgoingUnits: 40000n }])
    const exported = parseCsvText(serializeTransactionsToCsv(store.transactions)).rows.slice(1)
    expect(exported).toHaveLength(6)
    expect(exported.filter(r => r[7] === 'João')).toHaveLength(2)
    expect(exported.reduce((sum, r) => sum + BigInt(r[2]), 0n)).toBe(-40000n)
    expect(await db.transactions.count()).toBe(10)
    store = await openStore()
    expect(store.overlaps).toEqual([])
    expect(store.overlapHistory).toHaveLength(1)
    await store.undoOverlap(store.overlapHistory[0])
    expect(store.transactions).toEqual(before)
    expect(store.overlaps[0].pairs).toHaveLength(4)
  })

  it('rejeita e confirma pares individuais iguais sem estender escolhas a outros pagamentos', async () => {
    await importFiles(first, second)
    const initial = store.overlaps[0]
    const [one, two] = initial.pairs.filter(p => p.left.counterparty === 'João')
    await store.reviewOverlap(initial, 'separate', one)
    expect(store.transactions).toHaveLength(10)
    store = await openStore()
    const remaining = store.overlaps[0]
    expect(remaining.pairs.some(p => p.left.id === one.left.id)).toBe(false)
    await store.reviewOverlap(remaining, 'merge', remaining.pairs.find(p => p.left.id === two.left.id)!)
    expect(store.transactions.filter(tx => tx.counterparty === 'João')).toHaveLength(3)
    await store.undoOverlap(store.overlapHistory.find(d => d.action === 'separate')!)
    expect(store.overlaps[0].pairs.some(p => p.left.id === one.left.id)).toBe(true)
    expect(store.transactions).toHaveLength(9)
    await store.undoOverlap(store.overlapHistory[0])
    expect(store.transactions).toHaveLength(10)
  })

  it('conserva regras, exceções individuais e etiquetas ao desfazer e ao excluir a origem classificada', async () => {
    await importFiles(...pair)
    const classified = store.transactions.find(tx => tx.fileId === fileId('curto.csv'))!
    await store.updateClassification(group, { category: 'Casa', tags: ['Família', 'Banco'] })
    await store.updateClassification(target(classified.id), { category: null, tags: ['Feira'], excludedTags: ['Banco'] })
    const before = store.transactions
    await store.reviewOverlap(store.overlaps[0], 'merge')
    const current = () => store.transactions.find(tx => tx.counterparty === 'João')!
    expect(current()).toMatchObject({ category: undefined, tags: ['Família', 'Feira'] })
    await store.undoOverlap(store.overlapHistory[0])
    expect(store.transactions).toEqual(before)
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(await store.removeFile(classified.fileId)).toBe(true)
    store = await openStore()
    expect(current()).toMatchObject({ fileId: fileId('longo.csv'), category: undefined, tags: ['Família', 'Feira'] })
    expect(store.classifications.transactions.has(classified.id)).toBe(false)
    expect(store.classifications.transactions.has(current().id)).toBe(true)
    expect(store.overlapHistory).toEqual([])
    expect(await store.removeFile(fileId('longo.csv'))).toBe(true)
    expect(store.classifications.counterparties.size + store.classifications.transactions.size).toBe(0)
  })

  it('bloqueia o par conflitante sem apagar regras nem impedir a separação', async () => {
    await importFiles(...pair)
    const [{ left, right }] = store.overlaps[0].pairs
    await store.updateClassification(target(left.id), { category: 'Casa' })
    await store.updateClassification(target(right.id), { category: 'Saúde', tags: ['Pessoal'] })
    expect(store.overlaps[0].conflict).toBeTruthy()
    await expect(store.reviewOverlap(store.overlaps[0], 'merge')).rejects.toThrow(/classifica/i)
    await store.reviewOverlap(store.overlaps[0], 'separate')
    store = await openStore()
    expect(store.overlaps).toEqual([])
    expect(store.classifications.transactions.get(left.id)).toEqual({ category: 'Casa' })
    expect(store.classifications.transactions.get(right.id)).toEqual({ category: 'Saúde', tags: ['Pessoal'] })
  })

  it('preserva a confirmação entre sobreviventes após excluir o arquivo que conectava três extratos', async () => {
    await importFiles(first, second, third)
    expect(store.overlaps).toHaveLength(3)
    await store.reviewOverlap(store.overlaps[0], 'merge')
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(store.overlaps).toEqual([])
    expect(buildSummaryAnalytics(store.transactions)).toMatchObject({ totalCount: 7, incomingUnits: 1234n, outgoingUnits: 40000n })
    const [x, y] = store.overlapHistory.map(d => [d.leftName, d.rightName])
    const bridge = x.find(name => y.includes(name))!
    const removed = fileId(bridge)
    expect(await store.removeFile(removed)).toBe(true)
    store = await openStore()
    expect(buildSummaryAnalytics(store.transactions)).toMatchObject({
      totalCount: 6, incomingUnits: bridge === 'C.csv' ? 0n : 1234n,
      outgoingUnits: 40000n - (bridge === 'A.csv' ? 8200n : bridge === 'B.csv' ? 6000n : 0n),
    })
    expect(store.transactions.filter(tx => tx.counterparty === 'João')).toHaveLength(2)
    expect(store.overlaps).toEqual([])
    expect(JSON.stringify(await db.settings.toArray())).not.toContain(removed)
    expect(store.overlapHistory.length).toBeGreaterThan(0)
    for (const _ of store.overlapHistory) await store.undoOverlap(store.overlapHistory[0])
    expect(store.transactions).toHaveLength(10)
  })

  it('não reabre uma separação por meio de um terceiro extrato', async () => {
    await importFiles(...pair)
    await store.reviewOverlap(store.overlaps[0], 'separate')
    await importFiles(inter('outro.csv', 'Bônus;4,05', payment))
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(store.overlaps).toHaveLength(0)
    expect(store.transactions.filter(tx => tx.counterparty === 'João')).toHaveLength(2)
    await store.undoOverlap(store.overlapHistory.find(d => d.action === 'separate')!)
    expect(store.overlaps).toHaveLength(1)
  })

  it('um lançamento sem ID não pode unir transitivamente dois IDs diferentes', async () => {
    const nu = (id: string) => new File([
      'Data,Valor,Identificador,Descrição\n01/01/2025,-2.40,' + id + ',Mercado',
    ], id + '.csv')
    await importFiles(nu('A'), nu(''), nu('B'))
    expect(store.overlaps).toHaveLength(2)
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(store.overlaps).toEqual([])
    expect(store.transactions).toHaveLength(2)
    expect(store.transactions.map(tx => tx.bankTransactionId).sort()).toEqual(['A', 'B'])
  })

  it.each([3, 11, 100])('conserva %i pagamentos e entradas em centavos inteiros', async count => {
    const repeated = Array<string>(count).fill('João;-0,01')
    const rows = ['Crédito;90071992547409,91', ...repeated, 'Estorno;0,02']
    await importFiles(inter('um.csv', ...rows), inter('dois.csv', ...rows, 'Café;-0,03'))
    const before = buildSummaryAnalytics(store.transactions)
    expect(before).toMatchObject({ outgoingUnits: BigInt(count * 2 + 3), incomingUnits: 18014398509481986n })
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(buildSummaryAnalytics(store.transactions)).toMatchObject({
      totalCount: count + 3, outgoingUnits: BigInt(count + 3), incomingUnits: 9007199254740993n,
    })
    await store.undoOverlap(store.overlapHistory[0])
    expect(buildSummaryAnalytics(store.transactions)).toEqual(before)
  })
})

describe('atomicidade e concorrência de decisões sem notificações', () => {
  it('reverte inclusive o marcador da base se falhar a gravação de um lote', async () => {
    await importFiles(first, second)
    const before = await db.settings.toArray()
    function fail(_key: string | undefined, obj: { key: string }) {
      if (obj.key === decisionsKey) throw new Error('Falha simulada')
    }
    db.settings.hook('creating', fail)
    try {
      await expect(store.reviewOverlap(store.overlaps[0], 'merge')).rejects.toThrow('Falha simulada')
    } finally {
      db.settings.hook('creating').unsubscribe(fail)
    }
    expect(await db.settings.toArray()).toEqual(before)
    expect(store.overlapHistory).toEqual([])
    expect(store.transactions).toHaveLength(10)
    expect((await openStore()).overlaps[0].pairs).toHaveLength(4)
  })

  it('serializa duas decisões opostas e aceita somente a primeira', async () => {
    await importFiles(...pair)
    const other = await openStore()
    const results = await Promise.allSettled([
      store.reviewOverlap(store.overlaps[0], 'merge'),
      other.reviewOverlap(other.overlaps[0], 'separate'),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const current = await openStore()
    expect(current.overlapHistory).toHaveLength(1)
    expect(current.transactions).toHaveLength(current.overlapHistory[0].action === 'merge' ? 2 : 3)
    expect(current.overlaps).toEqual([])
  })

  it('uma aba com decisões antigas não pode desfazer novamente nem editar ou excluir o grupo', async () => {
    await importFiles(...pair)
    await store.reviewOverlap(store.overlaps[0], 'merge')
    const [undo, edit, remove] = await Promise.all([openStore(), openStore(), openStore()])
    const item = edit.transactions.find(tx => tx.counterparty === 'João')!
    await store.undoOverlap(store.overlapHistory[0])
    await expect(undo.undoOverlap(undo.overlapHistory[0])).rejects.toThrow(/outra aba|Recarregue/)
    await expect(edit.updateClassification(target(item.id), { category: 'Casa' })).rejects.toThrow(/outra aba|Recarregue/)
    expect(await remove.removeFile(item.fileId)).toBe(false)
    const current = await openStore()
    expect(current.transactions).toHaveLength(3)
    expect(current.classifications.transactions.size).toBe(0)
    expect(current.overlapHistory).toEqual([])
  })

  it.each(['categoria', 'exclusão', 'importação', 'restauração'])('recusa prévia anterior a %s em outra aba', async action => {
    await importFiles(first, second)
    const other = await openStore()
    const preview = other.overlaps[0]
    if (action === 'categoria') await store.updateClassification(target(preview.pairs[0].left.id), { category: 'Saúde' })
    if (action === 'exclusão') expect(await store.removeFile(fileId('A.csv'))).toBe(true)
    if (action === 'importação') await importFiles(third)
    if (action === 'restauração') {
      const copy = new File([await store.exportBackup()], 'copia.json')
      await store.restoreBackup(await store.inspectBackup(copy))
    }
    await expect(other.reviewOverlap(preview, 'merge')).rejects.toThrow(/outra aba|Recarregue/)
    expect((await openStore()).overlapHistory).toEqual([])
  })
})
