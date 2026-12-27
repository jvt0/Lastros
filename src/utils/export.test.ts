import Papa from 'papaparse';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../domain/types';
import {
  NORMALIZED_CSV_HEADERS,
  buildExportFilename,
  downloadNormalizedTransactionsCsv,
  escapeCsvCell,
  exportLocalBackup,
  formatUnitsToDecimalString,
  neutralizeCsvFormula,
  serializeTransactionsToCsv,
} from './export';

function sampleTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    fileId: 'file-1',
    source: 'nubank',
    date: '2025-08-15',
    dateTs: Date.UTC(2025, 7, 15),
    amountInUnits: 1050,
    currency: 'BRL',
    precision: 2,
    direction: 'out',
    description: 'Pix enviado - Loja Sintetica',
    descriptionNormalized: 'pix enviado loja sintetica',
    sourceRowId: 'row-2',
    bankTransactionId: 'id-abc-123',
    counterparty: 'Loja Sintetica',
    counterpartyNormalized: 'loja sintetica',
    bankName: 'Nubank',
    ownTransfer: false,
    fingerprint: 'nubank:bank:id-abc-123',
    ...overrides,
  };
}

describe('exportação CSV de transações normalizadas', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('neutraliza formula injection em todos os prefixos perigosos, inclusive após espaços de controle', () => {
    expect(neutralizeCsvFormula('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(neutralizeCsvFormula('+cmd|\' /C calc\'!A0')).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula('-2+3+cmd')).toBe("'-2+3+cmd");
    expect(neutralizeCsvFormula('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(neutralizeCsvFormula('\t=1+1')).toBe("'\t=1+1");
    expect(neutralizeCsvFormula('\r=1+1')).toBe("'\r=1+1");
    expect(neutralizeCsvFormula('   =HYPERLINK("http://evil.test")')).toBe("'   =HYPERLINK(\"http://evil.test\")");
    expect(neutralizeCsvFormula('Padaria Normal - Centro')).toBe('Padaria Normal - Centro');
    expect(neutralizeCsvFormula('')).toBe('');
  });

  it('escapa aspas, vírgulas e quebras de linha preservando a neutralização de fórmulas', () => {
    expect(escapeCsvCell('=1+1,"teste"')).toBe('"\'=1+1,""teste"""');
    expect(escapeCsvCell('Linha 1\n=Linha 2')).toBe('"Linha 1\n=Linha 2"');
    expect(escapeCsvCell('-1050', false)).toBe('-1050');
  });

  it('formata centavos inteiros em decimal exato sem ponto flutuante', () => {
    expect(formatUnitsToDecimalString(1050, 2)).toBe('10.50');
    expect(formatUnitsToDecimalString(-45, 2)).toBe('-0.45');
    expect(formatUnitsToDecimalString(-5, 2)).toBe('-0.05');
    expect(formatUnitsToDecimalString(0, 2)).toBe('0.00');
    expect(formatUnitsToDecimalString(BigInt(Number.MAX_SAFE_INTEGER) * 2n, 2)).toBe('180143985094819.82');
  });

  it('serializa CSV válido com BOM UTF-8, valores assinados exatos e proteção contra injeção', () => {
    const txs: Transaction[] = [
      sampleTx({
        id: 'tx-older',
        date: '2025-08-10',
        dateTs: Date.UTC(2025, 7, 10),
        amountInUnits: 250099,
        direction: 'in',
        counterparty: '=CLIENTE MALICIOSO()',
        description: '+Pix recebido, "com aspas"',
        ownTransfer: true,
      }),
      sampleTx({
        id: 'tx-newer',
        date: '2025-08-15',
        dateTs: Date.UTC(2025, 7, 15),
        amountInUnits: 450,
        direction: 'out',
        counterparty: '@Mercadinho',
        description: '-Desconto; teste',
      }),
    ];

    const csv = serializeTransactionsToCsv(txs);
    expect(csv.startsWith('\uFEFF')).toBe(true);

    const parsed = Papa.parse<string[]>(csv.slice(1), { skipEmptyLines: true });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data[0]).toEqual([...NORMALIZED_CSV_HEADERS]);
    expect(parsed.data).toHaveLength(3);

    // Ordenado por data decrescente: tx-newer primeiro, tx-older depois
    const [rowNewer, rowOlder] = parsed.data.slice(1);
    expect(rowNewer[0]).toBe('2025-08-15');
    expect(rowNewer[1]).toBe('out');
    expect(rowNewer[2]).toBe('-450');
    expect(rowNewer[3]).toBe('-4.50');
    expect(rowNewer[7]).toBe("'@Mercadinho");
    expect(rowNewer[9]).toBe("'-Desconto; teste");
    expect(rowNewer[11]).toBe('nao');

    expect(rowOlder[0]).toBe('2025-08-10');
    expect(rowOlder[1]).toBe('in');
    expect(rowOlder[2]).toBe('250099');
    expect(rowOlder[3]).toBe('2500.99');
    expect(rowOlder[7]).toBe("'=CLIENTE MALICIOSO()");
    expect(rowOlder[9]).toBe('\'+Pix recebido, "com aspas"');
    expect(rowOlder[11]).toBe('sim');
  });

  it('gera nome de arquivo determinístico e não dispara download quando a lista é vazia', () => {
    expect(buildExportFilename(new Date(2026, 11, 27))).toBe('lastros-transacoes-2026-12-27.csv');
    expect(downloadNormalizedTransactionsCsv([])).toBe(0);
    expect(exportLocalBackup([])).toBe(0);
  });

  it('aciona download via Blob URL e revoga URL ao concluir', () => {
    const createUrl = vi.fn(() => 'blob:sintetico');
    const revokeUrl = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: createUrl, revokeObjectURL: revokeUrl });

    const click = vi.fn();
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const fakeAnchor = { href: '', download: '', style: { display: '' }, click };

    vi.stubGlobal('document', {
      createElement: vi.fn(() => fakeAnchor),
      body: { appendChild, removeChild },
    });

    const count = exportLocalBackup([sampleTx()], 'teste.csv');
    expect(count).toBe(1);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(fakeAnchor.download).toBe('teste.csv');
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith('blob:sintetico');
  });
});
