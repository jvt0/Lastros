import { nanoid } from 'nanoid'
import { db } from '../db'
import { assertGeneration } from '../generation'

export async function readCatalog() {
  const [institutions, accounts] = await Promise.all([db.institutions.toArray(), db.accounts.toArray()])
  return { institutions, accounts }
}

function label(name: string) {
  if (!name.trim()) throw new Error('Informe um nome para a instituição ou conta.')
  return name.trim()
}

export function createInstitution(name: string, generation: string | null) {
  return db.transaction('rw', db.settings, db.institutions, async () => {
    await assertGeneration(generation)
    const institution = { id: nanoid(), name: label(name) }
    await db.institutions.add(institution)
    return institution
  })
}

export function createAccount(institutionId: string, name: string, generation: string | null) {
  return db.transaction('rw', db.settings, db.institutions, db.accounts, async () => {
    await assertGeneration(generation)
    if (!await db.institutions.get(institutionId)) throw new Error('Instituição inexistente.')
    const account = { id: nanoid(), institutionId, name: label(name) }
    await db.accounts.add(account)
    return account
  })
}

export function renameAccount(id: string, name: string, generation: string | null) {
  return db.transaction('rw', db.settings, db.accounts, async () => {
    await assertGeneration(generation)
    if (!await db.accounts.update(id, { name: label(name) })) throw new Error('Conta inexistente.')
  })
}
