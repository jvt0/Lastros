import { beforeEach, expect, it, vi } from 'vitest'
import { decodeBackup, encodeBackup } from '../backup/format'
import { db } from '../db/db'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'

let store: ReturnType<typeof createFinanceStore>
async function open() {
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  expect(store.dataError).toBeNull()
}

beforeEach(async () => {
  await clearAll()
  await open()
})

function nu(name: string, ...rows: string[]) {
  return new File([['Data,Valor,Identificador,Descrição,Hora',
    ...rows.map(r => '14/07/2026,' + r)].join('\n')], name + '.csv')
}

async function importFiles(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.dataError).toBeNull()
  expect(store.falhasDeImportacao).toEqual([])
}
async function restore() {
  const json = await store.exportBackup()
  await store.restoreBackup(await store.inspectBackup(new File([json], 'b.json')))
  await open()
  expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(json).data)
}

it.each(['08:12:05', '08:13:04'])('D · horário tardio conflitante %s após restauração recusa o arquivo inteiro', async t => {
  await importFiles(nu('A', '-43.10,01,Café,'), nu('C', '-43.10,,Café,08:12:04'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await restore()
  const previous = decodeBackup(await store.exportBackup()).data
  const late = nu('B', '-20.00,02,Cinema,', '-43.10,01,Café,' + t)
  await store.processUpload([late] as unknown as FileList)
  expect(store.falhasDeImportacao[0].meta).toMatch(/horários/)
  expect(decodeBackup(await store.exportBackup()).data).toEqual(previous)
  await store.undoOverlap(store.overlapHistory[0])
  await importFiles(late)
  expect(store.overlaps).toHaveLength(0)
  expect(store.transactions).toHaveLength(3)
})

it.each([['08:12', '08:12'], ['08:12:00', '08:12:00'], ['08:12', '08:12:00'], ['08:12:00', '08:12']])(
  'D · horário tardio equivalente (%s e %s) preserva a união e aceita a nova linha', async (time, later) => {
    await importFiles(nu('A', '-43.10,01,Café,'), nu('C', '-43.10,,Café,' + time))
    await store.reviewOverlap(store.overlaps[0], 'merge')
    await restore()
    await importFiles(nu('B', '-20.00,02,Cinema,', '-43.10,01,Café,' + later))
    expect(store.transactions).toHaveLength(2)
    expect(store.overlapHistory).toHaveLength(1)
    await restore()
  })

it.each([false, true])('E · rejeição na ordem inversa, parte final primeiro = %s', async last => {
  const a = ['Café', 'Renata', 'Renata', 'Renata', 'Ônibus'].map(x => '-43.10,,' + x + ',')
  await importFiles(nu('A', '-20.00,02,Cinema,', ...a), nu('B', ...a.slice().reverse(), '-3.00,03,Suco,'))
  expect(store.overlaps[0].pairs).toHaveLength(5)
  const endpoints = last ? ['Ônibus', 'Café'] : ['Café', 'Ônibus']
  for (const name of endpoints) {
    const group = store.overlaps.find(g => g.pairs.some(p => p.left.counterparty === name))!
    const pair = group.pairs.find(p => p.left.counterparty === name)!
    await store.reviewOverlap(group, 'separate', pair)
    await restore()
    expect(store.overlaps.flatMap(o => o.pairs).some(p => p.left.counterparty === 'Renata')).toBe(false)
  }
  expect(store.transactions).toHaveLength(12)
  for (let i = 0; i < 2; i++) await store.undoOverlap(store.overlapHistory[0])
  expect(store.overlaps[0].pairs).toHaveLength(5)
  await store.reviewOverlap(store.overlaps[0], 'merge')
  expect(store.transactions.filter(t => t.counterparty === 'Renata')).toHaveLength(3)
})

it('G · índices multilinha e posição numérica equivalente entre vinculadas são normalizados', async () => {
  await importFiles(nu('A', '-43.10,01,Café,', '-34.00,02,Cinema,'),
    nu('B', '-43.10,01,Café,', '-20.00,03,"Loja\nCentro",', '-34.00,02,Cinema,'))
  await restore()
  const data = decodeBackup(await store.exportBackup()).data
  const rows = data.files.find(f => f.linkedRows)!.linkedRows!
  expect(rows.map(row => row.raw!.indexNoArquivo)).toEqual(['2', '5'])
  rows[0].sourceRowId = 'row-005'
  delete rows[0].raw!.indexNoArquivo
  expect(() => encodeBackup(data)).toThrow(/linha/i)
})

it('H · desfazer depois da restauração não reescreve a contagem dos arquivos importados', async () => {
  const counts = async () => Object.fromEntries((await db.files.toArray()).map(f => [f.name, f.possibleDuplicateCount]))
  await importFiles(nu('A', '-43.10,,Café,'), nu('B', '-43.10,01,Café,'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await restore()
  await importFiles(nu('C', '-43.10,02,Café,'))
  expect(await counts()).toEqual({ 'A.csv': 0, 'B.csv': 1, 'C.csv': 0 })
  await store.undoOverlap(store.overlapHistory[0])
  await restore()
  await importFiles(nu('D', '-43.10,03,Café,'))
  expect(await counts()).toEqual({ 'A.csv': 0, 'B.csv': 1, 'C.csv': 0, 'D.csv': 1 })
})

it('D · importar hora com segundos zerados após a união sem restaurar conserva a nova compra', async () => {
  await importFiles(nu('A', '-43.10,01,Café,'), nu('C', '-43.10,,Café,08:12'))
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await importFiles(nu('B', '-20.00,02,Cinema,', '-43.10,01,Café,08:12:00'))
  expect(store.transactions.map(t => t.amountInUnits).sort()).toEqual([2000, 4310])
  expect(store.overlapHistory).toHaveLength(1)
})

it('D · uma hora sem segundos e uma com segundos zerados permitem revisão, jamais união automática', async () => {
  await importFiles(nu('A', '-43.10,01,Café,08:12:00'), nu('C', '-43.10,,Café,08:12'))
  expect(store.transactions).toHaveLength(2)
  expect(store.overlaps).toHaveLength(1)
  await store.reviewOverlap(store.overlaps[0], 'merge')
  await restore()
  expect(store.transactions).toHaveLength(1)
})
