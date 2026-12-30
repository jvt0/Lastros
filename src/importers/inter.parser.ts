import { normalizeFingerprintText } from '../domain/fingerprint';
import { inspectCsv, type CsvInspection } from './csv.inspection';
import type { StructuredImportTransaction } from '../pipeline/import.pipeline';
import { bankRowMetadata, parseBankCsv, sanitizeCounterparty, sanitizeDescription } from './csv.utils';

export const interHeaders = ['Data Lançamento', 'Histórico', 'Descrição', 'Valor'] as const;

function interHeaderIndex(csv: CsvInspection): number {
  return csv.headers.some(cell => normalizeFingerprintText(cell) === 'data lancamento')
    ? csv.headerRowIndex! : -1;
}

export function findInterHeader(lines: string[]): number {
  return interHeaderIndex(inspectCsv(lines.join('\n'), { delimiter: ';' }));
}

export function parseInterCsv(input: string | CsvInspection, fileName?: string): StructuredImportTransaction[] {
  const csv = typeof input === 'string' ? inspectCsv(input, { delimiter: ';' }) : input;
  if (csv.headers.length && interHeaderIndex(csv) === -1) {
    throw new Error('Linha 1 — Cabeçalho não encontrado (esperado Data Lançamento do Inter).');
  }

  return parseBankCsv(
    csv,
    interHeaders,
    { dateColumn: 'data lancamento', decimalSeparator: ',' },
    (row, line, fields, record) => ({
      id: `row-${line}`,
      sourceLine: line,
      ...fields,
      description: sanitizeDescription(`${row.historico} ${row.descricao}`),
      counterparty: sanitizeCounterparty(row.descricao),
      ownershipEvidence: { description: row.historico, counterparty: row.descricao },
      bankName: 'Inter',
      raw: {
        ...bankRowMetadata(row, record, fileName),
        ...(row.saldo ? { saldoInter: row.saldo } : {}),
      },
    }),
  );
}
