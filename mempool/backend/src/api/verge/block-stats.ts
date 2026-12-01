// Copyright (c) 2026 The Verge Currency Developers
// Distributed under the GNU Affero General Public License; see COPYING.md.

import axios from 'axios';
import { safeAtomicNumber } from './amounts';
import type { IEsploraApi } from '../bitcoin/esplora-api.interface';

const WITHOUT_PREVOUTS = ['avgtxsize', 'ins', 'outs', 'swtxs', 'swtotal_size', 'swtotal_weight', 'total_out', 'utxo_increase'];

export interface VergeBlockStatistics {
  feeStatsAvailable: boolean;
  avgTxSize?: number;
  totalInputs?: number;
  totalOutputs?: number;
  totalOutputAmt?: number;
  utxoSetChange?: number;
  segwitTotalTxs?: number;
  segwitTotalSize?: number;
  segwitTotalWeight?: number;
  totalFees?: number;
  avgFee?: number;
  avgFeeRate?: number;
  medianFee?: number;
  feeRange?: number[];
}

/** Core's historical fee statistics require txindex; the explorer can still recover the total. @asyncUnsafe */
export async function getVergeBlockStats(
  client: { getBlockStats(hash: string, stats?: string[]): Promise<Record<string, number | string>> },
  block: { id: string; stale?: boolean; tx_count?: number },
  getIndexedTotal?: () => Promise<number | undefined>,
): Promise<VergeBlockStatistics> {
  if (block.stale) { return { feeStatsAvailable: false }; }
  let stats: Record<string, number | string>;
  let feesAvailable = true;
  try {
    stats = await client.getBlockStats(block.id);
  } catch (error) {
    if ((error as { code?: number }).code !== -8 || !(error instanceof Error) || !error.message.includes('requires -txindex enabled')) { throw error; }
    stats = await client.getBlockStats(block.id, WITHOUT_PREVOUTS);
    feesAvailable = false;
  }
  const integer = (key: string): number => {
    const value = stats[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) { throw new Error(`Invalid Verge block statistic: ${key}`); }
    return value;
  };
  const result: VergeBlockStatistics = {
    feeStatsAvailable: feesAvailable,
    avgTxSize: integer('avgtxsize'),
    totalInputs: integer('ins'),
    totalOutputs: integer('outs'),
    totalOutputAmt: safeAtomicNumber(BigInt(stats.total_out)),
    utxoSetChange: integer('utxo_increase'),
    segwitTotalTxs: integer('swtxs'),
    segwitTotalSize: integer('swtotal_size'),
    segwitTotalWeight: integer('swtotal_weight'),
  };
  if (feesAvailable) {
    result.totalFees = safeAtomicNumber(BigInt(stats.totalfee));
    result.avgFee = safeAtomicNumber(BigInt(stats.avgfee));
    result.avgFeeRate = integer('avgfeerate');
    result.medianFee = integer('medianfeerate');
    // Verge Core supplies bounds and a median, not Bitcoin's percentiles.
    result.feeRange = [integer('minfeerate'), integer('maxfeerate')];
  } else if (block.tx_count === 1) {
    result.totalFees = 0;
  } else if (getIndexedTotal) {
    result.totalFees = await getIndexedTotal();
  }
  return result;
}

export function sumIndexedBlockFees(
  block: { id: string; tx_count: number },
  transactions: IEsploraApi.Transaction[],
): number | undefined {
  if (!Array.isArray(transactions) || transactions.length !== block.tx_count ||
      !transactions[0]?.vin[0]?.is_coinbase ||
      transactions.some(tx => !tx.status?.confirmed || tx.status.block_hash !== block.id)) {
    return undefined;
  }
  let total = 0n;
  for (const tx of transactions.slice(1)) {
    if (tx.vin[0]?.is_coinbase || !Number.isSafeInteger(tx.fee) || tx.fee < 0) {
      return undefined;
    }
    total += BigInt(tx.fee);
  }
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? safeAtomicNumber(total) : undefined;
}

/** Fetch fees from the local Rust index and retain only successful totals. */
export function createVergeIndexedBlockFeeLookup(restUrl: string) {
  const cache = new Map<string, Promise<number | undefined>>();
  return (block: { id: string; tx_count: number }): Promise<number | undefined> => {
    const cached = cache.get(block.id);
    if (cached) { return cached; }
    if (!/^[0-9a-f]{64}$/.test(block.id)) { return Promise.resolve(undefined); }
    const lookup = (async (): Promise<number | undefined> => {
      try {
        const base = new URL(restUrl);
        if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port || base.username || base.password) {
          return undefined;
        }
        const url = new URL(`/internal/block/${block.id}/txs`, base);
        const { data } = await axios.get<IEsploraApi.Transaction[]>(url.href, {
          timeout: 5000, proxy: false, maxRedirects: 0,
        });
        return sumIndexedBlockFees(block, data);
      } catch {
        return undefined;
      }
    })().then(total => {
      if (total === undefined && cache.get(block.id) === lookup) { cache.delete(block.id); }
      return total;
    });
    if (cache.size >= 1024) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(block.id, lookup);
    return lookup;
  };
}
