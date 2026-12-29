import type { Transaction } from '../domain/types'
import { labelKey } from './classification'

type Outflow = Pick<Transaction, 'direction' | 'ownTransfer' | 'category' | 'amountInUnits'>
type CategoryTotal = { category: string | null; amountUnits: bigint }

export function buildCategorySummary(transactions: Iterable<Outflow>) {
  const groups = new Map<string | null, CategoryTotal>()
  for (const tx of transactions) {
    if (tx.direction !== 'out' || tx.ownTransfer) continue
    const category = tx.category?.trim() || null
    const key = category && labelKey(category)
    const group = groups.get(key) ?? { category, amountUnits: 0n }
    group.amountUnits += BigInt(tx.amountInUnits)
    groups.set(key, group)
  }

  const rows = [...groups.values()].sort((a, b) => {
    if (a.amountUnits !== b.amountUnits) return a.amountUnits > b.amountUnits ? -1 : 1
    return (a.category ?? '').localeCompare(b.category ?? '', 'pt-BR')
  })
  // O total sem categoria entra na lista, mas não concorre à categoria líder.
  const leader = rows.find(row => row.category !== null)
  return leader ? { leader, rows } : null
}
