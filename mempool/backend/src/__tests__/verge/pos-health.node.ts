import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseVergePosRpcJson } from '../../api/verge/amounts';
import { vergeProfile } from '../../api/verge/chain-profile';
import { counterDelta, normalizePosSummary, PosHealthRpc, readPosHealth } from '../../api/verge/pos-health';
import { PosHealthStore, retentionMinutes } from '../../api/verge/pos-health-store';
import { PosHealthCollector } from '../../api/verge/pos-health-collector';
import { getHistoricalVergeMining } from '../../api/verge/mining';

const profile = vergeProfile('testnet');
const id = (height: number, branch = 1): string => (height + branch * 10_000).toString(16).padStart(64, '0');
const unavailable = Object.assign(new Error('Method not found'), { code: -32601 });
const timestamp = 1_800_000_060_000;

function mock() {
  let height = 4;
  let branch = 1;
  let tipAge = 30;
  let error: Error | null = null;
  let legacy = false;
  let syncing = false;
  let calls = 0;
  const blockHash = (at: number): string => id(at, at >= 4 ? branch : 1);
  const block = (hash: string) => {
    const at = parseInt(hash, 16) % 10_000;
    return { hash, height: at, time: 101 + at * 41, version: 1,
      proof: at >= 4 ? 'pos' : 'pow', difficulty: 1, previousblockhash: blockHash(at - 1) };
  };
  const reading = () => ({
    schema_version: 1, network: 'test', height, bestblockhash: blockHash(height), state_block_hash: blockHash(height),
    active: height >= 4, next_block_proof: height >= 3 ? 'pos' : 'pow',
    rules: { activation_height: 4, slot_seconds: 41, epoch_slots: 57 },
    initial_block_download: syncing, best_block_age: tipAge,
    bonds: { total: { count: 2, amount: '12345678901.000001' }, eligible: { count: 1, amount: '1000.000001' } },
    eligible_snapshot: { available: false }, voting: { available: true, eligible_amount: '1000.000001',
      required_amount: '600.000001', best_link_amount: '500.000001', best_link_participation_percent: 50, quorum_reached: false },
    production: { clock_epoch: 1, clock_slot_in_epoch: 2, completed_slots: 2, missed_slots: 1, occupied_percent: 50 },
    finality: { unfinalized_blocks: 1 },
    health: { flags: ['missing_snapshot', 'stale_tip', 'finality_delayed', 'arbitrary text'] },
    utxo_index: { enabled: false, available: false, status: 'disabled' },
  });
  const rpc: PosHealthRpc = {
    getPosNetworkStats: async () => { calls++; if (error) { throw error; } return reading(); },
    getPosInfo: async () => {
      if (!legacy) { throw unavailable; }
      return { best_block_hash: blockHash(height), current_height: height, next_block_proof: 'pos', activation_height: 4 };
    },
    getBlockchainInfo: async () => ({ blocks: height, headers: height, bestblockhash: blockHash(height), chain: 'test' }),
    getBlockHash: async at => blockHash(at),
    getBlockHeader: async hash => block(hash),
    getBestBlockHash: async () => blockHash(height),
  };
  return { rpc, reading, block, setHeight: (next: number, nextBranch = branch) => { height = next; branch = nextBranch; },
    setTipAge: (next: number) => { tipAge = next; }, setError: (next: Error | null) => { error = next; },
    setLegacy: () => { legacy = true; error = unavailable; }, setSyncing: () => { syncing = true; },
    calls: () => calls };
}

test('PoW-only compatibility, authoritative next-block transition, and post-fork proof', async () => {
  const core = mock();
  core.setHeight(2);
  core.setError(unavailable);
  assert.equal((await readPosHealth(core.rpc, profile, timestamp)).phase, 'pow');
  core.setHeight(3);
  core.setLegacy();
  assert.equal((await readPosHealth(core.rpc, profile, timestamp)).phase, 'transition');
  core.setError(null);
  assert.equal((await readPosHealth(core.rpc, profile, timestamp)).phase, 'transition');
  core.setHeight(4);
  const reading = await readPosHealth(core.rpc, profile, timestamp);
  assert.equal(reading.phase, 'pos');
  assert.equal(reading.chain?.interval, 41);
  assert.equal(reading.rules.epochSlots, 57);
  assert.equal(reading.observation?.indexStatus, 'disabled');
  assert.deepEqual(reading.observation?.flags, ['stale_tip', 'missing_snapshot', 'finality_delayed']);
  assert.equal(reading.chain?.snapshot, null);
  assert.equal(reading.chain?.voting?.reached, false);
  await assert.rejects(readPosHealth({ ...core.rpc, getBlockHeader: async hash => ({ ...core.block(hash), proof: 'pow' }) },
    profile, timestamp), /identity/);
});

test('only matched indexed aggregates are displayed and XVG amounts stay exact', () => {
  const core = mock();
  const original = core.reading();
  const header = core.block(original.bestblockhash);
  const balances = parseVergePosRpcJson('{"unbonding_locked":{"count":2,"amount":12345678901.000001},"legacy_other":{"count":0,"amount":0.000000}}');
  const raw = { ...original, utxo_index: {
    enabled: true, available: true, status: 'ready', height: original.height, bestblockhash: original.bestblockhash, balances,
  } };
  const result = normalizePosSummary(raw, profile, header, null, timestamp);
  assert.deepEqual(result.chain.utxo?.unbonding_locked, { count: 2, amount: '12345678901.000001' });
  assert.deepEqual(result.chain.utxo?.legacy_other, { count: 0, amount: '0.000000' });
  assert.deepEqual(result.chain.utxo?.pq_payments, { count: null, amount: null });
  raw.utxo_index.bestblockhash = id(1);
  const stale = normalizePosSummary(raw, profile, header, null, timestamp);
  assert.equal(stale.chain.utxo, null);
  assert.equal(stale.observation.indexStatus, 'stale');
  raw.utxo_index.available = false;
  raw.utxo_index.status = 'catching_up';
  assert.equal(normalizePosSummary(raw, profile, header, null, timestamp).observation.indexStatus, 'catching_up');
});

test('collector persists across restarts, tracks stalled wall time, reconciles reorgs, and omits outage buckets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'verge-pos-test-'));
  const file = join(directory, 'history.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE pow_history (height INTEGER PRIMARY KEY); INSERT INTO pow_history VALUES (3);');
  old.close();
  let store = new PosHealthStore(file, 'testnet');
  const core = mock();
  let now = timestamp;
  let collector = new PosHealthCollector(core.rpc, profile, store, () => undefined, () => now);
  try {
    await Promise.all([collector.poll(), collector.poll()]);
    assert.equal(core.calls(), 1);
    assert.equal(collector.view('1h').history[0].bondCount, 2);
    assert.equal(collector.view('7d').history[0].time, timestamp);
    store.close();
    store = new PosHealthStore(file, 'testnet');
    const migrated = new DatabaseSync(file);
    assert.equal(migrated.prepare('SELECT height FROM pow_history').get().height, 3);
    assert.equal(migrated.prepare('SELECT version FROM verge_pos_schema').get().version, 1);
    migrated.close();
    collector = new PosHealthCollector(core.rpc, profile, store, () => undefined, () => now);
    core.setTipAge(90);
    now += 60000;
    await collector.poll();
    assert.deepEqual(collector.view('1h').history.map(p => p.tipAge), [30, 90]);
    now += 60000;
    core.setError(new Error('RPC failure'));
    await collector.poll();
    assert.equal(collector.view('1h').stale, true);
    now += 60000;
    core.setError(null);
    core.setHeight(4, 2);
    await collector.poll();
    assert.equal(store.tip()?.hash, id(4, 2));
    assert.deepEqual(collector.view('1h').history.map(p => p.bondCount), [null, null, null, 2]);
    assert.deepEqual(collector.view('1h').history.map(p => p.tipAge), [30, 90, null, 90]);
    core.setHeight(3);
    now += 60000;
    await collector.poll();
    assert.equal(collector.view('1h').reading?.phase, 'transition');
    assert.equal(store.tip(), undefined);
    core.setHeight(4);
    core.setSyncing();
    now += 60000;
    await collector.poll();
    assert.equal(collector.view('1h').reading?.syncing, true);
    assert.equal(store.tip(), undefined);
    now += retentionMinutes * 60000;
    await collector.poll();
    assert.deepEqual(collector.view('7d').history, []);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('counter resets, changed process identities and backwards counters produce no delta', () => {
  const counter = { start: 1, reset: 1, disconnected: 100, replacements: 5 };
  assert.equal(counterDelta(counter, { ...counter, replacements: 8 }, 'replacements'), 3);
  assert.equal(counterDelta(counter, { ...counter, replacements: 0 }, 'replacements'), null);
  assert.equal(counterDelta(counter, { ...counter, start: 2 }, 'replacements'), null);
  assert.equal(counterDelta(counter, { ...counter, reset: 2 }, 'replacements'), null);
});

test('historic PoW estimates use the canonical pre-fork height after activation', async () => {
  const core = mock();
  core.setHeight(6);
  const heights: number[] = [];
  const mining = {
    ...core.rpc, getBlockCount: async () => 6,
    getAllNetworkHashPs: async (_lookback: number, height: number) => { heights.push(height); return { scrypt: 123 }; },
  };
  const result = await getHistoricalVergeMining(mining, 6, 4);
  assert.equal(result.height, 3);
  assert.equal(result.proof, 'pow');
  assert.equal(result.history[0].rates[0], 123);
  assert.deepEqual(heights, [3, 3]);
  assert.equal((await getHistoricalVergeMining(mining, 6)).height, 3);
});
