import {
  classificationGroup,
  emptyClassifications,
  normalizeRule,
  type ClassificationIndex,
  type ClassificationRule,
  type ClassificationTarget,
} from '../../analytics/classification'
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
  const index = emptyClassifications()
  for (const { key, value } of await classificationSettings().toArray()) {
    const rule = normalizeRule(value as ClassificationRule)
    if (key.startsWith(prefixes.transaction)) {
      index.transactions.set(key.slice(prefixes.transaction.length), rule)
    } else {
      index.counterparties.set(key.slice(prefixes.counterparty.length), rule)
    }
  }
  return index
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
export async function removeOrphanClassifications(): Promise<void> {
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
  if (obsolete.size) await db.settings.bulkDelete([...obsolete])
}
