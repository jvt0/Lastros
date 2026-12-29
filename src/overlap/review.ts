import { detectOverlaps, type Match } from './detection'
import { buildLedger, classificationConflict, occurrences, pairKey, projectPayment, type Decision } from './ledger'
import { classificationGroup, classifyTransaction, type ClassificationIndex } from '../analytics/classification'
import type { ImportedFile, Transaction } from '../domain/types'

export type ReviewPair = Match & {
  leftPayment: Transaction
  rightPayment: Transaction
  result?: Transaction
}
export type ReviewGroup = {
  pairs: ReviewPair[]
  sequence: boolean
  leftName: string
  rightName: string
  sourceLabel: string
  unscoped: boolean
  conflict?: string
}
export type HistoryGroup = ReviewGroup & Pick<Decision, 'id' | 'action'>

function sameLabels(a: Transaction, b: Transaction) {
  return a.category === b.category && (a.tags === b.tags || JSON.stringify(a.tags ?? []) === JSON.stringify(b.tags ?? []))
}

export function samePreview(a: ReviewPair, b: ReviewPair) {
  const samePayment = (x?: Transaction, y?: Transaction) =>
    x === y || (!!x && !!y && x.id === y.id && sameLabels(x, y))
  return a.left === b.left && a.right === b.right && samePayment(a.leftPayment, b.leftPayment)
    && samePayment(a.rightPayment, b.rightPayment) && samePayment(a.result, b.result)
}

export function reviewGroups(rows: Transaction[], files: ImportedFile[], decisions: Decision[],
  rules: ClassificationIndex, names: Map<string, string>, ledger: ReturnType<typeof buildLedger>) {
  const sources = new Map(files.map(f => [f.id, f]))
  const history: HistoryGroup[] = []
  const pending: ReviewGroup[] = []
  function payments({ left, right }: Match): ReviewPair {
    return {
      left, right,
      leftPayment: classifyTransaction(ledger.payment(left.id), rules),
      rightPayment: classifyTransaction(ledger.payment(right.id), rules),
    }
  }
  function group(pairs: ReviewPair[], sequence: boolean): ReviewGroup {
    const { left, right } = pairs[0]
    const file = sources.get(left.fileId)!
    return {
      pairs, sequence,
      leftName: file.name,
      rightName: sources.get(right.fileId)!.name,
      unscoped: !file.scopeId,
      sourceLabel: names.get(file.scopeId) ?? (left.source === 'inter' ? 'Inter'
        : left.source === 'nubank' ? 'Nubank' : left.bankName || 'Genérico'),
    }
  }

  for (const { id, action, pairs } of decisions) {
    history.push({ ...group(pairs.map(edge => payments(ledger.resolve(edge))), pairs.length > 1), id, action })
  }
  if (files.length < 2) return { history, pending }

  const suggestions = detectOverlaps(rows.flatMap(occurrences), files, (a, b) => {
    if (ledger.root(a) === ledger.root(b)) return 'confirmed'
    return ledger.canSuggest(a, b) ? 'pending' : 'blocked'
  })
  const seen = new Set<string>()
  for (const suggestion of suggestions) {
    const pairs: ReviewPair[] = []
    for (const pair of suggestion.pairs) {
      const a = pair.left.id, b = pair.right.id
      const key = pairKey(ledger.root(a), ledger.root(b))
      if (seen.has(key)) continue
      seen.add(key)
      const comparison = payments(pair)
      const { leftPayment: left, rightPayment: right } = comparison
      const items = [...ledger.members(a), ...ledger.members(b)]
      // Uma ocorrência secundária pode apontar para uma contraparte diferente
      // daquela usada no pagamento. Não transfira o padrão entre elas.
      const result = classifyTransaction(projectPayment(items), rules)
      const changed = !sameLabels(left, result) || !sameLabels(right, result)
      if (classificationConflict(items, rules) || (changed && classificationGroup(left) !== classificationGroup(right))) {
        pending.push({ ...group([comparison], false), conflict: 'As classificações são diferentes. Confira as categorias e etiquetas em Transações antes de confirmar.' })
      } else {
        // Na mesma contraparte, mostre a exceção individual que terá prioridade.
        if (changed || left.description !== right.description || left.counterparty !== right.counterparty)
          comparison.result = result
        pairs.push(comparison)
      }
    }
    if (pairs.length) pending.push(group(pairs, suggestion.sequence && pairs.length > 1))
  }
  return { history: history.reverse(), pending }
}
