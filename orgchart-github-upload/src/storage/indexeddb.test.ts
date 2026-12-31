import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import { addSubordinate, deleteRole, opFromData } from '../model/commands';
import { applyOp, makeUndoOp } from '../model/ops';
import { testContext } from '../model/testutil';
import { createIndexedDBStorage } from './indexeddb';
import { defaultViewState } from './types';

describe('IndexedDB storage', () => {
  it('persists a chart through its operation log and keeps charts separate', async () => {
    const ctx = testContext();
    const store = createIndexedDBStorage('test-db-1');
    let data = buildSampleChart(ctx);
    await store.charts.appendOps(data.chart.id, [opFromData(data, ctx)]);

    const other = buildSampleChart(ctx);
    await store.charts.appendOps(other.chart.id, [opFromData(other, ctx)]);

    const ceo = Object.values(data.roles).find((r) => !r.managerId)!;
    const add = addSubordinate(data, ctx, ceo.id, { title: 'Chief Legal Officer' });
    data = applyOp(data, add.op);
    const del = deleteRole(data, ctx, Object.values(data.roles).find((r) => r.title === 'VP Marketing')!.id, 'branch')!;
    data = applyOp(data, del);
    const undo = makeUndoOp(del, ctx);
    data = applyOp(data, undo);
    await store.charts.appendOps(data.chart.id, [add.op, del, undo]);

    const loaded = await store.charts.loadChart(data.chart.id);
    expect(loaded!.roles).toEqual(data.roles);
    expect(loaded!.people).toEqual(data.people);
    expect(loaded!.departments).toEqual(data.departments);

    const ops = await store.charts.listOps(data.chart.id);
    expect(ops.map((o) => o.seq)).toEqual([1, 2, 3, 4]);
    expect(ops.map((o) => o.type)).toEqual(['createChart', 'addRole', 'deleteRole', 'undo']);
    expect((await store.charts.listCharts()).length).toBe(2);

    await store.charts.deleteChart(other.chart.id);
    expect(await store.charts.loadChart(other.chart.id)).toBeNull();
    expect((await store.charts.loadChart(data.chart.id))!.roles).toEqual(data.roles);
  });

  it('stores view state per user and chart', async () => {
    const store = createIndexedDBStorage('test-db-2');
    await store.views.put({ ...defaultViewState('u1', 'c1'), collapsed: ['x'] });
    await store.views.put({ ...defaultViewState('u2', 'c1'), collapsed: ['y'] });
    expect((await store.views.get('u1', 'c1'))!.collapsed).toEqual(['x']);
    expect((await store.views.get('u2', 'c1'))!.collapsed).toEqual(['y']);
    expect(await store.views.get('u1', 'c2')).toBeNull();
  });
});
