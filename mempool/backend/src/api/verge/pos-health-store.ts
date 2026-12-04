import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PosSummary } from './pos-health';

export const retentionMinutes = 7 * 24 * 60;
export const ranges = { '1h': [60, 1], '24h': [1440, 5], '7d': [retentionMinutes, 30] } as const;
export type PosRange = keyof typeof ranges;

export interface HistoryPoint {
  time: number;
  interval: number | null;
  occupancy: number | null;
  tipAge: number | null;
  finalityLag: number | null;
  participation: number | null;
  bondCount: number | null;
  eligibleCount: number | null;
}

type Binding = string | number;
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: Binding[]): unknown[];
    get(...params: Binding[]): unknown;
    run(...params: Binding[]): void;
  };
  close(): void;
}

export const posHealthMigrations = [
  `CREATE TABLE verge_pos_chain (
    network TEXT NOT NULL, minute INTEGER NOT NULL, height INTEGER NOT NULL, hash TEXT NOT NULL,
    payload TEXT NOT NULL, PRIMARY KEY (network, minute)
  );
  CREATE INDEX verge_pos_chain_height ON verge_pos_chain (network, height);
  CREATE TABLE verge_pos_observations (
    network TEXT NOT NULL, minute INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (network, minute)
  );`,
];

/** Dedicated to Verge statistics, including deployments with the main SQL database disabled. */
export class PosHealthStore {
  private readonly db: Sqlite;

  constructor(file: string, private readonly network: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o750 });
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => Sqlite };
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout = 1000');
      this.transaction(() => {
        this.db.exec('CREATE TABLE IF NOT EXISTS verge_pos_schema (version INTEGER PRIMARY KEY)');
        const row = this.db.prepare('SELECT MAX(version) AS version FROM verge_pos_schema').get() as { version: number | null };
        const version = row.version ?? 0;
        if (version > posHealthMigrations.length) { throw new Error('Unsupported Verge PoS history schema'); }
        for (let i = version; i < posHealthMigrations.length; i++) {
          this.db.exec(posHealthMigrations[i]);
          this.db.prepare('INSERT INTO verge_pos_schema VALUES (?)').run(i + 1);
        }
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction(action: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try { action(); this.db.exec('COMMIT'); }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  tip(): { height: number; hash: string } | undefined {
    return this.db.prepare('SELECT height, hash FROM verge_pos_chain WHERE network = ? ORDER BY height DESC LIMIT 1')
      .get(this.network) as ReturnType<PosHealthStore['tip']>;
  }

  anchors(): { height: number; hash: string }[] {
    return this.db.prepare('SELECT DISTINCT height, hash FROM verge_pos_chain WHERE network = ? ORDER BY height')
      .all(this.network) as ReturnType<PosHealthStore['anchors']>;
  }

  write(minute: number, cutAbove: number | null, sample: PosSummary | null): void {
    this.transaction(() => {
      if (cutAbove !== null) {
        this.db.prepare('DELETE FROM verge_pos_chain WHERE network = ? AND height > ?').run(this.network, cutAbove);
      }
      if (sample) {
        this.db.prepare('INSERT OR REPLACE INTO verge_pos_chain VALUES (?, ?, ?, ?, ?)')
          .run(this.network, minute, sample.height, sample.hash, JSON.stringify(sample.chain));
        this.db.prepare('INSERT OR REPLACE INTO verge_pos_observations VALUES (?, ?, ?)')
          .run(this.network, minute, JSON.stringify(sample.observation));
      }
      this.db.prepare('DELETE FROM verge_pos_chain WHERE network = ? AND minute <= ?').run(this.network, minute - retentionMinutes);
      this.db.prepare('DELETE FROM verge_pos_observations WHERE network = ? AND minute <= ?').run(this.network, minute - retentionMinutes);
    });
  }

  history(minute: number, range: PosRange): HistoryPoint[] {
    const [length, step] = ranges[range];
    const first = Math.floor((minute - length + 1) / step) * step;
    const rows = <T>(table: 'verge_pos_chain' | 'verge_pos_observations'): Map<number, { minute: number; payload: T }> => {
      const data = this.db.prepare(`SELECT minute, payload FROM ${table} WHERE network = ? AND minute > ? AND minute <= ? ORDER BY minute`)
        .all(this.network, minute - length, minute) as { minute: number; payload: string }[];
      return new Map(data.map(row => [Math.floor(row.minute / step) * step,
        { minute: row.minute, payload: JSON.parse(row.payload) as T }]));
    };
    const chain = rows<PosSummary['chain']>('verge_pos_chain');
    const observed = rows<PosSummary['observation']>('verge_pos_observations');
    const available = [...chain.keys(), ...observed.keys()];
    if (!available.length) { return []; }
    const start = Math.max(first, Math.min(...available));
    return Array.from({ length: Math.floor((minute - start) / step) + 1 }, (_, i) => {
      const bucket = start + i * step;
      const chainSample = chain.get(bucket);
      const wallSample = observed.get(bucket);
      return {
        time: Math.max(chainSample?.minute ?? bucket, wallSample?.minute ?? bucket) * 60000,
        interval: chainSample?.payload.interval ?? null,
        participation: chainSample?.payload.voting?.participation ?? null,
        bondCount: chainSample?.payload.bonds.total.count ?? null,
        eligibleCount: chainSample?.payload.bonds.eligible.count ?? null,
        occupancy: wallSample?.payload.occupancy ?? null,
        tipAge: wallSample?.payload.tipAge ?? null,
        finalityLag: wallSample?.payload.finalityLag ?? null,
      };
    });
  }

  close(): void { this.db.close(); }
}
