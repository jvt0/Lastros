import { decodeBackup, encodeBackup, hasOverlapData, type BackupData } from '../../backup/format'
import { generationKey, protectOrigins, renewGeneration } from '../generation'
import { db, recoverFileScopes } from '../db'
import { clearAll } from './transactions.repo'
import { readLocalData, readTables } from './local.repo'

function snapshot(assertCurrent: () => Promise<void>, purpose: 'export' | 'preview') {
  return db.transaction(purpose === 'export' ? 'rw' : 'r', db.tables, async () => {
    await assertCurrent()
    // A aba v3 pode ter escrito desde a última abertura. A prévia continua somente leitura.
    if (purpose === 'export') {
      await recoverFileScopes(db.files)
      return readLocalData()
    }
    return readTables()
  })
}

export async function exportBackup(assertCurrent: () => Promise<void>, onExport?: (data: BackupData) => void) {
  const data = await snapshot(assertCurrent, 'export')
  data.settings = data.settings.filter(item => item.key !== generationKey)
  // A aba pode ter permanecido aberta durante uma exclusão tardia.
  onExport?.(data)
  return encodeBackup(data)
}

export async function prepareRestore(json: string, assertCurrent: () => Promise<void>) {
  const { data, preview } = decodeBackup(json)
  const current = await snapshot(assertCurrent, 'preview')
  const hasData = current.files.length + current.templates.length + current.transactions.length > 0
    || current.institutions.length > 0 || current.accounts.length > 0
    || current.settings.some(item => item.key !== generationKey)
  const before = JSON.stringify(current)

  // Os dados validados ficam privados até a confirmação. Outra aba pode ter
  // alterado a base enquanto o usuário conferia a prévia.
  async function commit() {
    return db.transaction('rw', db.tables, async () => {
      await assertCurrent()
      if (JSON.stringify(await readTables()) !== before)
        throw new Error('A base mudou após a prévia. Selecione o backup novamente.')
      await clearAll()
      await db.institutions.bulkAdd(data.institutions)
      await db.accounts.bulkAdd(data.accounts)
      await db.templates.bulkAdd(data.templates)
      await db.files.bulkAdd(data.files)
      await db.transactions.bulkAdd(data.transactions)
      await db.settings.bulkAdd(data.settings)
      const generation = await renewGeneration()
      if (hasOverlapData(data)) await protectOrigins()
      return generation
    })
  }
  return { preview, hasData, commit }
}

export type PendingRestore = Awaited<ReturnType<typeof prepareRestore>>
