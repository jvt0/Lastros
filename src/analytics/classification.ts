import type { Transaction } from '../domain/types'
import { resolveGroupingKey } from './counterparties'

export type ClassificationTarget = { kind: 'transaction' | 'counterparty'; id: string }
export type ClassificationRule = {
  // Ausente herda o padrão. null deixa só este lançamento sem categoria.
  category?: string | null
  tags?: string[]
  excludedTags?: string[]
}
export type ClassificationIndex = {
  transactions: Map<string, ClassificationRule>
  counterparties: Map<string, ClassificationRule>
}

export function emptyClassifications(): ClassificationIndex {
  return { transactions: new Map(), counterparties: new Map() }
}

// O importador também pode receber um marcador de ausência como nome.
const unidentified = /^(?:nao (?:identificad[oa]|informad[oa]|disponivel)|sem (?:nome|identificacao|contraparte)|desconhecid[oa]|n a|indefinid[oa])$/

export function canClassifyGroup(key: string): boolean {
  if (!key.startsWith('cp:')) return false
  const name = key.slice(3).trim()
  return !!name && !unidentified.test(name)
}

// Nunca propagar um ajuste coletivo por descrição ou nome de exibição.
export function classificationGroup(tx: Transaction): string | null {
  if (!tx.counterpartyNormalized?.trim()) return null
  const key = resolveGroupingKey(tx)?.key
  return key && canClassifyGroup(key) ? key : null
}

function cleanLabel(value: string): string {
  if (typeof value !== 'string') throw new Error('Nome de classificação inválido.')
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ')
}

export function labelKey(label: string): string {
  return cleanLabel(label).toLowerCase()
}

export function distinctLabels(values: Iterable<string>): string[] {
  const labels = new Map<string, string>()
  for (const value of values) {
    const text = cleanLabel(value)
    const key = text.toLowerCase()
    if (key && !labels.has(key)) labels.set(key, text)
  }
  return [...labels.values()]
}

// Uma inclusão explícita substitui a exclusão, mesmo se o padrão já mudou.
export function draftTags(input: string, excluded: string[]) {
  const tags = distinctLabels(input.split(','))
  const added = new Set(tags.map(labelKey))
  return { tags, excludedTags: excluded.filter(tag => !added.has(labelKey(tag))) }
}

export function normalizeRule(rule: ClassificationRule): ClassificationRule {
  const normalized: ClassificationRule = {}
  if (!rule || typeof rule !== 'object' || Array.isArray(rule))
    throw new Error('Classificação inválida.')
  if (rule.category === null) normalized.category = null
  else if (rule.category !== undefined) {
    const category = cleanLabel(rule.category)
    if (labelKey(category) === 'sem categoria') throw new Error('Para deixar sem categoria, apague o nome.')
    if (category.length > 40) throw new Error('Use até 40 caracteres na categoria.')
    if (category) normalized.category = category
  }

  for (const field of ['tags', 'excludedTags'] as const) {
    const values = rule[field]
    if (values === undefined) continue
    if (!Array.isArray(values)) throw new Error('Lista de etiquetas inválida.')
    const labels = distinctLabels(values)
    if (labels.some(label => label.length > 32 || label.includes(',')))
      throw new Error('Use até 32 caracteres por etiqueta e separe as etiquetas com vírgula.')
    if (labels.length) normalized[field] = labels
  }
  const added = new Set(normalized.tags?.map(labelKey))
  if (normalized.excludedTags?.some(tag => added.has(labelKey(tag))))
    throw new Error('Uma etiqueta não pode ser incluída e ignorada ao mesmo tempo.')
  return normalized
}

export function groupRule(tx: Transaction, index: ClassificationIndex) {
  const group = classificationGroup(tx)
  return group ? index.counterparties.get(group) : undefined
}

export function inheritedRule(tx: Transaction, defaults?: ClassificationRule): ClassificationRule {
  return {
    category: defaults?.category ?? tx.category,
    tags: distinctLabels([...(defaults?.tags ?? []), ...(tx.tags ?? [])]),
  }
}

// Uma exceção permanece na ocorrência em que foi criada. As exceções
// simultâneas de um pagamento confirmado são iguais, validadas no ledger.
export function individualRule(tx: Transaction, index: ClassificationIndex) {
  const rule = index.transactions.get(tx.id)
  if (rule || !tx.confirmedFiles || !index.transactions.size) return rule
  for (const origin of tx.origins ?? []) {
    const inherited = index.transactions.get(origin.id)
    if (inherited) return inherited
  }
}

// Projeção para leitura. As linhas originais e as chaves de deduplicação permanecem intactas.
export function classifyTransaction(tx: Transaction, index: ClassificationIndex): Transaction {
  const edit = individualRule(tx, index)
  const group = index.counterparties.size ? groupRule(tx, index) : undefined
  if (!edit && !group) return tx
  // Regras persistidas já foram normalizadas. Evite reconstruir as etiquetas
  // para cada lançamento que só herda o padrão.
  if (!edit && group && !tx.tags?.length) {
    return { ...tx, category: group.category ?? tx.category, tags: group.tags?.slice() }
  }
  const inherited = inheritedRule(tx, group)
  const category = edit?.category === undefined ? inherited.category : edit.category
  const excluded = new Set(edit?.excludedTags?.map(labelKey))
  const tags = distinctLabels([
    ...(inherited.tags ?? []).filter(tag => !excluded.has(labelKey(tag))),
    ...(edit?.tags ?? []),
  ])
  if (!category && !tags.length && !tx.category && !tx.tags) return tx
  return { ...tx, category: category ?? undefined, tags: tags.length ? tags : undefined }
}
