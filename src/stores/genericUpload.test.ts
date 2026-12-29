import { nanoid } from 'nanoid'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeBackup } from '../backup/format'
import { db } from '../db/db'
import { clearAll } from '../db/repositories/transactions.repo'
import { identifiedHeader, identifiedTemplate, signedTemplate, statement } from '../importers/generic.fixtures'
import { fileHash } from '../utils/fileHash'
import { createFinanceStore, type GenericOrigin } from './financeStore.svelte'

const file = (text: string) => new File([text], 'extrato.csv')
const entry = file(statement('-4,50'))
const purchase = '29/02/2024;Compra;-10,15;Mercado;001'

function newOrigin(): GenericOrigin {
  const institution = { id: nanoid(), name: signedTemplate.bankName }
  return {
    institution, account: { id: nanoid(), name: 'Poupança', institutionId: institution.id },
    newAccount: true, newInstitution: true,
  }
}

async function open() {
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.loading).toBe(false), { interval: 5 })
  expect(store.dataError).toBeNull()
  return store
}

describe('importação genérica confirmada', () => {
  let store: Awaited<ReturnType<typeof open>>
  let origin: GenericOrigin
  let existing: GenericOrigin

  beforeEach(async () => {
    await clearAll()
    store = await open()
    origin = newOrigin()
    existing = { ...origin, newInstitution: false, newAccount: false }
  })
  afterEach(() => vi.restoreAllMocks())

  it('preserva centavos, datas, repetições legítimas e o cadastro após a recarga', async () => {
    const result = await store.importGeneric(file(statement('-100,00', '-100,00', '0,01')), signedTemplate, origin)
    expect(result).toMatchObject({ totalCount: 3, newCount: 3, duplicateCount: 0 })
    expect(store.arquivos[0].resumo).toContain('Instituição Alfa · Poupança')
    const reloaded = await open()
    expect(reloaded.catalog).toEqual({ institutions: [origin.institution], accounts: [origin.account] })
    expect(reloaded.fileScopes.get(result.fileId)).toBe(origin.account.id)
    expect(reloaded.transacoes.map(t => t.valorEmCentavos).sort((a, b) => a - b)).toEqual([-10000, -10000, 1])
    expect(reloaded.transactions.every(t => t.date === '2024-02-29' && t.source === 'generic')).toBe(true)
    expect(await db.templates.count()).toBe(0)
  })

  it('aplica a codificação escolhida ao texto e ao hash e isola contas do mesmo banco', async () => {
    const text = statement('-5,00').replace('Exemplo', 'Café').replace(/\n/g, '\r\n')
    const bytes = Uint8Array.from(text, c => c.charCodeAt(0))
    const source = new File([bytes], 'windows.csv')
    const options = { ...signedTemplate, encoding: 'windows-1252' as const }
    await expect(store.importGeneric(source, signedTemplate, origin)).rejects.toThrow(/Codificação/)
    await store.importGeneric(source, options, origin)
    expect((await db.files.toArray())[0].hash).toBe(await fileHash(text))
    const utf8 = file('\uFEFF' + text.replace(/\r/g, ''))
    await expect(store.importGeneric(utf8, signedTemplate, existing)).rejects.toThrow(/já foi importado/)
    const account = { ...origin.account, id: nanoid(), name: 'Corrente' }
    await store.importGeneric(utf8, signedTemplate, { ...existing, newAccount: true, account })
    expect(store.transactions.map(t => t.description)).toEqual(['Café', 'Café'])
    expect(store.catalog.accounts).toHaveLength(2)
  })

  it('mantém as duas origens do mesmo pagamento, sua classificação e a conta no backup', async () => {
    const mapping = { ...identifiedTemplate, trustedBankId: {
      column: 'ID', institutionId: origin.institution.id, accountId: origin.account.id,
    } }
    const text = identifiedHeader + '\n' + purchase
    const first = await store.importGeneric(file(text), mapping, origin)
    const id = store.transactions[0].id
    await store.updateClassification({ kind: 'transaction', id }, { category: 'Casa' })
    const second = await store.importGeneric(file(text + '\n01/03/2024;Pix;7,89;Padaria;002'), mapping, existing)
    expect(second).toMatchObject({ totalCount: 2, newCount: 1, duplicateCount: 1 })
    expect(store.transactions).toHaveLength(2)
    const backup = await store.exportBackup()
    expect(decodeBackup(backup).data.accounts).toEqual([origin.account])
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(new File([backup], 'copia.json')))
    expect(await store.removeFile(first.fileId)).toBe(true)
    expect(store.transactions.find(tx => tx.id === id)).toMatchObject({
      fileId: second.fileId, amountInUnits: 1015, category: 'Casa',
    })
  })

  it.each([
    ['Hora', '11:45', false],
    ['Horário', '08:30:01', false],
    ['Time', '08:30:00', true],
  ] as const)('compara a coluna %s com 08:30 ao receber %s e após restaurar', async (column, later, equivalent) => {
    const timed = (label: string, time: string) =>
      file('Data;Descrição;Valor;' + label + '\n29/02/2024;Pix João;-100,00;' + time)
    await store.importGeneric(timed('Horário', '08:30'), signedTemplate, origin)
    await store.importGeneric(timed(column, later), signedTemplate, existing)
    expect(store.overlaps).toHaveLength(equivalent ? 1 : 0)
    if (equivalent) await store.reviewOverlap(store.overlaps[0], 'merge')
    const backup = await store.exportBackup()
    expect(decodeBackup(backup).data.transactions.map(row => row.raw?.horario).sort()).toEqual(['08:30', later])
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(new File([backup], 'horarios.json')))
    expect(store.overlaps).toHaveLength(0)
    expect(store.transactions).toHaveLength(equivalent ? 1 : 2)
  })

  it('não escolhe entre horários de duas colunas nem deduz a hora pela descrição', async () => {
    const ambiguous = file('Data;Descrição;Valor;Hora;Horário\n29/02/2024;Café 16:00;-5,00;14:30;15:00')
    await store.importGeneric(ambiguous, signedTemplate, origin)
    expect(store.transactions[0].raw?.horario).toBeUndefined()
  })

  it('reverte o cadastro, o arquivo e os lançamentos quando a última escrita falha', async () => {
    vi.spyOn(db.transactions, 'bulkAdd').mockRejectedValueOnce(new Error('Quota excedida'))
    await expect(store.importGeneric(entry, signedTemplate, origin)).rejects.toThrow('Quota excedida')
    expect(await Promise.all(db.tables.map(table => table.count()))).toEqual(db.tables.map(() => 0))
    expect(store.hasCatalog).toBe(false)
    expect(store.loading).toBe(false)
    await expect(store.importGeneric(entry, signedTemplate, origin)).resolves.toMatchObject({ newCount: 1 })
  })

  it('não cadastra origens para CSVs inválidos, identidades divergentes ou IDs incompatíveis com o backup', async () => {
    await expect(store.importGeneric(file(statement('1,00', 'x')), signedTemplate, origin)).rejects.toThrow()
    await expect(store.importGeneric(file(identifiedHeader + '\n' + purchase), identifiedTemplate, origin)).rejects.toThrow(/conta/)
    await expect(store.importGeneric(entry, signedTemplate, { ...origin, account: { ...origin.account, id: '' } })).rejects.toThrow()
    expect(await db.accounts.count()).toBe(0)
    expect(await db.institutions.count()).toBe(0)
    expect(await db.files.count()).toBe(0)
  })

  it('fixa a seleção do usuário antes da primeira espera', async () => {
    const mapping = { ...signedTemplate }
    const saving = store.importGeneric(entry, mapping, origin)
    origin.account.name = 'Alterada'
    mapping.negativeMeansOutflow = false
    await saving
    expect(store.catalog.accounts[0].name).toBe('Poupança')
    expect(store.transacoes[0].valorEmCentavos).toBe(-450)
  })

  it('recusa cadastros concorrentes com nomes equivalentes na mesma instituição', async () => {
    const tab = await open()
    await store.importGeneric(entry, signedTemplate, origin)
    const other = newOrigin()
    other.institution.name = 'INSTITUICAO   ALFA'
    await expect(tab.importGeneric(entry, { ...signedTemplate, bankName: other.institution.name }, other))
      .rejects.toThrow(/banco já existe/)
    const account = { ...origin.account, id: nanoid(), name: 'POUPANCA' }
    await expect(store.importGeneric(entry, signedTemplate, { ...existing, newAccount: true, account }))
      .rejects.toThrow(/conta já existe/)
    expect(await db.accounts.count()).toBe(1)
    expect(await db.institutions.count()).toBe(1)
  })

  it.each(['instituição', 'conta', 'geração'])('bloqueia confirmação obsoleta após alteração de %s', async change => {
    await store.importGeneric(entry, signedTemplate, origin)
    const tab = await open()
    if (change === 'instituição') await db.institutions.update(origin.institution.id, { name: 'Banco novo' })
    if (change === 'conta') await db.accounts.update(origin.account.id, { name: 'Conta nova' })
    if (change === 'geração') await store.clearAll()
    await expect(tab.importGeneric(file(statement('10,00')), signedTemplate, existing)).rejects.toThrow(/Recarregue/)
    expect(tab.stale).toBe(true)
    expect(await db.files.count()).toBe(change === 'geração' ? 0 : 1)
  })
})
