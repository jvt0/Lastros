import { describe, expect, it } from 'vitest';
import type { Transaction } from '../domain/types';
import { normalizeCounterparty } from '../normalization/counterparty';
import { normalizeDescription } from '../normalization/description';
import { buildCounterpartyAnalytics, buildCounterpartyHistory, selectCounterparties } from './counterparties';
import { buildInsightsAnalytics } from './insights';
import { buildSummaryAnalytics } from './summary';

function makeTx(overrides: Partial<Transaction> & { id: string; date: string; amountInUnits: number; direction: 'in' | 'out'; description: string }): Transaction {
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

describe('histórico mensal por contraparte', () => {
  it('consolida entradas e saídas e ordena os meses do mais recente ao mais antigo', () => {
    const txs = [
      makeTx({ id: 'h1', date: '2026-01-12', amountInUnits: 210, direction: 'out', description: 'Pix enviado', counterparty: 'Café Alfa' }),
      makeTx({ id: 'h2', date: '2025-12-31', amountInUnits: 310, direction: 'out', description: 'Pix enviado', counterparty: 'Café Alfa' }),
      makeTx({ id: 'h3', date: '2026-02-05', amountInUnits: 250, direction: 'in', description: 'Pix recebido', counterparty: 'CAFE ALFA' }),
      makeTx({ id: 'h4', date: '2026-01-01', amountInUnits: 100, direction: 'in', description: 'Estorno', counterparty: 'Café Alfa' }),
      makeTx({ id: 'h5', date: '2026-01-30', amountInUnits: 302, direction: 'out', description: 'Pix enviado', counterparty: 'Café Alfa' }),
    ];
    const { counterparties: [cafe] } = buildCounterpartyAnalytics(txs);

    expect(cafe).toMatchObject({ firstDate: '2025-12-31', lastDate: '2026-02-05' });
    expect(buildCounterpartyHistory(txs, cafe.key)).toEqual([
      {
        month: '2026-02', transactionCount: 1, incomingCount: 1, outgoingCount: 0,
        receivedUnits: 250n, sentUnits: 0n, averageIncomingUnits: 250n, averageOutgoingUnits: null,
      },
      {
        month: '2026-01', transactionCount: 3, incomingCount: 1, outgoingCount: 2,
        receivedUnits: 100n, sentUnits: 512n, averageIncomingUnits: 100n, averageOutgoingUnits: 256n,
      },
      {
        month: '2025-12', transactionCount: 1, incomingCount: 0, outgoingCount: 1,
        receivedUnits: 0n, sentUnits: 310n, averageIncomingUnits: null, averageOutgoingUnits: 310n,
      },
    ]);
  });

  it('mostra a mesma data inicial e final para um lançamento único', () => {
    const txs = [makeTx({ id: 'u1', date: '2026-03-10', amountInUnits: 875, direction: 'out', description: 'Pix enviado', counterparty: 'Joana' })];
    const { counterparties: [joana] } = buildCounterpartyAnalytics(txs);

    expect(joana).toMatchObject({ firstDate: '2026-03-10', lastDate: '2026-03-10' });
    expect(buildCounterpartyHistory(txs, joana.key)).toEqual([{
      month: '2026-03', transactionCount: 1, incomingCount: 0, outgoingCount: 1,
      receivedUnits: 0n, sentUnits: 875n, averageIncomingUnits: null, averageOutgoingUnits: 875n,
    }]);
  });

  it('omite meses sem registros da contraparte, mesmo com extratos de outra contraparte no mês', () => {
    const txs = [
      makeTx({ id: 'g1', date: '2026-01-01', amountInUnits: 100, direction: 'in', description: 'Pix recebido', counterparty: 'Joana' }),
      makeTx({ id: 'g2', date: '2026-04-01', amountInUnits: 100, direction: 'in', description: 'Pix recebido', counterparty: 'Joana' }),
      makeTx({ id: 'g3', date: '2026-03-01', amountInUnits: 100, direction: 'in', description: 'Pix recebido', counterparty: 'Ana' }),
    ];

    expect(buildCounterpartyHistory(txs, 'cp:joana').map(row => row.month)).toEqual(['2026-04', '2026-01']);
    expect(buildCounterpartyHistory(txs, 'cp:inexistente')).toEqual([]);
  });

  it('arredonda médias ao centavo em cada direção mesmo se a soma ultrapassa MAX_SAFE_INTEGER', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const amounts = [max, max - 1, 100, 100, 101];
    const txs = amounts.map((amountInUnits, i) => makeTx({
      id: `m${i}`, date: '2026-03-01', amountInUnits, direction: i < 2 ? 'in' : 'out',
      description: 'Pix', counterparty: 'Joana',
    }));

    const [month] = buildCounterpartyHistory(txs, 'cp:joana');
    expect(month).toMatchObject({
      receivedUnits: BigInt(max) * 2n - 1n,
      sentUnits: 301n,
      averageIncomingUnits: BigInt(max),
      averageOutgoingUnits: 100n,
    });
  });

  it('isola grupos de mesmo nome quando um é identificado só pela descrição', () => {
    const txs = [
      makeTx({ id: 'i1', date: '2026-03-01', amountInUnits: 150, direction: 'in', description: 'Café Alfa', counterparty: 'Café Alfa' }),
      makeTx({ id: 'i2', date: '2026-03-01', amountInUnits: 275, direction: 'out', description: 'Café Alfa' }),
    ];
    const { counterparties: [described, identified] } = buildCounterpartyAnalytics(txs);
    expect(identified.displayName).toBe(described.displayName);
    expect(buildCounterpartyHistory(txs, identified.key)).toMatchObject([
      { transactionCount: 1, receivedUnits: 150n, sentUnits: 0n },
    ]);
    expect(buildCounterpartyHistory(txs, described.key)).toMatchObject([
      { transactionCount: 1, receivedUnits: 0n, sentUnits: 275n },
    ]);
  });

  it('mantém o histórico coerente com a busca, a frequência, a titularidade e a ordenação', () => {
    const txs = [
      makeTx({ id: 'f1', date: '2026-01-01', amountInUnits: 200, direction: 'in', description: 'Pix', counterparty: 'Conta Alfa', ownTransfer: true }),
      makeTx({ id: 'f2', date: '2026-02-01', amountInUnits: 350, direction: 'out', description: 'Pix', counterparty: 'Conta Alfa' }),
      makeTx({ id: 'f3', date: '2026-01-01', amountInUnits: 500, direction: 'in', description: 'Pix', counterparty: 'Conta Beta', ownTransfer: true }),
      makeTx({ id: 'f4', date: '2026-02-01', amountInUnits: 600, direction: 'out', description: 'Pix', counterparty: 'Conta Beta', ownTransfer: true }),
      makeTx({ id: 'f5', date: '2026-02-01', amountInUnits: 700, direction: 'in', description: 'Pix', counterparty: 'Conta Gama' }),
      makeTx({ id: 'f6', date: '2026-02-01', amountInUnits: 800, direction: 'in', description: 'Pix', counterparty: 'Joana' }),
      makeTx({ id: 'f7', date: '2026-02-02', amountInUnits: 100, direction: 'out', description: 'Pix', counterparty: 'Joana' }),
    ];
    const { counterparties } = buildCounterpartyAnalytics(txs);
    const visible = selectCounterparties(counterparties, {
      search: ' CONTA ', recurrence: 'recurring', account: 'third', sort: 'received',
    });
    const own = selectCounterparties(counterparties, {
      search: 'conta', recurrence: 'recurring', account: 'own', sort: 'sent',
    });

    expect(visible.map(cp => cp.key)).toEqual(['cp:conta alfa']);
    expect(own.map(cp => cp.key)).toEqual(['cp:conta beta']);
    for (const cp of [...visible, ...own]) {
      const months = buildCounterpartyHistory(txs, cp.key);
      expect(months.reduce((count, month) => count + month.transactionCount, 0)).toBe(cp.transactionCount);
      expect(months.reduce((sent, month) => sent + month.sentUnits, 0n)).toBe(cp.sentUnits);
      expect(months.reduce((received, month) => received + month.receivedUnits, 0n)).toBe(cp.receivedUnits);
    }

    const sorted = selectCounterparties(counterparties, {
      search: '', recurrence: 'all', account: 'all', sort: 'received',
    });
    expect(sorted.map(cp => cp.key)).toEqual(['cp:joana', 'cp:conta gama', 'cp:conta beta', 'cp:conta alfa']);
    expect(counterparties[0].key).toBe('cp:conta beta');
  });
});

describe('analytics (summary, counterparties e insights)', () => {
  it('retorna estruturas vazias e zeros quando não há transações', () => {
    expect(buildSummaryAnalytics([])).toEqual({
      totalCount: 0,
      ownTransferCount: 0,
      thirdPartyCount: 0,
      incomingUnits: 0n,
      outgoingUnits: 0n,
      volumeUnits: 0n,
      netUnits: 0n,
      externalIncomingUnits: 0n,
      externalOutgoingUnits: 0n,
      externalNetUnits: 0n,
      firstDate: null,
      lastDate: null,
    });

    expect(buildCounterpartyAnalytics([])).toEqual({
      counterparties: [],
      recurringCount: 0,
      identifiedCount: 0,
      unidentifiedTransactionCount: 0,
      totalVolumeUnits: 0n,
      maxVolumeUnits: 0n,
    });

    expect(buildInsightsAnalytics([])).toEqual({
      topExpenseClusters: [],
      topIncomeClusters: [],
      recurringExpenses: [],
      monthlyCashflow: [],
      largestOutflow: null,
      largestInflow: null,
      possibleDuplicateCount: 0,
      observations: [],
      structured: {
        topExpenseConcentration: null,
        repeatedExpenses: null,
        largestOutflow: null,
        peakOutflowMonth: null,
        ownTransfers: null,
        possibleDuplicateCount: 0,
        recurringCounterpartyCount: 0,
      },
    });
  });

  it('agrupa contrapartes recorrentes com precisão em centavos e consolida múltiplos bancos', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 't1',
        date: '2025-07-05',
        amountInUnits: 1250,
        direction: 'out',
        description: 'Pix enviado - Padaria Sintetica',
        counterparty: 'Padaria Sintetica',
        source: 'nubank',
        bankName: 'Nubank',
      }),
      makeTx({
        id: 't2',
        date: '2025-07-12',
        amountInUnits: 1875,
        direction: 'out',
        description: 'PIX ENVIADO PADARIA SINTETICA',
        counterparty: 'PADARIA SINTÉTICA',
        source: 'inter',
        bankName: 'Inter',
      }),
      makeTx({
        id: 't3',
        date: '2025-07-15',
        amountInUnits: 500,
        direction: 'in',
        description: 'Estorno Padaria Sintetica',
        counterparty: 'Padaria Sintetica',
        source: 'nubank',
        bankName: 'Nubank',
      }),
      makeTx({
        id: 't4',
        date: '2025-07-20',
        amountInUnits: 200000,
        direction: 'in',
        description: 'Transferência entre contas',
        counterparty: 'Titular Ficticio',
        ownTransfer: true,
      }),
    ];

    const result = buildCounterpartyAnalytics(txs);

    expect(result.recurringCount).toBe(1);
    expect(result.identifiedCount).toBe(2);
    expect(result.totalVolumeUnits).toBe(203625n);

    const padaria = result.counterparties.find(c => c.key === 'cp:padaria sintetica');
    expect(padaria).toBeDefined();
    expect(padaria).toMatchObject({
      displayName: 'Padaria Sintetica',
      transactionCount: 3,
      incomingCount: 1,
      outgoingCount: 2,
      sentUnits: 3125n,
      receivedUnits: 500n,
      netUnits: -2625n,
      volumeUnits: 3625n,
      ownTransfer: false,
      banks: ['Inter', 'Nubank'],
      firstDate: '2025-07-05',
      lastDate: '2025-07-15',
    });

    const propria = result.counterparties.find(c => c.key === 'cp:titular ficticio');
    expect(propria?.ownTransfer).toBe(true);
  });

  it('usa descrição normalizada quando não há contraparte explícita e soma acima de MAX_SAFE_INTEGER sem perda', () => {
    const big = Number.MAX_SAFE_INTEGER;
    const txs: Transaction[] = [
      makeTx({
        id: 'b1',
        date: '2025-08-01',
        amountInUnits: big,
        direction: 'out',
        description: 'COMPRA CARTAO LOJA ALFA 1234',
      }),
      makeTx({
        id: 'b2',
        date: '2025-08-02',
        amountInUnits: big,
        direction: 'out',
        description: 'Compra Cartao Loja Alfa 9876',
      }),
    ];

    const cp = buildCounterpartyAnalytics(txs);
    expect(cp.unidentifiedTransactionCount).toBe(2);
    expect(cp.counterparties).toHaveLength(1);
    expect(cp.counterparties[0].sentUnits).toBe(BigInt(big) * 2n);

    const summary = buildSummaryAnalytics(txs);
    expect(summary.outgoingUnits).toBe(BigInt(big) * 2n);
  });

  it('gera insights fundamentados isolando transferências próprias e detectando recorrências e suspeitas de duplicata', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'i1',
        date: '2025-06-10',
        amountInUnits: 350000,
        direction: 'in',
        description: 'Pix recebido - Empresa Ficticia LTDA',
        counterparty: 'Empresa Ficticia LTDA',
      }),
      makeTx({
        id: 'i2',
        date: '2025-06-12',
        amountInUnits: 4590,
        direction: 'out',
        description: 'Assinatura Streaming 001',
        counterparty: 'Streaming Sintetico',
      }),
      makeTx({
        id: 'i3',
        date: '2025-07-12',
        amountInUnits: 4590,
        direction: 'out',
        description: 'Assinatura Streaming 002',
        counterparty: 'Streaming Sintetico',
      }),
      makeTx({
        id: 'i4',
        date: '2025-07-18',
        amountInUnits: 120000,
        direction: 'out',
        description: 'Aluguel Imobiliaria Alfa',
        counterparty: 'Imobiliaria Alfa',
      }),
      makeTx({
        id: 'i5',
        date: '2025-07-20',
        amountInUnits: 500000,
        direction: 'out',
        description: 'Transferência entre contas',
        counterparty: 'Conta Propria',
        ownTransfer: true,
      }),
      makeTx({
        id: 'i6',
        source: 'inter',
        date: '2025-07-25',
        amountInUnits: 990,
        direction: 'out',
        description: 'Cafe Sintetico',
        possibleDuplicateKey: 'dup-key-cafe',
      }),
      makeTx({
        id: 'i7',
        source: 'inter',
        date: '2025-07-25',
        amountInUnits: 990,
        direction: 'out',
        description: 'Cafe Sintetico',
        possibleDuplicateKey: 'dup-key-cafe',
      }),
    ];

    const insights = buildInsightsAnalytics(txs);

    // Transferência própria de R$ 5.000,00 não entra no ranking de despesas nem como maior saída de terceiros
    expect(insights.largestOutflow?.id).toBe('i4');
    expect(insights.largestInflow?.id).toBe('i1');
    expect(insights.topExpenseClusters[0]).toMatchObject({
      label: 'Imobiliaria Alfa',
      amountUnits: 120000n,
      count: 1,
    });

    // Saídas recorrentes (2+): Streaming Sintetico (2x 4590) e Cafe Sintetico (2x 990)
    expect(insights.recurringExpenses.map(r => r.label)).toEqual([
      'Streaming Sintetico',
      'Cafe Sintetico',
    ]);
    expect(insights.recurringExpenses[0].amountUnits).toBe(9180n);

    // Fluxo mensal ordenado do mais recente para o mais antigo
    expect(insights.monthlyCashflow).toEqual([
      {
        month: '2025-07',
        transactionCount: 4,
        incomingUnits: 0n,
        outgoingUnits: 126570n,
        netUnits: -126570n,
      },
      {
        month: '2025-06',
        transactionCount: 2,
        incomingUnits: 350000n,
        outgoingUnits: 4590n,
        netUnits: 345410n,
      },
    ]);

    expect(insights.possibleDuplicateCount).toBe(2);
    const ids = insights.observations.map(o => o.id);
    expect(ids).toContain('external-cashflow');
    expect(ids).toContain('own-transfers');
    expect(ids).toContain('top-expense-concentration');
    expect(ids).toContain('recurring-outflows');
    expect(ids).toContain('largest-outflow');
    expect(ids).toContain('peak-outflow-month');
    expect(ids).toContain('possible-duplicates');

    expect(insights.structured).toEqual({
      topExpenseConcentration: {
        label: 'Imobiliaria Alfa',
        amountUnits: 120000n,
        count: 1,
        shareBasisPoints: 9149,
      },
      repeatedExpenses: {
        patternCount: 2,
        transactionCount: 4,
        totalUnits: 11160n,
      },
      largestOutflow: {
        amountUnits: 120000n,
        date: '2025-07-18',
        target: 'Imobiliaria Alfa',
      },
      peakOutflowMonth: {
        month: '2025-07',
        outgoingUnits: 126570n,
        transactionCount: 4,
      },
      ownTransfers: {
        count: 1,
        incomingUnits: 0n,
        outgoingUnits: 500000n,
      },
      possibleDuplicateCount: 2,
      recurringCounterpartyCount: 2,
    });
  });

  it('contabiliza todos os padrões de saídas repetidas (além do limite de 8 do ranking) nos cálculos estruturados', () => {
    const txs: Transaction[] = [];
    for (let i = 1; i <= 10; i += 1) {
      txs.push(
        makeTx({
          id: `r-${i}-a`,
          date: '2025-08-05',
          amountInUnits: i * 1000,
          direction: 'out',
          description: `Estabelecimento ${i}`,
          counterparty: `Estabelecimento ${i}`,
        }),
        makeTx({
          id: `r-${i}-b`,
          date: '2025-08-20',
          amountInUnits: i * 1000,
          direction: 'out',
          description: `Estabelecimento ${i}`,
          counterparty: `Estabelecimento ${i}`,
        }),
      );
    }

    const insights = buildInsightsAnalytics(txs);
    // O ranking visual mantém os top 8 maiores, mas o insight consolida todos os 10 padrões (20 lançamentos)
    expect(insights.recurringExpenses).toHaveLength(8);
    expect(insights.structured.repeatedExpenses).toEqual({
      patternCount: 10,
      transactionCount: 20,
      totalUnits: 110000n,
    });
  });
});
