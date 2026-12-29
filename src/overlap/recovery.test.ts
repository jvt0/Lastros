import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeBackup, encodeBackup } from '../backup/format'
import { db } from '../db/db'
import { generationKey } from '../db/generation'
import { readTables } from '../db/repositories/local.repo'
import { clearAll, findAll } from '../db/repositories/transactions.repo'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { serializeTransactionsToCsv } from '../utils/export'
import { decisionsKey } from './ledger'

const nubank = (name: string, ...rows: string[]) => new File([
  ['Data,Valor,Identificador,Descrição', ...rows.map(row => '01/04/2026,' + row)].join('\n'),
], name)
const main = '-50.00,001,Mercado'
const secondary = '-25.00,002,Farmácia'
const inter = (name: string, history: string) => new File([
  'Data Lançamento;Histórico;Descrição;Valor\n01/04/2026;' + history + ';Mercado;-50,00',
], name)

let store: ReturnType<typeof createFinanceStore>
const fileId = (name: string) => store.arquivos.find(file => file.nome === name)!.id

async function open() {
  const view = createFinanceStore()
  await vi.waitFor(() => expect(view.loading).toBe(false), { interval: 5 })
  return view
}

async function upload(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  expect(store.dataError).toBeNull()
}

// Mesmas duas exclusões da tag v1.1.0, sem chamar o repositório atual.
async function legacyDelete(file: string) {
  await db.transaction('rw', db.files, db.transactions, async () => {
    await db.files.delete(file)
    await db.transactions.where('fileId').equals(file).delete()
  })
}

beforeEach(async () => {
  await clearAll()
  store = await open()
})
afterEach(() => vi.restoreAllMocks())

it.each([false, true])('recupera sem recarregar, reabre e restaura com padrão e exceção, manual = %s', async manual => {
  await upload(nubank('A', manual ? main.replace('001', '') : main))
  const original = store.transactions[0].id
  const removed = fileId('A')
  await store.updateClassification({ kind: 'transaction', id: original }, { category: 'Casa', excludedTags: ['Banco'] })
  await store.updateClassification({ kind: 'counterparty', id: 'cp:mercado' }, { tags: ['Banco', 'Compras'] })
  await upload(nubank('B', main, secondary))
  if (manual) await store.reviewOverlap(store.overlaps[0], 'merge')
  const key = store.transactions.find(tx => tx.bankTransactionId === '001')!.id
  await legacyDelete(removed)
  const json = await store.exportBackup()
  expect(json).not.toContain(removed)
  const data = decodeBackup(json).data
  expect(data.files.map(f => f.name)).toEqual(['B'])
  expect(data.transactions).toHaveLength(2)
  expect(data.transactions.every(tx => tx.fileId === fileId('B'))).toBe(true)
  expect(store.transactions.find(tx => tx.id === key)).toMatchObject({
    category: 'Casa', tags: ['Compras'], raw: { arquivoFonte: 'B' },
  })
  expect(store.transactions.reduce((sum, tx) => sum + tx.amountInUnits, 0)).toBe(7500)
  const csv = serializeTransactionsToCsv(store.transactions)
  store = await open()
  expect(store.dataError).toBeNull()
  expect(serializeTransactionsToCsv(store.transactions)).toBe(csv)
  await store.restoreBackup(await store.inspectBackup(new File([json], 'ok.json')))
  expect(decodeBackup(await store.exportBackup()).data).toEqual(data)
})

it('a leitura para o CSV recupera a origem mesmo antes de gerar o backup', async () => {
  await upload(nubank('A', main), nubank('B', secondary, main.replace('Mercado', 'Loja')))
  await legacyDelete(fileId('A'))
  const txs = await store.transactionsForCsv()
  expect(txs.find(tx => tx.bankTransactionId === '001')?.description).toBe('Loja')
  expect(store.arquivos.map(f => f.nome)).toEqual(['B'])
})

it('contrai a ponte removida em A–B–C e preserva decisões independentes', async () => {
  await upload(inter('A', 'Pix'), inter('B', 'Transferência'), inter('C', 'Pix enviado'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const [x, y] = store.overlapHistory
  const bridge = fileId([x.leftName, x.rightName].find(n => n === y.leftName || n === y.rightName)!)
  await store.updateClassification({ kind: 'transaction', id: store.transactions[0].id }, { category: 'Casa' })
  await upload(nubank('D', main), nubank('E', '-50.00,,Mercado'))
  await store.reviewOverlap(store.overlaps[0], 'separate')
  const separate = store.overlapHistory[0].id
  await legacyDelete(bridge)
  expect(await findAll()).toHaveLength(3)
  store = await open()
  expect(store.transactions.find(tx => tx.source === 'inter')?.category).toBe('Casa')
  expect(store.overlapHistory).toHaveLength(2)
  expect(store.overlapHistory.find(d => d.id === separate)?.action).toBe('separate')
  expect(await store.exportBackup()).not.toContain(bridge)
  await store.undoOverlap(store.overlapHistory.find(d => d.action === 'merge')!)
  expect(store.transactions).toHaveLength(4)
})

it('promove o ID retificado mantendo sua decisão e as outras ocorrências', async () => {
  await upload(nubank('A', main), nubank('B', '-50.00,,Mercado'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await upload(nubank('C', main.replace('Mercado', 'Loja')), nubank('D', main, secondary))
  const removed = fileId('A')
  await legacyDelete(removed)
  const json = await store.exportBackup()
  expect(json).not.toContain(removed)
  expect(store.overlapHistory).toHaveLength(1)
  expect(store.transactions.find(tx => tx.bankTransactionId === '001')?.origins).toHaveLength(2)
  await store.restoreBackup(await store.inspectBackup(new File([json], 'restaurar.json')))
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.transactions).toHaveLength(3)
})

it('reverte as alterações no extrato se a gravação da promoção falha', async () => {
  await upload(nubank('A', main), nubank('B', main, secondary))
  await legacyDelete(fileId('A'))
  const before = await readTables()
  vi.spyOn(db.transactions, 'bulkAdd').mockRejectedValueOnce(new Error('falha simulada'))
  await expect(store.exportBackup()).rejects.toThrow('falha simulada')
  expect(await readTables()).toEqual(before)
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(2)
})

it.each(['origem', 'conta', 'identidade', 'valor', 'referência'])('não repara dados ambíguos de %s', async fault => {
  await upload(nubank('A', main), nubank('B', main, secondary), nubank('C', main.replace('Mercado', 'Mercado ')))
  const good = await store.exportBackup()
  const file = (await db.files.get(fileId('B')))!
  const row = file.linkedRows![0]
  if (fault === 'origem') row.source = 'inter'
  if (fault === 'conta') file.scopeId = 'outra'
  if (fault === 'identidade') row.fingerprint = 'abc'
  if (fault === 'valor') {
    row.amountInUnits++
    delete row.possibleDuplicateKey
  }
  if (fault === 'referência') row.fileId = fileId('C')
  await db.files.put(file)
  await legacyDelete(fileId('A'))
  const before = await readTables()
  expect(() => encodeBackup({ ...before, settings: before.settings.filter(s => s.key !== generationKey) })).toThrow()
  await expect(store.exportBackup()).rejects.toThrow(/preservados/)
  store = await open()
  expect(store.dataError).toMatch(/preservados/)
  expect(await readTables()).toEqual(before)
  await store.restoreBackup(await store.inspectBackup(new File([good], 'válido.json')))
  expect(store.dataError).toBeNull()
  expect(store.transactions).toHaveLength(2)
})

it('não descarta uma decisão com referência ausente em arquivo presente', async () => {
  await upload(inter('A', 'Pix'), inter('B', 'Transferência'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await db.transactions.where('fileId').equals(fileId('A')).delete()
  const saved = await db.settings.get(decisionsKey)
  await expect(store.exportBackup()).rejects.toThrow(/preservados/)
  expect(await db.settings.get(decisionsKey)).toEqual(saved)
})

it('não aceita reutilizar um ID com valor diferente entre a exclusão antiga e a próxima leitura', async () => {
  await upload(nubank('A', main), nubank('B', main, secondary))
  await legacyDelete(fileId('A'))
  await store.processUpload([nubank('C', '-99.00,001,Mercado')] as unknown as FileList)
  expect(store.falhasDeImportacao[0].meta).toMatch(/divergente/)
  expect(store.dataError).toBeNull()
  expect(store.transactions.find(tx => tx.bankTransactionId === '001')?.amountInUnits).toBe(5000)
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(2)
})

it('não mantém regras sem alvo se a aba antiga removeu a última origem', async () => {
  await upload(nubank('A', main))
  await store.updateClassification({ kind: 'counterparty', id: 'cp:mercado' }, { category: 'Casa' })
  await store.updateClassification({ kind: 'transaction', id: store.transactions[0].id }, { tags: ['Mercado'] })
  await legacyDelete(fileId('A'))
  expect(decodeBackup(await store.exportBackup()).data.settings).toEqual([])
})

it('dispensa separação redundante se as duas origens passam a estar no mesmo arquivo', async () => {
  await upload(nubank('A', main), nubank('B', '-50.00,,Mercado'))
  await store.reviewOverlap(store.overlaps[0], 'separate')
  await upload(nubank('C', '-50.00,001,Loja', '-50.00,003,Mercado'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect(await store.removeFile(fileId('A'))).toBe(true)
  await legacyDelete(fileId('B'))
  store = await open()
  expect(store.dataError).toBeNull()
  expect(store.overlapHistory).toHaveLength(0)
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(2)
})

it('detecta exclusão mesmo quando o vínculo foi criado por outra aba', async () => {
  await upload(nubank('A', main))
  const other = await open()
  await upload(nubank('B', main, secondary))
  await legacyDelete(fileId('A'))
  await other.processUpload([nubank('C', '-99.00,001,Mercado')] as unknown as FileList)
  expect(other.falhasDeImportacao[0]?.meta).toMatch(/divergente/)
  expect(other.dataError).toBeNull()
  expect(decodeBackup(await other.exportBackup()).preview.transactions).toBe(2)
})

it.each([true, false])('aba sem A preserva B, a união e a exceção ao receber C com outra compra, compatível = %s', async compatible => {
  const stale = await open()
  await upload(nubank('A', main), nubank('D', '-50.00,,Mercado'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  const id = store.transactions[0].id
  await store.updateClassification({ kind: 'transaction', id }, { category: 'Casa' })
  await upload(nubank('B', secondary, '-50.00,001,Loja'))
  const owner = fileId('B')
  await legacyDelete(fileId('A'))
  const c = nubank('C', '-20.00,003,Cinema', compatible ? main : '-900.00,001,Mercado')
  await stale.processUpload([c] as unknown as FileList)
  expect(stale.dataError).toBeNull()
  expect(stale.falhasDeImportacao).toHaveLength(compatible ? 0 : 1)
  if (!compatible) expect(stale.falhasDeImportacao[0].meta).toMatch(/Linha 3.*divergente/)
  store = await open()
  expect(store.overlapHistory).toHaveLength(1)
  expect(store.transactions.find(t => t.id === id)).toMatchObject({
    fileId: owner, description: 'Loja', category: 'Casa', raw: { arquivoFonte: 'B' },
  })
  expect(store.transactions.reduce((sum, t) => sum + t.amountInUnits, 0)).toBe(compatible ? 9500 : 7500)
  const data = decodeBackup(await store.exportBackup()).data
  expect(data.files.map(f => f.name).sort()).toEqual(compatible ? ['B', 'C', 'D'] : ['B', 'D'])
  if (compatible) expect(data.files.find(f => f.name === 'C')?.linkedRows).toMatchObject([{ id, description: 'Mercado' }])
  await store.undoOverlap(store.overlapHistory[0])
  expect(store.transactions).toHaveLength(compatible ? 4 : 3)
})

const importC = (expectedGeneration: string | null = null) => runImportPipeline({
  expectedGeneration,
  file: { id: 'C', name: 'C', hash: 'c'.repeat(64), sourceType: 'nubank', uploadedAt: new Date().toISOString() },
  transactions: [{ id: 'nova', date: '2026-04-02', description: 'Cinema', amount: '-20.00' }],
  options: { dateFormat: 'yyyy-MM-dd' },
})

it('o pipeline valida a geração antes da promoção e reverte também o reparo se C falhar', async () => {
  await upload(nubank('A', main), nubank('B', main, secondary))
  await legacyDelete(fileId('A'))
  const before = await readTables()
  const promote = vi.spyOn(db.transactions, 'bulkAdd')
  await expect(importC('obsoleta')).rejects.toThrow(/outra aba/)
  expect(promote).not.toHaveBeenCalled()
  vi.spyOn(db.files, 'add').mockRejectedValueOnce(new Error('falha em C'))
  await expect(importC()).rejects.toThrow('falha em C')
  expect(promote).toHaveBeenCalledWith([expect.objectContaining({ fileId: fileId('B'), bankTransactionId: '001' })])
  expect(await readTables()).toEqual(before)
  await importC()
  expect(decodeBackup(await store.exportBackup()).preview.transactions).toBe(3)
})

it('não aplica regras órfãs a uma compra nova que reutiliza o ID e a contraparte', async () => {
  const stale = await open()
  await upload(nubank('A', main))
  await store.updateClassification({ kind: 'transaction', id: store.transactions[0].id }, { tags: ['Compra'] })
  await store.updateClassification({ kind: 'counterparty', id: 'cp:mercado' }, { category: 'Casa' })
  await legacyDelete(fileId('A'))
  await stale.processUpload([nubank('C', '-12.00,001,Mercado')] as unknown as FileList)
  expect(stale.falhasDeImportacao).toEqual([])
  expect(stale.transactions).toMatchObject([{ amountInUnits: 1200 }])
  expect(decodeBackup(await stale.exportBackup()).data.settings).toEqual([])
})

it('consulta só as principais referenciadas e recusa cópia contraditória sem alterar a base', async () => {
  await upload(nubank('A', main), nubank('B', main, secondary))
  const all = vi.spyOn(db.transactions, 'toArray')
  const selected = vi.spyOn(db.transactions, 'bulkGet')
  await importC()
  expect(all).not.toHaveBeenCalled()
  expect(selected).toHaveBeenCalledWith([store.transactions.find(t => t.bankTransactionId === '001')!.id])
  const b = (await db.files.get(fileId('B')))!
  b.linkedRows![0].amountInUnits++
  await db.files.put(b)
  const before = await readTables()
  await store.processUpload([nubank('Outra', '-10.00,004,Padaria')] as unknown as FileList)
  expect(store.falhasDeImportacao).toHaveLength(1)
  expect(await readTables()).toEqual(before)
})
