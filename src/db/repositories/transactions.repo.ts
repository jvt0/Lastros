import type { Transaction } from '../../domain/types';
import { db } from '../db';
import { removeOrphanClassifications } from './classification.repo';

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
  return db.transactions.where('fileId').equals(fileId).sortBy('dateTs');
}

export async function deleteTransactionsByFileId(fileId: string): Promise<void> {
  await db.transaction('rw', [db.transactions, db.settings], async () => {
    const removed = await db.transactions.where('fileId').equals(fileId).delete();
    if (removed) await removeOrphanClassifications();
  });
}

export async function findAll(): Promise<Transaction[]> {
  return db.transactions.orderBy('dateTs').reverse().toArray();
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
