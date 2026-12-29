import { beforeEach, expect, it, vi } from 'vitest'
import { decodeBackup, encodeBackup } from '../backup/format'
import { db } from '../db/db'
import { createInstitution, createAccount } from '../db/repositories/accounts.repo'
import { readTables } from '../db/repositories/local.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { genericBankId } from '../domain/scope'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { timeOfDay } from './detection'
import { decisionsKey, type Decision } from './ledger'

const csv = (name: string, ...rows: string[]) => new File([
  ['Data,Valor,Identificador,Descrição,Hora', ...rows.map(row => '30/04/2026,' + row)].join('\n'),
], name)
const files = {
  A: csv('A', '-50.00,X,Loja,'),
  B: csv('B', '-50.00,X,Loja,08:00'),
  C: csv('C', '-50.00,,Loja,18:00'),
}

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
})
async function upload(...batch: File[]) {
  await store.processUpload(batch as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}

it.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])('confere a hora em todas as origens, ordem %s', async order => {
  await upload(...Array.from(order, key => files[key as keyof typeof files]))
  expect(store.overlaps).toEqual([])
  expect(store.transactions).toHaveLength(2)
  expect(await store.removeFile(store.arquivos.find(f => f.nome === 'A')!.id)).toBe(true)
  expect(store.overlaps).toEqual([])
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(2)
})

it('preserva a grafia dos horários após confirmar e restaurar, sem ignorar segundos não nulos', async () => {
  await upload(files.B, csv('D', '-50.00,,Loja,08:00:00'))
  const originals = decodeBackup(await store.exportBackup()).data.transactions
  expect(originals.map(timeOfDay).sort()).toEqual(['08:00', '08:00:00'])
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const backup = new File([await store.exportBackup()], 'copia.json')
  await store.restoreBackup(await store.inspectBackup(backup))
  expect(decodeBackup(await store.exportBackup()).data.transactions).toEqual(originals)
  expect(store.transactions).toHaveLength(1)
  await upload(csv('E', '-50.00,,Loja,08:00:01'))
  expect(store.overlaps).toEqual([])
  expect(store.transactions).toHaveLength(2)
})

it('rejeita atomicamente uma evidência tardia, permitindo reimportar após desfazer', async () => {
  await upload(files.A, files.C)
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const before = await readTables()
  const conflict = csv('D', '-50.00,X,Loja,08:00', '-10.00,Y,Extra,')
  await store.processUpload([conflict] as unknown as FileList)
  expect(store.falhasDeImportacao[0].meta).toMatch(/horários/)
  expect(await readTables()).toEqual(before)
  store = await open()
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(1)
  await store.undoOverlap(store.overlapHistory[0])
  await upload(conflict)
  expect(store.overlaps).toEqual([])
  expect(store.transactions).toHaveLength(3)
})

it.each([false, true])('suspende só o par legado contraditório, com exclusão antiga = %s', async remove => {
  await upload(files.A, files.B, files.C, csv('Outra', '-20.00,,Feira,'), csv('Outra2', '-20.00,,Feira,11:00'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const initial = decodeBackup(await store.exportBackup()).data
  const byName = (name: string) => initial.transactions.find(tx => tx.raw?.arquivoFonte === name)!
  const a = byName('A'), c = byName('C')
  const history = initial.settings.find(s => s.key === decisionsKey)!.value as Decision[]
  history.push({ id: 'legado', action: 'merge', pairs: [[a.id, c.id, a.fileId, c.fileId]] })
  expect(() => encodeBackup(initial)).toThrow(/horários/)
  await db.settings.put({ key: decisionsKey, value: history })
  if (remove) {
    await db.files.delete(a.fileId)
    await db.transactions.delete(a.id)
  }
  store = await open()
  expect(store.suspendedPairs).toBe(1)
  expect(store.transactions).toHaveLength(3)
  await expect(store.exportBackup()).rejects.toThrow(/horários/)
  expect((await db.settings.get(decisionsKey))?.value).toHaveLength(2)
  await store.undoConflicts()
  expect(store.suspendedPairs).toBe(0)
  expect(store.overlapHistory.map(h => h.id)).toEqual([history[0].id])
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(3)
})

it('a contagem usa o ID transitivo sem reescrever a importação anterior', async () => {
  await upload(files.A, csv('Outro', '-50.00,,Loja,'), files.C)
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const before = await db.files.toArray()
  await upload(csv('Y', '-50.00,Y,Loja,'))
  expect(await db.files.bulkGet(before.map(f => f.id))).toEqual(before)
  expect((await db.files.where('name').equals('Y').first())?.possibleDuplicateCount).toBe(0)
  expect(store.transactions).toHaveLength(2)
})

it('restringe a contagem de componentes ao escopo da conta', async () => {
  const institution = await createInstitution('Banco', null)
  const account = await createAccount(institution.id, 'Conta', null)
  const other = await createAccount(institution.id, 'Outra', null)
  const load = (key: string, scopeId: string, id?: string) => runImportPipeline({
    file: { id: key, name: key, sourceType: 'generic', scopeId, hash: key.repeat(64), uploadedAt: new Date().toISOString() },
    transactions: [{ id: key, bankTransactionId: id && genericBankId(institution.id, scopeId, id),
      description: 'Loja', date: '2026-04-30', amount: '-50.00' }],
    options: { dateFormat: 'yyyy-MM-dd' },
  })
  await load('a', account.id)
  await load('b', account.id, 'X')
  await load('c', other.id)
  store = await open()
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect((await load('d', account.id, 'Y')).possibleDuplicateCount).toBe(0)
  expect((await load('e', other.id, 'Y')).possibleDuplicateCount).toBe(1)
})

it('não inclui decisões suspensas na contagem de coincidências da importação', async () => {
  await upload(files.A, files.B, files.C)
  const a = store.transactions.find(tx => tx.bankTransactionId)!
  const c = store.transactions.find(tx => !tx.bankTransactionId)!
  await db.settings.put({ key: decisionsKey,
    value: [{ id: 'legado', action: 'merge', pairs: [[a.id, c.id, a.fileId, c.fileId]] }] })
  store = await open()
  expect(store.suspendedPairs).toBe(1)
  await upload(csv('Y', '-50.00,Y,Loja,'))
  expect((await db.files.where('name').equals('Y').first())?.possibleDuplicateCount).toBe(1)
  expect(store.suspendedPairs).toBe(1)
})
