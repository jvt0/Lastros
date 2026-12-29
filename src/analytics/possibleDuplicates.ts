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
  type Group = { total: number; unknown: number; members?: Map<string, boolean>; files?: Map<string, number> }
  const groups = new Map<string, Group>()
  const selected: [Transaction, Group][] = []
  for (const [rows, include] of [[selection, true], [history, false]] as const) {
    for (const tx of rows) {
      if (!Number.isSafeInteger(tx.amountInUnits) || tx.amountInUnits <= 0 ||
          tx.currency !== 'BRL' || tx.precision !== 2) continue
      const key = evidenceKey(tx, scopes)
      const group: Group = groups.get(key) ?? { total: 0, unknown: 0 }
      const unknown = !tx.bankTransactionId
      group.total++
      if (unknown) group.unknown++
      if (tx.separateFrom?.length) (group.members ??= new Map()).set(tx.id, unknown)
      if (tx.confirmedFiles) {
        const counts = group.files ??= new Map()
        for (const file of tx.confirmedFiles) counts.set(file, (counts.get(file) ?? 0) + 1)
      }
      if (include) selected.push([tx, group])
      groups.set(key, group)
    }
  }
  let count = 0
  for (const [tx, group] of selected) {
    // Dois pagamentos alinhados um a um nos mesmos arquivos conservam
    // multiplicidade. Outro extrato independente ainda pode gerar um alerta.
    if (tx.confirmedFiles?.some(file => group.files?.get(file) === group.total)) continue
    // Compare apenas com os pares ainda em aberto na seleção atual.
    const unknown = !tx.bankTransactionId
    let candidates = unknown ? group.total - 1 : group.unknown
    for (const id of tx.separateFrom ?? []) {
      if (unknown ? group.members?.has(id) : group.members?.get(id)) candidates--
    }
    if (candidates > 0) count++
  }
  return count
}
