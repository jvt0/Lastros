import { nanoid } from 'nanoid'
import { db } from './db'

// Identifica a base local, nunca o conteúdo transportável de um backup.
export const generationKey = 'lastros:local-generation'

export async function readGeneration() {
  const entry = await db.settings.get(generationKey)
  if (!entry) return null // Base anterior à introdução do marcador.
  if (typeof entry.value !== 'string') throw new Error('Identificador da base local inválido.')
  return entry.value
}

// Executar na mesma transação que substitui ou limpa a base.
export async function renewGeneration() {
  const value = nanoid()
  await db.settings.put({ key: generationKey, value })
  return value
}
