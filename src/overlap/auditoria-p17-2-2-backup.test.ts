import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeBackup, encodeBackup } from '../backup/format'
import v1 from '../backup/v1.fixture.json'
import { clearAll } from '../db/repositories/transactions.repo'
import { createFinanceStore } from '../stores/financeStore.svelte'
import { decisionsKey, type Decision } from './ledger'

const csv = (name: string, ...rows: string[]) =>
  new File([['Data,Valor,Identificador,Descrição', ...rows].join('\n')], name)
const one = '30/04/2026,-50.00,pag-01,Mercado'
const two = '30/04/2026,-20.00,pag-02,Farmácia'
const a = csv('a.csv', one)
const b = csv('b.csv', two, one)
let store: ReturnType<typeof createFinanceStore>

beforeEach(async () => {
  await clearAll()
  store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
})

async function dataFrom(...files: File[]) {
  await store.processUpload(files as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  return decodeBackup(await store.exportBackup()).data
}

describe('Auditoria P17.2.2 · coerência das ocorrências e decisões no backup', () => {
  it('controle · preserva todas as linhas após promoção legítima e nova restauração', async () => {
    await dataFrom(a, b)
    expect(await store.removeFile(store.arquivos.find(f => f.nome === 'a.csv')!.id)).toBe(true)
    const text = await store.exportBackup()
    await store.restoreBackup(await store.inspectBackup(new File([text], 'copia.json')))
    expect(store.dataError).toBeNull()
    expect(store.transactions.map(t => t.amountInUnits).sort()).toEqual([2000, 5000])
    expect(decodeBackup(await store.exportBackup()).data).toEqual(decodeBackup(text).data)
  })

  it('controle · rejeita duas ocorrências com a mesma linha física explícita', async () => {
    const data = await dataFrom(a, b)
    data.files.find(f => f.linkedRows)!.linkedRows![0].raw!.indexNoArquivo = '2'
    expect(() => encodeBackup(data)).toThrow()
  })

  it('rejeita duas ocorrências na mesma linha quando uma usa row-N como posição', async () => {
    const data = await dataFrom(a, b)
    const linked = data.files.find(f => f.linkedRows)!.linkedRows![0]
    delete linked.raw!.indexNoArquivo
    linked.sourceRowId = 'row-2'
    expect(() => encodeBackup(data)).toThrow()
  })

  it('rejeita linha da origem vinculada que contradiz o seu próprio identificador row-N', async () => {
    const data = await dataFrom(a, b)
    const linked = data.files.find(f => f.linkedRows)!.linkedRows![0]
    linked.sourceRowId = 'row-2'
    expect(linked.raw!.indexNoArquivo).toBe('3')
    expect(() => encodeBackup(data)).toThrow()
  })

  it('controle · restaura v1 e v2 e mantém os dados históricos ao gravar e restaurar v3', async () => {
    const restore = async (json: string) =>
      store.restoreBackup(await store.inspectBackup(new File([json], 'copia.json')))
    await restore(JSON.stringify(v1))
    const text = await store.exportBackup()
    expect(JSON.parse(text).formatVersion).toBe(2)
    await restore(text)
    const before = decodeBackup(text).data
    await dataFrom(a, b)
    const copy = await store.exportBackup()
    expect(JSON.parse(copy).formatVersion).toBe(3)
    await restore(copy)
    const after = decodeBackup(await store.exportBackup()).data
    expect(after.transactions).toEqual(expect.arrayContaining(before.transactions))
    expect(after.settings).toEqual(expect.arrayContaining(before.settings))
    expect(after.templates).toEqual(before.templates)
    expect(store.transactions).toHaveLength(4)
  })

  const timed = (name: string, id: string, time: string) =>
    new File(['Data,Valor,Identificador,Descrição,Hora\n30/04/2026,-50.00,' + id + ',Mercado,' + time], name)

  it('recusa união transitiva entre 08:00 e 18:00 mesmo se a linha intermediária não tem hora', async () => {
    await dataFrom(timed('A', 'pag-01', '08:00'), timed('B', '', ''), timed('C', '', '18:00'))
    const group = store.overlaps.find(g => [g.leftName, g.rightName].includes('A'))!
    await store.reviewOverlap(group, 'merge')
    expect(store.transactions).toHaveLength(2)
    expect(store.overlaps).toHaveLength(0)
    const data = decodeBackup(await store.exportBackup()).data
    const middle = data.transactions.find(t => t.raw?.arquivoFonte === 'B')!
    const last = data.transactions.find(t => t.raw?.arquivoFonte === 'C')!
    const history = data.settings.find(s => s.key === decisionsKey)!.value as Decision[]
    history.push({ id: 'extra', action: 'merge', pairs: [[middle.id, last.id, middle.fileId, last.fileId]] })
    expect(() => encodeBackup(data)).toThrow()
  })

  it.each([false, true])('recusa decisão entre 08:00 e 18:00 com marca de promoção = %s', async marked => {
    const data = await dataFrom(timed('A', 'pag-01', '08:00'), timed('C', '', '18:00'))
    expect(store.overlaps).toHaveLength(0)
    const [x,y] = data.transactions
    const entry: Decision = { id: 'teste', action: 'merge', pairs: [[x.id, y.id, x.fileId, y.fileId]] }
    if (marked) entry.pairs[0].push('pag-01')
    data.settings.push({ key: decisionsKey, value: [entry] })
    expect(() => encodeBackup(data)).toThrow()
  })
})
