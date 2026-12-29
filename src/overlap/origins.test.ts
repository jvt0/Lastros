import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { independentTransactions } from '../analytics/independentTransactions'
import { countPossibleDuplicates } from '../analytics/possibleDuplicates'
import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'
import { detectUnusualTransactions } from '../analytics/unusualTransactions'
import { buildSummaryAnalytics } from '../analytics/summary'
import { decodeBackup, encodeBackup } from '../backup/format'
import { db } from '../db/db'
import { generationKey, readGeneration } from '../db/generation'
import { clearAll, findAll, getTransactionsByFileId } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { decisionsKey, type Decision } from './ledger'

const header = 'Data,Valor,Identificador,Descrição'
const purchase = '01/02/2026,-50.00,001,Supermercado'
const medication = '01/02/2026,-25.00,002,Farmácia'
const file = (name: string, ...rows: string[]) => new File([[header, ...rows].join('\n')], name)
const a = file('A.csv', purchase)
const b = file('B.csv', medication, purchase)
const backup = (json: string) => new File([json], 'backup.json')

let store: ReturnType<typeof createFinanceStore>
async function open() {
  const view = createFinanceStore()
  await vi.waitFor(() => expect(view.initialLoading).toBe(false), { interval: 5 })
  expect(view.dataError).toBeNull()
  return view
}
const id = (name: string) => store.arquivos.find(f => f.nome === name)!.id
const upload = (...files: File[]) => store.processUpload(files as unknown as FileList)
const total = () => buildSummaryAnalytics(store.transactions).outgoingUnits
beforeEach(async () => {
  await clearAll()
  store = await open()
})
afterEach(() => vi.restoreAllMocks())

describe('ocorrências identificadas e transferência de origem', () => {
  it.each([true, false])('preserva a última ocorrência e exceções, removendo A primeiro = %s', async first => {
    await upload(a)
    expect(total()).toBe(5000n)
    const key = store.transactions[0].id
    await store.updateClassification({ kind: 'counterparty', id: 'cp:supermercado' }, { category: 'Casa', tags: ['Comida'] })
    await store.updateClassification({ kind: 'transaction', id: key }, { tags: ['Feira'], excludedTags: ['Comida'] })
    await upload(b)
    expect(total()).toBe(7500n)
    expect(store.overlaps).toEqual([])
    expect(await getTransactionsByFileId(id('B.csv'))).toHaveLength(2)
    const traced = store.transactions.find(tx => tx.id === key)!
    expect(traced.origins).toMatchObject([{ id: key, fileId: id('B.csv'), raw: { indexNoArquivo: '3', arquivoFonte: 'B.csv' } }])
    const json = await store.exportBackup()
    expect(JSON.parse(json).formatVersion).toBe(3)
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(backup(json)))
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(json).data)
    const removed = first ? 'A.csv' : 'B.csv', other = first ? 'B.csv' : 'A.csv'
    const deleted = id(removed)
    expect(await store.removeFile(deleted)).toBe(true)
    store = await open()
    expect(total()).toBe(first ? 7500n : 5000n)
    expect(store.transactions.find(tx => tx.id === key)).toMatchObject({
      fileId: id(other), category: 'Casa', tags: ['Feira'], raw: { arquivoFonte: other },
    })
    const updated = await store.exportBackup()
    expect(updated).not.toContain(removed)
    expect(updated).not.toContain(deleted)
    expect(await store.removeFile(id(other))).toBe(true)
    expect(total()).toBe(0n)
    expect(store.classifications.transactions.size + store.classifications.counterparties.size).toBe(0)
  })

  it('reverte promoção interrompida sem apagar arquivo, origem ou classificação', async () => {
    await upload(a, b)
    const before = decodeBackup(await store.exportBackup()).data
    vi.spyOn(db.transactions, 'bulkPut').mockRejectedValueOnce(new Error('falha ao transferir'))
    expect(await store.removeFile(id('A.csv'))).toBe(false)
    expect(decodeBackup(await store.exportBackup()).data).toEqual(before)
    expect(total()).toBe(7500n)
  })

  it('bloqueia ID conflitante ou repetido em linhas diferentes e conserva os demais arquivos', async () => {
    await upload(a)
    await upload(file('duplicado', medication, medication), ...['02/02/2026,-50.00', '01/02/2026,50.00',
      '01/02/2026,-10.00'].map(v => file(v, medication, v + ',001,Supermercado')))
    expect(store.falhasDeImportacao).toHaveLength(4)
    expect(store.arquivos).toHaveLength(1)
    expect(total()).toBe(5000n)
    await upload(file('outro', purchase.replace('001', '003')))
    expect(total()).toBe(10000n)
    expect(store.overlaps).toHaveLength(0)
  })

  it('conserva uma base v4 sem reescrever registros e não deduz os vínculos que já haviam sido descartados', async () => {
    await upload(a)
    const original = await db.transactions.toArray()
    const [f] = await db.files.toArray()
    await db.files.add({ ...f, id: 'tardio', hash: 'a'.repeat(64), validRowCount: 0, ignoredRowCount: 1 })
    db.close()
    await db.open()
    store = await open()
    const originalBackup = await store.exportBackup()
    expect(JSON.parse(originalBackup).formatVersion).toBe(2)
    expect(await db.transactions.toArray()).toEqual(original)
    expect(await getTransactionsByFileId('tardio')).toHaveLength(0)
    await upload(b)
    expect((await db.settings.get(generationKey))?.value).toMatchObject({ overlap: 1 })
    expect(await readGeneration()).toBeNull()
    expect(await store.removeFile(f.id)).toBe(true)
    expect(await store.removeFile(id('B.csv'))).toBe(true)
    expect(total()).toBe(0n)
    await store.restoreBackup(await store.inspectBackup(backup(originalBackup)))
    expect(await db.transactions.toArray()).toEqual(original)
  })

  it('recusa backup com linha ausente, origem inválida, divergência financeira ou contagem adulterada', async () => {
    await upload(a, b)
    const snapshot = decodeBackup(await store.exportBackup()).data
    for (const fault of ['ausente', 'arquivo', 'valor', 'contagem', 'repetida', 'linha']) {
      const data = structuredClone(snapshot)
      const f = data.files.find(f => f.linkedRows)!
      const row = f.linkedRows![0]
      if (fault === 'ausente') delete f.linkedRows
      if (fault === 'arquivo') row.fileId = 'ausente'
      if (fault === 'valor') { row.amountInUnits++; delete row.possibleDuplicateKey }
      if (fault === 'contagem') f.linkedRowCount = 0
      if (fault === 'repetida') f.linkedRows!.push(row)
      if (fault === 'linha') row.raw!.indexNoArquivo = '2'
      expect(() => encodeBackup(data)).toThrow()
    }
  })
})

describe('decisões na projeção, análises e backup', () => {
  const monthly = ['01/01/2026', '01/02/2026', '01/03/2026'].map(day => day + ',-10.00,,Plano')
  it('respeita uma separação na seleção, em recorrências e no histórico das atípicas', async () => {
    await upload(file('Janeiro', monthly[0]), file('Ano', ...monthly, '03/03/2026,-20.00,,Plano', '04/03/2026,-150.00,,Plano'))
    const recurring = () => detectPossibleRecurringCharges(store.transactions).charges
    const unusual = () => detectUnusualTransactions(store.transactions)
    expect(countPossibleDuplicates(store.transactions)).toBe(2)
    expect(recurring()).toHaveLength(1)
    expect(unusual()).toHaveLength(0)
    await store.reviewOverlap(store.overlaps[0], 'separate')
    store = await open()
    expect(independentTransactions(store.transactions, () => '')).toHaveLength(6)
    expect(countPossibleDuplicates(store.transactions)).toBe(0)
    expect(recurring()).toHaveLength(0)
    expect(unusual()).toMatchObject([{ amountUnits: 15000n }])
    await store.undoOverlap(store.overlapHistory[0])
    expect(recurring()).toHaveLength(1)
    expect(unusual()).toHaveLength(0)
    await upload(file('Outro', monthly[0], '10/05/2026,1.00,,Crédito'))
    expect(countPossibleDuplicates(store.transactions)).toBe(3)
  })

  it('restaura confirmação e separação reversíveis com todas as linhas originais', async () => {
    await upload(file('Base', ...monthly), file('Outro', ...monthly, medication.replace('02/2026', '04/2026')))
    const initial = store.overlaps[0]
    await store.reviewOverlap(initial, 'separate', initial.pairs[0])
    await store.reviewOverlap(store.overlaps[0], 'merge')
    const json = await store.exportBackup()
    expect(decodeBackup(json).preview.transactions).toBe(5)
    expect(await findAll()).toHaveLength(5)
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(backup(json)))
    expect(store.overlapHistory).toHaveLength(2)
    expect(store.overlaps).toHaveLength(0)
    expect(await db.transactions.count()).toBe(7)
    expect(countPossibleDuplicates(store.transactions)).toBe(0)
    await store.undoOverlap(store.overlapHistory[0])
    expect(store.transactions).toHaveLength(7)
    await store.undoOverlap(store.overlapHistory[0])
    expect(store.overlaps[0].pairs).toHaveLength(3)
    expect(countPossibleDuplicates(store.transactions)).toBe(6)
  })

  it('rejeita decisões com ciclo, referência ausente, par reutilizado ou dia diferente', async () => {
    await upload(file('Base', ...monthly), file('Outro', ...monthly, medication.replace('02/2026', '04/2026')))
    await store.reviewOverlap(store.overlaps[0], 'merge')
    const snapshot = decodeBackup(await store.exportBackup()).data
    for (const fault of ['ausente', 'ciclo', 'reuso', 'data', 'mesmo arquivo']) {
      const data = structuredClone(snapshot)
      const decisions = data.settings.find(s => s.key === decisionsKey)!.value as Decision[]
      const pairs = decisions[0].pairs
      if (fault === 'ausente') pairs[0][0] = 'ausente'
      if (fault === 'ciclo') decisions.push({ ...decisions[0], id: 'novo' })
      if (fault === 'reuso') pairs.push(pairs[0])
      if (fault === 'data') { pairs[0][0] = pairs[1][0]; pairs.splice(1, 1) }
      if (fault === 'mesmo arquivo') pairs[0][2] = pairs[0][3]
      expect(() => encodeBackup(data)).toThrow()
    }
  })
})

describe('mudanças posteriores à revisão', () => {
  it.each([true, false])('não apaga a última origem sem perceber a exclusão concorrente, A primeiro = %s', async first => {
    await upload(a, b)
    const key = store.transactions.find(tx => tx.bankTransactionId === '001')!.id
    await store.updateClassification({ kind: 'transaction', id: key }, { category: 'Casa' })
    const other = await open()
    const [x, y] = first ? [id('A.csv'), id('B.csv')] : [id('B.csv'), id('A.csv')]
    expect(await store.removeFile(x)).toBe(true)
    expect(await other.removeFile(y)).toBe(false)
    expect(other.stale).toBe(true)
    expect((await open()).classifications.transactions.get(key)).toEqual({ category: 'Casa' })
  })

  it('não aceita uma decisão incompatível entre um lançamento com ID e outro sem ID', async () => {
    await upload(a, file('sem ID', purchase.replace('001,Supermercado', ',Outro')))
    expect(store.overlaps).toHaveLength(0)
    const data = decodeBackup(await store.exportBackup()).data
    const [x, y] = data.transactions
    data.settings.push({ key: decisionsKey, value: [{ id: 'falso', action: 'merge', pairs: [[x.id, y.id, x.fileId, y.fileId]] }] })
    expect(() => encodeBackup(data)).toThrow(/incompatível/)
  })

  it('reconhece a decisão anterior mesmo se uma linha bancária promovida tiver outra descrição', async () => {
    await upload(a, file('sem ID', purchase.replace('001,', ',')))
    await store.reviewOverlap(store.overlaps[0], 'merge')
    await upload(file('retificado', purchase.replace('Supermercado', 'Outro texto')))
    expect(total()).toBe(5000n)
    expect(await store.removeFile(id('A.csv'))).toBe(true)
    expect(total()).toBe(5000n)
    const json = await store.exportBackup()
    expect(json).not.toContain('A.csv')
    await store.restoreBackup(await store.inspectBackup(backup(json)))
    expect(total()).toBe(5000n)
    await store.undoOverlap(store.overlapHistory[0])
    expect(total()).toBe(10000n)
  })

  it('preserva separação quando a remoção da origem sem saldo deixa saldos distintos', async () => {
    const inter = (name: string, balance: string) => new File([
      'Data Lançamento;Histórico;Descrição;Valor;Saldo\n01/04/2026;Pix;Loja;-50,00;' + balance,
    ], name)
    await upload(inter('A', ''), inter('B', '100,00'), inter('C', '200,00'))
    const group = (name: string) => store.overlaps.find(g => [g.leftName, g.rightName].includes(name))!
    await store.reviewOverlap(group('C'), 'separate')
    await store.reviewOverlap(group('B'), 'merge')
    expect(await store.removeFile(id('A'))).toBe(true)
    expect(total()).toBe(10000n)
    expect(store.overlapHistory).toMatchObject([{ action: 'separate' }])
    expect(countPossibleDuplicates(store.transactions)).toBe(0)
    expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(2)
  })

  it('mantém o alerta para duas confirmações independentes ainda sobrepostas', async () => {
    const day = purchase.replace('001,', ',')
    await upload(...['A', 'B', 'C', 'D'].map(name => file(name, day + ' '.repeat(name.charCodeAt(0) - 65))))
    const initial = store.overlaps[0]
    const names = [initial.leftName, initial.rightName]
    await store.reviewOverlap(initial, 'merge')
    await store.reviewOverlap(store.overlaps.find(g => !names.includes(g.leftName) && !names.includes(g.rightName))!, 'merge')
    expect(store.overlaps).toHaveLength(1)
    expect(countPossibleDuplicates(store.transactions)).toBe(2)
    await store.reviewOverlap(store.overlaps[0], 'separate')
    expect(countPossibleDuplicates(store.transactions)).toBe(0)
  })
})

it('divide um lote por arquivos sobreviventes quando a exclusão muda os dois lados do histórico', async () => {
  const rows = ['Loja', 'Café', 'Padaria', 'Mercado'].map((name, i) => '0' + (i + 1) + '/02/2026,-1.00,,' + name)
  await upload(file('A', ...rows), file('B', ...rows, '06/02/2026,2.00,,Outro'))
  const [first, second] = [store.overlaps[0].leftName, store.overlaps[0].rightName]
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await upload(file('C', ...rows.slice(0, 2)), file('D', ...rows.slice(2)))
  while (store.overlaps.length) await store.reviewOverlap(store.overlaps[0], 'merge')
  const bridge = [first, second].find(name => store.overlapHistory.every(g => g.leftName === name || g.rightName === name))!
  expect(await store.removeFile(id(bridge))).toBe(true)
  expect(store.overlapHistory.length).toBeGreaterThan(0)
  for (const group of store.overlapHistory) {
    for (const pair of group.pairs) {
      expect(pair.left.fileId).toBe(id(group.leftName))
      expect(pair.right.fileId).toBe(id(group.rightName))
    }
  }
  expect(total()).toBe(400n)
  expect(decodeBackup(await store.exportBackup()).preview.files).toBe(3)
})
