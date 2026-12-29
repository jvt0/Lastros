import { nanoid } from 'nanoid'
import { db } from './db'

// Identifica a base local, nunca o conteúdo transportável de um backup.
export const generationKey = 'lastros:local-generation'

export async function readGeneration() {
  const entry = await db.settings.get(generationKey)
  if (!entry) return null // Base anterior à introdução do marcador.
  const marker = entry.value as { overlap?: number; generation?: unknown } | null
  if (marker?.overlap === 1 && (marker.generation === null || typeof marker.generation === 'string'))
    return marker.generation
  if (typeof entry.value !== 'string') throw new Error('Identificador da base local inválido.')
  return entry.value
}

// Clientes P16/P17.2 exigem uma string. Após o primeiro vínculo, recusar
// escritas desses clientes sem invalidar a geração das abas compatíveis.
export async function protectOrigins() {
  const generation = await readGeneration()
  await db.settings.put({ key: generationKey, value: { overlap: 1, generation } })
}

// Executar na mesma transação que substitui ou limpa a base.
export async function renewGeneration() {
  const value = nanoid()
  await db.settings.put({ key: generationKey, value })
  return value
}

// Chamar dentro da mesma transação de escrita que usa os dados da prévia.
export async function assertGeneration(expected: string | null) {
  if (await readGeneration() !== expected)
    throw new Error('A base local mudou em outra aba. Recarregue esta página.')
}
