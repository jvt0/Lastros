import { accountScope, type FileScopes } from '../domain/scope';
import type { Transaction } from '../domain/types';
import { descriptionKey, independentTransactions } from './independentTransactions';
import { clusterKeyAndLabel } from './insights';

type PossibleRecurringCharge = {
  counterparty: string;
  monthlyUnits: bigint;
  occurrenceCount: number;
  lastDate: string;
};

type Occurrence = {
  id: string;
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
    id: tx.id,
    label: clusterKeyAndLabel(tx).label,
    date: tx.date,
    month: year * 12 + month - 1,
    firstHabitualDay: Math.max(1, day - DAY_TOLERANCE),
    // Um dia habitual acima do limite do mês cai no último dia desse mês.
    lastHabitualDay: day + DAY_TOLERANCE >= lastDay ? 31 : day + DAY_TOLERANCE,
    units: BigInt(tx.amountInUnits),
  };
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

type Candidate = {
  charge: PossibleRecurringCharge;
  rows: Occurrence[];
};

function withinMedian(units: bigint, twiceMedian: bigint): boolean {
  return units * 200n >= twiceMedian * MIN_AMOUNT_PERCENT &&
    units * 200n <= twiceMedian * MAX_AMOUNT_PERCENT;
}

function findCharge(
  unique: readonly Occurrence[],
  unambiguous: (rows: readonly Occurrence[], twiceMedian: bigint) => boolean = () => true,
): Candidate | null {
  // Para cada faixa, use a sequência válida mais longa com o término mais recente.
  for (let end = unique.length - 1; end >= MIN_OCCURRENCES - 1; end--) {
    const last = unique[end];
    let firstDay = last.firstHabitualDay;
    let lastDay = last.lastHabitualDay;
    let min = last.units;
    let max = last.units;
    const amounts = [last.units];
    let candidate: Candidate | null = null;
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
      if (!withinMedian(min, twiceMedian) || !withinMedian(max, twiceMedian)) continue;
      const rows = unique.slice(start, end + 1);
      if (!unambiguous(rows, twiceMedian)) continue;
      candidate = {
        charge: {
          counterparty: last.label,
          monthlyUnits: (twiceMedian + 1n) / 2n,
          occurrenceCount: amounts.length,
          lastDate: last.date,
        },
        rows,
      };
    }
    if (candidate) return candidate;
  }
  return null;
}

function detectBandCharge(band: Occurrence[]): PossibleRecurringCharge | null {
  const sorted = [...band].sort((a, b) => a.month - b.month || a.id.localeCompare(b.id));
  if (new Set(sorted.map(row => row.month)).size === sorted.length) {
    return findCharge(sorted)?.charge ?? null;
  }

  // A elegibilidade por data só muda quando começa ou termina o intervalo de um lançamento.
  const dayBoundaries = new Set(sorted.flatMap(row => [row.firstHabitualDay, row.lastHabitualDay + 1]));
  const candidates = new Map<string, Candidate>();
  for (const day of dayBoundaries) {
    if (day > 31) continue;
    const byMonth = new Map<number, Occurrence[]>();
    for (const row of sorted) {
      if (day < row.firstHabitualDay || day > row.lastHabitualDay) continue;
      const options = byMonth.get(row.month) ?? [];
      options.push(row);
      byMonth.set(row.month, options);
    }
    if (byMonth.size < MIN_OCCURRENCES) continue;

    // Percorre só os pontos em que um valor entra ou sai da faixa da mediana dobrada.
    const events = new Map<bigint, { add: Occurrence[]; remove: Occurrence[] }>();
    for (const row of byMonth.values()) {
      for (const occurrence of row) {
        const scaled = occurrence.units * 200n;
        const first = (scaled + MAX_AMOUNT_PERCENT - 1n) / MAX_AMOUNT_PERCENT;
        const afterLast = scaled / MIN_AMOUNT_PERCENT + 1n;
        const beginning = events.get(first) ?? { add: [], remove: [] };
        const ending = events.get(afterLast) ?? { add: [], remove: [] };
        beginning.add.push(occurrence);
        ending.remove.push(occurrence);
        events.set(first, beginning);
        events.set(afterLast, ending);
      }
    }

    const activeByMonth = new Map<number, Set<Occurrence>>();
    const uniqueByMonth = new Map<number, Occurrence>();
    function change(occurrence: Occurrence, add: boolean) {
      const month = occurrence.month;
      const active = activeByMonth.get(month) ?? new Set<Occurrence>();
      if (add) active.add(occurrence);
      else active.delete(occurrence);
      activeByMonth.set(month, active);
      if (active.size === 1) {
        for (const row of active) uniqueByMonth.set(month, row);
      } else {
        uniqueByMonth.delete(month);
      }
    }

    const checked = new Set<string>();
    for (const boundary of [...events.keys()].sort(compareUnits)) {
      const event = events.get(boundary)!;
      for (const occurrence of event.remove) change(occurrence, false);
      for (const occurrence of event.add) change(occurrence, true);
      if (uniqueByMonth.size < MIN_OCCURRENCES) continue;
      const unique = [...uniqueByMonth.values()].sort((a, b) => a.month - b.month);
      const key = JSON.stringify(unique.map(row => row.id));
      if (checked.has(key)) continue;
      checked.add(key);
      const candidate = findCharge(unique, (rows, actualMedian) => rows.every(row =>
        byMonth.get(row.month)?.filter(option => withinMedian(option.units, actualMedian)).length === 1,
      ));
      if (candidate) candidates.set(JSON.stringify(candidate.rows.map(row => row.id)), candidate);
    }
  }

  // No mesmo conjunto de meses, resultados diferentes não resolvem a ambiguidade.
  const optionsByMonth = new Map<number, Set<string>>();
  for (const { rows } of candidates.values()) {
    for (const row of rows) {
      const options = optionsByMonth.get(row.month) ?? new Set<string>();
      options.add(row.id);
      optionsByMonth.set(row.month, options);
    }
  }

  return [...candidates.values()]
    .filter(({ rows }) => rows.every(row => optionsByMonth.get(row.month)?.size === 1))
    .sort((a, b) => b.charge.lastDate.localeCompare(a.charge.lastDate) ||
      b.charge.occurrenceCount - a.charge.occurrenceCount)[0]?.charge ?? null;
}

export function detectPossibleRecurringCharges(transactions: readonly Transaction[], scopes?: FileScopes) {
  const outgoing = transactions.filter((tx) =>
    tx.direction === 'out' && tx.ownTransfer !== true &&
    // Um tipo genérico sem favorecido não identifica uma cobrança recorrente.
    (!tx.raw?.lancamento || !!tx.counterpartyNormalized) &&
    tx.currency === 'BRL' && tx.precision === 2 &&
    Number.isSafeInteger(tx.amountInUnits) && tx.amountInUnits > 0,
  );

  const groups = new Map<string, Transaction[]>();
  for (const tx of independentTransactions(outgoing, tx => clusterKeyAndLabel(tx).key, scopes)) {
    const { key } = clusterKeyAndLabel(tx);
    // Inter e Nubank compartilham séries. A string vazia agrupa só genéricos sem conta.
    const seriesScope = tx.source === 'generic' ? accountScope(tx, scopes) : null;
    const seriesKey = JSON.stringify([key, descriptionKey(tx), seriesScope]);
    const group = groups.get(seriesKey) ?? [];
    group.push(tx);
    groups.set(seriesKey, group);
  }

  const charges: PossibleRecurringCharge[] = [];
  for (const group of groups.values()) {
    if (group.length < MIN_OCCURRENCES) continue;
    for (const band of splitAmountBands(group.map(toOccurrence))) {
      const charge = detectBandCharge(band);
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
