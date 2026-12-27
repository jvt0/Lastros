import type { StructuredImportTransaction } from '../pipeline/import.pipeline';
import { parseBankCsv, parseBankFields, sanitizeCounterparty, sanitizeDescription } from './csv.utils';

export function findInterHeader(lines: string[]): number {
  return lines.findIndex(line => /(?:^|;)\s*"?data lan[çc]amento"?\s*(?:;|$)/i.test(line));
}

export function parseInterCsv(csvText: string, fileName?: string): StructuredImportTransaction[] {
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const headerIndex = findInterHeader(lines);
  if (headerIndex === -1) {
    throw new Error('Linha 1 — Cabeçalho não encontrado (esperado Data Lançamento do Inter).');
  }

  return parseBankCsv(
    lines.slice(headerIndex).join('\n'),
    ';',
    ['Data Lançamento', 'Histórico', 'Descrição', 'Valor'],
    (row, line) => ({
      id: `row-${line}`,
      sourceLine: line,
      ...parseBankFields(row['data lancamento'], row.valor, ','),
      description: sanitizeDescription(`${row.historico} ${row.descricao}`),
      counterparty: sanitizeCounterparty(row.descricao),
      bankName: 'Inter',
      raw: {
        linhaOriginal: Object.values(row).join(';'),
        indexNoArquivo: String(line),
        arquivoFonte: fileName ?? '',
      },
    }),
    headerIndex + 1,
  );
}
