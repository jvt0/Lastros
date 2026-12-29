import { buildPossibleDuplicateKey } from '../domain/fingerprint'
import { accountScope, type FileScopes } from '../domain/scope'
import type { Transaction } from '../domain/types'

export function evidenceKey(tx: Transaction, scopes?: FileScopes) {
  return JSON.stringify([tx.source, accountScope(tx, scopes), tx.possibleDuplicateKey || buildPossibleDuplicateKey(tx)])
}

// O histórico participa da comparação, mas só as linhas da seleção entram na contagem.
export function countPossibleDuplicates(
  selection: readonly Transaction[], scopes?: FileScopes, history: readonly Transaction[] = [],
) {
  const groups = new Map<string, { count: number; selected: number; withoutBankId: boolean }>()
  for (const [rows, selected] of [[selection, true], [history, false]] as const) {
    for (const tx of rows) {
      if (!Number.isSafeInteger(tx.amountInUnits) || tx.amountInUnits <= 0 ||
          tx.currency !== 'BRL' || tx.precision !== 2) continue
      const key = evidenceKey(tx, scopes)
      const group = groups.get(key) ?? { count: 0, selected: 0, withoutBankId: false }
      group.count++
      if (selected) group.selected++
      group.withoutBankId ||= !tx.bankTransactionId
      groups.set(key, group)
    }
  }
  let count = 0
  for (const group of groups.values()) {
    if (group.count > 1 && group.withoutBankId) count += group.selected
  }
  return count
}
