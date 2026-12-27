import { buildPossibleDuplicateKey } from '../domain/fingerprint';
import type { Transaction } from '../domain/types';
import { normalizeDescription } from '../normalization/description';
import { clusterKeyAndLabel } from './insights';

type PossibleRecurringCharge = {
  counterparty: string;
  monthlyUnits: bigint;
  occurrenceCount: number;
  lastDate: string;
};

type Occurrence = {
  label: string;
  date: string;
  month: number;
  firstHabitualDay: number;
  lastHabitualDay: number;
  units: bigint;
};

const MIN_OCCURRENCES = 3;
const DAY_TOLERANCE = 5;
const MIN_AMOUNT_PERCENT = 95n;
const MAX_AMOUNT_PERCENT = 105n;

function compareUnits(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toOccurrence(tx: Transaction): Occurrence {
  const [year, month, day] = tx.date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    label: clusterKeyAndLabel(tx).label,
    date: tx.date,
    month: year * 12 + month - 1,
    firstHabitualDay: Math.max(1, day - DAY_TOLERANCE),
    // Um dia habitual acima do limite do mês cai no último dia desse mês.
    lastHabitualDay: day + DAY_TOLERANCE >= lastDay ? 31 : day + DAY_TOLERANCE,
    units: BigInt(tx.amountInUnits),
  };
}

function descriptionKey(tx: Transaction): string {
  return tx.descriptionNormalized?.trim() || normalizeDescription(tx.description);
}

function independentTransactions(transactions: Transaction[]): Transaction[] {
  const groups = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    const key = JSON.stringify([
      clusterKeyAndLabel(tx).key,
      tx.source,
      tx.possibleDuplicateKey || buildPossibleDuplicateKey(tx),
    ]);
    const group = groups.get(key) ?? [];
    group.push(tx);
    groups.set(key, group);
  }

  return [...groups.values()].flatMap((group) => {
    if (group.length === 1) return group;
    group.sort((a, b) => a.id.localeCompare(b.id));
    const identified = new Map<string, Transaction>();
    for (const tx of group) {
      if (tx.bankTransactionId && !identified.has(tx.bankTransactionId)) {
        identified.set(tx.bankTransactionId, tx);
      }
    }
    if (identified.size) return [...identified.values()];
    // Sem identificador bancário, só use a evidência se a descrição for inequívoca.
    const description = descriptionKey(group[0]);
    return group.every((tx) => descriptionKey(tx) === description) ? [group[0]] : [];
  });
}

function canShareMedian(min: bigint, max: bigint): boolean {
  return max * MIN_AMOUNT_PERCENT <= min * MAX_AMOUNT_PERCENT;
}

function splitAmountBands(occurrences: Occurrence[]): Occurrence[][] {
  const bands: Occurrence[][] = [];
  let current: Occurrence[] = [];
  for (const occurrence of occurrences.sort((a, b) => compareUnits(a.units, b.units))) {
    const previous = current[current.length - 1];
    if (previous && !canShareMedian(previous.units, occurrence.units)) {
      bands.push(current);
      current = [];
    }
    current.push(occurrence);
  }
  if (current.length) bands.push(current);
  return bands;
}

function findCharge(band: Occurrence[]): PossibleRecurringCharge | null {
  // Meses com mais de uma evidência da mesma faixa são ambíguos, mesmo fora do dia habitual.
  const months = new Map<number, Occurrence | null>();
  for (const occurrence of band) {
    months.set(occurrence.month, months.has(occurrence.month) ? null : occurrence);
  }
  const unique = [...months.values()]
    .filter((occurrence): occurrence is Occurrence => occurrence !== null)
    .sort((a, b) => a.month - b.month);

  // Para cada faixa, use a sequência válida mais longa com o término mais recente.
  for (let end = unique.length - 1; end >= MIN_OCCURRENCES - 1; end--) {
    const last = unique[end];
    let firstDay = last.firstHabitualDay;
    let lastDay = last.lastHabitualDay;
    let min = last.units;
    let max = last.units;
    const amounts = [last.units];
    let charge: PossibleRecurringCharge | null = null;
    for (let start = end - 1; start >= 0; start--) {
      const occurrence = unique[start];
      if (occurrence.month !== unique[start + 1].month - 1) break;
      firstDay = Math.max(firstDay, occurrence.firstHabitualDay);
      lastDay = Math.min(lastDay, occurrence.lastHabitualDay);
      if (firstDay > lastDay) break;
      if (occurrence.units < min) min = occurrence.units;
      if (occurrence.units > max) max = occurrence.units;
      if (!canShareMedian(min, max)) break;

      amounts.push(occurrence.units);
      if (amounts.length < MIN_OCCURRENCES) continue;
      amounts.sort(compareUnits);
      // Compare com o dobro da mediana para preservar meios centavos até a exibição.
      const twiceMedian = amounts[Math.floor((amounts.length - 1) / 2)] + amounts[Math.floor(amounts.length / 2)];
      if (min * 200n < twiceMedian * MIN_AMOUNT_PERCENT ||
          max * 200n > twiceMedian * MAX_AMOUNT_PERCENT) continue;
      charge = {
        counterparty: last.label,
        monthlyUnits: (twiceMedian + 1n) / 2n,
        occurrenceCount: amounts.length,
        lastDate: last.date,
      };
    }
    if (charge) return charge;
  }
  return null;
}

export function detectPossibleRecurringCharges(transactions: readonly Transaction[]) {
  const outgoing = transactions.filter((tx) =>
    tx.direction === 'out' && tx.ownTransfer !== true &&
    tx.currency === 'BRL' && tx.precision === 2 &&
    Number.isSafeInteger(tx.amountInUnits) && tx.amountInUnits > 0,
  );

  const groups = new Map<string, Transaction[]>();
  for (const tx of independentTransactions(outgoing)) {
    const { key } = clusterKeyAndLabel(tx);
    const seriesKey = JSON.stringify([key, descriptionKey(tx)]);
    const group = groups.get(seriesKey) ?? [];
    group.push(tx);
    groups.set(seriesKey, group);
  }

  const charges: PossibleRecurringCharge[] = [];
  for (const group of groups.values()) {
    if (group.length < MIN_OCCURRENCES) continue;
    for (const band of splitAmountBands(group.map(toOccurrence))) {
      const charge = findCharge(band);
      if (charge) charges.push(charge);
    }
  }
  charges.sort((a, b) =>
    compareUnits(b.monthlyUnits, a.monthlyUnits) ||
    b.lastDate.localeCompare(a.lastDate) ||
    a.counterparty.localeCompare(b.counterparty, 'pt-BR'),
  );

  return {
    charges,
    totalMonthlyUnits: charges.reduce((total, charge) => total + charge.monthlyUnits, 0n),
  };
}
