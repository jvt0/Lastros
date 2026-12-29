import {
  classificationGroup,
  emptyClassifications,
  normalizeRule,
  type ClassificationIndex,
  type ClassificationRule,
  type ClassificationTarget,
} from '../../analytics/classification'
import type { AppSetting, ImportedFile, Transaction } from '../../domain/types'
import { db } from '../db'

// Uma chave por alvo permite editar pessoas e lançamentos distintos em abas concorrentes.
const prefixes = {
  transaction: 'classification:v1:transaction:',
  counterparty: 'classification:v1:counterparty:',
}
export { prefixes as classificationPrefixes }
const groupScope = 'cp:'

function classificationSettings() {
  return db.settings.where('key').startsWithAnyOf(Object.values(prefixes))
}

export async function readClassifications(): Promise<ClassificationIndex> {
  return classificationIndex(await classificationSettings().toArray())
}

export function classificationIndex(settings: AppSetting[]) {
  const index = emptyClassifications()
  for (const { key, value } of settings) {
    if (!key.startsWith(prefixes.transaction) && !key.startsWith(prefixes.counterparty)) continue
    const rule = normalizeRule(value as ClassificationRule)
    if (key.startsWith(prefixes.transaction)) {
      index.transactions.set(key.slice(prefixes.transaction.length), rule)
    } else {
      index.counterparties.set(key.slice(prefixes.counterparty.length), rule)
    }
  }
  return index
}

// Conferir o pagamento inteiro, inclusive quando a exceção pertence a uma
// linha diferente da exibida. Executar na mesma transação de saveClassification.
export async function classificationTargetCurrent(context: {
  rows: Transaction[]
  origins: Pick<ImportedFile, 'id' | 'hash' | 'scopeId'>[]
  group: string | null
  standard: ClassificationRule | undefined
  editedIds: string[]
}) {
  const { rows, origins, group, standard, editedIds } = context
  const edited = new Set(editedIds)
  const others = rows.filter(tx => !edited.has(tx.id))
  const [stored, files, defaults, extra] = await Promise.all([
    db.transactions.bulkGet(rows.map(tx => tx.id)),
    db.files.bulkGet(origins.map(file => file.id)),
    group ? db.settings.get(prefixes.counterparty + group) : undefined,
    db.settings.bulkGet(others.map(tx => prefixes.transaction + tx.id)),
  ])
  // As chaves editadas aceitam uma gravação equivalente em saveClassification.
  // Uma exceção nova em outra chave do mesmo pagamento exige recarga.
  return !extra.some(Boolean) && files.length === rows.length
    && files.every((file, i) => file && file.scopeId === origins[i].scopeId && file.hash === origins[i].hash)
    && JSON.stringify(stored) === JSON.stringify(rows)
    && JSON.stringify(defaults && normalizeRule(defaults.value as ClassificationRule)) === JSON.stringify(standard)
}

export async function saveClassification(
  target: ClassificationTarget, rule: ClassificationRule, original: ClassificationRule = {},
): Promise<void> {
  const value = normalizeRule(rule)
  const expected = normalizeRule(original)
  const key = prefixes[target.kind] + target.id

  await db.transaction('rw', [db.transactions, db.settings], async () => {
    if (target.kind === 'transaction') {
      if (!(await db.transactions.get(target.id))) throw new Error('Lançamento não encontrado.')
    } else {
      if (value.category === null || value.excludedTags?.length) {
        throw new Error('Exceções só se aplicam a lançamentos individuais.')
      }
      if (!target.id.startsWith(groupScope)) throw new Error('Contraparte não identificada.')
      const name = target.id.slice(groupScope.length)
      const tx = await db.transactions.where('counterpartyNormalized').equals(name).first()
      if (!tx || classificationGroup(tx) !== target.id) throw new Error('Contraparte não identificada.')
    }

    // Compare só a chave editada, inclusive ao limpar uma regra. Duas abas
    // que chegaram ao mesmo resultado não precisam sobrescrevê-lo.
    const saved = await db.settings.get(key)
    const current = JSON.stringify(saved ? normalizeRule(saved.value as ClassificationRule) : {})
    if (current === JSON.stringify(value)) return
    if (current !== JSON.stringify(expected))
      throw new Error('Esta classificação mudou em outra aba. Recarregue a página antes de editar novamente.')

    if (Object.keys(value).length) await db.settings.put({ key, value })
    else await db.settings.delete(key)
  })
}

// Executar na transação de remoção do extrato, depois de excluir os lançamentos.
// Consultar apenas chaves e índices evita reler descrições e linhas brutas dos CSVs.
export async function removeOrphanClassifications(surviving?: Transaction[]): Promise<void> {
  const keys = await classificationSettings().primaryKeys()
  if (!keys.length) return

  const groupPrefix = prefixes.counterparty + groupScope
  const transactionIds = keys
    .filter(k => k.startsWith(prefixes.transaction))
    .map(k => k.slice(prefixes.transaction.length))
  const names = keys.filter(k => k.startsWith(groupPrefix)).map(k => k.slice(groupPrefix.length))
  const remainingIds = await db.transactions.where('id').anyOf(transactionIds).primaryKeys()
  const remainingNames = await db.transactions.where('counterpartyNormalized').anyOf(names).uniqueKeys()

  const obsolete = new Set(keys)
  for (const id of remainingIds) obsolete.delete(prefixes.transaction + id)
  for (const name of remainingNames) obsolete.delete(groupPrefix + name)
  for (const row of surviving ?? []) {
    for (const origin of row.origins ?? []) {
      const group = classificationGroup(origin)
      if (group) obsolete.delete(prefixes.counterparty + group)
    }
  }
  if (obsolete.size) await db.settings.bulkDelete([...obsolete])
}
