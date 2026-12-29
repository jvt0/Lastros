import { beforeEach, expect, it, vi } from 'vitest'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { decodeBackup, encodeBackup, type BackupData } from './format'
import v1 from './v1.fixture.json'

let store: ReturnType<typeof createFinanceStore>

beforeEach(async () => {
  await clearAll()
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.loading).toBe(false), { interval: 5 })
  const csv = (name: string, ids: string[]) => new File([
    'Data,Valor,Identificador,Descrição\n' + ids.map(id => '01/04/2026,-5.00,' + id + ',Loja').join('\n'),
  ], name)
  await store.processUpload([csv('A', ['a', 'b']), csv('B', ['a', 'c', 'b'])] as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
})

it.each(['principal', 'vinculada', 'duas vinculadas', 'índice inválido'])(
  'recusa posição física inconsistente na escrita, leitura e prévia sem alterar a base (%s)', async fault => {
    const original = await store.exportBackup()
    const parsed = JSON.parse(original)
    const data: BackupData = parsed.data
    const [first, last] = data.files.find(f => f.linkedRows)!.linkedRows!
    const primary = data.transactions.find(tx => tx.bankTransactionId === 'c')!
    if (fault === 'principal') primary.raw!.indexNoArquivo = '5'
    if (fault === 'vinculada') {
      first.raw!.indexNoArquivo = '02'
      primary.sourceRowId = 'row-2'
      delete primary.raw!.indexNoArquivo
    }
    if (fault === 'duas vinculadas') {
      delete last.raw!.indexNoArquivo
      last.sourceRowId = 'row-002'
    }
    if (fault === 'índice inválido') last.raw!.indexNoArquivo = '9007199254740992'
    expect(() => encodeBackup(data)).toThrow(/linha/i)
    // A inconsistência estrutural é detectada antes da conferência do checksum.
    const json = JSON.stringify(parsed)
    expect(() => decodeBackup(json)).toThrow(/linha/i)
    await expect(store.inspectBackup(new File([json], 'copia.json'))).rejects.toThrow(/linha/i)
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(original).data)
  })

it('preserva IDs opacos históricos e genéricos ao transportar seus dados em v3', async () => {
  const data = decodeBackup(await store.exportBackup()).data
  const legacy = decodeBackup(JSON.stringify(v1)).data
  const generic = legacy.transactions.find(tx => tx.bankTransactionId)!
  generic.sourceRowId = 'row-99'
  data.files.push(...legacy.files)
  data.templates.push(...legacy.templates)
  data.transactions.push(...legacy.transactions)
  const historic = data.transactions.find(tx => tx.bankTransactionId === 'c')!
  historic.sourceRowId = '2'
  delete historic.raw!.indexNoArquivo
  expect(decodeBackup(encodeBackup(data)).data).toEqual(data)
})

it('confere a ordem estruturada separadamente da linha física', async () => {
  const data = decodeBackup(await store.exportBackup()).data
  const [first, last] = data.files.find(f => f.linkedRows)!.linkedRows!
  first.raw = { ordemImportacao: '1' }
  last.raw = { ordemImportacao: '2' }
  expect(decodeBackup(encodeBackup(data)).data).toEqual(data)
  last.raw.ordemImportacao = '01'
  expect(() => encodeBackup(data)).toThrow(/ordem de importação/i)
})
