import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildSummaryAnalytics } from '../analytics/summary'
import { decodeBackup } from '../backup/format'
import { db } from '../db/db'
import { readTables } from '../db/repositories/local.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'

let app: ReturnType<typeof createFinanceStore>
async function open() {
  app = createFinanceStore()
  await vi.waitFor(() => expect(app.initialLoading).toBe(false), { interval: 5 })
  expect(app.dataError).toBeNull()
}
beforeEach(async () => { await clearAll(); await open() })
afterEach(() => vi.restoreAllMocks())

const fileId = (name: string) => app.arquivos.find(x => x.nome === name)!.id
const nubank = (name: string, ...rows: string[]) => new File([
  ['Data,Valor,Identificador,Descrição', ...rows.map(r => '15/10/2026,-100.00,' + r)].join('\n'),
], name)
const mercado = 'pix-123,Mercado'
const a = nubank('A', mercado)
const b = nubank('B', mercado, 'pix-456,Farmácia')
const c = nubank('C', 'pix-456,Farmácia', mercado, 'pix-789,Padaria')
async function upload(...files: File[]) {
  await app.processUpload(files as unknown as FileList)
  expect(app.falhasDeImportacao).toEqual([])
  expect(app.dataError).toBeNull()
}
async function eraseV110(...files: string[]) {
  for (const file of files) {
    const id = fileId(file)
    await db.transaction('rw', db.files, db.transactions, async () => {
      await db.files.delete(id)
      await db.transactions.where('fileId').equals(id).delete()
    })
  }
}
async function roundTrip() {
  const json = await app.exportBackup()
  const data = decodeBackup(json).data
  await app.restoreBackup(await app.inspectBackup(new File([json], 'teste.json')))
  await open()
  expect(decodeBackup(await app.exportBackup()).data).toEqual(data)
}

it.each([['A', 'B'], ['B', 'A']])('controle — v1.1.0 apaga %s e %s antes da recuperação e reimportação', async (first, second) => {
  await upload(a, b, c)
  for (const tx of app.transactions) {
    await app.updateClassification({ kind: 'transaction', id: tx.id }, { category: tx.counterparty })
  }
  await eraseV110(first, second)
  await upload(a, b)
  await roundTrip()
  expect(app.transactions).toHaveLength(3)
  expect(app.transactions.every(tx => tx.category === tx.counterparty)).toBe(true)
  expect(app.transactions.map(tx => tx.origins?.length ?? 0).sort()).toEqual([0,1,2])
  expect(buildSummaryAnalytics(app.transactions).externalOutgoingUnits).toBe(30000n)
})

it('controle — falha na última escrita ao recuperar uma regra e promover uma origem desfaz o lote inteiro', async () => {
  await upload(nubank('X', mercado, ',Cinema'), nubank('Y', ',Cinema', mercado))
  const individual = app.transactions.find(tx => tx.fileId === fileId('X') && !tx.bankTransactionId)!
  await app.updateClassification({ kind: 'transaction', id: individual.id }, { category: 'Lazer' })
  await app.reviewOverlap(app.overlaps[0], 'merge')
  await eraseV110('X')
  const old = await readTables()
  vi.spyOn(db.settings, 'bulkDelete').mockRejectedValueOnce(new Error('falha tardia'))
  await expect(app.exportBackup()).rejects.toThrow('falha tardia')
  expect(await readTables()).toEqual(old)
  await roundTrip()
  expect(app.transactions).toHaveLength(2)
  expect(app.transactions.find(tx => tx.description === 'Cinema')?.category).toBe('Lazer')
})

it('controle — três arquivos de origem e dois valores incompatíveis preservam o estado local', async () => {
  await upload(a, b, c)
  const file = (await db.files.get(fileId('B')))!
  file.linkedRows![0].amountInUnits += 1
  await db.files.put(file)
  await eraseV110('A')
  const before = await readTables()
  await expect(app.exportBackup()).rejects.toThrow(/preservados/)
  expect(await readTables()).toEqual(before)
})

it('controle — quatro origens manuais, duas remoções antigas, restauração e desfazer', async () => {
  await upload(...['A','B','C','D'].map((name, i) => nubank(name, ',Mercado' + ' '.repeat(i))))
  for (let i = 0; i < 3; i++) await app.reviewOverlap(app.overlaps[0], 'merge')
  expect(app.transactions).toHaveLength(1)
  await app.updateClassification({ kind: 'transaction', id: app.transactions[0].id }, { category: 'Casa' })
  const ends = app.overlapHistory.flatMap(edge => [edge.leftName, edge.rightName])
  const toErase = [...new Set(ends)].sort((x, y) => ends.filter(z => z === y).length - ends.filter(z => z === x).length).slice(0, 2)
  await eraseV110(...toErase)
  await roundTrip()
  expect(app.transactions).toMatchObject([{category:'Casa'}])
  expect(app.overlapHistory).toHaveLength(1)
  await app.undoOverlap(app.overlapHistory[0])
  expect(app.transactions).toHaveLength(2)
  expect(app.transactions.filter(tx => tx.category === 'Casa')).toHaveLength(1)
})

it.each([false, true])('aba que nunca viu o arquivo excluído não pode gravar ID divergente sobre a origem sobrevivente, extrato prévio = %s', async prior => {
  if (prior) await upload(nubank('Extra', 'pix-unico,Loja'))
  const staleTab = app
  await open()
  await upload(a, b)
  await eraseV110('A')
  const originalCount = await db.files.count()
  const conflicting = new File(['Data,Valor,Identificador,Descrição\n15/10/2026,-900.00,pix-123,Mercado'], 'C incorreto')
  await staleTab.processUpload([conflicting] as unknown as FileList)
  const reloaded = createFinanceStore()
  await vi.waitFor(() => expect(reloaded.initialLoading).toBe(false), { interval: 5 })
  const backup = await reloaded.exportBackup().then(json => decodeBackup(json).preview.transactions, () => 'indisponível')
  const state = {
    rejected: staleTab.falhasDeImportacao.length === 1 || staleTab.stale,
    reloadedError: reloaded.dataError,
    backup,
    inserted: (await db.files.count()) - originalCount,
    readError: staleTab.dataError,
    value: (await db.transactions.toArray()).find(tx => tx.bankTransactionId === 'pix-123')?.amountInUnits,
  }
  expect(state).toEqual({
    rejected: true,
    inserted: 0,
    readError: null,
    reloadedError: null,
    backup: prior ? 3 : 2,
    value: 10000,
  })
  await open()
  await roundTrip()
})
