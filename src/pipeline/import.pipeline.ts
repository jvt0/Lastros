import {
  buildBankFingerprint,
  buildPossibleDuplicateKey,
  buildTransactionFingerprint,
  isValidDirection,
} from '../domain/fingerprint';
import type {
  Direction,
  ImportDateFormat,
  ImportedFile,
  RawTransactionData,
  Transaction,
} from '../domain/types';
import { db } from '../db/db';
import { addFile, getFileByHash } from '../db/repositories/files.repo';
import { bulkAddTransactions, findByFingerprints } from '../db/repositories/transactions.repo';
import { normalizeDescription } from '../normalization/description';
import { detectOwnTransfer, normalizeCounterparty } from '../normalization/counterparty';
import { normalizeTransactionDate, type DateInput } from '../normalization/date';
import { parseBrlAmount, type MonetaryInput } from '../normalization/amount';

export type StructuredImportTransaction = {
  id: string;
  sourceLine?: number;
  bankTransactionId?: string;
  date: DateInput;
  amount: MonetaryInput;
  description: string;
  direction?: Direction;
  counterparty?: string;
  bankName?: string;
  category?: string;
  tags?: string[];
  raw?: RawTransactionData;
};

export type ImportPipelineInput = {
  file: Omit<ImportedFile, 'rowCount' | 'validRowCount' | 'ignoredRowCount' | 'possibleDuplicateCount'>;
  transactions: StructuredImportTransaction[];
  options?: {
    dateFormat?: ImportDateFormat;
    negativeMeansOutflow?: boolean;
  };
};

export type ImportResult = {
  fileId: string;
  totalCount: number;
  newCount: number;
  duplicateCount: number;
  possibleDuplicateCount: number;
};

export class AlreadyImportedError extends Error {}

export async function runImportPipeline(input: ImportPipelineInput): Promise<ImportResult> {
  const normalizedTransactions = input.transactions.map((transaction, index) => {
    const line = transaction.sourceLine ?? index + 2;
    try {
      return { transaction: normalizeImportTransaction(transaction, input.file, input.options), line };
    } catch (error) {
      throw new Error(`Linha ${line} — ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // A leitura de identidades e a gravação compartilham a mesma transação.
  return db.transaction('rw', [db.files, db.transactions], async () => {
    if (await getFileByHash(input.file.hash)) {
      throw new AlreadyImportedError(`O arquivo com hash "${input.file.hash}" já foi importado.`);
    }

    const { accepted, duplicateCount } = await deduplicateTransactions(normalizedTransactions);
    const possibleDuplicateCount = await countPossibleDuplicates(accepted, input.file.sourceType);
    const file: ImportedFile = {
      ...input.file,
      rowCount: input.transactions.length,
      validRowCount: accepted.length,
      ignoredRowCount: duplicateCount,
      possibleDuplicateCount,
    };
    await addFile(file);
    await bulkAddTransactions(accepted);

    return {
      fileId: file.id,
      totalCount: file.rowCount,
      newCount: accepted.length,
      duplicateCount,
      possibleDuplicateCount,
    };
  });
}

function normalizeImportTransaction(
  transaction: StructuredImportTransaction,
  file: ImportPipelineInput['file'],
  options?: ImportPipelineInput['options'],
): Transaction {
  const { date, dateTs } = normalizeTransactionDate(transaction.date, options?.dateFormat);
  const { signedUnits } = parseBrlAmount(transaction.amount);
  const amountInUnits = Math.abs(signedUnits);
  if (amountInUnits === 0) {
    throw new Error('O valor da transação deve ser diferente de zero.');
  }

  const explicitDirection = transaction.direction;
  if (explicitDirection !== undefined && !isValidDirection(explicitDirection)) {
    throw new Error('Direção da transação inválida.');
  }
  if (explicitDirection === 'in' && signedUnits < 0) {
    throw new Error('Valor negativo incompatível com uma entrada.');
  }
  const negativeMeansOutflow = options?.negativeMeansOutflow ?? true;
  const direction = explicitDirection ?? ((signedUnits < 0) === negativeMeansOutflow ? 'out' : 'in');

  const sourceRowId = transaction.id;
  const candidateId = transaction.bankTransactionId?.trim();
  // Placeholders em campos de identificação não representam lançamentos bancários.
  const bankTransactionId = candidateId && !/^(?:[-–—]+|0+|n\/?a|null|sem id)$/i.test(candidateId)
    ? candidateId
    : undefined;
  const fingerprintInput = {
    fileId: file.id,
    dateTs,
    amountInUnits,
    direction,
    description: transaction.description,
    sourceRowId,
  };
  const fingerprint = bankTransactionId
    ? buildBankFingerprint(file.sourceType, bankTransactionId)
    : buildTransactionFingerprint(fingerprintInput);

  return {
    id: fingerprint,
    fileId: file.id,
    source: file.sourceType,
    date,
    dateTs,
    amountInUnits,
    currency: 'BRL',
    precision: 2,
    direction,
    description: transaction.description,
    descriptionNormalized: normalizeDescription(transaction.description),
    sourceRowId,
    bankTransactionId,
    counterparty: transaction.counterparty,
    counterpartyNormalized: normalizeCounterparty(transaction.counterparty),
    bankName: transaction.bankName,
    ownTransfer: detectOwnTransfer(transaction),
    category: transaction.category,
    tags: transaction.tags,
    fingerprint,
    possibleDuplicateKey: buildPossibleDuplicateKey(fingerprintInput),
    raw: transaction.raw,
  };
}

async function deduplicateTransactions(rows: { transaction: Transaction; line: number }[]) {
  const persisted = await findByFingerprints(rows.map(({ transaction }) => transaction.fingerprint));
  const seen = new Map(persisted.map(transaction => [transaction.fingerprint, transaction]));
  const accepted: Transaction[] = [];
  let duplicateCount = 0;

  for (const { transaction, line } of rows) {
    const existing = seen.get(transaction.fingerprint);
    if (!existing) {
      seen.set(transaction.fingerprint, transaction);
      accepted.push(transaction);
      continue;
    }

    if (transaction.bankTransactionId && (
      existing.dateTs !== transaction.dateTs ||
      existing.amountInUnits !== transaction.amountInUnits ||
      existing.direction !== transaction.direction
    )) {
      throw new Error(`Linha ${line} — identificador bancário repetido com data, valor ou direção divergente.`);
    }
    duplicateCount += 1;
  }

  return { accepted, duplicateCount };
}

async function countPossibleDuplicates(
  accepted: Transaction[],
  source: ImportedFile['sourceType'],
): Promise<number> {
  if (accepted.length === 0) return 0;

  const days = new Set(accepted.map(transaction => transaction.dateTs));
  const existing = await db.transactions.where('[source+dateTs]')
    .anyOf([...days].map(day => [source, day]))
    .toArray();
  const groups = new Map<string, { count: number; withoutBankId: boolean }>();

  for (const transactions of [existing, accepted]) {
    for (const transaction of transactions) {
      if (!Number.isSafeInteger(transaction.amountInUnits) || transaction.amountInUnits <= 0 ||
          transaction.currency !== 'BRL' || transaction.precision !== 2) continue;
      const key = buildPossibleDuplicateKey(transaction);
      const group = groups.get(key) ?? { count: 0, withoutBankId: false };
      group.count += 1;
      group.withoutBankId ||= !transaction.bankTransactionId;
      groups.set(key, group);
    }
  }

  return accepted.filter(transaction => {
    const group = transaction.possibleDuplicateKey && groups.get(transaction.possibleDuplicateKey);
    return group && group.count > 1 && group.withoutBankId;
  }).length;
}
