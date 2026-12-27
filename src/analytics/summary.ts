import type { Transaction } from '../domain/types';

export type SummaryAnalytics = {
  totalCount: number;
  ownTransferCount: number;
  thirdPartyCount: number;
  incomingUnits: bigint;
  outgoingUnits: bigint;
  volumeUnits: bigint;
  netUnits: bigint;
  externalIncomingUnits: bigint;
  externalOutgoingUnits: bigint;
  externalNetUnits: bigint;
  firstDate: string | null;
  lastDate: string | null;
};

export function buildSummaryAnalytics(transactions: Iterable<Transaction>): SummaryAnalytics {
  let totalCount = 0;
  let ownTransferCount = 0;
  let incomingUnits = 0n;
  let outgoingUnits = 0n;
  let externalIncomingUnits = 0n;
  let externalOutgoingUnits = 0n;
  let firstDate: string | null = null;
  let lastDate: string | null = null;

  for (const tx of transactions) {
    totalCount += 1;
    const units = BigInt(tx.amountInUnits);
    const isOwn = tx.ownTransfer === true;
    if (isOwn) ownTransferCount += 1;

    if (tx.direction === 'in') {
      incomingUnits += units;
      if (!isOwn) externalIncomingUnits += units;
    } else {
      outgoingUnits += units;
      if (!isOwn) externalOutgoingUnits += units;
    }

    if (firstDate === null || tx.date < firstDate) firstDate = tx.date;
    if (lastDate === null || tx.date > lastDate) lastDate = tx.date;
  }

  return {
    totalCount,
    ownTransferCount,
    thirdPartyCount: totalCount - ownTransferCount,
    incomingUnits,
    outgoingUnits,
    volumeUnits: incomingUnits + outgoingUnits,
    netUnits: incomingUnits - outgoingUnits,
    externalIncomingUnits,
    externalOutgoingUnits,
    externalNetUnits: externalIncomingUnits - externalOutgoingUnits,
    firstDate,
    lastDate,
  };
}
