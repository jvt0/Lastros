import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import legacy from '../backup/v1.fixture.json'
import { decodeBackup } from '../backup/format'
import { FileHashConflictError, UNSCOPED } from '../domain/scope'
import { fileHash } from '../utils/fileHash'
import { db, OrganizadorFinancasDB } from './db'
import { generationKey } from './generation'
import { createAccount, createInstitution } from './repositories/accounts.repo'
import { exportBackup, prepareRestore } from './repositories/backup.repo'
import { addFile, AlreadyImportedError, getFileByHash, getFileById, getFilesByHash } from './repositories/files.repo'
import { clearAll } from './repositories/transactions.repo'
import { DB_STORES_V3 } from './schema'

const name = 'lastros-migration-test'
const settings = [...legacy.data.settings, { key: generationKey, value: 'geracao-original' }]
const previous = { ...legacy.data, settings }

async function populate() {
  const old = new Dexie(name)
  old.version(3).stores(DB_STORES_V3)
  await old.open()
  for (const [table, rows] of Object.entries(previous)) await old.table(table).bulkAdd(rows)
  old.close()
}

afterEach(async () => { await Dexie.delete(name) })

it('instala a v4 limpa com hash consultável e unicidade composta', async () => {
  const db = new OrganizadorFinancasDB(name)
  await db.open()
  try {
    expect(db.verno).toBe(4)
    expect(db.tables.map(t => t.name).sort()).toEqual(['accounts', 'files', 'institutions', 'settings', 'templates', 'transactions'])
    expect(db.files.schema.idxByName.hash.unique).toBe(false)
    expect(db.files.schema.idxByName['[scopeId+hash]'].unique).toBe(true)
    const file = { ...legacy.data.files[0], sourceType: 'generic' as const, scopeId: UNSCOPED }
    await db.files.add(file)
    await expect(db.files.add({ ...file, id: 'outro' })).rejects.toMatchObject({ name: 'ConstraintError' })
  } finally {
    db.close()
  }
})

it('migra a v3 preenchida sem associar conta nem reescrever IDs, regras ou geração', async () => {
  await populate()
  const db = new OrganizadorFinancasDB(name)
  await db.open()
  try {
    expect(db.verno).toBe(4)
    const file = previous.files[0]
    expect(await db.files.where('[scopeId+hash]').equals([UNSCOPED, file.hash]).toArray())
      .toStrictEqual([{ ...file, scopeId: UNSCOPED }])
    expect(await db.transactions.toArray()).toStrictEqual(previous.transactions)
    expect(await db.templates.toArray()).toStrictEqual(previous.templates)
    expect(await db.settings.toArray()).toStrictEqual([...settings].sort((a, b) => indexedDB.cmp(a.key, b.key)))
    expect(await db.accounts.count()).toBe(0)
    expect(await db.institutions.count()).toBe(0)
  } finally {
    db.close()
  }
})

it('aborta o versionchange inteiro se falhar a gravação dos extratos', async () => {
  await populate()
  const db = new OrganizadorFinancasDB(name)
  db.files.hook('updating', () => { throw new Error('Falha na migração') })
  await expect(db.open()).rejects.toThrow('Falha na migração')
  db.close()
  const old = new Dexie(name)
  await old.open()
  try {
    expect(old.verno).toBe(3)
    expect(old.tables.map(t => t.name).sort()).toEqual(Object.keys(previous).sort())
    expect(old.table('files').schema.idxByName.hash.unique).toBe(true)
    for (const [table, rows] of Object.entries(previous)) {
      expect(await old.table(table).toArray()).toEqual(expect.arrayContaining<unknown>(rows))
      expect(await old.table(table).count()).toBe(rows.length)
    }
  } finally {
    old.close()
  }
})

describe('escrita no formato v3 com a conexão v4 já aberta', () => {
  const file = previous.files[0]
  const current = async () => {}
  let writer: Dexie

  beforeEach(async () => {
    await clearAll()
    writer = new Dexie(db.name)
    await writer.open()
  })

  afterEach(() => { writer.close() })

  async function writeLegacy() {
    await writer.transaction('rw', writer.tables, async () => {
      for (const [table, rows] of Object.entries(previous)) await writer.table(table).bulkAdd(rows)
    })
  }

  it('consulta o arquivo ainda fora do índice e recompõe o índice na exportação sem recarregar', async () => {
    const bank = await createInstitution('Banco', null)
    const account = await createAccount(bank.id, 'Conta', null)
    await writeLegacy()
    const expected = { ...file, scopeId: UNSCOPED }
    expect(await db.files.orderBy('[scopeId+hash]').count()).toBe(0)
    expect(await getFileById(file.id)).toEqual(expected)
    expect(await getFilesByHash(file.hash)).toEqual([expected])
    expect(await getFileByHash(file.hash)).toEqual(expected)
    await expect(addFile({ ...file, id: 'outra', sourceType: 'generic', scopeId: account.id },
      'geracao-original')).rejects.toBeInstanceOf(AlreadyImportedError)
    const { data } = decodeBackup(await exportBackup(current))
    expect(data).toMatchObject({ ...legacy.data, files: [expected] })
    expect(await db.files.orderBy('[scopeId+hash]').count()).toBe(1)
    expect(await writer.table('files').get(file.id)).toEqual(expected)
    expect(await db.settings.get(generationKey)).toEqual({ key: generationKey, value: 'geracao-original' })
  })

  it('repara na reabertura e detecta uma gravação sem mudança de geração depois da prévia', async () => {
    await writeLegacy()
    db.close()
    await db.open()
    expect(await writer.table('files').get(file.id)).toEqual({ ...file, scopeId: UNSCOPED })
    const pending = await prepareRestore(JSON.stringify(legacy), current)
    const hash = await fileHash('Data;Descrição;Valor;Contraparte;ID\n01/07/2024;Compra;-0,01;Loja;003')
    const late = { ...file, id: 'tardio', hash, rowCount: 1, validRowCount: 0, ignoredRowCount: 1 }
    await writer.table('files').add(late)
    await expect(pending.commit()).rejects.toThrow('mudou')
    expect(await writer.table('files').get(late.id)).toEqual(late)
    expect(await db.transactions.toArray()).toEqual(previous.transactions)
  })

  it('reverte o reparo se a leitura do restante da base falhar e permite nova tentativa', async () => {
    await writeLegacy()
    const failedRead = vi.spyOn(db.transactions, 'toArray').mockRejectedValueOnce(new Error('Leitura interrompida'))
    try {
      await expect(exportBackup(current)).rejects.toThrow('Leitura interrompida')
    } finally {
      failedRead.mockRestore()
    }
    expect(await writer.table('files').get(file.id)).toStrictEqual(file)
    expect(await db.files.orderBy('[scopeId+hash]').count()).toBe(0)
    expect(decodeBackup(await exportBackup(current)).data.transactions).toEqual(previous.transactions)
    expect(await db.files.orderBy('[scopeId+hash]').count()).toBe(1)
  })

  it('não decide silenciosamente qual extrato preservar em uma colisão local', async () => {
    await writeLegacy()
    const copy = { ...file, id: 'cópia', rowCount: 0, validRowCount: 0 }
    await writer.table('files').add(copy)
    const raw = await writer.table('files').toArray()
    db.close()
    await db.open()
    expect(await getFilesByHash(file.hash)).toHaveLength(2)
    await expect(getFileByHash(file.hash)).rejects.toBeInstanceOf(FileHashConflictError)
    await expect(exportBackup(current)).rejects.toBeInstanceOf(FileHashConflictError)
    expect(await writer.table('files').toArray()).toEqual(raw)
    expect(await db.transactions.toArray()).toEqual(previous.transactions)
  })
})
