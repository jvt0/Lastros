import { describe, expect, it } from 'vitest';
import { buildPossibleDuplicateKey } from '../domain/fingerprint';
import type { Transaction } from '../domain/types';
import { normalizeCounterparty } from '../normalization/counterparty';
import { normalizeDescription } from '../normalization/description';
import { filterTransactionsByPeriod, resolvePeriodRange } from './period';
import { detectPossibleRecurringCharges } from './recurringCharges';

const monthlyDates = ['2026-01-15', '2026-02-15', '2026-03-15'];

function makeTx(date: string, amountInUnits = 1_000, overrides: Partial<Transaction> = {}): Transaction {
  const description = overrides.description ?? 'Plano mensal';
  const counterparty = overrides.counterparty ?? 'Serviço Digital';
  const id = overrides.id ?? `${date}:${amountInUnits}:${description}`;
  const tx: Transaction = {
    id,
    fileId: 'extrato',
    source: 'nubank',
    date,
    dateTs: Date.parse(date),
    amountInUnits,
    currency: 'BRL',
    precision: 2,
    direction: 'out',
    description,
    descriptionNormalized: normalizeDescription(description),
    sourceRowId: id,
    counterparty,
    counterpartyNormalized: normalizeCounterparty(counterparty),
    fingerprint: id,
    ...overrides,
  };
  return { ...tx, possibleDuplicateKey: buildPossibleDuplicateKey(tx) };
}

describe('detectPossibleRecurringCharges', () => {
  it('identifica uma cobrança mensal fixa, independentemente da ordem dos lançamentos', () => {
    const transactions = [...monthlyDates].reverse().map((date) => makeTx(date));
    expect(detectPossibleRecurringCharges(transactions)).toEqual({
      charges: [{
        counterparty: 'Serviço Digital',
        monthlyUnits: 1_000n,
        occurrenceCount: 3,
        lastDate: '2026-03-15',
      }],
      totalMonthlyUnits: 1_000n,
    });
  });

  it('combina meses do Inter e Nubank e mantém uma série genérica sem conta em separado', () => {
    const native = monthlyDates.map((date, i) => makeTx(date, 1_000, { source: i === 1 ? 'inter' : 'nubank' }));
    const generic = monthlyDates.map(date => makeTx(date, 1_000, {
      id: 'gen-' + date, fileId: 'generico', source: 'generic',
    }));
    const result = detectPossibleRecurringCharges([...native, ...generic]);
    expect(result.charges.map(charge => charge.occurrenceCount)).toEqual([3, 3]);
    expect(result.totalMonthlyUnits).toBe(2_000n);
  });

  it('aceita até cinco dias e 5% da mediana, reutilizando as descrições e contrapartes normalizadas', () => {
    const result = detectPossibleRecurringCharges([
      makeTx('2026-01-10', 950, { description: 'Plano mensal #123' }),
      makeTx('2026-02-20', 1_050, { counterparty: 'Servico digital', description: 'Plano mensal #456' }),
      makeTx('2026-03-15', 1_000, { description: 'Plano mensal #789' }),
    ]);
    expect(result.charges).toMatchObject([{ monthlyUnits: 1_000n, occurrenceCount: 3 }]);
  });

  it.each([
    ['fevereiro comum', ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']],
    ['fevereiro bissexto', ['2024-01-31', '2024-02-29', '2024-03-31']],
    ['virada de ano', ['2025-11-30', '2025-12-31', '2026-01-31']],
  ])('reconhece ajustes de fim de mês em %s', (_label, dates) => {
    const result = detectPossibleRecurringCharges(dates.map((date) => makeTx(date)));
    expect(result.charges).toMatchObject([{ occurrenceCount: dates.length, lastDate: dates[dates.length - 1] }]);
  });

  it.each([
    ['duas ocorrências', monthlyDates.slice(0, 2), [1_000, 1_000]],
    ['meses não consecutivos', ['2026-01-15', '2026-03-15', '2026-04-15'], [1_000, 1_000, 1_000]],
    ['dias incompatíveis', ['2026-01-10', '2026-02-21', '2026-03-15'], [1_000, 1_000, 1_000]],
    ['valor acima da tolerância', monthlyDates, [950, 1_000, 1_051]],
  ])('rejeita %s', (_label, dates, amounts) => {
    const result = detectPossibleRecurringCharges(dates.map((date, index) => makeTx(date, amounts[index])));
    expect(result).toEqual({ charges: [], totalMonthlyUnits: 0n });
  });

  it('não escolhe compras parecidas a dedo em meses com compras frequentes e irregulares', () => {
    const transactions = [
      ...monthlyDates,
      '2026-01-04', '2026-01-25',
      '2026-02-01', '2026-02-27',
      '2026-03-08', '2026-03-31',
    ].map((date) => makeTx(date, 1_000, { description: 'Compra' }));
    expect(detectPossibleRecurringCharges(transactions).charges).toEqual([]);
  });

  it('preserva a série mensal da auditoria diante de um lançamento inelegível', () => {
    const monthly = ['2026-01-10', '2026-02-10', '2026-03-10'].map(date => makeTx(date, 10_000));
    const extra = makeTx('2026-02-17', 11_000);
    for (const rows of [[...monthly, extra], [extra, ...monthly].reverse()]) {
      expect(detectPossibleRecurringCharges(rows).charges).toMatchObject([
        { monthlyUnits: 10_000n, occurrenceCount: 3, lastDate: '2026-03-10' },
      ]);
    }
  });

  it.each([
    ['no limite de 5% e cinco dias', '2026-02-15', 10_500, false],
    ['um centavo acima da faixa', '2026-02-15', 10_501, true],
    ['um dia acima da faixa', '2026-02-16', 10_500, true],
    ['no limite inferior de 5%', '2026-02-15', 9_500, false],
    ['um centavo abaixo da faixa', '2026-02-15', 9_499, true],
  ] as const)('trata a segunda ocorrência %s', (_label, date, units, eligibleSeries) => {
    // Janeiro e março fixam o dia habitual em 10, na interseção das duas tolerâncias.
    const monthly = ['2026-01-05', '2026-02-10', '2026-03-15'].map(date => makeTx(date, 10_000));
    const result = detectPossibleRecurringCharges([...monthly, makeTx(date, units)]);
    if (eligibleSeries) {
      expect(result.charges).toMatchObject([{ occurrenceCount: 3, monthlyUnits: 10_000n }]);
    } else {
      expect(result.charges).toEqual([]);
    }
  });

  it('separa cobranças da mesma contraparte por valor ou descrição e soma as medianas', () => {
    const transactions = monthlyDates.flatMap((date) => [
      makeTx(date, 1_000),
      makeTx(date, 2_000),
      makeTx(date.replace(/15$/, '21'), 1_000, { description: 'Outro plano' }),
    ]);
    const result = detectPossibleRecurringCharges(transactions);
    expect(result.charges.map((charge) => charge.monthlyUnits)).toEqual([2_000n, 1_000n, 1_000n]);
    expect(result.charges.map((charge) => charge.occurrenceCount)).toEqual([3, 3, 3]);
    expect(result.totalMonthlyUnits).toBe(4_000n);
  });

  it('conta possíveis duplicatas de arquivos distintos uma única vez, com ou sem chave persistida', () => {
    const transactions = monthlyDates.flatMap((date) => [
      makeTx(date),
      { ...makeTx(date, 1_000, { id: `cópia-${date}`, fileId: 'outro-extrato' }), possibleDuplicateKey: undefined },
    ]);
    expect(detectPossibleRecurringCharges(transactions).charges).toMatchObject([{ occurrenceCount: 3 }]);
    expect(detectPossibleRecurringCharges(transactions.slice(0, 4)).charges).toEqual([]);
  });

  it('usa o identificador bancário para distinguir lançamentos de mesmo valor e dia', () => {
    const transactions = monthlyDates.map((date) => makeTx(date, 1_000, { bankTransactionId: date }));
    const copy = makeTx(monthlyDates[0], 1_000, { id: 'sobreposição sem identificador' });
    const distinct = makeTx(monthlyDates[0], 1_000, { id: 'segunda compra', bankTransactionId: 'outra compra' });
    expect(detectPossibleRecurringCharges([...transactions, copy]).charges).toMatchObject([{ occurrenceCount: 3 }]);
    expect(detectPossibleRecurringCharges([...transactions, distinct]).charges).toEqual([]);
  });

  it('descarta cópias ambíguas sem identificador e com descrições conflitantes', () => {
    const transactions = monthlyDates.map((date) => makeTx(date));
    transactions.push(makeTx(monthlyDates[0], 1_000, { description: 'Outro plano' }));
    expect(detectPossibleRecurringCharges(transactions).charges).toEqual([]);
  });

  it('não usa transferências próprias, entradas ou valores em outra moeda como evidências', () => {
    const transactions = [
      makeTx(monthlyDates[0]),
      makeTx(monthlyDates[1]),
      makeTx(monthlyDates[2], 1_000, { ownTransfer: true }),
      makeTx(monthlyDates[2], 1_000, { direction: 'in' }),
      makeTx(monthlyDates[2], 1_000, { currency: 'USD' }),
    ];
    expect(detectPossibleRecurringCharges(transactions).charges).toEqual([]);
  });

  it('recalcula a mediana e as ocorrências no recorte temporal ativo', () => {
    const transactions = [
      makeTx('2025-12-15', 950),
      makeTx('2026-01-15', 999),
      makeTx('2026-02-15', 1_000),
      makeTx('2026-03-15', 1_010),
    ];
    const custom = (start: string) => filterTransactionsByPeriod(transactions, resolvePeriodRange({
      preset: 'custom',
      customStart: start,
      customEnd: '2026-03-15',
    }));
    expect(detectPossibleRecurringCharges(transactions).charges)
      .toMatchObject([{ occurrenceCount: 4, monthlyUnits: 1_000n }]);
    expect(detectPossibleRecurringCharges(custom('2026-01-15')).charges)
      .toMatchObject([{ occurrenceCount: 3, monthlyUnits: 1_000n, lastDate: '2026-03-15' }]);
    expect(detectPossibleRecurringCharges(custom('2026-01-16')).charges).toEqual([]);
  });

  it('arredonda meios centavos no resultado e mantém totais acima do limite de inteiros seguros', () => {
    const largeAmount = Number.MAX_SAFE_INTEGER;
    const transactions = [
      makeTx('2026-01-15', 1_000),
      makeTx('2026-02-15', 1_000),
      makeTx('2026-03-15', 1_001),
      makeTx('2026-04-15', 1_001),
      ...monthlyDates.map((date) => makeTx(date, largeAmount, { description: 'Outra cobrança' })),
    ];
    const result = detectPossibleRecurringCharges(transactions);
    expect(result.charges).toMatchObject([
      { monthlyUnits: BigInt(largeAmount), occurrenceCount: 3 },
      { monthlyUnits: 1_001n, occurrenceCount: 4 },
    ]);
    expect(result.totalMonthlyUnits).toBe(BigInt(largeAmount) + 1_001n);
  });
});
