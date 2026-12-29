import { inspectCsv, type CsvInspection } from './csv.inspection';
import type { StructuredImportTransaction } from '../pipeline/import.pipeline';
import { parseBankCsv, sanitizeCounterparty } from './csv.utils';

export const nubankHeaders = ['Data', 'Valor', 'Identificador', 'Descrição'] as const;

export function parseNubankCsv(input: string | CsvInspection, fileName?: string): StructuredImportTransaction[] {
  const csv = typeof input === 'string' ? inspectCsv(input, { delimiter: ',' }) : input;
  const layout = { dateColumn: 'data', decimalSeparator: '.' } as const;
  return parseBankCsv(csv, nubankHeaders, layout, (row, line, fields) => ({
    id: `row-${line}`,
    sourceLine: line,
    bankTransactionId: row.identificador,
    ...fields,
    description: row.descricao,
    counterparty: sanitizeCounterparty(row.descricao),
    bankName: 'Nubank',
    raw: {
      linhaOriginal: Object.values(row).join(','),
      indexNoArquivo: String(line),
      arquivoFonte: fileName ?? '',
    },
  }));
}
