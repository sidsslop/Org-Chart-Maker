// IndexedDB implementation of the storage interfaces. Records are stored one
// per row (not one blob per chart) so the layout mirrors what a server API
// would expose, and writes stay small.

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Operation } from '../model/ops';
import { normalizeChartData, type Chart, type ChartData, type Department, type ID, type Person, type Role, type Shift } from '../model/types';
import type { ChartRepository, PrefsRepository, Snapshot, SnapshotSummary, Storage, StoredOperation, ViewState, ViewStateRepository } from './types';

interface OrgDB extends DBSchema {
  charts: { key: string; value: Chart };
  roles: { key: string; value: Role; indexes: { chartId: string } };
  people: { key: string; value: Person; indexes: { chartId: string } };
  departments: { key: string; value: Department; indexes: { chartId: string } };
  shifts: { key: string; value: Shift; indexes: { chartId: string } };
  ops: { key: [string, number]; value: StoredOperation };
  snapshots: { key: string; value: Snapshot; indexes: { chartId: string } };
  views: { key: [string, string]; value: ViewState };
  prefs: { key: [string, string]; value: { userId: string; key: string; value: unknown } };
}

const DB_NAME = 'orgchart';
const VERSION = 2;

export function openOrgDB(name = DB_NAME): Promise<IDBPDatabase<OrgDB>> {
  return openDB<OrgDB>(name, VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 2) db.createObjectStore('shifts', { keyPath: 'id' }).createIndex('chartId', 'chartId');
      if (oldVersion >= 1) return;
      db.createObjectStore('charts', { keyPath: 'id' });
      db.createObjectStore('roles', { keyPath: 'id' }).createIndex('chartId', 'chartId');
      db.createObjectStore('people', { keyPath: 'id' }).createIndex('chartId', 'chartId');
      db.createObjectStore('departments', { keyPath: 'id' }).createIndex('chartId', 'chartId');
      db.createObjectStore('ops', { keyPath: ['chartId', 'seq'] });
      db.createObjectStore('snapshots', { keyPath: 'id' }).createIndex('chartId', 'chartId');
      db.createObjectStore('views', { keyPath: ['userId', 'chartId'] });
      db.createObjectStore('prefs', { keyPath: ['userId', 'key'] });
    },
  });
}

const STORE_OF = { role: 'roles', person: 'people', department: 'departments', shift: 'shifts', chart: 'charts' } as const;

class IdbChartRepository implements ChartRepository {
  private db: Promise<IDBPDatabase<OrgDB>>;
  constructor(db: Promise<IDBPDatabase<OrgDB>>) {
    this.db = db;
  }

  async listCharts() {
    const all = await (await this.db).getAll('charts');
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async loadChart(chartId: ID): Promise<ChartData | null> {
    const db = await this.db;
    const chart = await db.get('charts', chartId);
    if (!chart) return null;
    const [roles, people, departments, shifts] = await Promise.all([
      db.getAllFromIndex('roles', 'chartId', chartId),
      db.getAllFromIndex('people', 'chartId', chartId),
      db.getAllFromIndex('departments', 'chartId', chartId),
      db.getAllFromIndex('shifts', 'chartId', chartId),
    ]);
    const byId = <T extends { id: ID }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));
    return { chart, roles: byId(roles), people: byId(people), departments: byId(departments), shifts: byId(shifts) };
  }

  async appendOps(chartId: ID, ops: Operation[]) {
    if (!ops.length) return;
    const db = await this.db;
    const tx = db.transaction(['charts', 'roles', 'people', 'departments', 'shifts', 'ops'], 'readwrite');
    const opStore = tx.objectStore('ops');
    const lastCursor = await opStore.openCursor(IDBKeyRange.bound([chartId, -Infinity], [chartId, Infinity]), 'prev');
    let seq = lastCursor ? lastCursor.value.seq : 0;
    for (const op of ops) {
      for (const p of op.patches) {
        const store = tx.objectStore(STORE_OF[p.kind]);
        if (p.after) await store.put(p.after as never);
        else await store.delete(p.id);
      }
      await opStore.put({ ...op, chartId, seq: ++seq });
    }
    // Touch the chart so "recently edited" sorting works.
    const chart = await tx.objectStore('charts').get(chartId);
    if (chart) await tx.objectStore('charts').put({ ...chart, updatedAt: ops[ops.length - 1].at });
    await tx.done;
  }

  async listOps(chartId: ID, fromSeq = 1) {
    return (await this.db).getAll('ops', IDBKeyRange.bound([chartId, fromSeq], [chartId, Infinity]));
  }

  async deleteChart(chartId: ID) {
    const db = await this.db;
    const tx = db.transaction(['charts', 'roles', 'people', 'departments', 'shifts', 'ops', 'snapshots', 'views'], 'readwrite');
    await tx.objectStore('charts').delete(chartId);
    for (const s of ['roles', 'people', 'departments', 'shifts', 'snapshots'] as const) {
      const keys = await tx.objectStore(s).index('chartId').getAllKeys(chartId);
      for (const k of keys) await tx.objectStore(s).delete(k);
    }
    await tx.objectStore('ops').delete(IDBKeyRange.bound([chartId, -Infinity], [chartId, Infinity]));
    let cur = await tx.objectStore('views').openCursor();
    while (cur) {
      if (cur.value.chartId === chartId) await cur.delete();
      cur = await cur.continue();
    }
    await tx.done;
  }

  async saveSnapshot(s: Snapshot) {
    await (await this.db).put('snapshots', s);
  }
  async listSnapshots(chartId: ID): Promise<SnapshotSummary[]> {
    const all = await (await this.db).getAllFromIndex('snapshots', 'chartId', chartId);
    return all.map(({ data: _data, ...rest }) => rest).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async getSnapshot(id: ID) {
    const s = await (await this.db).get('snapshots', id);
    return s ? { ...s, data: normalizeChartData(s.data) } : null;
  }
  async deleteSnapshot(id: ID) {
    await (await this.db).delete('snapshots', id);
  }
}

class IdbViewStateRepository implements ViewStateRepository {
  private db: Promise<IDBPDatabase<OrgDB>>;
  constructor(db: Promise<IDBPDatabase<OrgDB>>) {
    this.db = db;
  }
  async get(userId: string, chartId: ID) {
    return (await (await this.db).get('views', [userId, chartId])) ?? null;
  }
  async put(v: ViewState) {
    await (await this.db).put('views', v);
  }
}

class IdbPrefsRepository implements PrefsRepository {
  private db: Promise<IDBPDatabase<OrgDB>>;
  constructor(db: Promise<IDBPDatabase<OrgDB>>) {
    this.db = db;
  }
  async get<T>(userId: string, key: string) {
    const row = await (await this.db).get('prefs', [userId, key]);
    return (row?.value as T) ?? null;
  }
  async set<T>(userId: string, key: string, value: T) {
    await (await this.db).put('prefs', { userId, key, value });
  }
}

export function createIndexedDBStorage(dbName?: string): Storage {
  const db = openOrgDB(dbName);
  return { charts: new IdbChartRepository(db), views: new IdbViewStateRepository(db), prefs: new IdbPrefsRepository(db) };
}
