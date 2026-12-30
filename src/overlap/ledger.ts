import type { ClassificationIndex } from '../analytics/classification'
import type { ImportedFile, Transaction } from '../domain/types'
import { trustedId } from '../normalization/bankId'
import { indexFileScopes } from '../domain/scope'
import { detailStamp, balanceUnits, compatibleSources, compatibleOccurrences, timeForComparison } from './detection'

export const decisionsKey = 'lastros:overlap:v1'
export type Edge = [leftId: string, rightId: string, leftFile: string, rightFile: string, promotedBankId?: string]
export type Decision = { id: string; action: 'merge' | 'separate'; pairs: Edge[] }

export function occurrences(tx: Transaction) {
  return tx.origins ? [tx, ...tx.origins] : [tx]
}

// Um lote de origens por arquivo evita reindexar cada transação bancária
// que reaparece em outra exportação. A identidade continua sendo a mesma.
export function attachOrigins(rows: Transaction[], files: readonly ImportedFile[]) {
  const extra = new Map<string, Transaction[]>()
  for (const file of files) {
    for (const row of file.linkedRows ?? []) {
      const list = extra.get(row.id) ?? []
      list.push(row)
      extra.set(row.id, list)
    }
  }
  if (!extra.size) return rows
  const result = rows.map(tx => {
    const origins = extra.get(tx.id)
    if (!origins) return tx
    extra.delete(tx.id)
    return { ...tx, origins }
  })
  requireValid(!extra.size)
  return result
}

export function sameAmounts(a: Transaction, b: Transaction) {
  return a.source === b.source && a.dateTs === b.dateTs && a.direction === b.direction
    && a.currency === b.currency && a.precision === b.precision && a.amountInUnits === b.amountInUnits
}

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Vínculo de sobreposição ausente, repetido ou incompatível.')
}

export function parseDecisions(value: unknown): Decision[] {
  requireValid(Array.isArray(value))
  const ids = new Set<string>()
  for (const d of value) {
    requireValid(d && Object.keys(d).length === 3 && typeof d.id === 'string' && d.id.trim() && !ids.has(d.id)
      && (d.action === 'merge' || d.action === 'separate') && Array.isArray(d.pairs) && d.pairs.length)
    ids.add(d.id)
    for (const p of d.pairs) requireValid(Array.isArray(p) && (p.length === 4 || p.length === 5) && p.every(s => typeof s === 'string' && s))
  }
  return value
}

export function pairKey(a: string, b: string) {
  return JSON.stringify(a < b ? [a, b] : [b, a])
}

function distinct<T>(items: readonly Transaction[], read: (tx: Transaction) => T | undefined) {
  return new Set(items.map(read).filter(v => v !== undefined)).size
}

export function classificationConflict(items: readonly Transaction[], rules: ClassificationIndex) {
  return distinct(items, tx => JSON.stringify(rules.transactions.get(tx.id))) > 1 ||
    distinct(items, tx => tx.category) > 1 || distinct(items, tx => JSON.stringify(tx.tags)) > 1
}

function conflictingOwnership(items: readonly Transaction[]) {
  const own = !!items[0].ownTransfer
  return items.some(tx => !!tx.ownTransfer !== own || tx.origins?.some(row => !!row.ownTransfer !== own))
}

// Um único registro fornece todos os dados bancários, inclusive o fingerprint.
// Em revisões sem ID bancário o desempate usa a chave persistida, como no IndexedDB.
export function projectPayment(items: readonly Transaction[]): Transaction {
  if (items.length === 1) return items[0]
  const tx = items.find(row => row.bankTransactionId) ?? items.reduce((a, b) => a.id < b.id ? a : b)
  const all = items.flatMap(occurrences)
  return {
    ...tx,
    category: items.find(row => row.category)?.category,
    tags: items.find(row => row.tags?.length)?.tags,
    origins: all.filter(row => row !== tx),
    confirmedFiles: all.map(row => row.fileId),
  }
}

// As decisões sempre unem pagamentos do mesmo dia e origem. O importador
// pode consultar apenas esses grupos e ignorar os pares de outros dias.
export function confirmedComponents(rows: readonly Transaction[], decisions: readonly Decision[]) {
  const parent = new Map<string, string>()
  function root(id: string): string {
    let current = id
    while (parent.has(current)) {
      const next = parent.get(current)!
      if (parent.has(next)) parent.set(current, parent.get(next)!)
      current = next
    }
    return current
  }

  const ids = new Set(rows.map(tx => tx.id))
  for (const decision of decisions) {
    if (decision.action !== 'merge') continue
    for (const [a, b] of decision.pairs) {
      if (!ids.has(a) && !ids.has(b)) continue
      requireValid(ids.has(a) && ids.has(b))
      const x = root(a), y = root(b)
      requireValid(x !== y)
      parent.set(y, x)
    }
  }
  const components = new Map<string, Transaction[]>()
  for (const tx of rows) {
    const id = root(tx.id)
    const list = components.get(id) ?? []
    list.push(tx)
    components.set(id, list)
  }
  return { root, components }
}

// O ID identifica suas próprias reexportações. Ao incluir outra identidade
// por decisão manual, toda hora e saldo conhecidos precisam ser compatíveis.
export function consistentEvidence(all: readonly Transaction[]) {
  return distinct(all, balanceUnits) <= 1 && distinct(all, timeForComparison) <= 1 && distinct(all, detailStamp) <= 1
}

export class EvidenceConflict extends Error {
  constructor() {
    super('Há horários ou saldos incompatíveis em uma sobreposição. Desfaça a união antes de prosseguir.')
  }
}

// Arestas de confirmação formam uma floresta. Uma separação vale entre os
// componentes inteiros, inclusive se um terceiro arquivo chegar mais tarde.
export function buildLedger(rows: readonly Transaction[], files: readonly ImportedFile[], decisions: Decision[], rules: ClassificationIndex) {
  const byId = new Map(rows.map(tx => [tx.id, tx]))
  const scopes = indexFileScopes(files)
  const { root, components } = confirmedComponents(rows, decisions)

  function resolve([a, b, af, bf]: Edge) {
    const left = byId.get(a), right = byId.get(b)
    requireValid(left && right && af !== bf && a !== b)
    const x = occurrences(left).find(tx => tx.fileId === af)
    const y = occurrences(right).find(tx => tx.fileId === bf)
    requireValid(x && y && scopes.has(af) && scopes.has(bf) && sameAmounts(x, y) && compatibleSources(x, y, scopes))
    return { left: x, right: y }
  }

  const edges = new Set<string>()
  for (const decision of decisions) {
    const seen = new Set<string>()
    for (const edge of decision.pairs) {
      const { left, right } = resolve(edge)
      const [a, b, af, bf, promoted] = edge
      requireValid(af === decision.pairs[0][2] && bf === decision.pairs[0][3])
      // Só uma promoção já confirmada pelo banco pode substituir o texto
      // originalmente conferido. Conta e valores continuam obrigatórios.
      if (promoted) requireValid(decision.action === 'merge' && trustedId(promoted) === promoted &&
        (left.bankTransactionId === promoted || right.bankTransactionId === promoted))
      else if (decision.action === 'merge') requireValid(compatibleOccurrences(left, right))
      const key = pairKey(a, b)
      requireValid(!edges.has(key) && !seen.has(a) && !seen.has(b))
      edges.add(key)
      seen.add(a)
      seen.add(b)
    }
  }

  const members = (id: string) => components.get(root(id))!

  function compatible(items: Transaction[]) {
    const all = items.flatMap(occurrences)
    // Um ID bancário pode reaparecer com outro texto. Sinais complementares
    // jamais autorizam contornar dois IDs distintos ou duas linhas do mesmo arquivo.
    const anonymous = items.filter(tx => !tx.bankTransactionId)
    return distinct(all, tx => tx.fileId) === all.length && distinct(items, tx => tx.bankTransactionId) <= 1
      && distinct(anonymous, tx => tx.counterpartyNormalized ? 'cp:' + tx.counterpartyNormalized : 'desc:' + tx.descriptionNormalized) <= 1
  }
  for (const items of components.values()) {
    if (items.length <= 1) continue
    requireValid(compatible(items))
    if (!consistentEvidence(items.flatMap(occurrences))) throw new EvidenceConflict()
    if (classificationConflict(items, rules))
      throw new Error('Existem classificações diferentes. Confira as categorias e etiquetas antes de confirmar.')
  }

  const separate = new Map<string, Set<string>>()
  function forbid(a: string, b: string) {
    const ids = separate.get(a) ?? new Set()
    ids.add(b)
    separate.set(a, ids)
  }
  for (const d of decisions) {
    if (d.action !== 'separate') continue
    for (const [a, b] of d.pairs) {
      const x = root(a), y = root(b)
      requireValid(x !== y)
      forbid(x, y)
      forbid(y, x)
    }
  }

  const visible = new Map<string, Transaction>()
  let ownershipConflict = false
  let manualOwnershipConflict = false
  for (const [key, items] of components) {
    visible.set(key, projectPayment(items))
    if (conflictingOwnership(items)) {
      ownershipConflict = true
      // Desfazer uma união não separa origens do mesmo ID bancário.
      if (items.some(tx => !!tx.ownTransfer !== !!items[0].ownTransfer)) manualOwnershipConflict = true
    }
  }
  const payment = (id: string) => visible.get(root(id))!
  const projected: Transaction[] = []
  for (const [key, tx] of visible) {
    const rejected = separate.get(key)
    projected.push(rejected ? { ...tx, separateFrom: Array.from(rejected, id => visible.get(id)!.id) } : tx)
  }

  projected.sort((a, b) => b.dateTs - a.dateTs)

  function canSuggest(a: string, b: string) {
    const x = root(a), y = root(b)
    const items = [...members(a), ...members(b)]
    return x !== y && !separate.get(x)?.has(y) && compatible(items)
      && consistentEvidence(items.flatMap(occurrences)) && !conflictingOwnership(items)
  }
  return { projected, members, root, resolve, canSuggest, payment, ownershipConflict, manualOwnershipConflict }
}

// A candidata anterior podia salvar uma união com hora incompatível em
// uma origem secundária. Suspenda somente a ponte entre o ID bancário e
// as linhas sem ID, mantendo os vínculos válidos do lote. A base só muda
// mediante confirmação da pessoa. Backups externos sempre usam buildLedger.
export function localLedger(rows: readonly Transaction[], files: readonly ImportedFile[],
  decisions: Decision[], rules: ClassificationIndex) {
  try {
    return { ...buildLedger(rows, files, decisions, rules), recovery: undefined }
  } catch (cause) {
    if (!(cause instanceof EvidenceConflict)) throw cause
    const { components } = confirmedComponents(rows, decisions)
    const affected = new Set<string>()
    for (const members of components.values()) {
      if (members.length < 2 || consistentEvidence(members.flatMap(occurrences))) continue
      for (const tx of members) if (tx.bankTransactionId) affected.add(tx.id)
    }
    let count = 0
    const next: Decision[] = []
    for (const decision of decisions) {
      if (decision.action === 'separate') {
        next.push(decision)
        continue
      }
      const pairs = decision.pairs.filter(([a, b]) => !affected.has(a) && !affected.has(b))
      count += decision.pairs.length - pairs.length
      if (pairs.length) next.push({ ...decision, pairs })
    }
    return { ...buildLedger(rows, files, next, rules), recovery: { next, count } }
  }
}

// Ao remover o vértice central A—B—C, contraia uma de suas arestas.
// Reapontar para um vizinho direto preserva a árvore e permite desfazer A—C.
export function detachFile(fileId: string, rows: Transaction[], files: ImportedFile[], decisions: Decision[],
  newId: () => string) {
  const retained = new Map<string, Transaction>()
  const deleted = new Set<string>()
  for (const tx of rows) {
    if (tx.fileId === fileId) deleted.add(tx.id)
    else retained.set(tx.id, tx)
  }
  return redirectOrigins(files.filter(f => f.id !== fileId), retained, deleted, new Set([fileId]), decisions, newId)
}

// A remoção normal e a reparação de exclusões antigas compartilham a mesma
// contração. Só uma ocorrência ainda armazenada pode assumir a identidade.
export function redirectOrigins(files: ImportedFile[], retained: Map<string, Transaction>, deleted: Set<string>,
  removedFiles: Set<string>, decisions: Decision[], newId: () => string) {
  const promotions = new Map<string, Transaction>()
  const remaining = files.map(file => {
    if (!file.linkedRows) return file
    const linkedRows = file.linkedRows.filter(row => {
      if (!deleted.delete(row.id)) return true
      requireValid(row.fileId === file.id && row.bankTransactionId && trustedId(row.bankTransactionId) === row.bankTransactionId
        && (row.source !== 'generic' || file.scopeId))
      promotions.set(row.id, row)
      retained.set(row.id, row)
      return false
    })
    if (file.linkedRows.length === linkedRows.length) return file
    const copy = { ...file }
    if (linkedRows.length) copy.linkedRows = linkedRows
    else delete copy.linkedRows
    return copy
  })
  const substitute = new Map<string, string>()
  const adjacent = new Map<string, string[]>()
  function neighbor(a: string, b: string) {
    if (!deleted.has(a)) return
    if (retained.has(b)) substitute.set(a, b)
    else {
      const list = adjacent.get(a) ?? []
      list.push(b)
      adjacent.set(a, list)
    }
  }
  for (const decision of decisions) {
    if (decision.action !== 'merge') continue
    for (const [a, b] of decision.pairs) {
      neighbor(a, b)
      neighbor(b, a)
    }
  }

  // Mais de um arquivo pode ter sumido desde a última leitura.
  for (const [id, target] of substitute) {
    for (const other of adjacent.get(id) ?? []) {
      if (!substitute.has(other)) substitute.set(other, target)
    }
  }

  const seen = new Set<string>()
  const next: Decision[] = []
  for (const d of decisions) {
    const batches = new Map<string, Edge[]>()
    for (const [a, b, af, bf, promoted] of d.pairs) {
      const x = retained.get(substitute.get(a) ?? a)
      const y = retained.get(substitute.get(b) ?? b)
      if (!x || !y || x.id === y.id) continue
      const left = removedFiles.has(af) ? x.fileId : af
      const right = removedFiles.has(bf) ? y.fileId : bf
      const key = pairKey(x.id, y.id)
      // Duas linhas no mesmo extrato já são necessariamente distintas.
      if (left === right || seen.has(key)) {
        requireValid(d.action === 'separate')
        continue
      }
      const batch = JSON.stringify([left, right])
      const pairs = batches.get(batch) ?? []
      const edge: Edge = [x.id, y.id, left, right]
      if (d.action === 'merge' && (promoted || removedFiles.has(af) || removedFiles.has(bf))) {
        const bankId = x.bankTransactionId ?? y.bankTransactionId
        if (bankId) edge.push(bankId)
      }
      pairs.push(edge)
      batches.set(batch, pairs)
      seen.add(key)
    }
    let id = d.id
    for (const pairs of batches.values()) {
      next.push({ ...d, id, pairs })
      if (batches.size > 1) id = newId()
    }
  }
  return { remaining, retained, promotions, deleted, substitute, next }
}
