import { expect, it, vi } from 'vitest'
import { clearAll } from '../db/repositories/transactions.repo'
import { db } from '../db/db'
import { countPossibleDuplicates } from '../analytics/possibleDuplicates'
import { createFinanceStore } from '../stores/financeStore.svelte'

it.each([false, true])('ao importar ID Y compara com evidências financeiras já resolvidas, união = %s', async merge => {
  await clearAll()
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false), { interval: 5 })
  const nu = (name: string, id: string) => new File([
    'Data,Valor,Identificador,Descrição\n02/01/2026,-100.00,' + id + ',João',
  ], name + '.csv')
  await store.processUpload([nu('A', ''), nu('B', 'X')] as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  if (merge) await store.reviewOverlap(store.overlaps[0], 'merge')
  await store.processUpload([nu('C', 'Y')] as unknown as FileList)
  expect(store.falhasDeImportacao).toEqual([])
  const c = (await db.files.toArray()).find(f => f.name === 'C.csv')!
  const imported = store.transactions.filter(tx => tx.fileId === c.id)
  const history = store.transactions.filter(tx => tx.fileId !== c.id)
  const expected = countPossibleDuplicates(imported, store.fileScopes, history)
  expect(expected).toBe(merge ? 0 : 1)
  expect(c.possibleDuplicateCount).toBe(expected)
})
