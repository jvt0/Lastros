import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCounterpartyAnalytics } from '../analytics/counterparties'
import { independentTransactions } from '../analytics/independentTransactions'
import { buildInsightsAnalytics } from '../analytics/insights'
import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'
import { buildSummaryAnalytics } from '../analytics/summary'
import { detectUnusualTransactions } from '../analytics/unusualTransactions'
import { decodeBackup, type BackupData } from '../backup/format'
import legacy from '../backup/v1.fixture.json'
import { db } from '../db/db'
import { readGeneration } from '../db/generation'
import { createAccount, createInstitution, readCatalog, renameAccount } from '../db/repositories/accounts.repo'
import { exportBackup, prepareRestore } from '../db/repositories/backup.repo'
import { getFileByHash, getFilesByHash } from '../db/repositories/files.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { buildBankFingerprint } from '../domain/fingerprint'
import { indexFileScopes, UNSCOPED } from '../domain/scope'
import type { Account } from '../domain/types'
import { AlreadyImportedError, runImportPipeline } from '../pipeline/import.pipeline'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { fileHash } from '../utils/fileHash'
import { identifiedHeader, identifiedTemplate } from './generic.fixtures'
import { parseGenericCsv } from './generic.parser'

const purchase = '01/07/2024;Compra;-0,01;Loja;003'
const original = identifiedHeader + '\n' + purchase
const overlap = original + '\n02/07/2024;Pix;1,23;Loja;'
const current = async () => {}
let a: Account
let b: Account
let c: Account

async function input(id: string, account?: Account, text = original, trusted = false) {
  const csv = await new File([text], 'mesmo.csv').text()
  const trustedBankId = account && trusted
    ? { institutionId: account.institutionId, accountId: account.id, column: 'ID' } : undefined
  return {
    expectedGeneration: await readGeneration(),
    file: { id, name: 'mesmo.csv', hash: await fileHash(csv), scopeId: account?.id,
      sourceType: 'generic' as const, uploadedAt: '2024-08-01T00:00:00.000Z' },
    transactions: parseGenericCsv(csv, { ...identifiedTemplate, trustedBankId }),
  }
}

async function save(...args: Parameters<typeof input>) {
  return runImportPipeline(await input(...args))
}

async function openStore() {
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false))
  return store
}

beforeEach(async () => {
  await clearAll()
  const first = await createInstitution('Banco', null)
  const second = await createInstitution('Banco', null)
  a = await createAccount(first.id, 'Conta', null)
  b = await createAccount(first.id, 'Conta', null)
  c = await createAccount(second.id, 'Conta', null)
})
afterEach(() => vi.restoreAllMocks())

describe('isolamento por conta confirmada', () => {
  it('aceita o mesmo CSV sem ID em três contas homônimas e mantém o vínculo ao renomear', async () => {
    for (const account of [a, b, c]) {
      expect(await save(account.id, account)).toMatchObject({ newCount: 1, possibleDuplicateCount: 0 })
    }
    const hash = await fileHash(original)
    expect(await getFilesByHash(hash)).toHaveLength(3)
    expect(await getFileByHash(hash)).toBeUndefined()
    expect(await getFileByHash(hash, b.id)).toMatchObject({ id: b.id, scopeId: b.id })
    await renameAccount(b.id, 'Pessoal', null)
    expect(await db.accounts.get(b.id)).toEqual({ ...b, name: 'Pessoal' })
    for (const account of [a, b, c, undefined]) {
      await expect(save('copia', account)).rejects.toBeInstanceOf(AlreadyImportedError)
    }
    expect(await db.files.count()).toBe(3)
    const rows = await db.transactions.toArray()
    expect(rows.every(tx => !('scopeId' in tx) && !tx.bankTransactionId)).toBe(true)
    expect(buildSummaryAnalytics(rows).outgoingUnits).toBe(3n)
  })

  it.each([true, false])('recusa conflito com arquivo sem conta, legado primeiro = %s', async first => {
    await save('primeiro', first ? undefined : a)
    await expect(save('outro', first ? a : undefined)).rejects.toBeInstanceOf(AlreadyImportedError)
    expect(await db.transactions.count()).toBe(1)
  })

  it('isola IDs, preserva sobreposição sem ID e sinaliza só a conta correspondente', async () => {
    await save('a', a, original, true)
    expect(await save('b', b, original, true)).toMatchObject({ newCount: 1, duplicateCount: 0 })
    expect(await save('c', c)).toMatchObject({ newCount: 1, possibleDuplicateCount: 0 })
    expect(await save('a2', a, overlap, true)).toMatchObject({ newCount: 1, duplicateCount: 1 })
    expect(await save('b2', b, overlap)).toMatchObject({ newCount: 2, possibleDuplicateCount: 1 })
    const rows = await db.transactions.toArray()
    const scopes = indexFileScopes(await db.files.toArray())
    expect(rows).toHaveLength(6)
    expect(new Set(rows.filter(tx => tx.bankTransactionId).map(tx => tx.fingerprint)).size).toBe(2)
    expect(buildInsightsAnalytics(rows, scopes).possibleDuplicateCount).toBe(2)
    expect(independentTransactions(rows, tx => tx.description, scopes)).toHaveLength(5)
    expect(buildSummaryAnalytics(rows)).toMatchObject({ outgoingUnits: 4n, incomingUnits: 246n })
  })

  it('mantém origem desconhecida separada das contas confirmadas', async () => {
    await save('antigo')
    expect(await save('a', a, overlap)).toMatchObject({ possibleDuplicateCount: 0 })
    expect(await save('antigo2', undefined, original + '\n')).toMatchObject({ possibleDuplicateCount: 1 })
    const rows = await db.transactions.toArray()
    const scopes = indexFileScopes(await db.files.toArray())
    expect(buildInsightsAnalytics(rows, scopes).possibleDuplicateCount).toBe(2)
    expect(independentTransactions(rows, tx => tx.description, scopes)).toHaveLength(3)
  })

  it('recusa conta ausente, origem nativa e tuplas inconsistentes antes de deduplicar', async () => {
    await expect(createAccount('inexistente', 'Teste', null)).rejects.toThrow('Instituição')
    await expect(save('x', { ...a, id: 'ausente' })).rejects.toThrow('conta')
    const data = await input('x', a, original, true)
    await expect(runImportPipeline({ ...data, file: { ...data.file, sourceType: 'inter' } })).rejects.toThrow('conta')
    await save('a', a, original, true)
    for (const bankTransactionId of [data.transactions[0].bankTransactionId, 'simples',
      JSON.stringify(['generic:v1', c.institutionId, b.id, '003']),
      JSON.stringify(['generic:v1', b.institutionId, b.id, '000']),
      JSON.stringify(['generic:v2', b.institutionId, b.id, '003'])]) {
      const other = await input('b', b)
      other.transactions[0].bankTransactionId = bankTransactionId
      await expect(runImportPipeline(other)).rejects.toThrow('Identificador bancário')
    }
    expect(await db.files.count()).toBe(1)
  })

  it('preserva duas séries mensais e o histórico consolidado para atípicas no store', async () => {
    const csv = [identifiedHeader, ...['01', '02', '03'].map(m => '01/' + m + '/2024;Plano;-50,01;Loja;'),
      '02/03/2024;Extra;-150,03;Loja;'].join('\n')
    await save('a', a, csv)
    await save('b', b, csv)
    const store = await openStore()
    const rows = store.transactions
    expect(store.fileScopes.size).toBe(2)
    expect(buildInsightsAnalytics(rows, store.fileScopes).possibleDuplicateCount).toBe(0)
    const recurring = detectPossibleRecurringCharges(rows, store.fileScopes)
    expect(recurring.charges).toHaveLength(2)
    expect(recurring.totalMonthlyUnits).toBe(10002n)
    expect(detectUnusualTransactions(rows, store.fileScopes)).toMatchObject([
      { amountUnits: 15003n, twiceMedianUnits: 10002n }, { amountUnits: 15003n, twiceMedianUnits: 10002n },
    ])
  })

  it('mantém regra P15 compartilhada, exceção individual, totais e integridade ao excluir', async () => {
    await save('a', a)
    await save('b', b)
    const store = await openStore()
    const tx = store.transactions.find(tx => tx.fileId === 'a')!
    await store.updateClassification({ kind: 'counterparty', id: 'cp:loja' }, { category: 'Casa' })
    await store.updateClassification({ kind: 'transaction', id: tx.id }, { tags: ['Viagem'] })
    expect(store.transactions.every(tx => tx.category === 'Casa')).toBe(true)
    expect(buildCounterpartyAnalytics(store.transactions).counterparties).toHaveLength(1)
    expect(buildSummaryAnalytics(store.transactions).outgoingUnits).toBe(2n)
    expect(await store.removeFile('a')).toBe(true)
    expect(store.transactions).toMatchObject([{ fileId: 'b', category: 'Casa' }])
    expect(store.classifications.transactions.size).toBe(0)
    expect(store.fileScopes.has('a')).toBe(false)
    expect(await store.removeFile('b')).toBe(true)
    expect(store.classifications.counterparties.size).toBe(0)
    expect(await db.accounts.count()).toBe(3)
    await save('novo', a)
    expect(await db.transactions.count()).toBe(1)
  })
})

describe('compatibilidade e concorrência', () => {
  it.each(['extrato', 'instituição', 'vínculo da conta'])('protege a exclusão após mudança de %s', async change => {
    await save('a', a)
    const store = await openStore()
    // Os nomes de a, b e c são idênticos. A identidade do vínculo também importa.
    if (change === 'extrato') await db.files.update('a', { scopeId: b.id })
    if (change === 'instituição') await db.institutions.update(a.institutionId, { name: 'Novo nome' })
    if (change === 'vínculo da conta') await db.accounts.update(a.id, { institutionId: c.institutionId })
    expect(await store.removeFile('a')).toBe(false)
    expect(store.stale).toBe(true)
    expect(store.error).toContain('Recarregue')
    expect(await db.files.count()).toBe(1)
    expect(await db.transactions.count()).toBe(1)
    expect(await (await openStore()).removeFile('a')).toBe(true)
  })

  it('valida a v1 original antes de converter e restaura todas as linhas sem atribuição retroativa', async () => {
    const json = JSON.stringify(legacy)
    const pending = await prepareRestore(json, current)
    expect(pending.hasData).toBe(true) // Somente o cadastro estava preenchido.
    await pending.commit()
    const data = decodeBackup(await exportBackup(current)).data
    expect(data).toEqual({ ...legacy.data, files: [{ ...legacy.data.files[0], scopeId: UNSCOPED }],
      accounts: [], institutions: [] })
    expect(data.files[0].hash).toBe(await fileHash(overlap))
    const store = await openStore()
    expect(store.arquivos[0].meta).toContain('Conta não confirmada')
    expect(store.transactions.every(tx => tx.category === 'Casa')).toBe(true)
    expect(store.transactions.find(tx => tx.bankTransactionId)?.tags).toEqual(['Feira'])
    const generation = await readGeneration()
    const institution = await createInstitution('Nova', generation)
    const account = await createAccount(institution.id, 'Nova', generation)
    await expect(save('a', account, overlap)).rejects.toBeInstanceOf(AlreadyImportedError)
    const altered = structuredClone(legacy)
    altered.data.files.push({ ...altered.data.files[0], id: 'repetido' })
    expect(() => decodeBackup(JSON.stringify(altered))).toThrow('Hash')
    expect(() => decodeBackup(json.replace('"files":', '"accounts":[],"files":'))).toThrow('Conjunto de dados')
    expect(() => decodeBackup(json.replace('"hash":', '"scopeId":"","hash":'))).toThrow('Extrato')
    expect(() => decodeBackup(json.replace('antigo.csv', 'novo.csv'))).toThrow('corrompido')
  })

  it('restaura e reexporta a v2 com vínculos, nomes, classificações e hashes repetidos entre contas', async () => {
    await save('a', a, overlap, true)
    await save('b', b, overlap, true)
    await renameAccount(b.id, 'Outra', null)
    const store = await openStore()
    await store.updateClassification({ kind: 'counterparty', id: 'cp:loja' }, { category: 'Casa' })
    const json = await store.exportBackup()
    expect(JSON.parse(json).formatVersion).toBe(2)
    const originalData = decodeBackup(json).data
    expect(await store.clearAll()).toBe(true)
    expect(await readCatalog()).toEqual({ institutions: [], accounts: [] })
    const pending = await store.inspectBackup(new File([json], 'backup.json'))
    expect(pending.hasData).toBe(false)
    expect(pending.preview).toMatchObject({ institutions: 2, accounts: 3 })
    await store.restoreBackup(pending)
    expect(decodeBackup(await store.exportBackup()).data).toEqual(originalData)
    expect(store.fileScopes).toEqual(new Map([['a', a.id], ['b', b.id]]))
    expect(store.arquivos.find(f => f.id === 'b')?.meta).toContain('Banco · Outra')
    expect(store.transactions.filter(tx => tx.category === 'Casa')).toHaveLength(4)
    await expect(save('a2', a, overlap)).rejects.toBeInstanceOf(AlreadyImportedError)
    expect(await save('b2', b, original, true)).toMatchObject({ newCount: 0, duplicateCount: 1 })
  })

  it('rejeita vínculos inválidos e incoerência com generic:v1 mesmo com fingerprint recalculado', async () => {
    await save('a', a, original, true)
    await save('b', b)
    const json = await exportBackup(current)
    const changes: Array<(data: BackupData) => void> = [
      d => d.accounts.push(d.accounts[0]),
      d => d.institutions.push(d.institutions[0]),
      d => { d.accounts[0].institutionId = 'ausente' },
      d => { d.accounts[0].id = UNSCOPED },
      d => { d.institutions[0].name = ' ' },
      d => { d.files[0].scopeId = 'ausente' },
      d => { d.files[0].scopeId = b.id },
      d => { d.files[0].scopeId = c.id },
      d => { d.files[0].scopeId = UNSCOPED },
      d => { d.files[1].scopeId = UNSCOPED },
      d => { d.files[0].sourceType = 'nubank' },
      d => { d.accounts.find(item => item.id === a.id)!.institutionId = c.institutionId },
      d => {
        const tx = d.transactions.find(tx => tx.bankTransactionId)!
        tx.bankTransactionId = JSON.stringify(['generic:v1', b.institutionId, b.id, '003'])
        tx.id = tx.fingerprint = buildBankFingerprint('generic', tx.bankTransactionId)
      },
    ]
    for (const change of changes) {
      const parsed = JSON.parse(json)
      change(parsed.data)
      expect(() => decodeBackup(JSON.stringify(parsed))).toThrow(/^(?!Backup alterado)/)
    }
    expect(() => decodeBackup(json.replace('"accounts":', '"outras":'))).toThrow('Conjunto de dados')
    expect(() => decodeBackup(json.replace('"name":"Banco"', '"name":"Outro"'))).toThrow('corrompido')
  })

  it('impede retirar o vínculo de uma tupla que aponta para uma conta local', async () => {
    const data = await input('a', a, original, true)
    await expect(runImportPipeline({ ...data, file: { ...data.file, scopeId: UNSCOPED } }))
      .rejects.toThrow('Identificador bancário')
    await runImportPipeline(data)
    const backup = JSON.parse(await exportBackup(current))
    backup.data.files[0].scopeId = UNSCOPED
    expect(() => decodeBackup(JSON.stringify(backup))).toThrow('Identificador bancário')
  })

  it('limpa também um cadastro sem arquivos e protege a edição em outra aba', async () => {
    const store = await openStore()
    expect(store.hasCatalog).toBe(true)
    expect(store.arquivos).toHaveLength(0)
    expect(await store.clearAll()).toBe(true)
    expect(store.hasCatalog).toBe(false)
    expect(await readCatalog()).toEqual({ institutions: [], accounts: [] })
    await expect(createInstitution('Outra aba', null)).rejects.toThrow('outra aba')
  })

  it('serializa disputas por hash e reverte o arquivo se falhar o lote de transações', async () => {
    const inputs = await Promise.all([input('a', a), input('copia', a), input('b', b)])
    const results = await Promise.allSettled(inputs.map(runImportPipeline))
    expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(2)
    expect(results.find(item => item.status === 'rejected')?.reason).toBeInstanceOf(AlreadyImportedError)
    vi.spyOn(db.transactions, 'bulkAdd').mockRejectedValueOnce(new Error('Falha no lote'))
    await expect(save('c', c)).rejects.toThrow('Falha no lote')
    expect(await db.files.count()).toBe(2)
    expect(await db.transactions.count()).toBe(2)
    expect(await save('c', c)).toMatchObject({ newCount: 1 })
  })

  it('serializa a disputa entre origem desconhecida e conta confirmada com o mesmo hash', async () => {
    const inputs = await Promise.all([input('legado'), input('confirmado', a)])
    const race = await Promise.allSettled(inputs.map(runImportPipeline))
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(race.find(r => r.status === 'rejected')?.reason).toBeInstanceOf(AlreadyImportedError)
    expect(await db.files.count()).toBe(1)
    expect(await db.transactions.count()).toBe(1)
  })

  it('impede sobrescrita do cadastro alterado após a prévia ou após carregar outra aba', async () => {
    const store = await openStore()
    const json = await store.exportBackup()
    const pending = await store.inspectBackup(new File([json], 'backup.json'))
    await renameAccount(a.id, 'Alterada', null)
    await expect(store.restoreBackup(pending)).rejects.toThrow('mudou')
    expect(await store.clearAll()).toBe(false)
    expect(store.stale).toBe(true)
    expect((await db.accounts.get(a.id))?.name).toBe('Alterada')
    const preview = await prepareRestore(json, current)
    await createInstitution('Adicional', null)
    await expect(preview.commit()).rejects.toThrow('mudou')
  })

  it('reverte as seis tabelas e invalida importação e edição antigas após restauração efetiva', async () => {
    await save('a', a, overlap, true)
    const stale = await input('b', b)
    const json = await exportBackup(current)
    const before = await readCatalog()
    const pending = await prepareRestore(JSON.stringify(legacy), current)
    vi.spyOn(db.settings, 'bulkAdd').mockRejectedValueOnce(new Error('Falha no último lote'))
    await expect(pending.commit()).rejects.toThrow('Falha no último lote')
    expect(await readCatalog()).toEqual(before)
    expect(await readGeneration()).toBeNull()
    expect(decodeBackup(await exportBackup(current)).data).toEqual(decodeBackup(json).data)
    await (await prepareRestore(json, current)).commit()
    await expect(runImportPipeline(stale)).rejects.toThrow('outra aba')
    await expect(renameAccount(a.id, 'Obsoleta', null)).rejects.toThrow('outra aba')
    expect(await readCatalog()).toEqual(before)
    expect(await db.files.count()).toBe(1)
  })
})
