import type { Transaction } from '../domain/types';
import { formatMoney } from '../utils/money';
import { buildCounterpartyAnalytics } from './counterparties';
import { buildSummaryAnalytics } from './summary';

export type PatternRankItem = {
  key: string;
  label: string;
  count: number;
  amountUnits: bigint;
  shareBasisPoints: number;
};

export type MonthlyCashflow = {
  month: string; // 'yyyy-MM'
  transactionCount: number;
  incomingUnits: bigint;
  outgoingUnits: bigint;
  netUnits: bigint;
};

export type FinancialObservation = {
  id: string;
  title: string;
  description: string;
};

export type StructuredInsights = {
  topExpenseConcentration: {
    label: string;
    amountUnits: bigint;
    count: number;
    shareBasisPoints: number;
  } | null;
  repeatedExpenses: {
    patternCount: number;
    transactionCount: number;
    totalUnits: bigint;
  } | null;
  largestOutflow: {
    amountUnits: bigint;
    date: string;
    target: string;
  } | null;
  peakOutflowMonth: {
    month: string;
    outgoingUnits: bigint;
    transactionCount: number;
  } | null;
  ownTransfers: {
    count: number;
    incomingUnits: bigint;
    outgoingUnits: bigint;
  } | null;
  possibleDuplicateCount: number;
  recurringCounterpartyCount: number;
};

export type InsightsAnalytics = {
  topExpenseClusters: PatternRankItem[];
  topIncomeClusters: PatternRankItem[];
  recurringExpenses: PatternRankItem[];
  monthlyCashflow: MonthlyCashflow[];
  largestOutflow: Transaction | null;
  largestInflow: Transaction | null;
  possibleDuplicateCount: number;
  observations: FinancialObservation[];
  structured: StructuredInsights;
};

type ClusterAcc = {
  key: string;
  labelCounts: Map<string, number>;
  count: number;
  amountUnits: bigint;
};

function pickLabel(counts: Map<string, number>): string {
  let best = '';
  let bestCount = -1;
  for (const [label, count] of counts) {
    if (count > bestCount || (count === bestCount && label.localeCompare(best, 'pt-BR') < 0)) {
      best = label;
      bestCount = count;
    }
  }
  return best;
}

export function clusterKeyAndLabel(tx: Transaction): { key: string; label: string } {
  const cpNorm = tx.counterpartyNormalized?.trim();
  const cp = tx.counterparty?.trim();
  if (cpNorm) return { key: `cp:${cpNorm}`, label: cp || cpNorm };
  if (cp) return { key: `cp:${cp.toLowerCase()}`, label: cp };

  const descNorm = tx.descriptionNormalized?.trim();
  const desc = tx.description?.trim();
  if (descNorm) return { key: `desc:${descNorm}`, label: desc || descNorm };
  return { key: `desc:${(desc || tx.id).toLowerCase()}`, label: desc || tx.id };
}

function computeBasisPoints(part: bigint, total: bigint): number {
  if (total <= 0n || part <= 0n) return 0;
  return Number((part * 10000n + total / 2n) / total);
}

export function formatPercentFromBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = Math.abs(bps % 100);
  return `${whole},${String(frac).padStart(2, '0')}%`;
}

function formatBrDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-');
  return m && y ? `${m}/${y}` : ym;
}

function buildRankedList(
  clusters: Map<string, ClusterAcc>,
  totalUnits: bigint,
  minCount = 1,
  limit = 8,
): PatternRankItem[] {
  const items: PatternRankItem[] = [];
  for (const cluster of clusters.values()) {
    if (cluster.count < minCount) continue;
    items.push({
      key: cluster.key,
      label: pickLabel(cluster.labelCounts),
      count: cluster.count,
      amountUnits: cluster.amountUnits,
      shareBasisPoints: computeBasisPoints(cluster.amountUnits, totalUnits),
    });
  }
  items.sort((a, b) =>
    (b.amountUnits === a.amountUnits ? 0 : b.amountUnits > a.amountUnits ? 1 : -1) ||
    b.count - a.count ||
    a.label.localeCompare(b.label, 'pt-BR'),
  );
  return items.slice(0, limit);
}

export function buildInsightsAnalytics(transactions: Transaction[]): InsightsAnalytics {
  if (transactions.length === 0) {
    return {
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
    };
  }

  const summary = buildSummaryAnalytics(transactions);
  const expenseClusters = new Map<string, ClusterAcc>();
  const incomeClusters = new Map<string, ClusterAcc>();
  const months = new Map<string, MonthlyCashflow>();
  const duplicateKeyGroups = new Map<string, { count: number; withoutBankId: boolean }>();

  let largestOutflow: Transaction | null = null;
  let largestInflow: Transaction | null = null;

  for (const tx of transactions) {
    const units = BigInt(tx.amountInUnits);
    const isOwn = tx.ownTransfer === true;

    if (tx.possibleDuplicateKey) {
      const scopedKey = `${tx.source}:${tx.possibleDuplicateKey}`;
      const dupGroup = duplicateKeyGroups.get(scopedKey) ?? { count: 0, withoutBankId: false };
      dupGroup.count += 1;
      dupGroup.withoutBankId ||= !tx.bankTransactionId;
      duplicateKeyGroups.set(scopedKey, dupGroup);
    }

    // Fluxo mensal considera lançamentos de terceiros para não inflar com transferências próprias.
    if (!isOwn) {
      const monthKey = tx.date.slice(0, 7);
      const month = months.get(monthKey) ?? {
        month: monthKey,
        transactionCount: 0,
        incomingUnits: 0n,
        outgoingUnits: 0n,
        netUnits: 0n,
      };
      month.transactionCount += 1;
      if (tx.direction === 'in') {
        month.incomingUnits += units;
      } else {
        month.outgoingUnits += units;
      }
      month.netUnits = month.incomingUnits - month.outgoingUnits;
      months.set(monthKey, month);

      const { key, label } = clusterKeyAndLabel(tx);
      const targetMap = tx.direction === 'out' ? expenseClusters : incomeClusters;
      const existing = targetMap.get(key);
      if (!existing) {
        targetMap.set(key, {
          key,
          labelCounts: new Map([[label, 1]]),
          count: 1,
          amountUnits: units,
        });
      } else {
        existing.count += 1;
        existing.amountUnits += units;
        existing.labelCounts.set(label, (existing.labelCounts.get(label) ?? 0) + 1);
      }

      if (tx.direction === 'out') {
        if (!largestOutflow || tx.amountInUnits > largestOutflow.amountInUnits) {
          largestOutflow = tx;
        }
      } else if (!largestInflow || tx.amountInUnits > largestInflow.amountInUnits) {
        largestInflow = tx;
      }
    }
  }

  let possibleDuplicateCount = 0;
  for (const tx of transactions) {
    if (!tx.possibleDuplicateKey) continue;
    const group = duplicateKeyGroups.get(`${tx.source}:${tx.possibleDuplicateKey}`);
    if (group && group.count > 1 && group.withoutBankId) {
      possibleDuplicateCount += 1;
    }
  }

  const allRepeatedExpenses = buildRankedList(
    expenseClusters,
    summary.externalOutgoingUnits,
    2,
    expenseClusters.size || 8,
  );
  const topExpenseClusters = buildRankedList(expenseClusters, summary.externalOutgoingUnits, 1, 8);
  const topIncomeClusters = buildRankedList(incomeClusters, summary.externalIncomingUnits, 1, 8);
  const recurringExpenses = allRepeatedExpenses.slice(0, 8);
  const monthlyCashflow = [...months.values()].sort((a, b) => b.month.localeCompare(a.month));

  let peakOutflowMonth: StructuredInsights['peakOutflowMonth'] = null;
  if (monthlyCashflow.length >= 2) {
    const candidate = [...monthlyCashflow].sort((a, b) =>
      b.outgoingUnits === a.outgoingUnits ? 0 : b.outgoingUnits > a.outgoingUnits ? 1 : -1,
    )[0];
    if (candidate && candidate.outgoingUnits > 0n) {
      peakOutflowMonth = {
        month: candidate.month,
        outgoingUnits: candidate.outgoingUnits,
        transactionCount: candidate.transactionCount,
      };
    }
  }

  const observations: FinancialObservation[] = [];

  if (summary.thirdPartyCount > 0) {
    const sign = summary.externalNetUnits >= 0n ? '+' : '-';
    const absNet = summary.externalNetUnits >= 0n ? summary.externalNetUnits : -summary.externalNetUnits;
    const period = summary.firstDate && summary.lastDate
      ? ` entre ${formatBrDate(summary.firstDate)} e ${formatBrDate(summary.lastDate)}`
      : '';
    observations.push({
      id: 'external-cashflow',
      title: 'Resultado líquido (excluindo próprias)',
      description: `Entradas de terceiros somam ${formatMoney(summary.externalIncomingUnits, 'BRL')} e saídas somam ${formatMoney(summary.externalOutgoingUnits, 'BRL')}${period}, resultando em saldo líquido de ${sign}${formatMoney(absNet, 'BRL')}.`,
    });
  }

  if (summary.ownTransferCount > 0) {
    const ownIncoming = summary.incomingUnits - summary.externalIncomingUnits;
    const ownOutgoing = summary.outgoingUnits - summary.externalOutgoingUnits;
    observations.push({
      id: 'own-transfers',
      title: 'Transferências entre contas próprias',
      description: `${summary.ownTransferCount} lançamento(s) identificados como própria titularidade (${formatMoney(ownIncoming, 'BRL')} em entradas e ${formatMoney(ownOutgoing, 'BRL')} em saídas), isolados dos rankings de consumo e renda.`,
    });
  }

  if (topExpenseClusters.length > 0 && summary.externalOutgoingUnits > 0n) {
    const top = topExpenseClusters[0];
    observations.push({
      id: 'top-expense-concentration',
      title: 'Maior concentração de saídas',
      description: `${top.label} concentra ${formatPercentFromBps(top.shareBasisPoints)} das saídas para terceiros (${formatMoney(top.amountUnits, 'BRL')} em ${top.count} ${top.count === 1 ? 'lançamento' : 'lançamentos'}).`,
    });
  }

  if (allRepeatedExpenses.length > 0) {
    const recurringTotal = allRepeatedExpenses.reduce((acc, item) => acc + item.amountUnits, 0n);
    const recurringCount = allRepeatedExpenses.reduce((acc, item) => acc + item.count, 0);
    observations.push({
      id: 'recurring-outflows',
      title: 'Saídas repetidas identificadas',
      description: `${allRepeatedExpenses.length} padrão(ões) com 2 ou mais saídas somam ${formatMoney(recurringTotal, 'BRL')} em ${recurringCount} lançamentos no período.`,
    });
  }

  if (largestOutflow) {
    const target = largestOutflow.counterparty ?? largestOutflow.description;
    observations.push({
      id: 'largest-outflow',
      title: 'Maior saída individual',
      description: `${formatMoney(largestOutflow.amountInUnits, 'BRL')} em ${formatBrDate(largestOutflow.date)} (${target}).`,
    });
  }

  if (peakOutflowMonth) {
    observations.push({
      id: 'peak-outflow-month',
      title: 'Mês de maior desembolso',
      description: `${formatMonthLabel(peakOutflowMonth.month)} registrou ${formatMoney(peakOutflowMonth.outgoingUnits, 'BRL')} em saídas (${peakOutflowMonth.transactionCount} lançamentos de terceiros).`,
    });
  }

  if (possibleDuplicateCount > 0) {
    observations.push({
      id: 'possible-duplicates',
      title: 'Possíveis duplicatas preservadas',
      description: `${possibleDuplicateCount} lançamento(s) da mesma fonte coincidem em data, valor e direção com grupo sem identificador bancário.`,
    });
  }

  const cpStats = buildCounterpartyAnalytics(transactions);
  if (cpStats.recurringCount > 0 && observations.length === 0) {
    observations.push({
      id: 'recurring-counterparties',
      title: 'Contrapartes repetidas',
      description: `${cpStats.recurringCount} contraparte(s) possuem dois ou mais lançamentos registrados.`,
    });
  }

  const structured: StructuredInsights = {
    topExpenseConcentration:
      topExpenseClusters.length > 0 && summary.externalOutgoingUnits > 0n
        ? {
            label: topExpenseClusters[0].label,
            amountUnits: topExpenseClusters[0].amountUnits,
            count: topExpenseClusters[0].count,
            shareBasisPoints: topExpenseClusters[0].shareBasisPoints,
          }
        : null,
    repeatedExpenses:
      allRepeatedExpenses.length > 0
        ? {
            patternCount: allRepeatedExpenses.length,
            transactionCount: allRepeatedExpenses.reduce((acc, item) => acc + item.count, 0),
            totalUnits: allRepeatedExpenses.reduce((acc, item) => acc + item.amountUnits, 0n),
          }
        : null,
    largestOutflow: largestOutflow
      ? {
          amountUnits: BigInt(largestOutflow.amountInUnits),
          date: largestOutflow.date,
          target: largestOutflow.counterparty ?? largestOutflow.description,
        }
      : null,
    peakOutflowMonth,
    ownTransfers:
      summary.ownTransferCount > 0
        ? {
            count: summary.ownTransferCount,
            incomingUnits: summary.incomingUnits - summary.externalIncomingUnits,
            outgoingUnits: summary.outgoingUnits - summary.externalOutgoingUnits,
          }
        : null,
    possibleDuplicateCount,
    recurringCounterpartyCount: cpStats.recurringCount,
  };

  return {
    topExpenseClusters,
    topIncomeClusters,
    recurringExpenses,
    monthlyCashflow,
    largestOutflow,
    largestInflow,
    possibleDuplicateCount,
    observations,
    structured,
  };
}
