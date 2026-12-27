import type { Transaction } from '../domain/types';

export type CounterpartySummary = {
  key: string;
  displayName: string;
  transactionCount: number;
  incomingCount: number;
  outgoingCount: number;
  sentUnits: bigint;
  receivedUnits: bigint;
  netUnits: bigint;
  volumeUnits: bigint;
  ownTransfer: boolean;
  banks: string[];
  firstDate: string;
  lastDate: string;
  isIdentified: boolean;
};

export type CounterpartyAnalytics = {
  counterparties: CounterpartySummary[];
  recurringCount: number;
  identifiedCount: number;
  unidentifiedTransactionCount: number;
  totalVolumeUnits: bigint;
  maxVolumeUnits: bigint;
};

type MutableGroup = {
  key: string;
  nameCounts: Map<string, number>;
  transactionCount: number;
  incomingCount: number;
  outgoingCount: number;
  sentUnits: bigint;
  receivedUnits: bigint;
  ownTransfer: boolean;
  banks: Set<string>;
  firstDate: string;
  lastDate: string;
  isIdentified: boolean;
};

function resolveGroupingKey(tx: Transaction): { key: string; label: string; isIdentified: boolean } | null {
  const normalizedCp = tx.counterpartyNormalized?.trim();
  const displayCp = tx.counterparty?.trim();

  if (normalizedCp) {
    return {
      key: `cp:${normalizedCp}`,
      label: displayCp || normalizedCp,
      isIdentified: true,
    };
  }

  if (displayCp) {
    return {
      key: `cp-raw:${displayCp.toLowerCase()}`,
      label: displayCp,
      isIdentified: true,
    };
  }

  const normalizedDesc = tx.descriptionNormalized?.trim();
  const displayDesc = tx.description?.trim();
  if (normalizedDesc) {
    return {
      key: `desc:${normalizedDesc}`,
      label: displayDesc || normalizedDesc,
      isIdentified: false,
    };
  }

  if (displayDesc) {
    return {
      key: `desc-raw:${displayDesc.toLowerCase()}`,
      label: displayDesc,
      isIdentified: false,
    };
  }

  return null;
}

function selectPreferredName(nameCounts: Map<string, number>): string {
  let bestName = '';
  let bestCount = -1;
  for (const [name, count] of nameCounts) {
    if (count > bestCount || (count === bestCount && name.localeCompare(bestName, 'pt-BR') < 0)) {
      bestName = name;
      bestCount = count;
    }
  }
  return bestName;
}

function compareBigIntDesc(a: bigint, b: bigint): number {
  if (a === b) return 0;
  return b > a ? 1 : -1;
}

export function buildCounterpartyAnalytics(transactions: Iterable<Transaction>): CounterpartyAnalytics {
  const groups = new Map<string, MutableGroup>();
  let unidentifiedTransactionCount = 0;

  for (const tx of transactions) {
    const resolved = resolveGroupingKey(tx);
    if (!resolved) {
      unidentifiedTransactionCount += 1;
      continue;
    }

    if (!resolved.isIdentified) {
      unidentifiedTransactionCount += 1;
    }

    const units = BigInt(tx.amountInUnits);
    const bankLabel = tx.bankName ?? (tx.source === 'inter' ? 'Inter' : tx.source === 'nubank' ? 'Nubank' : tx.source);
    let group = groups.get(resolved.key);

    if (!group) {
      group = {
        key: resolved.key,
        nameCounts: new Map([[resolved.label, 1]]),
        transactionCount: 0,
        incomingCount: 0,
        outgoingCount: 0,
        sentUnits: 0n,
        receivedUnits: 0n,
        ownTransfer: tx.ownTransfer === true,
        banks: new Set([bankLabel]),
        firstDate: tx.date,
        lastDate: tx.date,
        isIdentified: resolved.isIdentified,
      };
      groups.set(resolved.key, group);
    } else {
      group.nameCounts.set(resolved.label, (group.nameCounts.get(resolved.label) ?? 0) + 1);
      group.ownTransfer = group.ownTransfer && tx.ownTransfer === true;
      group.banks.add(bankLabel);
      if (tx.date < group.firstDate) group.firstDate = tx.date;
      if (tx.date > group.lastDate) group.lastDate = tx.date;
      group.isIdentified = group.isIdentified || resolved.isIdentified;
    }

    group.transactionCount += 1;
    if (tx.direction === 'in') {
      group.incomingCount += 1;
      group.receivedUnits += units;
    } else {
      group.outgoingCount += 1;
      group.sentUnits += units;
    }
  }

  let totalVolumeUnits = 0n;
  let maxVolumeUnits = 0n;
  let recurringCount = 0;
  let identifiedCount = 0;

  const counterparties: CounterpartySummary[] = [];

  for (const group of groups.values()) {
    const volumeUnits = group.sentUnits + group.receivedUnits;
    const netUnits = group.receivedUnits - group.sentUnits;
    totalVolumeUnits += volumeUnits;
    if (volumeUnits > maxVolumeUnits) maxVolumeUnits = volumeUnits;
    if (group.transactionCount >= 2) recurringCount += 1;
    if (group.isIdentified) identifiedCount += 1;

    counterparties.push({
      key: group.key,
      displayName: selectPreferredName(group.nameCounts),
      transactionCount: group.transactionCount,
      incomingCount: group.incomingCount,
      outgoingCount: group.outgoingCount,
      sentUnits: group.sentUnits,
      receivedUnits: group.receivedUnits,
      netUnits,
      volumeUnits,
      ownTransfer: group.ownTransfer,
      banks: [...group.banks].sort((a, b) => a.localeCompare(b, 'pt-BR')),
      firstDate: group.firstDate,
      lastDate: group.lastDate,
      isIdentified: group.isIdentified,
    });
  }

  counterparties.sort((a, b) =>
    compareBigIntDesc(a.volumeUnits, b.volumeUnits) ||
    b.transactionCount - a.transactionCount ||
    a.displayName.localeCompare(b.displayName, 'pt-BR'),
  );

  return {
    counterparties,
    recurringCount,
    identifiedCount,
    unidentifiedTransactionCount,
    totalVolumeUnits,
    maxVolumeUnits,
  };
}
