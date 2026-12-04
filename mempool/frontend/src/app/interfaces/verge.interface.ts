export interface VergeMiningStatistics {
  height: number;
  hash: string;
  fromHeight: number;
  sampleBlocks: number;
  proof: 'pow' | 'pos';
  posBlocks: number;
  hashrateUnit: 'H/s';
  hashrateSource: string;
  history?: { height: number; time: number; rates: (number | null)[] }[];
  algorithms: {
    algorithm: 'scrypt' | 'x17' | 'lyra2rev2' | 'blake2s' | 'myriad-groestl';
    difficulty: number | null;
    lastBlockHeight: number | null;
    hashrate: number | null;
    blocksInSample: number;
  }[];
}

export interface VergePeer {
  address: string;
  direction: 'Inbound' | 'Outbound';
  lastSeen: number | null;
  version: string;
  smsgSupport: boolean;
  connected: boolean;
}

export interface VergePeersSnapshot {
  count: number;
  privateLocalCount: number;
  knownCount: number;
  updatedAt: string;
  peers: VergePeer[];
}

export type PosHealthRange = '1h' | '24h' | '7d';
export interface PosBalance { count: number | null; amount: string | null }
export interface PosCheckpoint { height: number; epoch: number | null; finalPow: boolean }
export interface PosHistoryPoint {
  time: number;
  interval: number | null;
  occupancy: number | null;
  tipAge: number | null;
  finalityLag: number | null;
  participation: number | null;
  bondCount: number | null;
  eligibleCount: number | null;
}
export interface PosHealth {
  stale: boolean;
  historyAvailable: boolean;
  history: PosHistoryPoint[];
  nodeCounterChange: { disconnected: number | null; replacements: number | null } | null;
  reading: {
    phase: 'pow' | 'transition' | 'pos';
    nextProof: 'pow' | 'pos';
    height: number;
    observedAt: number;
    syncing: boolean;
    rules: { activationHeight: number | null; slotSeconds: number | null; epochSlots: number | null };
    chain: {
      interval: number | null;
      bonds: Record<string, PosBalance>;
      utxo: Record<string, PosBalance> | null;
      snapshot: { epoch: number | null; sourceEpoch: number | null; count: number | null; amount: string | null;
        largest: number | null; topTen: number | null } | null;
      voting: { eligible: string | null; quorum: string | null; support: string | null; participation: number | null;
        reached: boolean | null; target: PosCheckpoint | null } | null;
      finality: { latest: PosCheckpoint | null; justified: PosCheckpoint | null; finalized: PosCheckpoint | null; unfinalized: number | null };
      tipEpoch: number | null;
      tipSlot: number | null;
    } | null;
    observation: {
      tipAge: number | null; slotLag: number | null; clockEpoch: number | null; clockSlot: number | null;
      completed: number | null; missed: number | null; occupancy: number | null; finalityLag: number | null;
      flags: string[]; indexStatus: string;
    } | null;
  } | null;
}
