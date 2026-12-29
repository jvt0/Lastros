import type { ImportedFile } from '../../domain/types';
import { conflictsWithHash, FileHashConflictError, UNSCOPED, validateFileScope } from '../../domain/scope';
import { assertGeneration } from '../generation';
import { db } from '../db';
import { deleteTransactionsByFileId } from './transactions.repo';

export class AlreadyImportedError extends Error {}

export function getFilesByHash(hash: string) {
  return db.files.where('hash').equals(hash).toArray();
}

export async function getFileByHash(hash: string, scopeId = UNSCOPED) {
  if (scopeId !== UNSCOPED) return db.files.get({ scopeId, hash });
  // O índice composto omite extratos recém-gravados por clientes v3.
  const matches = await getFilesByHash(hash);
  const unscoped = matches.find(file => file.scopeId === UNSCOPED);
  if (unscoped && matches.length > 1) throw new FileHashConflictError();
  return unscoped;
}

// Executar na mesma transação da inclusão, inclusive para o conflito entre
// escopos confirmados e arquivos antigos que o índice único não cobre.
export async function checkFileForImport(file: Pick<ImportedFile, 'hash' | 'sourceType' | 'scopeId'>) {
  const account = file.scopeId === UNSCOPED ? undefined : await db.accounts.get(file.scopeId);
  validateFileScope(file, account);
  if (account && !await db.institutions.get(account.institutionId)) {
    throw new Error('Conta sem instituição correspondente.');
  }
  const matches = await getFilesByHash(file.hash);
  if (conflictsWithHash(new Set(matches.map(match => match.scopeId)), file.scopeId)) {
    throw new AlreadyImportedError(`O arquivo com hash "${file.hash}" já foi importado.`);
  }
  return account;
}

export function addFile(file: ImportedFile, expectedGeneration: string | null = null): Promise<string> {
  return db.transaction('rw', [db.files, db.accounts, db.institutions, db.settings], async () => {
    await assertGeneration(expectedGeneration);
    await checkFileForImport(file);
    return db.files.add(file);
  });
}

export async function getFileById(id: string): Promise<ImportedFile | undefined> {
  return db.files.get(id);
}

export { deleteFile as deleteFileById };

/**
 * Remove o arquivo, seus lançamentos e classificações órfãs em uma única transação.
 * Se qualquer operação falhar, nenhuma alteração é persistida (rollback automático).
 */
export async function deleteFile(fileId: string): Promise<void> {
  await db.transaction('rw', [db.files, db.transactions, db.settings], async () => {
    await db.files.delete(fileId);
    await deleteTransactionsByFileId(fileId);
  });
}
