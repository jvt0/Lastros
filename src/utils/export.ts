import type { Transaction } from '../domain/types';

export const NORMALIZED_CSV_HEADERS = [
  'data',
  'direcao',
  'valor_centavos',
  'valor_decimal',
  'moeda',
  'banco',
  'fonte',
  'contraparte',
  'contraparte_normalizada',
  'descricao',
  'descricao_normalizada',
  'transferencia_propria',
  'id_transacao_banco',
  'fingerprint',
] as const;

/**
 * Protege células contra CSV Formula Injection (OWASP).
 * Qualquer valor textual que comece com =, +, -, @, \t ou \r (inclusive após espaços/quebras iniciais)
 * recebe apóstrofo inicial "'", impedindo execução automática em planilhas (Excel/LibreOffice/Sheets).
 */
export function neutralizeCsvFormula(value: string): string {
  if (!value) return '';
  if (/^[\s\u0000-\u001F]*[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function escapeCsvCell(value: string, protectFormula = true): string {
  const safe = protectFormula ? neutralizeCsvFormula(value) : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Formata centavos inteiros como decimal exato (ex: 1050 -> "10.50", -450 -> "-4.50")
 * usando aritmética inteira (BigInt) sem ponto flutuante.
 */
export function formatUnitsToDecimalString(signedUnits: number | bigint, precision = 2): string {
  const units = BigInt(signedUnits);
  const negative = units < 0n;
  const abs = negative ? -units : units;
  if (precision <= 0) {
    return `${negative ? '-' : ''}${abs.toString()}`;
  }
  const scale = 10n ** BigInt(precision);
  const whole = abs / scale;
  const fraction = (abs % scale).toString().padStart(precision, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${fraction}`;
}

export function serializeTransactionsToCsv(transactions: Iterable<Transaction>): string {
  const rows = [...transactions].sort((a, b) =>
    b.dateTs - a.dateTs || a.id.localeCompare(b.id),
  );

  const lines: string[] = [NORMALIZED_CSV_HEADERS.join(',')];

  for (const tx of rows) {
    const signedUnits = tx.direction === 'in' ? BigInt(tx.amountInUnits) : -BigInt(tx.amountInUnits);
    const decimalStr = formatUnitsToDecimalString(signedUnits, tx.precision);
    const bankLabel = tx.bankName ?? (tx.source === 'inter' ? 'Inter' : tx.source === 'nubank' ? 'Nubank' : tx.source);

    const cells = [
      escapeCsvCell(tx.date, false),
      escapeCsvCell(tx.direction, false),
      escapeCsvCell(signedUnits.toString(), false),
      escapeCsvCell(decimalStr, false),
      escapeCsvCell(tx.currency, true),
      escapeCsvCell(bankLabel, true),
      escapeCsvCell(tx.source, true),
      escapeCsvCell(tx.counterparty ?? '', true),
      escapeCsvCell(tx.counterpartyNormalized ?? '', true),
      escapeCsvCell(tx.description, true),
      escapeCsvCell(tx.descriptionNormalized, true),
      escapeCsvCell(tx.ownTransfer === true ? 'sim' : 'nao', false),
      escapeCsvCell(tx.bankTransactionId ?? '', true),
      escapeCsvCell(tx.fingerprint, true),
    ];

    lines.push(cells.join(','));
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildExportFilename(referenceDate = new Date()): string {
  const yyyy = referenceDate.getFullYear();
  const mm = String(referenceDate.getMonth() + 1).padStart(2, '0');
  const dd = String(referenceDate.getDate()).padStart(2, '0');
  return `lastros-transacoes-${yyyy}-${mm}-${dd}.csv`;
}

export function downloadNormalizedTransactionsCsv(
  transactions: Iterable<Transaction>,
  filename = buildExportFilename(),
): number {
  const list = [...transactions];
  if (list.length === 0) return 0;

  const csvContent = serializeTransactionsToCsv(list);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(url);
  }

  return list.length;
}

export function exportLocalBackup(transactions: Iterable<Transaction>, filename?: string): number {
  return downloadNormalizedTransactionsCsv(transactions, filename);
}
