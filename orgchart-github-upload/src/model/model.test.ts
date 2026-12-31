import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import {
  CommandError,
  addPeer,
  addSubordinate,
  assignExistingPerson,
  assignPerson,
  deleteRole,
  emptyChartData,
  moveRole,
  opFromData,
  setHeadcount,
  updateRole,
  vacateSeat,
} from './commands';
import { applyOp, invertPatches, makeRedoOp, makeUndoOp, type Operation } from './ops';
import { buildTreeIndex, childrenOf, computeBranchStats, descendantIds, roleSeatCounts } from './queries';
import { testContext } from './testutil';
import type { ChartData } from './types';

const ctx = testContext();

function chartWithCeo() {
  let data = emptyChartData('Test', ctx);
  const a = addSubordinate(data, ctx, null, { title: 'CEO' });
  data = applyOp(data, a.op);
  return { data, ceo: a.roleId };
}

const titles = (data: ChartData, mgr: string | null) => childrenOf(buildTreeIndex(data), mgr).map((r) => r.title);

describe('roles', () => {
  it('adds subordinates in order and peers right after their sibling', () => {
    let { data, ceo } = chartWithCeo();
    const a = addSubordinate(data, ctx, ceo, { title: 'A' });
    data = applyOp(data, a.op);
    data = applyOp(data, addSubordinate(data, ctx, ceo, { title: 'C' }).op);
    data = applyOp(data, addPeer(data, ctx, a.roleId, { title: 'B' }).op);
    expect(titles(data, ceo)).toEqual(['A', 'B', 'C']);
  });

  it('gives every record UUIDs and audit fields', () => {
    const { data, ceo } = chartWithCeo();
    const r = data.roles[ceo];
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.chartId).toBe(data.chart.id);
    expect(r.createdBy).toBe('test-user');
    expect(r.createdAt).toBeTruthy();
    expect(r.seats).toHaveLength(1);
    expect(r.seats[0].personId).toBeNull();
  });

  it('new reports inherit the manager department', () => {
    const data = buildSampleChart(ctx);
    const cfo = Object.values(data.roles).find((r) => r.title === 'Chief Financial Officer')!;
    const { op, roleId } = addSubordinate(data, ctx, cfo.id);
    expect(applyOp(data, op).roles[roleId].departmentId).toBe(cfo.departmentId);
  });

  it('moves a whole branch and refuses cycles', () => {
    let { data, ceo } = chartWithCeo();
    const a = addSubordinate(data, ctx, ceo, { title: 'A' });
    data = applyOp(data, a.op);
    const a1 = addSubordinate(data, ctx, a.roleId, { title: 'A1' });
    data = applyOp(data, a1.op);
    const b = addSubordinate(data, ctx, ceo, { title: 'B' });
    data = applyOp(data, b.op);

    data = applyOp(data, moveRole(data, ctx, a.roleId, b.roleId)!);
    expect(data.roles[a.roleId].managerId).toBe(b.roleId);
    expect(data.roles[a1.roleId].managerId).toBe(a.roleId); // branch came along
    expect(descendantIds(buildTreeIndex(data), b.roleId)).toEqual([a.roleId, a1.roleId]);

    expect(() => moveRole(data, ctx, b.roleId, a1.roleId)).toThrow(CommandError);
    expect(() => moveRole(data, ctx, b.roleId, b.roleId)).toThrow(CommandError);
  });

  it('deletes a branch, or reparents reports to the deleted role’s manager', () => {
    let { data, ceo } = chartWithCeo();
    const a = addSubordinate(data, ctx, ceo, { title: 'A' });
    data = applyOp(data, a.op);
    const a1 = addSubordinate(data, ctx, a.roleId, { title: 'A1' });
    data = applyOp(data, a1.op);
    const a2 = addSubordinate(data, ctx, a.roleId, { title: 'A2' });
    data = applyOp(data, a2.op);
    data = applyOp(data, addSubordinate(data, ctx, ceo, { title: 'Z' }).op);

    const reparented = applyOp(data, deleteRole(data, ctx, a.roleId, 'reparent')!);
    expect(titles(reparented, ceo)).toEqual(['A1', 'A2', 'Z']);

    const branchGone = applyOp(data, deleteRole(data, ctx, a.roleId, 'branch')!);
    expect(Object.keys(branchGone.roles)).toHaveLength(2);
  });

  it('removes dotted lines pointing at a deleted role', () => {
    let { data, ceo } = chartWithCeo();
    const a = addSubordinate(data, ctx, ceo, { title: 'A' });
    data = applyOp(data, a.op);
    const b = addSubordinate(data, ctx, ceo, { title: 'B' });
    data = applyOp(data, b.op);
    data = applyOp(data, updateRole(data, ctx, b.roleId, { dottedManagerIds: [a.roleId] })!);
    data = applyOp(data, deleteRole(data, ctx, a.roleId, 'branch')!);
    expect(data.roles[b.roleId].dottedManagerIds).toEqual([]);
  });

  it('returns null for edits that change nothing', () => {
    const { data, ceo } = chartWithCeo();
    expect(updateRole(data, ctx, ceo, { title: 'CEO' })).toBeNull();
  });
});

describe('seats and people', () => {
  it('tracks filled vs total for multi-headcount roles', () => {
    let { data, ceo } = chartWithCeo();
    const reps = addSubordinate(data, ctx, ceo, { title: 'Sales Rep', headcount: 5 });
    data = applyOp(data, reps.op);
    const seats = data.roles[reps.roleId].seats;
    data = applyOp(data, assignPerson(data, ctx, reps.roleId, seats[0].id, { name: 'Ann' })!);
    data = applyOp(data, assignPerson(data, ctx, reps.roleId, seats[1].id, { name: 'Bob' })!);
    data = applyOp(data, assignPerson(data, ctx, reps.roleId, seats[2].id, { name: 'Cy' })!);
    expect(roleSeatCounts(data.roles[reps.roleId])).toEqual({ filled: 3, vacant: 2, total: 5 });
    const stats = computeBranchStats(data, buildTreeIndex(data)).get(ceo)!;
    expect(stats).toEqual({ filled: 3, vacant: 2, total: 5, roleCount: 1 });
  });

  it('renaming an assigned seat updates the person; empty name vacates', () => {
    let { data, ceo } = chartWithCeo();
    const seat = data.roles[ceo].seats[0].id;
    data = applyOp(data, assignPerson(data, ctx, ceo, seat, { name: 'Ann' })!);
    const pid = data.roles[ceo].seats[0].personId!;
    data = applyOp(data, assignPerson(data, ctx, ceo, seat, { name: 'Ann Lee' })!);
    expect(data.people[pid].name).toBe('Ann Lee');
    data = applyOp(data, assignPerson(data, ctx, ceo, seat, { name: '' })!);
    expect(data.roles[ceo].seats[0].personId).toBeNull();
    expect(data.people[pid]).toBeUndefined(); // orphan removed
    expect(data.roles[ceo].seats[0].vacancy.dateOpened).toBe('2026-01-15');
  });

  it('shrinking headcount only removes vacant seats', () => {
    let { data, ceo } = chartWithCeo();
    data = applyOp(data, setHeadcount(data, ctx, ceo, 3)!);
    const [s1] = data.roles[ceo].seats;
    data = applyOp(data, assignPerson(data, ctx, ceo, s1.id, { name: 'Ann' })!);
    data = applyOp(data, setHeadcount(data, ctx, ceo, 1)!);
    expect(data.roles[ceo].seats.map((s) => s.id)).toEqual([s1.id]);
    data = applyOp(data, setHeadcount(data, ctx, ceo, 2)!);
    const s2 = data.roles[ceo].seats[1];
    data = applyOp(data, assignPerson(data, ctx, ceo, s2.id, { name: 'Bo' })!);
    expect(() => setHeadcount(data, ctx, ceo, 1)).toThrow(/vacant/);
  });

  it('vacating a seat keeps the person if they hold another role', () => {
    let { data, ceo } = chartWithCeo();
    const a = addSubordinate(data, ctx, ceo, { title: 'Interim CTO' });
    data = applyOp(data, a.op);
    data = applyOp(data, assignPerson(data, ctx, ceo, data.roles[ceo].seats[0].id, { name: 'Ann' })!);
    const pid = data.roles[ceo].seats[0].personId!;
    data = applyOp(data, assignExistingPerson(data, ctx, a.roleId, data.roles[a.roleId].seats[0].id, pid)!);
    data = applyOp(data, vacateSeat(data, ctx, ceo, data.roles[ceo].seats[0].id)!);
    expect(data.people[pid]).toBeDefined();
  });
});

describe('operation log: undo / redo / replay', () => {
  function randomHistory() {
    const sample = buildSampleChart(testContext());
    const ops: Operation[] = [];
    let data = sample;
    const push = (op: Operation | null) => {
      if (op) {
        ops.push(op);
        data = applyOp(data, op);
      }
    };
    const roles = Object.values(sample.roles);
    const ceo = roles.find((r) => !r.managerId)!;
    const cfo = roles.find((r) => r.title === 'Chief Financial Officer')!;
    const cto = roles.find((r) => r.title === 'Chief Technology Officer')!;
    push(addSubordinate(data, ctx, ceo.id, { title: 'Chief Legal Officer' }).op);
    push(moveRole(data, ctx, cfo.id, cto.id));
    push(updateRole(data, ctx, cto.id, { title: 'CTO', location: 'Remote' }));
    push(deleteRole(data, ctx, cto.id, 'reparent'));
    return { sample, ops, data };
  }

  it('undoing every op in reverse restores the original state', () => {
    const { sample, ops, data } = randomHistory();
    let cur = data;
    for (const op of ops.slice().reverse()) cur = applyOp(cur, makeUndoOp(op, ctx));
    expect(cur).toEqual(sample);
  });

  it('redo re-applies an undone op', () => {
    const { ops, data } = randomHistory();
    const last = ops[ops.length - 1];
    const undone = applyOp(data, makeUndoOp(last, ctx));
    const redone = applyOp(undone, makeRedoOp(last, ctx));
    expect(redone).toEqual(data);
  });

  it('replaying the log from empty rebuilds the same state', () => {
    const { sample, ops, data } = randomHistory();
    const create = opFromData(sample, ctx);
    const empty = { chart: sample.chart, roles: {}, people: {}, departments: {} } as ChartData;
    const rebuilt = [create, ...ops].reduce(applyOp, empty);
    expect(rebuilt).toEqual(data);
  });

  it('inverting patches twice is the identity', () => {
    const { ops } = randomHistory();
    for (const op of ops) expect(invertPatches(invertPatches(op.patches))).toEqual(op.patches);
  });

  it('applyOp does not mutate its input', () => {
    const { sample } = randomHistory();
    const frozen = JSON.stringify(sample);
    const ceo = Object.values(sample.roles).find((r) => !r.managerId)!;
    applyOp(sample, deleteRole(sample, ctx, ceo.id, 'branch')!);
    expect(JSON.stringify(sample)).toBe(frozen);
  });
});

describe('sample data', () => {
  it('has about 60 roles, a single root, nested departments and dotted lines', () => {
    const data = buildSampleChart(ctx);
    const roles = Object.values(data.roles);
    expect(roles.length).toBeGreaterThanOrEqual(55);
    expect(roles.length).toBeLessThanOrEqual(70);
    expect(roles.filter((r) => !r.managerId)).toHaveLength(1);
    expect(Object.values(data.departments).some((d) => d.parentId && data.departments[d.parentId].parentId)).toBe(true);
    expect(roles.some((r) => r.dottedManagerIds.length)).toBe(true);
  });
});
