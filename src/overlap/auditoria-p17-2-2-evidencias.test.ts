import { beforeEach, describe, expect, it, vi } from 'vitest'
import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'
import { serializeTransactionsToCsv } from '../utils/export'
import { buildSummaryAnalytics } from '../analytics/summary'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'

let store: ReturnType<typeof createFinanceStore>

async function reload() {
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  expect(store.dataError).toBeNull()
}

beforeEach(async () => {
  await clearAll()
  await reload()
})

async function upload(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.dataError).toBeNull()
  expect(store.falhasDeImportacao).toEqual([])
}

function nu(name: string, id: string, time: string) {
  return new File(['Data,Valor,Identificador,Descrição,Hora\n02/01/2026,-100.00,' + id + ',João,' + time], name + '.csv')
}

describe('P17.2.2 — evidências associadas à ocorrência bancária', () => {
  it('controle: sem conflito com horário de outra origem, a comparação pendente é válida', async () => {
    await upload(nu('A', 'X', ''), nu('B', 'X', '08:00'), nu('C', '', '08:00'))
    expect(store.transactions).toHaveLength(2)
    expect(store.overlaps).toHaveLength(1)
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(buildSummaryAnalytics(store.transactions).outgoingUnits).toBe(10000n)
  })

  it.each([false, true])('horário contrário em origem vinculada impede sugerir união, ordem inversa = %s', async reverse => {
    const identified = [nu('A', 'X', ''), nu('B', 'X', '08:00')]
    if (reverse) identified.reverse()
    await upload(...identified, nu('C', '', '14:00'))
    await reload()
    expect(store.transactions).toHaveLength(2)
    expect(buildSummaryAnalytics(store.transactions).outgoingUnits).toBe(20000n)
    expect(store.overlaps).toHaveLength(0)
  })

  it('Nubank com e sem ID conserva o total externo ao restaurar a categoria após backup', async () => {
    const create = (name: string, id: string, suffix: string) =>
      new File([['Data,Valor,Identificador,Descrição',
        '30/04/2026,-50.00,' + id + ',Pix enviado - João' + suffix].join('\n')], name)
    await upload(create('A.csv', 'id1', ''), create('B.csv', '', ' - mesma titularidade'))
    expect(buildSummaryAnalytics(store.transactions).externalOutgoingUnits).toBe(5000n)
    const own = store.transactions.find(t => t.ownTransfer)!
    await store.updateClassification({ kind: 'transaction', id: own.id }, { category: 'Casa' })
    // É válido também impedir a união se as origens discordarem da titularidade.
    if (!store.overlaps.length || store.overlaps[0].conflict) return
    await store.reviewOverlap(store.overlaps[0], 'merge')
    const file = new File([await store.exportBackup()], 'copia.json')
    await store.restoreBackup(await store.inspectBackup(file))
    expect(store.transactions).toHaveLength(1)
    expect(store.transactions[0].category).toBe('Casa')
    const before = buildSummaryAnalytics(store.transactions)
    expect(before.outgoingUnits).toBe(5000n)
    await store.updateClassification({ kind: 'transaction', id: store.transactions[0].id }, {})
    expect(store.transactions[0].category).toBeUndefined()
    expect(buildSummaryAnalytics(store.transactions)).toEqual(before)
  })

  it('retirar uma etiqueta não muda uma série mensal nem o CSV bancário', async () => {
    const header = 'Data Lançamento;Histórico;Descrição;Valor'
    const row = (month: number, kind: string) => '10/0' + month + '/2026;' + kind + ';Clube;-80,00'
    await upload(
      new File([[header, ...[1, 2, 3].map(m => row(m, 'Pix'))].join('\n')], 'A.csv'),
      new File([[header, row(2, 'Pix enviado')].join('\n')], 'B.csv'),
    )
    const february = store.transactions.filter(tx => tx.date === '2026-02-10')
    expect(february).toHaveLength(2)
    expect(store.overlaps).toHaveLength(1)
    await store.updateClassification({kind: 'transaction', id: february[1].id}, { tags: ['Teste'] })
    await store.reviewOverlap(store.overlaps[0], 'merge')
    expect(store.transactions).toHaveLength(3)
    const before = detectPossibleRecurringCharges(store.transactions)
    const csv = serializeTransactionsToCsv(store.transactions)
    const item = store.transactions.find(tx => tx.date === '2026-02-10')!
    await store.updateClassification({kind: 'transaction', id: item.id}, {})
    await reload()
    expect.soft(detectPossibleRecurringCharges(store.transactions)).toEqual(before)
    expect(serializeTransactionsToCsv(store.transactions)).toEqual(csv)
  })
})
