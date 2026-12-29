import { nanoid } from 'nanoid'
import { classificationGroup } from '../../analytics/classification'
import { hasOverlapData, validateData, type BackupData } from '../../backup/format'
import { buildBankFingerprint, buildTransactionFingerprint } from '../../domain/fingerprint'
import type { Transaction } from '../../domain/types'
import { trustedId } from '../../normalization/bankId'
import {
  attachOrigins, decisionsKey, EvidenceConflict, localLedger, parseDecisions, redirectOrigins, sameAmounts, type Decision,
} from '../../overlap/ledger'
import { db } from '../db'
import { generationKey } from '../generation'
import { readCatalog } from './accounts.repo'
import { classificationIndex, classificationPrefixes } from './classification.repo'
import { saveDecisions } from './overlap.repo'

export async function readTables(): Promise<BackupData> {
  const [files, transactions, templates, settings, catalog] = await Promise.all([
    db.files.toArray(), db.transactions.toArray(), db.templates.toArray(), db.settings.toArray(), readCatalog(),
  ])
  return { files, transactions, templates, settings, ...catalog }
}

export function localDecisions(data: Pick<BackupData, 'settings'>) {
  const entry = data.settings.find(s => s.key === decisionsKey)
  return entry ? parseDecisions(entry.value) : []
}

function verify(condition: unknown): asserts condition {
  if (!condition) throw new Error('Origem ausente ou ambígua.')
}

// Uma referência row: identifica também o arquivo excluído. Nunca aceitar
// como exclusão antiga uma linha faltante em um arquivo que ainda existe.
function checkMissingReference(id: string, file: string, peer?: Transaction) {
  const fields = JSON.parse(id.slice(id.indexOf(':') + 1))
  verify(Array.isArray(fields))
  if (id.startsWith('bank:')) {
    verify(fields.length === 2 && ['inter', 'nubank', 'generic'].includes(fields[0])
      && typeof fields[1] === 'string' && trustedId(fields[1]) === fields[1] && (!peer || fields[0] === peer.source)
      && id === buildBankFingerprint(fields[0], fields[1]))
  } else {
    const [fileId, dateTs, amount, direction, description, sourceRowId] = fields
    verify(fields.length === 6 && fileId === file && typeof description === 'string'
      && typeof sourceRowId === 'string' && sourceRowId && (direction === 'in' || direction === 'out')
      && Number.isSafeInteger(dateTs)
      && id === buildTransactionFingerprint({ fileId, dateTs, amountInUnits: Number(amount), direction, description, sourceRowId }) &&
      (!peer || (fields[1] === peer.dateTs && fields[2] === String(peer.amountInUnits) && fields[3] === peer.direction)))
  }
}

type OriginData = Pick<BackupData, 'files' | 'transactions' | 'settings'>

function inspectReferences(data: OriginData, decisions: Decision[]) {
  const files = new Map(data.files.map(f => [f.id, f]))
  const retained = new Map(data.transactions.map(tx => [tx.id, tx]))
  const deleted = new Set<string>()
  const removedFiles = new Set<string>()
  const linked = new Map<string, Set<string>>()
  for (const file of data.files) {
    if (!file.linkedRows) continue
    verify(file.linkedRows.length <= (file.linkedRowCount ?? 0))
    const ids = new Set<string>()
    for (const row of file.linkedRows) {
      verify(row.fileId === file.id && !ids.has(row.id) && row.source === file.sourceType
        && row.bankTransactionId && trustedId(row.bankTransactionId) === row.bankTransactionId
        && row.id === row.fingerprint && row.id === buildBankFingerprint(row.source, row.bankTransactionId))
      ids.add(row.id)
      const tx = retained.get(row.id)
      if (!tx) deleted.add(row.id)
      else verify(tx.fileId !== file.id && files.get(tx.fileId)?.scopeId === file.scopeId
        && files.get(tx.fileId)?.sourceType === tx.source && tx.fingerprint === row.fingerprint
        && tx.bankTransactionId === row.bankTransactionId && sameAmounts(tx, row))
    }
    linked.set(file.id, ids)
  }
  function checkEndpoint(id: string, file: string, peer: string) {
    const row = retained.get(id)
    if (files.has(file)) {
      verify(row?.fileId === file || linked.get(file)?.has(id))
      return
    }
    removedFiles.add(file)
    checkMissingReference(id, file, retained.get(peer))
    if (!row) deleted.add(id)
  }
  for (const decision of decisions) {
    for (const [a, b, af, bf, promoted] of decision.pairs) {
      verify(a !== b && af !== bf && af === decision.pairs[0][2] && bf === decision.pairs[0][3])
      if (decision.action === 'merge') verify(!a.startsWith('bank:') || !b.startsWith('bank:'))
      if (promoted) {
        const bank = a.startsWith('bank:') ? a : b
        verify(decision.action === 'merge' && bank.startsWith('bank:') && JSON.parse(bank.slice(5))[1] === promoted)
      }
      checkEndpoint(a, af, b)
      checkEndpoint(b, bf, a)
    }
  }
  return { files, retained, deleted, removedFiles }
}

function recoveryPlan(data: BackupData, decisions: Decision[]) {
  const { files, retained, deleted, removedFiles } = inspectReferences(data, decisions)
  const repairGraph = deleted.size || removedFiles.size
  const rules = classificationIndex(data.settings)
  if (!repairGraph && !rules.transactions.size && !rules.counterparties.size) return
  const result = repairGraph ? redirectOrigins(data.files, retained, deleted, removedFiles, decisions, nanoid)
    : { next: decisions, remaining: data.files, substitute: new Map<string, string>(), promotions: new Map<string, Transaction>() }
  const transfer = []
  for (const [from, to] of result.substitute) {
    const rule = rules.transactions.get(from)
    if (!rule) continue
    const previous = rules.transactions.get(to)
    if (previous) verify(JSON.stringify(previous) === JSON.stringify(rule))
    else {
      rules.transactions.set(to, rule)
      transfer.push({ key: classificationPrefixes.transaction + to, value: rule })
    }
  }
  const obsolete = [...rules.transactions.keys()].filter(id => !retained.has(id))
    .map(id => classificationPrefixes.transaction + id)
  if (rules.counterparties.size) {
    const groups = new Set<string | null>()
    for (const tx of retained.values()) groups.add(classificationGroup(tx))
    for (const file of result.remaining) {
      for (const tx of file.linkedRows ?? []) groups.add(classificationGroup(tx))
    }
    for (const group of rules.counterparties.keys()) {
      if (!groups.has(group)) obsolete.push(classificationPrefixes.counterparty + group)
    }
  }
  if (!repairGraph && !obsolete.length) return
  const skipped = new Set([...obsolete, generationKey, decisionsKey])
  const settings = data.settings.filter(s => !skipped.has(s.key)).concat(transfer)
  if (result.next.length) settings.push({ key: decisionsKey, value: result.next })
  validateLocalRepair({ ...data, transactions: [...retained.values()], files: result.remaining, settings })
  return { ...result, transfer, obsolete, changed: result.remaining.filter(f => f !== files.get(f.id)) }
}

// Um vínculo antigo também pode ter horários contraditórios. O validador
// estrito verifica todas as tabelas antes do grafo. Só esse conflito admite
// a projeção local suspensa, sem alterar a decisão até o usuário desfazê-la.
function validateLocalRepair(data: BackupData) {
  try {
    validateData(data, hasOverlapData(data) ? 3 : 2)
  } catch (cause) {
    if (!(cause instanceof EvidenceConflict)) throw cause
    localLedger(attachOrigins(data.transactions, data.files), data.files, localDecisions(data), classificationIndex(data.settings))
  }
}

// A v1.1.0 pode excluir um arquivo sem mudar a geração. Dentro da escrita
// consulte as próprias referências, inclusive as criadas por outras abas.
// linkedRows não tem índice. Das principais só precisamos dos IDs citados
// e do índice de contrapartes para detectar padrões que perderam o alvo.
async function readImportReferences(): Promise<OriginData> {
  const [files, settings] = await Promise.all([db.files.toArray(), db.settings.toArray()])
  const decisions = localDecisions({ settings })
  const rules = classificationIndex(settings)
  const ids = new Set(rules.transactions.keys())
  const groups = new Set(rules.counterparties.keys())
  for (const file of files) {
    for (const row of file.linkedRows ?? []) {
      ids.add(row.id)
      if (groups.size) groups.delete(classificationGroup(row) ?? '')
    }
  }
  for (const decision of decisions) {
    for (const [a, b] of decision.pairs) ids.add(a).add(b)
  }
  if (groups.size) {
    const names = [...groups].map(key => key.slice('cp:'.length))
    const present = await db.transactions.where('counterpartyNormalized').anyOf(names).uniqueKeys()
    if (present.length !== groups.size) return readLocalData()
  }
  const rows = ids.size ? await db.transactions.bulkGet([...ids]) : []
  const transactions = rows.filter((row): row is Transaction => !!row)
  if (transactions.length !== ids.size) return readLocalData()
  const data = { files, settings, transactions }
  // Uma decisão pode citar um arquivo removido mesmo com o ID ainda ativo.
  const { removedFiles } = inspectReferences(data, decisions)
  return removedFiles.size ? readLocalData() : data
}

export async function readImportOrigins() {
  const data = await readImportReferences()
  const decisions = localDecisions(data)
  const { files, transactions, settings } = data
  if (!decisions.length) return { files, decisions }
  // Todos os extremos e suas origens estão no subconjunto consultado.
  const ledger = localLedger(attachOrigins(transactions, files), files, decisions, classificationIndex(settings))
  return { files, decisions: ledger.recovery?.next ?? decisions }
}

// Exclusivamente no IndexedDB local e dentro de uma transação rw das seis
// tabelas. A prévia e a leitura de JSON externo nunca chamam este reparo.
export async function readLocalData() {
  const data = await readTables()
  if (!hasOverlapData(data) && !data.settings.some(s => s.key.startsWith('classification:v1:'))) return data
  try {
    const plan = recoveryPlan(data, localDecisions(data))
    if (!plan) return data
    if (plan.changed.length) await db.files.bulkPut(plan.changed)
    if (plan.promotions.size) await db.transactions.bulkAdd([...plan.promotions.values()])
    if (plan.transfer.length) await db.settings.bulkPut(plan.transfer)
    if (plan.obsolete.length) await db.settings.bulkDelete(plan.obsolete)
    await saveDecisions(plan.next)
    const repaired = await readTables()
    // Qualquer divergência de escopo, identidade, contagem, linha, valor ou
    // grafo aborta também as gravações anteriores, inclusive as promoções.
    validateLocalRepair({ ...repaired, settings: repaired.settings.filter(s => s.key !== generationKey) })
    return repaired
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : ''
    throw new Error('Não foi possível recuperar os vínculos com segurança. Os dados foram preservados. ' +
      'Feche as abas antigas e restaure uma cópia válida em Importar. ' + detail)
  }
}
