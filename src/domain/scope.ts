import type { Account, ImportedFile, Transaction } from './types'
import { trustedId } from '../normalization/bankId'

// Uma string vazia é uma chave válida no IndexedDB e nunca é um nanoid.
export const UNSCOPED = ''

export class FileHashConflictError extends Error {
  constructor() {
    super('Hash de extrato duplicado ou sem escopo compatível. Confira os arquivos com conteúdo idêntico. Os registros foram preservados.')
  }
}

export function conflictsWithHash(scopes: ReadonlySet<string>, scopeId: string) {
  return scopes.size > 0 && (scopeId === UNSCOPED || scopes.has(UNSCOPED) || scopes.has(scopeId))
}

export function validateFileScope(file: Pick<ImportedFile, 'sourceType' | 'scopeId'>, account?: Account) {
  if (file.scopeId === UNSCOPED) return
  if (file.sourceType !== 'generic' || !account || account.id !== file.scopeId)
    throw new Error('Extrato com conta inexistente ou incompatível.')
}

export function genericBankId(institutionId: string, accountId: string, id: string) {
  return JSON.stringify(['generic:v1', institutionId.trim(), accountId.trim(), id])
}

function bankIdParts(bankId: string): unknown[] | undefined {
  try {
    const parts: unknown = JSON.parse(bankId)
    return Array.isArray(parts) ? parts : undefined
  } catch {
    return undefined
  }
}

export function validateBankScope(account: Account | undefined, bankId: string) {
  const value = bankIdParts(bankId)?.[3]
  const id = typeof value === 'string' && trustedId(value)
  if (!account || !id || genericBankId(account.institutionId, account.id, id) !== bankId)
    throw new Error('Identificador bancário incompatível com a instituição ou conta do extrato.')
}

export function validateStoredBankScope(scopeId: string, bankId: string, accounts: ReadonlyMap<string, Account>) {
  if (scopeId !== UNSCOPED) return validateBankScope(accounts.get(scopeId), bankId)
  // Só o histórico admite IDs sem cadastro. Remover o vínculo de uma tupla
  // que ainda aponta para uma conta local continua sendo uma inconsistência.
  const parts = bankIdParts(bankId)
  if (parts?.[0] === 'generic:v1' && typeof parts[2] === 'string' && accounts.has(parts[2]))
    throw new Error('Identificador bancário sem vínculo com a conta do extrato.')
}

export type FileScopes = ReadonlyMap<string, string>

export function indexFileScopes(files: readonly Pick<ImportedFile, 'id' | 'scopeId'>[]): FileScopes {
  return new Map(files.map(file => [file.id, file.scopeId]))
}

export function accountScope(tx: Transaction, scopes?: FileScopes) {
  return tx.source === 'generic' ? scopes?.get(tx.fileId) ?? UNSCOPED : UNSCOPED
}
