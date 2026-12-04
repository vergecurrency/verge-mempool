import { VergeChainProfile } from './chain-profile';
import { counterDelta, PosHealthRpc, PosReading, PosSummary, readPosHealth } from './pos-health';
import { HistoryPoint, PosHealthStore, PosRange, ranges } from './pos-health-store';

const pollMs = 15000;
const staleMs = 45000;
const maxBackoffMs = 120000;

export class PosHealthCollector {
  private latest: PosReading | null = null;
  private failed = false;
  private failures = 0;
  private started = false;
  private pending: Promise<void> | undefined;
  private storedMinute = -1;
  private histories: Partial<Record<PosRange, HistoryPoint[]>> = {};
  private historyAvailable = false;
  private historyFailed = false;
  private counters: { disconnected: number | null; replacements: number | null } | null = null;

  constructor(private readonly rpc: PosHealthRpc, private readonly profile: VergeChainProfile,
    private readonly store: PosHealthStore | null, private readonly warn: (message: string) => void,
    private readonly clock = Date.now) {}

  start(): void {
    if (this.started) { return; }
    this.started = true;
    const run = (): void => {
      this.poll().then(() => {
        const delay = this.failures ? Math.min(maxBackoffMs, pollMs * 2 ** Math.min(this.failures, 3)) : pollMs;
        setTimeout(run, delay).unref();
      }).catch(() => this.warn('Verge PoS health scheduler failed'));
    };
    run();
  }

  /** @asyncSafe Collection handles RPC and storage exceptions internally. */
  poll(): Promise<void> {
    if (!this.pending) { this.pending = this.collect().finally(() => { this.pending = undefined; }); }
    return this.pending;
  }

  view(range: PosRange) {
    return {
      reading: this.latest, stale: !this.latest || this.failed || this.clock() - this.latest.observedAt > staleMs,
      historyAvailable: this.historyAvailable, history: this.historyAvailable ? this.histories[range] ?? [] : [],
      nodeCounterChange: this.counters,
    };
  }

  /** @asyncUnsafe The retained anchors describe one chain, so canonical membership is monotone by height. */
  private async canonicalCut(height: number, tipHash: string): Promise<number | null> {
    const store = this.store;
    const anchor = store?.tip();
    if (!store || !anchor) { return null; }
    /** @asyncUnsafe RPC failure aborts reconciliation. */
    const canonical = async (point: { height: number; hash: string }): Promise<boolean> =>
      point.height <= height && (point.height === height ? tipHash : await this.rpc.getBlockHash(point.height)) === point.hash;
    if (await canonical(anchor)) { return null; }
    const anchors = store.anchors();
    let low = 0;
    let high = anchors.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (await canonical(anchors[middle])) { low = middle + 1; }
      else { high = middle; }
    }
    return low ? anchors[low - 1].height : -1;
  }

  private markHistoryUnavailable(): void {
    if (!this.historyFailed) { this.warn('Verge PoS history temporarily unavailable'); }
    this.historyAvailable = false;
    this.historyFailed = true;
  }

  /** @asyncSafe Collection failures are surfaced as stale cache state. */
  private async collect(): Promise<void> {
    try {
      const reading = await readPosHealth(this.rpc, this.profile, this.clock());
      let cutAbove: number | null = null;
      let store = this.store;
      try { cutAbove = await this.canonicalCut(reading.height, reading.hash); }
      catch { this.markHistoryUnavailable(); store = null; }
      if (await this.rpc.getBestBlockHash() !== reading.hash) { throw new Error('PoS tip changed during collection'); }

      const before = this.latest?.observation?.counters ?? null;
      const after = reading.observation?.counters ?? null;
      this.counters = before && after ? {
        disconnected: counterDelta(before, after, 'disconnected'),
        replacements: counterDelta(before, after, 'replacements'),
      } : null;
      this.latest = reading;
      this.failed = false;
      this.failures = 0;
      if (store) {
        const minute = Math.floor(reading.observedAt / 60000);
        if (this.storedMinute !== minute || cutAbove !== null || !this.historyAvailable) {
          const sample = reading.phase === 'pos' && reading.chain && reading.observation && !reading.syncing
            ? reading as PosSummary : null;
          try {
            const repository = store;
            repository.write(minute, cutAbove, sample);
            this.histories = Object.fromEntries((Object.keys(ranges) as PosRange[])
              .map(range => [range, repository.history(minute, range)]));
            this.storedMinute = minute;
            this.historyAvailable = true;
            this.historyFailed = false;
          } catch { this.markHistoryUnavailable(); }
        }
      }
    } catch {
      if (!this.failed) { this.warn('Verge PoS health refresh failed'); }
      this.failed = true;
      this.historyAvailable = false;
      this.failures++;
    }
  }
}
