import { it, expect, vi } from 'vitest'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'

it('o lote de repetições perde contexto quando os dois extremos são declarados distintos', async () => {
  await clearAll()
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  const block = ['Farmácia;-35,00', 'João;-100,00', 'João;-100,00', 'Uber;-23,00']
  const csv = (name: string, rows: string[]) => new File([
    'Data Lançamento;Histórico;Descrição;Valor\n' + rows.map(r => '01/04/2025;Pix;' + r).join('\n'),
  ], name)
  await store.processUpload([csv('A.csv', ['Mercado;-82,00', ...block]),
    csv('B.csv', [...block, 'Restaurante;-60,00'])] as unknown as FileList)
  expect(store.falhasDeImportacao).toHaveLength(0)
  expect(store.overlaps[0].sequence).toBe(true)
  expect(store.overlaps[0].pairs).toHaveLength(4)
  for (const anchor of ['Farmácia', 'Uber']) {
    const group = store.overlaps.find(g => g.pairs.some(p => p.left.counterparty === anchor))!
    const pair = group.pairs.find(p => p.left.counterparty === anchor)!
    await store.reviewOverlap(group, 'separate', pair)
  }
  expect(store.transactions).toHaveLength(10)
  expect(store.overlapHistory).toHaveLength(2)
  expect(store.overlaps.filter(g => g.sequence).map(g => g.pairs.map(p => p.left.counterparty))).toEqual([])
})

it('controle com repetição real e ordem invertida — confirmar, restaurar e desfazer mantém as duas transferências', async () => {
  await clearAll()
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  const common = [
    '05/04/2025;Compra;Farmácia;-35,00;883,00',
    '06/04/2025;Pix;João;-100,00;783,00',
    '06/04/2025;Pix;João;-100,00;683,00',
    '07/04/2025;Compra;Uber;-23,00;660,00',
  ]
  const inter = (name: string, body: string[]) => new File([
    ['Data Lançamento;Histórico;Descrição;Valor;Saldo', ...body].join('\n'),
  ], name)
  const files = [
    inter('A.csv', ['04/04/2025;Compra;Mercado;-82,00;918,00', ...common]),
    inter('B.csv', ['08/04/2025;Compra;Restaurante;-60,00;600,00', ...common.slice().reverse()]),
  ]
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  const measurement = () => [
    store.transacoes.length,
    store.transacoes.reduce((n, row) => n - BigInt(row.valorEmCentavos), 0n),
    store.transactions.filter(row => row.counterparty === 'João').length,
  ]
  expect(measurement()).toEqual([10, 65800n, 4])
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect(measurement()).toEqual([6, 40000n, 2])
  const backup = new File([await store.exportBackup()], 'backup.json')
  await store.restoreBackup(await store.inspectBackup(backup))
  expect(measurement()).toEqual([6, 40000n, 2])
  await store.undoOverlap(store.overlapHistory[0])
  expect(measurement()).toEqual([10, 65800n, 4])
})
