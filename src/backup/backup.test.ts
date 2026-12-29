import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSummaryAnalytics } from '../analytics/summary'
import { generationKey } from '../db/generation'
import { db } from '../db/db'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { decodeBackup, type BackupData } from './format'

let store: ReturnType<typeof createFinanceStore>
const header = 'Data,Valor,Identificador,Descrição'
const expense = '01/08/2025,-12.31,nu-a,Pix enviado - Mercado Alfa'
const csv = [header, expense, '02/09/2025,23.45,nu-b,Pix recebido - Mercado Alfa'].join('\n')
const file = (json: string) => new File([json], 'teste.json')
const upload = (content: string) => store.processUpload([new File([content], 'teste.csv')] as unknown as FileList)
const standard = { category: 'Alimentação', tags: ['Casa', 'Feira'] }
const exception = { category: null, excludedTags: ['Casa'], tags: ['Viagem'] }

async function fixture() {
  await upload(csv)
  await store.updateClassification({ kind: 'counterparty', id: 'cp:mercado alfa' }, standard)
  await store.updateClassification({ kind: 'transaction', id: store.transactions[0].id }, exception)
  await db.templates.add({
    id: 'template', name: 'Sintético', delimiter: ';', dateFormat: 'dd/MM/yyyy', dateColumn: 'Data',
    amountColumn: 'Valor', descriptionColumn: 'Descrição', headerRowIndex: 0, decimalSeparator: ',', negativeMeansOutflow: true,
  })
  await db.settings.add({ key: 'ui:theme', value: { dark: true } })
  return store.exportBackup()
}

describe('backup local', () => {
  beforeEach(async () => {
    store = createFinanceStore()
    await vi.waitFor(() => expect(store.loading).toBe(false))
    expect(await store.clearAll()).toBe(true)
  })
  afterEach(() => vi.restoreAllMocks())

  it.each([false, true])('restaura todas as tabelas, com base anterior = %s', async existing => {
    const backup = await fixture()
    const totals = buildSummaryAnalytics(store.transactions)
    const { data } = decodeBackup(backup)
    expect(data.transactions.every(tx => !tx.category && !tx.tags)).toBe(true)
    expect(data.settings).toHaveLength(3)
    expect(data.templates).toHaveLength(1)
    await store.clearAll()
    if (existing) await upload(header + '\n03/01/2026,3.00,z,Outro')
    const pending = await store.inspectBackup(file(backup))
    expect(pending.hasData).toBe(existing)
    expect(pending.preview).toMatchObject({
      files: 1, transactions: 2, defaults: 1, exceptions: 1, first: '2025-08-01', last: '2025-09-02',
    })
    await store.restoreBackup(pending)
    expect(buildSummaryAnalytics(store.transactions)).toEqual(totals)
    db.close()
    await db.open()
    const reopened = createFinanceStore()
    await vi.waitFor(() => expect(reopened.initialLoading).toBe(false))
    expect(decodeBackup(await reopened.exportBackup()).data).toEqual(data)
    expect(reopened.transactions[0]).toMatchObject({ category: undefined, tags: ['Feira', 'Viagem'] })
    expect(reopened.transactions[1]).toMatchObject(standard)
    expect(reopened.classifications.transactions.size).toBe(1)
    await upload(csv)
    expect(store.falhasDeImportacao[0].status).toBe('warn')
    await upload([header, expense, '10/10/2025,-2.00,nu-c,Pix enviado - Mercado Alfa'].join('\n'))
    expect(store.transactions).toHaveLength(3)
    expect(store.transactions[0]).toMatchObject(standard)
  })

  it('preserva identidades por linha do Inter e metadados de sobreposição', async () => {
    const inter = 'Data Lançamento;Histórico;Descrição;Valor;Saldo\n12/08/2025;Pix;Loja Alfa;-10,01;100,00'
    await upload(inter)
    await upload('Extrato da conta\n' + inter)
    const backup = await store.exportBackup()
    expect(store.transactions).toHaveLength(2)
    expect(store.transactions[0].fingerprint).toMatch(/^row:/)
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(file(backup)))
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(backup).data)
  })

  it('continua recusando o mesmo CSV Inter após restaurar um backup legítimo', async () => {
    const inter = 'Data Lançamento;Histórico;Descrição;Valor;Saldo\n12/08/2025;Pix;Loja Alfa;-10,01;100,00'
    await upload(inter)
    const backup = await store.exportBackup()
    await store.clearAll()
    await store.restoreBackup(await store.inspectBackup(file(backup)))
    await upload(inter)
    expect(store.falhasDeImportacao[0].status).toBe('warn')
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(backup).data)
  })

  it('exige SHA-256 canônico ao gerar e ler, antes de verificar o checksum', async () => {
    await upload(csv)
    const backup = JSON.parse(await store.exportBackup())
    const entry = backup.data.files[0]
    expect(entry.hash).toMatch(/^[0-9a-f]{64}$/)
    for (const hash of [null, 42, '', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64),
      'g'.repeat(64), 'a'.repeat(64) + '\n', ' ' + '1'.repeat(63)]) {
      entry.hash = hash
      expect(() => decodeBackup(JSON.stringify(backup))).toThrow('SHA-256')
      await db.files.put(entry)
      await expect(store.exportBackup()).rejects.toThrow('SHA-256')
    }
  })

  it.each(['limpar', 'remover', 'individual', 'padrão', 'importar', 'exportar', 'restaurar'])(
    'bloqueia %s em outro store sem depender de notificações', async action => {
      const backup = await fixture()
      const other = createFinanceStore()
      await vi.waitFor(() => expect(other.initialLoading).toBe(false))
      const pending = await other.inspectBackup(file(backup))
      const id = other.transactions[0].id
      // Mesmo conteúdo e mesmos IDs. Apenas a geração distingue as duas bases.
      await store.restoreBackup(await store.inspectBackup(file(backup)))
      expect(other.stale).toBe(false)
      switch (action) {
        case 'limpar': expect(await other.clearAll()).toBe(false); break
        case 'remover': expect(await other.removeFile(other.arquivos[0].id)).toBe(false); break
        case 'individual':
          await expect(other.updateClassification({ kind: 'transaction', id }, {})).rejects.toThrow('outra aba')
          break
        case 'padrão':
          await expect(other.updateClassification({ kind: 'counterparty', id: 'cp:mercado alfa' }, {})).rejects.toThrow('outra aba')
          break
        case 'importar':
          await other.processUpload([new File([header + '\n10/10/2025,-2.00,z,Loja'], 'novo.csv')] as unknown as FileList)
          break
        case 'exportar': await expect(other.exportBackup()).rejects.toThrow('outra aba'); break
        case 'restaurar': await expect(other.restoreBackup(pending)).rejects.toThrow('outra aba'); break
      }
      expect(other.stale).toBe(true)
      expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(backup).data)
    },
  )

  it('preserva a recuperação por backup após erro na leitura inicial', async () => {
    const backup = await fixture()
    vi.spyOn(db.transactions, 'toArray').mockRejectedValueOnce(new Error('Leitura inicial'))
    const other = createFinanceStore()
    await vi.waitFor(() => expect(other.initialLoading).toBe(false))
    expect(other.dataError).toContain('Leitura inicial')
    expect((await other.inspectBackup(file(backup))).hasData).toBe(true)
    expect(other.stale).toBe(false)
  })

  it('não troca a geração nas operações comuns nem permite importar o marcador', async () => {
    const before = await db.settings.get(generationKey)
    const backup = await fixture()
    expect(backup).not.toContain(generationKey)
    const parsed = JSON.parse(backup)
    parsed.data.settings.push(before)
    expect(() => decodeBackup(JSON.stringify(parsed))).toThrow('Identificador local')
    await store.removeFile(store.arquivos[0].id)
    expect(await db.settings.get(generationKey)).toEqual(before)
  })

  it('recusa uma configuração que perderia dados durante a serialização', async () => {
    await db.settings.put({ key: 'teste', value: new Map([['a', 1]]) })
    await expect(store.exportBackup()).rejects.toThrow('JSON')
  })

  it('não grava na prévia cancelada e recusa uma confirmação desatualizada', async () => {
    const backup = await fixture()
    await store.clearAll()
    const pending = await store.inspectBackup(file(backup))
    expect(await db.files.count()).toBe(0)
    await db.settings.add({ key: 'outra-aba', value: true })
    await expect(store.restoreBackup(pending)).rejects.toThrow('mudou')
    expect(await db.settings.get('outra-aba')).toEqual({ key: 'outra-aba', value: true })
    expect(await db.settings.count()).toBe(2)
    expect(store.transactions).toEqual([])
  })

  it('reverte todas as tabelas após falha no último lote e mantém o store', async () => {
    await upload(header + '\n03/01/2026,3.00,z,Outro')
    await db.settings.add({ key: 'ui:theme', value: { dark: false } })
    const backup = await store.exportBackup()
    await store.clearAll()
    const before = await fixture()
    const view = store.transactions
    const pending = await store.inspectBackup(file(backup))
    vi.spyOn(db.settings, 'bulkAdd').mockRejectedValueOnce(new Error('Falha sintética'))
    await expect(store.restoreBackup(pending)).rejects.toThrow('Falha sintética')
    expect(store.transactions).toStrictEqual(view)
    expect(store.loading).toBe(false)
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(before).data)
  })

  it('bloqueia operações concorrentes e mantém o erro de leitura após o commit', async () => {
    const backup = await fixture()
    await store.clearAll()
    const pending = await store.inspectBackup(file(backup))
    vi.spyOn(db.transactions, 'toArray').mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Falha de leitura'))
    const saving = store.restoreBackup(pending)
    await expect(store.clearAll()).resolves.toBe(false)
    await expect(store.exportBackup()).rejects.toThrow('andamento')
    await saving
    expect(store.dataError).toContain('Falha de leitura')
    expect(await store.clearAll()).toBe(false)
    expect(store.stale).toBe(true)
    expect(await db.transactions.count()).toBe(2)
  })

  it('recusa JSON truncado, formato incorreto, versões incompatíveis e corrupção silenciosa', async () => {
    const backup = await fixture()
    for (const invalid of [backup.slice(0, -1), '{}', 'null', backup.replace('"formatVersion":2', '"formatVersion":3'),
      backup.replace('teste.csv', 'outro.csv'), backup.replace('"templates":', '"omitted":')]) {
      await expect(store.inspectBackup(file(invalid))).rejects.toThrow()
    }
    expect(store.transactions).toHaveLength(2)
  })

  it('valida registros e vínculos antes da verificação de integridade', async () => {
    const backup = await fixture()
    const invalid: Array<(d: BackupData) => void> = [
      d => d.files.push(d.files[0]),
      d => d.transactions.push(d.transactions[0]),
      d => d.settings.push(d.settings[0]),
      d => d.templates.push(d.templates[0]),
      d => d.transactions.pop(),
      d => { d.transactions[0].fileId = 'ausente' },
      d => { d.files[0].templateId = 'ausente' },
      d => { d.files[0].uploadedAt = '2026-02-30T00:00:00Z' },
      d => { d.transactions[0].date = '2025-02-31' },
      d => { d.transactions[0].amountInUnits = 1.23 },
      d => { d.transactions[0].amountInUnits = Number.MAX_SAFE_INTEGER + 1 },
      d => { d.transactions[0].precision = 3 },
      d => { d.transactions[0].fingerprint = 'alterado' },
      d => { d.transactions[0].counterpartyNormalized = 'outra' },
      d => { d.settings[0].key = 'classification:v1:counterparty:cp:ausente' },
      d => { d.settings[0].key = 'classification:v1:transaction:ausente' },
      d => { d.settings[0].value = { category: null } },
      d => { d.settings[1].value = { tags: ['Casa'], excludedTags: ['casa'] } },
    ]
    for (const change of invalid) {
      const parsed = JSON.parse(backup)
      change(parsed.data)
      expect(() => decodeBackup(JSON.stringify(parsed))).toThrow(/^(?!Backup alterado)/)
    }
  })
})
