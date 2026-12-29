// Salvar em src/db/. O Vitest do projeto usa fake-indexeddb isolado.
// Simula o contrato de escrita de um cliente v3 ainda aberto na migração.
import Dexie from 'dexie'
import { indexedDB as fakeDatabase } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { decodeBackup } from '../backup/format'
import { buildBankFingerprint, buildPossibleDuplicateKey } from '../domain/fingerprint'
import { fileHash } from '../utils/fileHash'
import { db } from './db'
import { readGeneration } from './generation'
import { createInstitution, createAccount } from './repositories/accounts.repo'
import { exportBackup } from './repositories/backup.repo'
import { AlreadyImportedError, addFile, getFileByHash } from './repositories/files.repo'
import { DB_NAME, DB_STORES_V3 } from './schema'

if (globalThis.indexedDB !== fakeDatabase) throw new Error('Este teste requer o fake-indexeddb do Vitest.')

let old: Dexie
beforeEach(async () => {
  db.close()
  await Dexie.delete(DB_NAME)
  old = new Dexie(DB_NAME)
  old.version(3).stores(DB_STORES_V3)
  await old.open()
})

afterEach(async () => {
  old.close()
  db.close()
  await Dexie.delete(DB_NAME)
})

async function uploadV3(id: string) {
  const csv = 'Data,Valor,Identificador,Descrição\n31/03/2026,-12.34,' + id + ',Mercado'
  const file = {
    id, name: id + '.csv', sourceType: 'nubank' as const, hash: await fileHash(csv),
    uploadedAt: '2026-04-01T00:00:00.000Z', rowCount: 1, validRowCount: 1, ignoredRowCount: 0,
  }
  const fingerprint = buildBankFingerprint('nubank', id)
  const tx = {
    id: fingerprint, fingerprint, bankTransactionId: id, sourceRowId: 'row-2',
    fileId: file.id, source: file.sourceType, date: '2026-03-31', dateTs: Date.parse('2026-03-31'),
    direction: 'out' as const, amountInUnits: 1234, precision: 2, currency: 'BRL',
    description: 'Mercado', descriptionNormalized: 'mercado',
  }
  await old.transaction('rw', old.table('files'), old.table('transactions'), async () => {
    await old.table('files').add(file)
    await old.table('transactions').add({ ...tx, possibleDuplicateKey: buildPossibleDuplicateKey(tx) })
  })
  return file
}

async function twoVersions() {
  const first = await uploadV3('anterior')
  await db.open()
  // A conexão v3 recebe versionchange. O Dexie 4.4.2 tenta reabri-la no próximo uso.
  const later = await uploadV3('posterior')
  old.close()
  db.close()
  await db.open()
  return { first, later }
}

it('exporta os dois extratos nativos, inclusive o gravado pelo cliente antigo após a migração', async () => {
  await twoVersions()
  const { data } = decodeBackup(await exportBackup(async () => {}))
  expect(data.transactions).toHaveLength(2)
  expect(data.files.map(f => [f.id, f.scopeId]).sort()).toEqual([['anterior', ''], ['posterior', '']])
})

it('inclui o extrato pós-migração na consulta sem conta e bloqueia seu hash em conta confirmada', async () => {
  const { later } = await twoVersions()
  const generation = await readGeneration()
  const inst = await createInstitution('Banco', generation)
  const account = await createAccount(inst.id, 'Conta', generation)
  expect.soft(await getFileByHash(later.hash)).toMatchObject({ id: later.id })
  await expect(addFile({
    ...later, id: 'outro', sourceType: 'generic', scopeId: account.id,
    rowCount: 0, validRowCount: 0,
  }, generation)).rejects.toBeInstanceOf(AlreadyImportedError)
})

it('faz a migração normal preservando o vínculo de cada lançamento e os valores', async () => {
  const item = await uploadV3('normal')
  old.close()
  await db.open()
  const { data } = decodeBackup(await exportBackup(async () => {}))
  expect(data.files).toEqual([{ ...item, scopeId: '' }])
  expect(data.transactions).toMatchObject([{ fileId: item.id, amountInUnits: 1234, direction: 'out' }])
  expect(await getFileByHash(item.hash)).toMatchObject({ id: item.id, scopeId: '' })
})

it('mantém rejeição de v2 externo com campo de escopo omitido', async () => {
  await uploadV3('normal')
  old.close()
  await db.open()
  const json = JSON.parse(await exportBackup(async () => {}))
  delete json.data.files[0].scopeId
  // Valida a estrutura via codificador, sem depender da reprovação pelo checksum.
  const { encodeBackup } = await import('../backup/format')
  expect(() => encodeBackup(json.data)).toThrow()
})
