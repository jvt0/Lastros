import { normalizeFingerprintText } from '../domain/fingerprint'
import type { FileScopes } from '../domain/scope'
import type { ImportedFile, Transaction } from '../domain/types'
import { parseMappedAmount } from '../importers/csv.amount'

export type Match = { left: Transaction; right: Transaction }
export type Suggestion = { pairs: Match[]; sequence: boolean }

function position(value?: string) {
  if (!value || !/^\d+$/.test(value)) return
  const n = Number(value)
  if (Number.isSafeInteger(n) && n > 0) return n
}

export function sourcePositions(tx: Transaction) {
  return {
    index: position(tx.raw?.indexNoArquivo),
    row: position(/^row-(\d+)$/.exec(tx.sourceRowId)?.[1]),
    ordinal: position(tx.raw?.ordemImportacao),
  }
}

export function sourceLine(tx: Transaction) {
  const { index, row } = sourcePositions(tx)
  return index ?? row
}

export function timeOfDay(tx: Transaction) {
  const text = tx.raw?.horario
  if (text && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(text)) return text
}

// A revisão exibe a grafia de cada extrato. Só a comparação completa os segundos.
export function timeForComparison(tx: Transaction) {
  const time = timeOfDay(tx)
  return time?.length === 5 ? time + ':00' : time
}

export function balanceUnits(tx: Transaction) {
  const text = tx.raw?.saldoInter
  if (tx.source !== 'inter' || !text) return
  try {
    return parseMappedAmount(text, ',', '.').signedUnits
  } catch {
    // Uma coluna opcional malformada não invalida a movimentação.
    return undefined
  }
}

function bank(tx: Transaction, scope: string) {
  if (tx.source === 'generic' && !scope) return normalizeFingerprintText(tx.bankName ?? '') || undefined
  return tx.source
}

export function compatibleSources(a: Transaction, b: Transaction, scopes: FileScopes) {
  const scope = scopes.get(a.fileId)
  if (a.fileId === b.fileId || a.source !== b.source || scope === undefined || scope !== scopes.get(b.fileId))
    return false
  const name = bank(a, scope)
  return name !== undefined && name === bank(b, scope)
}

// Data/hora da operação no complemento, separada da data de contabilização.
export function detailStamp(tx: Transaction) {
  if (tx.source === 'generic' && tx.raw?.dataDetalhe && tx.raw.horaDetalhe)
    return tx.raw.dataDetalhe + ' ' + tx.raw.horaDetalhe
}

export function compatibleOccurrences(a: Transaction, b: Transaction) {
  if (a.source !== b.source || a.dateTs !== b.dateTs || a.amountInUnits !== b.amountInUnits ||
      a.direction !== b.direction || a.currency !== b.currency || a.precision !== b.precision ||
      (a.bankTransactionId && b.bankTransactionId && a.bankTransactionId !== b.bankTransactionId)) return false

  // Saldo e horário vetam contradições. Não geram candidatos por si só.
  const balance = balanceUnits(a)
  const otherBalance = balanceUnits(b)
  if (balance !== undefined && otherBalance !== undefined && balance !== otherBalance) return false
  const time = timeForComparison(a)
  const otherTime = timeForComparison(b)
  if (time && otherTime && time !== otherTime) return false

  const stamp = detailStamp(a)
  const otherStamp = detailStamp(b)
  if (stamp && otherStamp && stamp !== otherStamp) return false
  return a.counterpartyNormalized || b.counterpartyNormalized
    ? a.counterpartyNormalized === b.counterpartyNormalized
    : !!a.descriptionNormalized && a.descriptionNormalized === b.descriptionNormalized
}

type Entry = { tx: Transaction; order: number; index: number; key?: string }
type Statement = { entries: Entry[]; ordered: boolean; direction: number }
type Anchor = { a: Entry; b: Entry }
type Candidates = { left: Statement; right: Statement; anchors: Anchor[] }

// Uma chave comum a muitos extratos perde a função de contexto distintivo.
// Também limita o custo nos casos de milhares de arquivos ou valores repetidos.
const maxFilesPerKey = 16

export function detectCandidates(rows: readonly Transaction[], files: readonly ImportedFile[]): Candidates[] {
  const metadata = new Map(files.map(f => [f.id, f]))
  const statements = new Map<string, Statement>()
  const index = new Map<string, Map<string, Entry | null>>()
  for (const tx of rows) {
    const file = metadata.get(tx.fileId)
    if (!file || file.sourceType !== tx.source) continue
    const statement = statements.get(file.id) ?? { entries: [], ordered: true, direction: 0 }
    const { index: line, ordinal, row } = sourcePositions(tx)
    const order = line ?? ordinal ?? row
    if (!order) statement.ordered = false
    const entry: Entry = { tx, order: order ?? 0, index: 0 }
    statement.entries.push(entry)
    statements.set(file.id, statement)

    const name = bank(tx, file.scopeId)
    if (!name || !(tx.counterpartyNormalized || tx.descriptionNormalized)) continue
    const key = JSON.stringify([tx.source, file.scopeId, name, tx.dateTs, tx.direction, tx.currency,
      tx.precision, tx.amountInUnits, tx.counterpartyNormalized, tx.counterpartyNormalized ? null : tx.descriptionNormalized])
    entry.key = key
    // Uma chave repetida no próprio extrato só poderá participar como
    // interior de uma sequência delimitada nos dois lados.
    const hits = index.get(key) ?? new Map<string, Entry | null>()
    hits.set(file.id, hits.has(file.id) ? null : entry)
    index.set(key, hits)
  }

  // Nomes agora podem coincidir em dois Pix consecutivos. Refine apenas
  // repetições do próprio arquivo e somente se todas tiverem data e hora.
  // O índice principal continua disponível para ocorrências únicas sem hora.
  for (const { entries } of statements.values()) {
    const repeated = entries.filter(e => e.key && index.get(e.key)!.get(e.tx.fileId) === null)
    const incomplete = new Set(repeated.filter(e => !detailStamp(e.tx)).map(e => e.key))
    for (const entry of repeated) {
      const { key, tx } = entry
      if (!key || incomplete.has(key) || index.get(key)!.size > maxFilesPerKey) continue
      const refined = JSON.stringify([key, detailStamp(tx)])
      const hits = index.get(refined) ?? new Map<string, Entry | null>()
      hits.set(tx.fileId, hits.has(tx.fileId) ? null : entry)
      index.set(refined, hits)
    }
  }

  for (const statement of statements.values()) {
    const { entries } = statement
    entries.sort((a, b) => a.order - b.order || compare(a.tx.id, b.tx.id))
    entries.forEach((entry, i) => {
      entry.index = i
      if (entry.key && index.get(entry.key)!.size > maxFilesPerKey) entry.key = undefined
      if (!i) return
      const previous = entries[i - 1]
      const change = Math.sign(entry.tx.dateTs - previous.tx.dateTs)
      if (previous.order === entry.order || (change && statement.direction && change !== statement.direction))
        statement.ordered = false
      if (change) statement.direction = change
    })
  }

  const candidates = new Map<string, Candidates>()
  for (const hits of index.values()) {
    if (hits.size < 2 || hits.size > maxFilesPerKey) continue
    const unique = [...hits.values()].filter((item): item is Entry => !!item)
      .sort((a, b) => compare(a.tx.fileId, b.tx.fileId))
    for (let i = 0; i < unique.length; i++) {
      for (let j = i + 1; j < unique.length; j++) {
        const a = unique[i], b = unique[j]
        if (!compatibleOccurrences(a.tx, b.tx)) continue
        const key = JSON.stringify([a.tx.fileId, b.tx.fileId])
        const pair = candidates.get(key) ?? {
          left: statements.get(a.tx.fileId)!, right: statements.get(b.tx.fileId)!, anchors: [],
        }
        pair.anchors.push({ a, b })
        candidates.set(key, pair)
      }
    }
  }
  return [...candidates.keys()].sort().map(key => candidates.get(key)!)
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function alignment({ left, right }: Candidates, anchors: Anchor[]) {
  if (!left.ordered || !right.ordered) return 0
  // Uma inversão só é válida para o par inteiro. Recusar cruzamentos
  // também garante que os intervalos internos sejam disjuntos dos dois lados.
  const step = left.direction * right.direction ||
    Math.sign(anchors[anchors.length - 1].b.index - anchors[0].b.index)
  return anchors.every(({ b }, i) => !i || (b.index - anchors[i - 1].b.index) * step > 0) ? step : 0
}

// Cada intervalo é percorrido uma única vez. Uma lacuna ou conflito no
// meio invalida o intervalo inteiro, sem tentar realinhar as repetições.
function connects(pair: Candidates, prev: Anchor, next: Anchor, step: number) {
  const distance = next.a.index - prev.a.index
  if (!step || distance !== step * (next.b.index - prev.b.index)) return false
  for (let i = 1; i < distance; i++) {
    const a = pair.left.entries[prev.a.index + i]
    const b = pair.right.entries[prev.b.index + step * i]
    if (!a.key || a.key !== b.key || !compatibleOccurrences(a.tx, b.tx)) return false
  }
  return true
}

type PairState = (left: string, right: string) => 'pending' | 'confirmed' | 'blocked'

// A ordem e a multiplicidade são as do alinhamento original. Um corte não
// aproxima as linhas dos dois lados nem transforma uma repetição em âncora.
function appendRun(suggestions: Suggestion[], run: Match[], anchors: Set<Transaction>, state?: PairState) {
  let pending: Match[] = []
  let between: Match[] = []
  let previousValid = false
  let interrupted = false
  function finish() {
    if (run.length >= 3 && pending.length >= 2) suggestions.push({ pairs: pending, sequence: true })
    else for (const pair of pending) suggestions.push({ pairs: [pair], sequence: false })
    pending = []
  }
  for (const pair of run) {
    const { left, right } = pair
    const status = left.id === right.id ? 'confirmed' : state?.(left.id, right.id) ?? 'pending'
    if (status !== 'confirmed' && !anchors.has(left)) {
      if (status === 'blocked') interrupted = true
      else between.push(pair)
      continue
    }
    // Um par já confirmado delimita o intervalo sem entrar na redução.
    const valid = status !== 'blocked'
    if (previousValid && valid && !interrupted) {
      for (const match of between) pending.push(match)
    } else {
      // Com ambos os extremos válidos e uma única repetição ainda em
      // aberto, resta uma comparação individual, fora de qualquer lote.
      if (previousValid && valid && between.length === 1)
        suggestions.push({ pairs: between, sequence: false })
      finish()
    }
    if (status === 'pending') pending.push(pair)
    previousValid = valid
    interrupted = false
    between = []
  }
  finish()
}

export function buildSuggestions(candidates: readonly Candidates[], state?: PairState) {
  const suggestions: Suggestion[] = []
  for (const pair of candidates) {
    const anchors = pair.anchors.slice().sort((x, y) => x.a.index - y.a.index)
    const references = new Set(anchors.map(({ a }) => a.tx))
    const step = alignment(pair, anchors)
    let start = anchors[0]
    for (let i = 0; i < anchors.length; i++) {
      const end = anchors[i]
      const next = anchors[i + 1]
      if (next && connects(pair, end, next, step)) continue
      const length = end.a.index - start.a.index + 1
      const pairs: Match[] = []
      for (let offset = 0; offset < length; offset++) {
        const left = pair.left.entries[start.a.index + offset].tx
        const right = pair.right.entries[start.b.index + step * offset].tx
        pairs.push({ left, right })
      }
      appendRun(suggestions, pairs, references, state)
      start = next
    }
  }
  return suggestions
}

export function detectOverlaps(rows: readonly Transaction[], files: readonly ImportedFile[], state?: PairState): Suggestion[] {
  return buildSuggestions(detectCandidates(rows, files), state)
}
