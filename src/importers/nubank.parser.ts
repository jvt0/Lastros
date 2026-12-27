import type { StructuredImportTransaction } from '../pipeline/import.pipeline';
import { parseBankCsv, parseBankFields, sanitizeCounterparty } from './csv.utils';

export function parseNubankCsv(csvText: string, fileName?: string): StructuredImportTransaction[] {
  return parseBankCsv(csvText, ',', ['Data', 'Valor', 'Identificador', 'Descrição'], (row, line) => ({
    id: `row-${line}`,
    sourceLine: line,
    bankTransactionId: row.identificador,
    ...parseBankFields(row.data, row.valor, '.'),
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
