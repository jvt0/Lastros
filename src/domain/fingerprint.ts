import type { Direction, SourceType, Transaction } from './types';

type FingerprintInput = Pick<
  Transaction,
  'amountInUnits' | 'dateTs' | 'description' | 'direction' | 'fileId' | 'sourceRowId'
>;

type PossibleDuplicateInput = Pick<Transaction, 'amountInUnits' | 'dateTs' | 'direction'>;

export function buildTransactionFingerprint(input: FingerprintInput): string {
  return 'row:' + JSON.stringify([
    input.fileId,
    normalizeDateToUtcDayTimestamp(input.dateTs),
    normalizePositiveAmountUnits(input.amountInUnits),
    input.direction,
    normalizeFingerprintText(input.description),
    input.sourceRowId,
  ]);
}

export function buildBankFingerprint(source: SourceType, bankTransactionId: string): string {
  return 'bank:' + JSON.stringify([source, bankTransactionId]);
}

export function buildPossibleDuplicateKey(input: PossibleDuplicateInput): string {
  return JSON.stringify([
    normalizeDateToUtcDayTimestamp(input.dateTs),
    normalizePositiveAmountUnits(input.amountInUnits),
    input.direction,
  ]);
}

export function normalizeDateToUtcDayTimestamp(dateTs: number): number {
  const date = new Date(dateTs);

  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function normalizeFingerprintText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Serializa amountInUnits (inteiro, ex: 1000 para R$10,00) para o hash.
 * Inteiros são representados diretamente como string — sem ponto flutuante.
 */
export function normalizePositiveAmountUnits(amountInUnits: number): string {
  if (!Number.isSafeInteger(amountInUnits) || amountInUnits <= 0) {
    throw new Error(
      `amountInUnits must be a positive integer. Received: ${amountInUnits}.`,
    );
  }

  return String(amountInUnits);
}

export function isValidDirection(direction: string): direction is Direction {
  return direction === 'in' || direction === 'out';
}
