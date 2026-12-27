import { describe, expect, it } from 'vitest';
import type { Transaction } from '../domain/types';
import { normalizeCounterparty } from '../normalization/counterparty';
import { normalizeDescription } from '../normalization/description';
import { buildInsightsAnalytics } from './insights';
import { buildSummaryAnalytics } from './summary';
import {
  PERIOD_OPTIONS,
  filterTransactionsByPeriod,
  formatBrPeriodRange,
  getLocalCalendarIsoDate,
  resolvePeriodRange,
} from './period';

function makeTx(
  overrides: Partial<Transaction> & {
    id: string;
    date: string;
    amountInUnits: number;
    direction: 'in' | 'out';
    description: string;
  },
): Transaction {
  const [y, m, d] = overrides.date.split('-').map(Number);
  return {
    fileId: 'file-sintetico',
    source: 'nubank',
    dateTs: Date.UTC(y, m - 1, d),
    currency: 'BRL',
    precision: 2,
    descriptionNormalized: normalizeDescription(overrides.description),
    sourceRowId: overrides.id,
    counterpartyNormalized: normalizeCounterparty(overrides.counterparty),
    bankName: 'Nubank',
    fingerprint: `fp-${overrides.id}`,
    ...overrides,
  };
}

describe('analytics/period — filtros analíticos por período', () => {
  it('expõe exatamente as 7 opções de período requeridas com "Todo o período" como padrão inicial', () => {
    expect(PERIOD_OPTIONS.map((o) => o.value)).toEqual([
      'all',
      'current_month',
      'previous_month',
      'last_30_days',
      'last_90_days',
      'last_365_days',
      'custom',
    ]);
    expect(PERIOD_OPTIONS[0].label).toBe('Todo o período');
  });

  it('utiliza a data local do calendário sem erro de conversão de fuso horário perto da meia-noite', () => {
    // Cria uma data local às 23:30 (que em UTC-3 já seria 02:30 do dia seguinte em UTC)
    const localLateNight = new Date(2026, 11, 27, 23, 30, 0);
    expect(getLocalCalendarIsoDate(localLateNight)).toBe('2026-12-27');

    // E às 00:15 locais
    const localEarlyMorning = new Date(2026, 0, 1, 0, 15, 0);
    expect(getLocalCalendarIsoDate(localEarlyMorning)).toBe('2026-01-01');
  });

  describe('limites inclusivos dos períodos e janelas móveis', () => {
    it('calcula últimos 30, 90 e 365 dias com limites inclusivos (exatamente N dias no intervalo)', () => {
      const ref = '2026-06-30';

      const p30 = resolvePeriodRange({ preset: 'last_30_days' }, ref);
      expect(p30).toMatchObject({
        status: 'active',
        startDate: '2026-06-01',
        endDate: '2026-06-30',
        error: null,
      });

      const p90 = resolvePeriodRange({ preset: 'last_90_days' }, ref);
      expect(p90).toMatchObject({
        status: 'active',
        startDate: '2026-04-02',
        endDate: '2026-06-30',
        error: null,
      });

      const p365 = resolvePeriodRange({ preset: 'last_365_days' }, ref);
      expect(p365).toMatchObject({
        status: 'active',
        startDate: '2025-07-01',
        endDate: '2026-06-30',
        error: null,
      });
    });

    it('inclui transações exatamente na data inicial e na data final e exclui 1 dia fora', () => {
      const txs = [
        makeTx({ id: 'before', date: '2026-05-31', amountInUnits: 1000, direction: 'out', description: 'Antes' }),
        makeTx({ id: 'start', date: '2026-06-01', amountInUnits: 2000, direction: 'out', description: 'Inicio' }),
        makeTx({ id: 'mid', date: '2026-06-15', amountInUnits: 3000, direction: 'out', description: 'Meio' }),
        makeTx({ id: 'end', date: '2026-06-30', amountInUnits: 4000, direction: 'out', description: 'Fim' }),
        makeTx({ id: 'after', date: '2026-07-01', amountInUnits: 5000, direction: 'out', description: 'Depois' }),
      ];

      const period = resolvePeriodRange({ preset: 'last_30_days' }, '2026-06-30');
      const filtered = filterTransactionsByPeriod(txs, period);

      expect(filtered.map((t) => t.id)).toEqual(['start', 'mid', 'end']);
    });
  });

  describe('transição entre meses, anos e anos bissextos', () => {
    it('resolve Mês anterior em janeiro voltando para dezembro do ano anterior', () => {
      const prevFromJan = resolvePeriodRange({ preset: 'previous_month' }, '2026-01-15');
      expect(prevFromJan).toMatchObject({
        status: 'active',
        startDate: '2025-12-01',
        endDate: '2025-12-31',
      });
    });

    it('resolve Mês atual e Mês anterior respeitando anos bissextos e não bissextos', () => {
      // Fevereiro de 2024 (bissexto)
      expect(resolvePeriodRange({ preset: 'current_month' }, '2024-02-10')).toMatchObject({
        startDate: '2024-02-01',
        endDate: '2024-02-29',
      });

      // Mês anterior a partir de março de 2024 (bissexto -> 29/02)
      expect(resolvePeriodRange({ preset: 'previous_month' }, '2024-03-01')).toMatchObject({
        startDate: '2024-02-01',
        endDate: '2024-02-29',
      });

      // Mês anterior a partir de março de 2025 (não bissexto -> 28/02)
      expect(resolvePeriodRange({ preset: 'previous_month' }, '2025-03-31')).toMatchObject({
        startDate: '2025-02-01',
        endDate: '2025-02-28',
      });
    });

    it('atravessa virada de ano em janelas móveis (30, 90 e 365 dias)', () => {
      const p30 = resolvePeriodRange({ preset: 'last_30_days' }, '2026-01-10');
      expect(p30).toMatchObject({
        startDate: '2025-12-12',
        endDate: '2026-01-10',
      });

      // 2024 é bissexto: 365 dias terminando em 2024-12-31 começa em 2024-01-02 (365 dias inclusivos com 29/02)
      const p365Leap = resolvePeriodRange({ preset: 'last_365_days' }, '2024-12-31');
      expect(p365Leap).toMatchObject({
        startDate: '2024-01-02',
        endDate: '2024-12-31',
      });
    });
  });

  describe('intervalos personalizados (válidos, incompletos e inválidos)', () => {
    it('aceita intervalo personalizado válido, inclusive de um único dia', () => {
      const singleDay = resolvePeriodRange({
        preset: 'custom',
        customStart: '2026-08-15',
        customEnd: '2026-08-15',
      });
      expect(singleDay).toMatchObject({
        status: 'active',
        startDate: '2026-08-15',
        endDate: '2026-08-15',
        error: null,
      });
      expect(formatBrPeriodRange('2026-08-15', '2026-08-15')).toBe('15/08/2026');

      const multiDay = resolvePeriodRange({
        preset: 'custom',
        customStart: '2026-08-01',
        customEnd: '2026-08-31',
      });
      expect(multiDay).toMatchObject({
        status: 'active',
        startDate: '2026-08-01',
        endDate: '2026-08-31',
        error: null,
      });
      expect(formatBrPeriodRange('2026-08-01', '2026-08-31')).toBe('01/08/2026 a 31/08/2026');
    });

    it('sinaliza intervalo personalizado incompleto quando falta uma ou ambas as datas', () => {
      const emptyBoth = resolvePeriodRange({ preset: 'custom', customStart: '', customEnd: '' });
      expect(emptyBoth.status).toBe('incomplete_custom');
      expect(emptyBoth.error).toBeNull();

      const missingEnd = resolvePeriodRange({ preset: 'custom', customStart: '2026-08-01', customEnd: '' });
      expect(missingEnd.status).toBe('incomplete_custom');
      expect(missingEnd.error).toMatch(/data inicial e a data final/i);
    });

    it('rejeita intervalo personalizado com data inicial posterior à final ou data inexistente', () => {
      const inverted = resolvePeriodRange({
        preset: 'custom',
        customStart: '2026-09-10',
        customEnd: '2026-09-01',
      });
      expect(inverted.status).toBe('invalid_custom');
      expect(inverted.error).toMatch(/não pode ser posterior/i);

      const impossibleDate = resolvePeriodRange({
        preset: 'custom',
        customStart: '2025-02-29',
        customEnd: '2025-03-10',
      });
      expect(impossibleDate.status).toBe('invalid_custom');
      expect(impossibleDate.error).toMatch(/datas válidas/i);

      const sample = [
        makeTx({ id: 't1', date: '2026-09-05', amountInUnits: 1000, direction: 'out', description: 'Teste' }),
      ];
      expect(filterTransactionsByPeriod(sample, inverted)).toEqual([]);
      expect(filterTransactionsByPeriod(sample, impossibleDate)).toEqual([]);
    });
  });

  describe('períodos vazios, retorno à visualização completa e consistência analítica', () => {
    const dataset: Transaction[] = [
      makeTx({
        id: 'jan-in',
        date: '2026-01-10',
        amountInUnits: 500000,
        direction: 'in',
        description: 'Salário Empresa Alfa',
        counterparty: 'Empresa Alfa',
      }),
      makeTx({
        id: 'jan-sub-1',
        date: '2026-01-15',
        amountInUnits: 4990,
        direction: 'out',
        description: 'Assinatura Nuvem',
        counterparty: 'Nuvem Sintetica',
      }),
      makeTx({
        id: 'feb-sub-2',
        date: '2026-02-15',
        amountInUnits: 4990,
        direction: 'out',
        description: 'Assinatura Nuvem',
        counterparty: 'Nuvem Sintetica',
      }),
      makeTx({
        id: 'feb-own',
        date: '2026-02-20',
        amountInUnits: 300000,
        direction: 'out',
        description: 'Transferência própria',
        counterparty: 'Mesma Titularidade',
        ownTransfer: true,
      }),
      makeTx({
        id: 'feb-dup-1',
        source: 'inter',
        date: '2026-02-22',
        amountInUnits: 1500,
        direction: 'out',
        description: 'Padaria Central',
        counterparty: 'Padaria Central',
        possibleDuplicateKey: 'dup-padaria',
      }),
      makeTx({
        id: 'feb-dup-2',
        source: 'inter',
        date: '2026-02-22',
        amountInUnits: 1500,
        direction: 'out',
        description: 'Padaria Central',
        counterparty: 'Padaria Central',
        possibleDuplicateKey: 'dup-padaria',
      }),
    ];

    it('retorna lista vazia e analytics zerados para período sem movimentações sem mutar os dados originais', () => {
      const snapshot = structuredClone(dataset);
      const emptyPeriod = resolvePeriodRange({
        preset: 'custom',
        customStart: '2026-05-01',
        customEnd: '2026-05-31',
      });

      const filtered = filterTransactionsByPeriod(dataset, emptyPeriod);
      expect(filtered).toEqual([]);

      const summary = buildSummaryAnalytics(filtered);
      const insights = buildInsightsAnalytics(filtered);

      expect(summary.totalCount).toBe(0);
      expect(summary.externalNetUnits).toBe(0n);
      expect(insights.topExpenseClusters).toEqual([]);
      expect(insights.recurringExpenses).toEqual([]);
      expect(insights.monthlyCashflow).toEqual([]);
      expect(insights.observations).toEqual([]);
      expect(dataset).toEqual(snapshot);
    });

    it('recalcula indicadores, rankings, saídas repetidas, fluxo mensal e insights consistentemente para o subconjunto filtrado', () => {
      // Filtrando apenas janeiro/2026:
      // - Nuvem Sintetica tem apenas 1 saída em janeiro (não entra em saídas repetidas 2+ dentro do período!)
      // - Duplicatas e transferência própria de fevereiro não aparecem
      const janPeriod = resolvePeriodRange({ preset: 'current_month' }, '2026-01-25');
      const janTxs = filterTransactionsByPeriod(dataset, janPeriod);

      const janSummary = buildSummaryAnalytics(janTxs);
      const janInsights = buildInsightsAnalytics(janTxs);

      expect(janSummary.totalCount).toBe(2);
      expect(janSummary.ownTransferCount).toBe(0);
      expect(janSummary.externalIncomingUnits).toBe(500000n);
      expect(janSummary.externalOutgoingUnits).toBe(4990n);
      expect(janSummary.externalNetUnits).toBe(495010n);

      expect(janInsights.topExpenseClusters).toHaveLength(1);
      expect(janInsights.topExpenseClusters[0]).toMatchObject({
        label: 'Nuvem Sintetica',
        count: 1,
        amountUnits: 4990n,
        shareBasisPoints: 10000,
      });
      expect(janInsights.recurringExpenses).toEqual([]);
      expect(janInsights.monthlyCashflow).toHaveLength(1);
      expect(janInsights.monthlyCashflow[0].month).toBe('2026-01');
      expect(janInsights.possibleDuplicateCount).toBe(0);
      expect(janInsights.observations.map((o) => o.id)).not.toContain('own-transfers');
      expect(janInsights.observations.map((o) => o.id)).not.toContain('possible-duplicates');

      // Filtrando apenas fevereiro/2026:
      // - Preserva semântica de transferência própria (isolada dos rankings/fluxo de terceiros, mas reportada em own-transfers)
      // - Preserva detecção de possíveis duplicatas e saídas repetidas (Padaria Central 2x = 3000 centavos)
      const febPeriod = resolvePeriodRange({ preset: 'current_month' }, '2026-02-25');
      const febTxs = filterTransactionsByPeriod(dataset, febPeriod);

      const febSummary = buildSummaryAnalytics(febTxs);
      const febInsights = buildInsightsAnalytics(febTxs);

      expect(febSummary.totalCount).toBe(4);
      expect(febSummary.ownTransferCount).toBe(1);
      expect(febSummary.thirdPartyCount).toBe(3);
      expect(febSummary.externalOutgoingUnits).toBe(7990n); // 4990 + 1500 + 1500 (exclui 300000 própria)

      expect(febInsights.recurringExpenses).toHaveLength(1);
      expect(febInsights.recurringExpenses[0]).toMatchObject({
        label: 'Padaria Central',
        count: 2,
        amountUnits: 3000n,
      });
      expect(febInsights.possibleDuplicateCount).toBe(2);
      expect(febInsights.observations.map((o) => o.id)).toContain('own-transfers');
      expect(febInsights.observations.map((o) => o.id)).toContain('possible-duplicates');
    });

    it('restaura exatamente os resultados completos ao retornar para "Todo o período"', () => {
      const fullBaselineSummary = buildSummaryAnalytics(dataset);
      const fullBaselineInsights = buildInsightsAnalytics(dataset);

      // Aplica um filtro restrito antes
      const narrow = filterTransactionsByPeriod(
        dataset,
        resolvePeriodRange({ preset: 'current_month' }, '2026-01-10'),
      );
      expect(narrow).toHaveLength(2);

      // Retorna para Todo o período
      const restored = filterTransactionsByPeriod(
        dataset,
        resolvePeriodRange({ preset: 'all' }),
      );

      expect(restored).toHaveLength(dataset.length);
      expect(buildSummaryAnalytics(restored)).toEqual(fullBaselineSummary);
      expect(buildInsightsAnalytics(restored)).toEqual(fullBaselineInsights);
    });
  });
});
