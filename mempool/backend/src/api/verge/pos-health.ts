import { atomicToCoin, coinToAtomic } from './amounts';
import { isProofOfStake, VergeChainProfile } from './chain-profile';

export const bondGroups = ['total', 'eligible', 'immature', 'awaiting_snapshot', 'awaiting_activation', 'eligibility_locked'] as const;
export const utxoGroups = ['total', 'legacy_other', 'pq_payments', 'bonds', 'unbonding_locked', 'unbonding_unlocked'] as const;
const healthFlags = ['initial_sync', 'stale_tip', 'missing_snapshot', 'clock_behind_tip', 'finality_delayed',
  'low_checkpoint_participation', 'utxo_index_unavailable'] as const;

const integer = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const percent = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
const hash = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
const proof = (header: { proof?: string; version: number }) =>
  header.proof === 'pos' || (header.proof !== 'pow' && isProofOfStake(header.version)) ? 'pos' : 'pow';

function amount(value: unknown, decimals: number): string | null {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value))) { return null; }
  try {
    const atomic = coinToAtomic(value, decimals);
    return atomic >= 0n ? atomicToCoin(atomic, decimals) : null;
  } catch { return null; }
}

function balances<K extends string>(raw: any, keys: readonly K[], decimals: number) {
  return Object.fromEntries(keys.map(key => [key, {
    count: integer(raw?.[key]?.count),
    amount: amount(raw?.[key]?.amount, decimals),
  }])) as Record<K, { count: number | null; amount: string | null }>;
}

function checkpoint(raw: any) {
  const height = integer(raw?.height);
  return height === null || !hash(raw?.hash) ? null
    : { height, epoch: integer(raw.epoch), finalPow: raw.final_pow === true };
}

export interface PosHealthRpc {
  getPosNetworkStats(): Promise<any>;
  getPosInfo(): Promise<any>;
  getBlockchainInfo(): Promise<any>;
  getBlockHash(height: number): Promise<string>;
  getBlockHeader(hash: string, verbose: true): Promise<any>;
  getBestBlockHash(): Promise<string>;
}

export function unsupported(error: unknown): boolean {
  return (error as { code?: number })?.code === -32601;
}

export function normalizePosSummary(raw: any, profile: VergeChainProfile, header: any, previous: any, observedAt: number) {
  const height = integer(raw?.height);
  const tipHash = hash(raw?.bestblockhash);
  if (raw?.schema_version !== 1 || raw.network !== profile.rpcChain || height === null ||
      !tipHash || raw.state_block_hash !== tipHash || header?.hash !== tipHash || header.height !== height ||
      !Number.isSafeInteger(header.version) || typeof raw.active !== 'boolean' ||
      !['pow', 'pos'].includes(raw.next_block_proof) || raw.active !== (proof(header) === 'pos')) {
    throw new Error('Inconsistent PoS summary identity');
  }

  const activationHeight = integer(raw.rules?.activation_height);
  if (activationHeight !== null && activationHeight > 0 &&
      (raw.active !== (height >= activationHeight) || (raw.next_block_proof === 'pos') !== (height + 1 >= activationHeight))) {
    throw new Error('Inconsistent PoS activation rules');
  }

  const snapshot = raw.eligible_snapshot;
  const voting = raw.voting;
  const production = raw.production;
  const finality = raw.finality;
  const index = raw.utxo_index;
  const monitoring = raw.monitoring;
  const indexed = index?.available === true && index.bestblockhash === tipHash && index.height === height;
  const time = integer(header.time);
  const previousTime = integer(previous?.time);
  const interval = raw.active && previousTime !== null && time !== null && time >= previousTime &&
    previous.hash === header.previousblockhash && previous.height === height - 1 ? time - previousTime : null;
  const decimals = profile.decimals;
  return {
    phase: (raw.active ? 'pos' : raw.next_block_proof === 'pos' ? 'transition' : 'pow') as Phase,
    nextProof: raw.next_block_proof as 'pos' | 'pow',
    height, hash: tipHash, observedAt,
    syncing: raw.initial_block_download === true,
    rules: { activationHeight, slotSeconds: integer(raw.rules?.slot_seconds), epochSlots: integer(raw.rules?.epoch_slots) },
    chain: {
      interval, bonds: balances(raw.bonds, bondGroups, decimals),
      utxo: indexed ? balances(index.balances, utxoGroups, decimals) : null,
      snapshot: snapshot?.available === true ? {
        epoch: integer(snapshot.eligibility_epoch), sourceEpoch: integer(snapshot.source_epoch),
        count: integer(snapshot.bonds), amount: amount(snapshot.amount, decimals),
        largest: percent(snapshot.largest_bond_percent), topTen: percent(snapshot.largest_ten_percent),
      } : null,
      voting: voting?.available === true ? {
        eligible: amount(voting.eligible_amount, decimals), quorum: amount(voting.required_amount, decimals),
        support: amount(voting.best_link_amount, decimals), participation: percent(voting.best_link_participation_percent),
        reached: typeof voting.quorum_reached === 'boolean' ? voting.quorum_reached : null,
        target: checkpoint(voting.target),
      } : null,
      finality: {
        latest: checkpoint(finality?.latest_checkpoint), justified: checkpoint(finality?.latest_justified),
        finalized: checkpoint(finality?.finalized), unfinalized: integer(finality?.unfinalized_blocks),
      },
      tipEpoch: integer(production?.tip_epoch), tipSlot: integer(production?.tip_slot_in_epoch),
    },
    observation: {
      tipAge: integer(raw.best_block_age), slotLag: integer(production?.tip_slot_lag),
      clockEpoch: integer(production?.clock_epoch), clockSlot: integer(production?.clock_slot_in_epoch),
      completed: integer(production?.completed_slots), missed: integer(production?.missed_slots),
      occupancy: percent(production?.occupied_percent), finalityLag: integer(finality?.wallclock_lag_epochs),
      flags: healthFlags.filter(flag => Array.isArray(raw.health?.flags) && raw.health.flags.includes(flag)),
      indexStatus: indexed ? 'ready' : !index ? 'unsupported' : index.enabled === false ? 'disabled'
        : index?.status === 'catching_up' ? 'catching_up' : index?.available === true ? 'stale' : 'unavailable',
      counters: monitoring?.local_only === true ? {
        start: integer(monitoring.process_start_time), reset: integer(monitoring.counters_reset_time),
        disconnected: integer(monitoring.disconnected_blocks), replacements: integer(monitoring.replacement_events),
      } : null,
    },
  };
}

export type Phase = 'pow' | 'transition' | 'pos';
export type PosSummary = ReturnType<typeof normalizePosSummary>;
export type PosTip = Pick<PosSummary, 'phase' | 'nextProof' | 'height' | 'hash' | 'observedAt' | 'syncing' | 'rules'>;
export type PosReading = PosTip & { chain: PosSummary['chain'] | null; observation: PosSummary['observation'] | null };

/** @asyncUnsafe RPC and validation failures are handled by the collector. */
export async function readPosHealth(rpc: PosHealthRpc, profile: VergeChainProfile, observedAt: number): Promise<PosReading> {
  let raw: any;
  try { raw = await rpc.getPosNetworkStats(); }
  catch (error) {
    if (!unsupported(error)) { throw error; }
    let legacy: any = null;
    try { legacy = await rpc.getPosInfo(); }
    catch (failure) { if (!unsupported(failure)) { throw failure; } }
    const info = await rpc.getBlockchainInfo();
    const header = await rpc.getBlockHeader(info.bestblockhash, true);
    if (info.chain !== profile.rpcChain || integer(info.blocks) === null || !hash(info.bestblockhash) ||
        header.hash !== info.bestblockhash || header.height !== info.blocks || !Number.isSafeInteger(header.version) ||
        (legacy && (legacy.best_block_hash !== header.hash || legacy.current_height !== header.height))) {
      throw new Error('Inconsistent legacy PoS tip');
    }
    const active = proof(header) === 'pos';
    const nextProof = active || legacy?.next_block_proof === 'pos' ? 'pos' : 'pow';
    return {
      phase: active ? 'pos' : nextProof === 'pos' ? 'transition' : 'pow', nextProof,
      height: info.blocks, hash: header.hash, observedAt,
      syncing: info.initialblockdownload === true || info.blocks !== info.headers,
      rules: { activationHeight: integer(legacy?.activation_height), slotSeconds: integer(legacy?.slot_seconds),
        epochSlots: integer(legacy?.epoch_slots) },
      chain: null, observation: null,
    };
  }
  if (!hash(raw?.bestblockhash)) { throw new Error('Invalid PoS tip hash'); }
  const header = await rpc.getBlockHeader(raw.bestblockhash, true);
  const previous = raw.active && hash(header.previousblockhash)
    ? await rpc.getBlockHeader(header.previousblockhash, true) : null;
  return normalizePosSummary(raw, profile, header, previous, observedAt);
}

export function counterDelta(previous: PosSummary['observation']['counters'], current: typeof previous, key: 'disconnected' | 'replacements'): number | null {
  if (!previous || !current || previous.start === null || previous.reset === null ||
      previous.start !== current.start || previous.reset !== current.reset) { return null; }
  const before = previous[key];
  const after = current[key];
  return before === null || after === null || after < before ? null : after - before;
}
