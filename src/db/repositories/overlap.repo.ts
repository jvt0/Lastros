import { db } from '../db'
import { protectOrigins } from '../generation'
import { decisionsKey, parseDecisions, type Decision } from '../../overlap/ledger'

export async function readDecisions(): Promise<Decision[]> {
  const record = await db.settings.get(decisionsKey)
  return record ? parseDecisions(record.value) : []
}

// Dentro da transação que também validou arquivos, regras e lançamentos.
export async function saveDecisions(decisions: Decision[]) {
  if (!decisions.length) return db.settings.delete(decisionsKey)
  await protectOrigins()
  await db.settings.put({ key: decisionsKey, value: decisions })
}
