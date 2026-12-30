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
import { readImportOrigins } from '../db/repositories/local.repo';
import { confirmedComponents, consistentEvidence, EvidenceConflict, projectPayment, type Decision } from '../overlap/ledger';
import { db } from '../db/db';
import { assertGeneration, protectOrigins } from '../db/generation';
import { countPossibleDuplicates } from '../analytics/possibleDuplicates';
import { indexFileScopes, UNSCOPED, validateBankScope } from '../domain/scope';
import { checkFileForImport } from '../db/repositories/files.repo';
import { bulkAddTransactions, findByFingerprints } from '../db/repositories/transactions.repo';
import { normalizeDescription } from '../normalization/description';
import { type OwnTransferDetectionInput, detectOwnTransfer, normalizeCounterparty } from '../normalization/counterparty';
import { normalizeTransactionDate, type DateInput } from '../normalization/date';
import { normalizeBankTransactionId, trustedId } from '../normalization/bankId';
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
  /** Rótulos integrais antes da limpeza do nome e da composição da descrição. */
  ownershipEvidence?: OwnTransferDetectionInput;
  bankName?: string;
  category?: string;
  tags?: string[];
  raw?: RawTransactionData;
};

export type ImportPipelineInput = {
  /** Valor capturado na leitura da base. Omissão só é válida em bases sem marcador. */
  expectedGeneration?: string | null;
  file: Pick<ImportedFile, 'id' | 'name' | 'sourceType' | 'hash' | 'uploadedAt' | 'templateId' | 'notes'> & {
    scopeId?: string;
  };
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

export { AlreadyImportedError } from '../db/repositories/files.repo';

export async function runImportPipeline(input: ImportPipelineInput): Promise<ImportResult> {
  const { scopeId = UNSCOPED } = input.file;
  const metadata = { ...input.file, scopeId };
  const { expectedGeneration = null } = input;
  const normalizedTransactions = input.transactions.map((transaction, index) => {
    const line = transaction.sourceLine ?? index + 2;
    try {
      const normalized = normalizeImportTransaction(transaction, metadata, input.options);
      if (transaction.sourceLine !== undefined) {
        normalized.raw = { ...normalized.raw, indexNoArquivo: String(transaction.sourceLine) };
      } else {
        normalized.raw = { ...normalized.raw, ordemImportacao: String(index + 1) };
      }
      return { transaction: normalized, line };
    } catch (error) {
      throw new Error(`Linha ${line} — ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // A leitura de identidades e a gravação compartilham a mesma transação.
  return db.transaction('rw', db.tables, async () => {
    await assertGeneration(expectedGeneration);
    const account = await checkFileForImport(metadata);
    if (metadata.sourceType === 'generic') {
      for (const { transaction } of normalizedTransactions) {
        if (transaction.bankTransactionId) validateBankScope(account, transaction.bankTransactionId);
      }
    }

    const { files, decisions } = await readImportOrigins();
    const { accepted, duplicateCount, linked } = await deduplicateTransactions(normalizedTransactions, scopeId, files);
    const possibleDuplicateCount = await countImportDuplicates(accepted, linked, metadata, files, decisions);
    const file: ImportedFile = {
      ...metadata,
      rowCount: normalizedTransactions.length,
      validRowCount: accepted.length,
      ignoredRowCount: duplicateCount,
      ...(linked.length ? { linkedRowCount: linked.length, linkedRows: linked } : {}),
      possibleDuplicateCount,
    };
    await db.files.add(file);
    await bulkAddTransactions(accepted);
    if (linked.length) await protectOrigins();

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
  const bankTransactionId = file.sourceType === 'generic' ? normalizeBankTransactionId(transaction.bankTransactionId)
    : trustedId(transaction.bankTransactionId ?? '');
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
    ownTransfer: detectOwnTransfer(transaction.ownershipEvidence ?? transaction),
    category: transaction.category,
    tags: transaction.tags,
    fingerprint,
    possibleDuplicateKey: buildPossibleDuplicateKey(fingerprintInput),
    raw: transaction.raw,
  };
}

async function deduplicateTransactions(rows: { transaction: Transaction; line: number }[], scopeId: string, files: ImportedFile[]) {
  // A chave sem ID contém o arquivo. Só os IDs bancários atravessam arquivos.
  const persisted = await findByFingerprints(rows.filter(row => row.transaction.bankTransactionId)
    .map(row => row.transaction.fingerprint));
  if (persisted.length) {
    const scopes = indexFileScopes(files);
    if (persisted.some(tx => scopes.get(tx.fileId) !== scopeId))
      throw new Error('Identificador bancário sem vínculo com a conta deste extrato.');
  }
  const seen = new Map(persisted.map(transaction => [transaction.fingerprint, transaction]));
  const accepted: Transaction[] = [];
  const linked: Transaction[] = [];
  const inputIds = new Map<string, string>();
  let duplicateCount = 0;

  for (const { transaction, line } of rows) {
    const previous = inputIds.get(transaction.fingerprint);
    inputIds.set(transaction.fingerprint, transaction.sourceRowId);
    const existing = seen.get(transaction.fingerprint);
    if (!existing) {
      seen.set(transaction.fingerprint, transaction);
      accepted.push(transaction);
      continue;
    }

    if (transaction.bankTransactionId && (
      existing.id !== transaction.id || existing.source !== transaction.source ||
      existing.bankTransactionId !== transaction.bankTransactionId ||
      existing.currency !== transaction.currency || existing.precision !== transaction.precision ||
      existing.dateTs !== transaction.dateTs ||
      existing.amountInUnits !== transaction.amountInUnits ||
      existing.direction !== transaction.direction
    )) {
      throw new Error(`Linha ${line} — identificador bancário repetido com data, valor, moeda ou direção divergente.`);
    }
    if (previous !== undefined && previous !== transaction.sourceRowId) {
      throw new Error(`Linha ${line} — identificador bancário repetido no mesmo extrato. Revise o arquivo.`);
    }
    if (transaction.bankTransactionId && previous === undefined) {
      linked.push(transaction);
    }
    duplicateCount += 1;
  }

  return { accepted, duplicateCount, linked };
}

async function countImportDuplicates(
  accepted: Transaction[],
  linked: Transaction[],
  file: Pick<ImportedFile, 'sourceType' | 'id' | 'scopeId'>,
  files: ImportedFile[],
  decisions: Decision[],
): Promise<number> {
  const checkLinks = linked.length > 0 && decisions.some(d => d.action === 'merge');
  if (!accepted.length && !checkLinks) return 0;

  // Pares decididos compartilham origem, dia, valor e direção. Não é preciso
  // reler a base inteira nem alterar contagens dos arquivos anteriores.
  const relevant = checkLinks ? accepted.concat(linked) : accepted;
  const days = new Set(relevant.map(tx => tx.dateTs));
  const keys = new Set(relevant.map(tx => tx.possibleDuplicateKey));
  const existing = await db.transactions.where('[source+dateTs]')
    .anyOf([...days].map(day => [file.sourceType, day]))
    .filter(tx => keys.has(tx.possibleDuplicateKey ?? buildPossibleDuplicateKey(tx)))
    .toArray();

  let history = existing;
  if (existing.length && decisions.length) {
    const { components, root } = confirmedComponents(existing, decisions);
    history = [...components.values()].map(projectPayment);
    if (checkLinks) {
      // Uma nova ocorrência do ID pode contradizer uma confirmação manual
      // anterior. Rejeite o arquivo inteiro antes de efetuar qualquer escrita.
      const affected = new Map<string, Transaction[]>();
      for (const origin of linked) {
        const members = components.get(root(origin.id))!;
        if (members.length > 1) affected.set(origin.id, [...members, origin]);
      }
      if (affected.size) {
        for (const f of files) {
          for (const row of f.linkedRows ?? []) affected.get(row.id)?.push(row);
        }
        for (const rows of affected.values()) {
          if (!consistentEvidence(rows)) throw new EvidenceConflict();
        }
      }
    }
  }
  if (file.sourceType !== 'generic') return countPossibleDuplicates(accepted, undefined, history);

  const scopes = indexFileScopes([...files, file]);
  return countPossibleDuplicates(accepted, scopes, history);
}
