import type { FileScopes } from '../domain/scope';
import type { Direction, Transaction } from '../domain/types';
import { resolveGroupingKey } from './counterparties';
import { independentTransactions } from './independentTransactions';

type UnusualTransaction = {
  id: string;
  counterparty: string;
  date: string;
  direction: Direction;
  amountUnits: bigint;
  twiceMedianUnits: bigint;
};

const HISTORY_MS = 180 * 86_400_000;
const MIN_HISTORY_COUNT = 5;
const MIN_DIFFERENCE_UNITS = 10_000n;

// A árvore de Fenwick mantém as frequências da janela por posição na lista de valores distintos.
class WindowAmounts {
  private readonly counts: number[];
  private readonly values: number[];
  private readonly ranks: Map<number, number>;

  constructor(transactions: readonly Transaction[]) {
    this.values = [...new Set(transactions.map(tx => tx.amountInUnits))].sort((a, b) => a - b);
    this.ranks = new Map(this.values.map((value, index) => [value, index + 1]));
    this.counts = new Array<number>(this.values.length + 1).fill(0);
  }

  change(amount: number, delta: number): void {
    for (let rank = this.ranks.get(amount)!; rank < this.counts.length; rank += rank & -rank) {
      this.counts[rank] += delta;
    }
  }

  atPosition(position: number): bigint {
    // Busca o primeiro valor cuja frequência acumulada alcança a posição (base 1).
    let rank = 0;
    for (let step = 2 ** Math.floor(Math.log2(this.values.length)); step >= 1; step /= 2) {
      const next = rank + step;
      if (next < this.counts.length && this.counts[next] < position) {
        position -= this.counts[next];
        rank = next;
      }
    }
    return BigInt(this.values[rank]);
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function detectUnusualTransactions(transactions: readonly Transaction[], scopes?: FileScopes): UnusualTransaction[] {
  const identified = new Map<Transaction, { key: string; label: string }>();
  for (const tx of transactions) {
    if (tx.ownTransfer === true || tx.currency !== 'BRL' || tx.precision !== 2 ||
        !Number.isSafeInteger(tx.amountInUnits) || tx.amountInUnits <= 0) continue;
    const group = resolveGroupingKey(tx);
    if (group?.isIdentified) identified.set(tx, group);
  }

  const groups = new Map<string, Transaction[]>();
  for (const tx of independentTransactions([...identified.keys()], tx => identified.get(tx)!.key, scopes)) {
    const key = JSON.stringify([identified.get(tx)!.key, tx.direction]);
    const group = groups.get(key) ?? [];
    group.push(tx);
    groups.set(key, group);
  }

  const unusual: UnusualTransaction[] = [];
  for (const group of groups.values()) {
    if (group.length <= MIN_HISTORY_COUNT) continue;
    group.sort((a, b) => compareText(a.date, b.date));
    const days = group.map(tx => Date.parse(tx.date));
    const window = new WindowAmounts(group);
    let start = 0;

    for (let dayStart = 0; dayStart < group.length;) {
      const day = days[dayStart];
      let dayEnd = dayStart + 1;
      while (dayEnd < group.length && days[dayEnd] === day) dayEnd += 1;

      while (start < dayStart && days[start] < day - HISTORY_MS) {
        window.change(group[start].amountInUnits, -1);
        start += 1;
      }

      const count = dayStart - start;
      if (count >= MIN_HISTORY_COUNT) {
        const twiceMedianUnits = window.atPosition(Math.floor((count + 1) / 2)) +
          window.atPosition(Math.floor(count / 2) + 1);

        for (let i = dayStart; i < dayEnd; i++) {
          const tx = group[i];
          const amountUnits = BigInt(tx.amountInUnits);
          const twiceAmount = 2n * amountUnits;
          if (twiceMedianUnits <= 0n || twiceAmount < 3n * twiceMedianUnits ||
              twiceAmount - twiceMedianUnits < 2n * MIN_DIFFERENCE_UNITS) continue;
          unusual.push({
            id: tx.id,
            counterparty: identified.get(tx)!.label,
            date: tx.date,
            direction: tx.direction,
            amountUnits,
            twiceMedianUnits,
          });
        }
      }

      // Só depois da avaliação os lançamentos do dia entram na referência.
      for (let i = dayStart; i < dayEnd; i++) window.change(group[i].amountInUnits, 1);
      dayStart = dayEnd;
    }
  }

  return unusual.sort((a, b) => compareText(b.date, a.date) || compareText(a.id, b.id));
}
