import { describe, expect, it } from 'vitest';
import { buildPossibleDuplicateKey } from '../domain/fingerprint';
import type { Transaction } from '../domain/types';
import { filterTransactionsByPeriod, resolvePeriodRange } from './period';
import { detectUnusualTransactions } from './unusualTransactions';

const today = Date.UTC(2026, 6, 1);

function tx(offset: number, amountInUnits = 5_000, overrides: Partial<Transaction> = {}): Transaction {
  const dateTs = today + offset * 86_400_000;
  const date = new Date(dateTs).toISOString().slice(0, 10);
  const id = overrides.id ?? `${offset}:${amountInUnits}`;
  return {
    id, date, dateTs, amountInUnits,
    fileId: 'extrato', sourceRowId: id, fingerprint: id, source: 'nubank',
    precision: 2, currency: 'BRL', direction: 'out',
    counterparty: 'Mercado', counterpartyNormalized: 'mercado',
    description: 'Pix', descriptionNormalized: 'pix',
    ...overrides,
  };
}

function history(amounts = [5_000, 5_000, 5_000, 5_000, 5_000]): Transaction[] {
  return amounts.map((units, index) => tx(-index - 1, units));
}

describe('movimentações atípicas', () => {
  it('detecta os limites simultâneos de três vezes a mediana e R$ 100', () => {
    expect(detectUnusualTransactions([tx(0, 15_000), ...history()])).toEqual([{
      id: '0:15000', counterparty: 'Mercado', date: '2026-07-01', direction: 'out',
      amountUnits: 15_000n, twiceMedianUnits: 10_000n,
    }]);
  });

  it.each([
    [4_000, 13_999], // Atinge a razão, mas fica um centavo abaixo da diferença.
    [10_000, 29_999], // Atinge a diferença, mas fica um centavo abaixo da razão.
    [100, 900],
    [500_000, 1_200_000],
  ])('rejeita valor %i → %i quando um dos limites não é atendido', (median, candidate) => {
    expect(detectUnusualTransactions([
      ...history(Array(5).fill(median)), tx(0, candidate),
    ])).toEqual([]);
  });

  it('calcula a mediana ímpar com os valores ordenados', () => {
    const previous = history([7_000, 100, 5_000, 50_000, 3_000]);
    expect(detectUnusualTransactions([...previous, tx(0, 15_000)])[0]?.twiceMedianUnits).toBe(10_000n);
  });

  it('preserva meio centavo nos dois limites com quantidade par', () => {
    const previous = history([1, 2, 5_000, 5_001, 6_000, 7_000]);
    expect(detectUnusualTransactions([...previous, tx(0, 15_001)])).toEqual([]);
    expect(detectUnusualTransactions([...previous, tx(0, 15_002)])[0]?.twiceMedianUnits).toBe(10_001n);

    const lower = history([1, 2, 4_999, 5_000, 6_000, 7_000]);
    expect(detectUnusualTransactions([...lower, tx(0, 14_999)])).toEqual([]);
    expect(detectUnusualTransactions([...lower, tx(0, 15_000)])[0]?.twiceMedianUnits).toBe(9_999n);
  });

  it('compara valores grandes sem multiplicações em ponto flutuante', () => {
    const median = 3_002_399_751_580_330;
    const previous = history(Array(5).fill(median));
    expect(detectUnusualTransactions([...previous, tx(0, 9_007_199_254_740_989)])).toEqual([]);
    expect(detectUnusualTransactions([...previous, tx(0, 9_007_199_254_740_990)])[0]?.amountUnits)
      .toBe(9_007_199_254_740_990n);
  });

  it('inclui o dia anterior e o 180º dia, mas exclui o 181º', () => {
    const previous = [tx(-1), tx(-2), tx(-3), tx(-4)];
    expect(detectUnusualTransactions([...previous, tx(-181), tx(0, 15_000)])).toEqual([]);
    expect(detectUnusualTransactions([...previous, tx(-180), tx(0, 15_000)])).toHaveLength(1);
  });

  it('exige cinco registros estritamente anteriores, mesmo com registros no dia e no futuro', () => {
    expect(detectUnusualTransactions([
      ...history().slice(0, 4), tx(0), tx(0, 15_000), tx(1),
    ])).toEqual([]);
  });

  it('usa a contraparte normalizada e separa grupos e direções', () => {
    const others = history().map(row => ({ ...row, counterparty: 'Outro', counterpartyNormalized: 'outro' }));
    const incoming = history().map(row => ({ ...row, direction: 'in' as const, counterparty: 'MERCADO' }));
    expect(detectUnusualTransactions([...others, ...incoming, tx(0, 15_000)])).toEqual([]);
    expect(detectUnusualTransactions([...others, ...incoming, tx(0, 15_000, { direction: 'in' })]))
      .toMatchObject([{ direction: 'in', counterparty: 'Mercado' }]);
  });

  it.each([
    { ownTransfer: true }, { currency: 'USD' }, { precision: 3 },
    { counterparty: undefined, counterpartyNormalized: undefined }, { amountInUnits: 0 },
  ])('exclui registros inelegíveis do histórico e das ocorrências (%j)', overrides => {
    expect(detectUnusualTransactions([...history().slice(0, 4), tx(-6, 5_000, overrides), tx(0, 15_000)])).toEqual([]);
    expect(detectUnusualTransactions([...history(), tx(0, 15_000, overrides)])).toEqual([]);
  });

  it('conta registros equivalentes uma vez, tanto na referência quanto nos resultados', () => {
    const previous = history().slice(0, 4);
    const copy = { ...previous[0], id: 'cópia', possibleDuplicateKey: buildPossibleDuplicateKey(previous[0]) };
    expect(detectUnusualTransactions([...previous, copy, tx(0, 15_000)])).toEqual([]);

    const duplicates = [tx(0, 15_000, { id: 'b' }), tx(0, 15_000, { id: 'a' })];
    expect(detectUnusualTransactions([...history(), ...duplicates]).map(row => row.id)).toEqual(['a']);
    const independent = duplicates.map(row => ({ ...row, bankTransactionId: row.id }));
    expect(detectUnusualTransactions([...history(), ...independent]).map(row => row.id)).toEqual(['a', 'b']);
  });

  it('filtra as ocorrências depois de consultar a referência fora do período', () => {
    const period = resolvePeriodRange({ preset: 'custom', customStart: '2026-07-02', customEnd: '2026-07-02' });
    const rows = [...history(), tx(0, 15_000), tx(1, 16_000)];
    expect(detectUnusualTransactions(filterTransactionsByPeriod(rows, period))).toEqual([]);
    expect(filterTransactionsByPeriod(detectUnusualTransactions(rows), period).map(row => row.id))
      .toEqual(['1:16000']);
  });

  it('ordena da data mais recente com desempate por ID independentemente da ordem da base', () => {
    const rows = [...history(), tx(0, 15_001, { id: 'b' }), tx(1, 18_000, { id: 'c' }), tx(0, 15_000, { id: 'a' })];
    for (const input of [rows, [...rows].reverse()]) {
      expect(detectUnusualTransactions(input).map(row => row.id)).toEqual(['c', 'a', 'b']);
    }
  });

  it('retorna vazio sem registros', () => {
    expect(detectUnusualTransactions([])).toEqual([]);
  });
});
