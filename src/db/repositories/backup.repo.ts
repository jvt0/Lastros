import { decodeBackup, encodeBackup } from '../../backup/format'
import { generationKey, renewGeneration } from '../generation'
import { db } from '../db'

async function readTables() {
  const [files, transactions, templates, settings] = await Promise.all([
    db.files.toArray(), db.transactions.toArray(), db.templates.toArray(), db.settings.toArray(),
  ])
  return { files, transactions, templates, settings }
}

function snapshot(assertCurrent: () => Promise<void>) {
  return db.transaction('r', db.tables, async () => {
    await assertCurrent()
    return readTables()
  })
}

export async function exportBackup(assertCurrent: () => Promise<void>) {
  const data = await snapshot(assertCurrent)
  data.settings = data.settings.filter(item => item.key !== generationKey)
  return encodeBackup(data)
}

export async function prepareRestore(json: string, assertCurrent: () => Promise<void>) {
  const { data, preview } = decodeBackup(json)
  const current = await snapshot(assertCurrent)
  const hasData = current.files.length + current.templates.length + current.transactions.length > 0
    || current.settings.some(item => item.key !== generationKey)
  const before = JSON.stringify(current)

  // Os dados validados ficam privados até a confirmação. Outra aba pode ter
  // alterado a base enquanto o usuário conferia a prévia.
  async function commit() {
    return db.transaction('rw', db.tables, async () => {
      await assertCurrent()
      if (JSON.stringify(await readTables()) !== before)
        throw new Error('A base mudou após a prévia. Selecione o backup novamente.')
      for (const table of db.tables) await table.clear()
      await db.templates.bulkAdd(data.templates)
      await db.files.bulkAdd(data.files)
      await db.transactions.bulkAdd(data.transactions)
      await db.settings.bulkAdd(data.settings)
      return renewGeneration()
    })
  }
  return { preview, hasData, commit }
}

export type PendingRestore = Awaited<ReturnType<typeof prepareRestore>>
