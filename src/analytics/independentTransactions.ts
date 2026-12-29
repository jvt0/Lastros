import type { FileScopes } from '../domain/scope';
import { evidenceKey } from './possibleDuplicates';
import type { Transaction } from '../domain/types';
import { normalizeDescription } from '../normalization/description';

export function descriptionKey(tx: Transaction): string {
  return tx.descriptionNormalized?.trim() || normalizeDescription(tx.description);
}

export function independentTransactions(
  transactions: readonly Transaction[],
  groupingKey: (tx: Transaction) => string,
  scopes?: FileScopes,
): Transaction[] {
  const groups = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const key = JSON.stringify([
      groupingKey(tx),
      evidenceKey(tx, scopes),
    ]);
    const group = groups.get(key) ?? [];
    group.push(tx);
    groups.set(key, group);
  }

  return [...groups.values()].flatMap((group) => {
    if (group.length === 1) return group;
    group.sort((a, b) => a.id.localeCompare(b.id));
    const identified = new Map<string, Transaction>();
    for (const tx of group) {
      if (tx.bankTransactionId && !identified.has(tx.bankTransactionId)) {
        identified.set(tx.bankTransactionId, tx);
      }
    }
    if (identified.size) return [...identified.values()];
    // Sem identificador bancário, só use a evidência se a descrição for inequívoca.
    const description = descriptionKey(group[0]);
    return group.every((tx) => descriptionKey(tx) === description) ? [group[0]] : [];
  });
}
