import { nanoid } from 'nanoid';
import type { Transaction } from '../../domain/types';
import { db } from '../db';
import { localDecisions, readLocalData } from './local.repo';
import { readDecisions, saveDecisions } from './overlap.repo';
import { attachOrigins, buildLedger, detachFile, localLedger } from '../../overlap/ledger';
import { classificationIndex, classificationPrefixes, readClassifications, removeOrphanClassifications } from './classification.repo';

export async function bulkAddTransactions(transactions: Transaction[]): Promise<void> {
  await db.transactions.bulkAdd(transactions);
}

export async function getExistingFingerprints(fingerprints: string[]): Promise<string[]> {
  if (fingerprints.length === 0) return [];
  const found = await findByFingerprints(fingerprints);
  return found.map((t) => t.fingerprint);
}

export async function findByFingerprints(fingerprints: string[]): Promise<Transaction[]> {
  if (fingerprints.length === 0) return [];
  return db.transactions.where('fingerprint').anyOf(fingerprints).toArray();
}

export async function getTransactionsByFileId(fileId: string): Promise<Transaction[]> {
  return db.transaction('r', db.transactions, db.files, async () => {
    const file = await db.files.get(fileId);
    const primary = await db.transactions.where('fileId').equals(fileId).toArray();
    return primary.concat(file?.linkedRows ?? []).sort((a, b) => a.dateTs - b.dateTs);
  });
}

export async function deleteTransactionsByFileId(fileId: string): Promise<void> {
  await db.transaction('rw', [db.files, db.transactions, db.settings], async () => {
    const [files, decisions] = await Promise.all([db.files.toArray(), readDecisions()]);
    if (!decisions.length && !files.some(f => f.linkedRows)) {
      const removed = await db.transactions.where('fileId').equals(fileId).delete();
      if (removed) await removeOrphanClassifications();
      return;
    }
    const [rows, rules] = await Promise.all([db.transactions.toArray(), readClassifications()]);
    const { remaining, promotions, deleted, substitute, retained, next } = detachFile(fileId, rows, files, decisions, nanoid);
    const original = new Map(files.map(file => [file.id, file]));
    // A API de remoção de linhas também pode ser chamada sem apagar o arquivo.
    if (original.get(fileId)?.linkedRows) await db.files.update(fileId, { linkedRows: undefined });
    for (const file of remaining) {
      if (file !== original.get(file.id)) await db.files.put(file);
    }
    // Uma exceção pertence ao pagamento enquanto existir outra origem confirmada.
    for (const [from, to] of substitute) {
      const rule = rules.transactions.get(from);
      if (!rule || rules.transactions.has(to)) continue;
      rules.transactions.set(to, rule);
      await db.settings.put({ key: classificationPrefixes.transaction + to, value: rule });
    }
    const surviving = attachOrigins([...retained.values()], remaining);
    buildLedger(surviving, remaining, next, rules);
    if (deleted.size) await db.transactions.bulkDelete([...deleted]);
    if (promotions.size) await db.transactions.bulkPut([...promotions.values()]);
    if (decisions.length) await saveDecisions(next);
    await removeOrphanClassifications(surviving);
  });
}

export async function findAll(): Promise<Transaction[]> {
  return db.transaction('rw', db.tables, async () => {
    const data = await readLocalData();
    return localLedger(attachOrigins(data.transactions, data.files), data.files,
      localDecisions(data), classificationIndex(data.settings)).projected;
  });
}

export async function clearAll(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await db.transactions.clear();
    await db.files.clear();
    await db.accounts.clear();
    await db.institutions.clear();
    await db.templates.clear();
    await db.settings.clear();
  });
}

// Objeto para compatibilidade com consumidores que usam transactionsRepo.findAll()
export const transactionsRepo = { findAll, clearAll };
