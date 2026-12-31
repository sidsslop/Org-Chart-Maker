import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import { addDepartment, addSubordinate, assignPerson, deleteRole, moveRole, restoreState, setDepartmentOnBranch, setHeadcount, updateRole, vacateSeat } from './commands';
import { diffCharts } from './diff';
import { applyOp, makeUndoOp, type Operation } from './ops';
import { testContext } from './testutil';
import type { ChartData } from './types';

const ctx = testContext();
const find = (d: ChartData, t: string) => Object.values(d.roles).find((r) => r.title === t)!;

function edited() {
  const before = buildSampleChart(ctx);
  let d = before;
  const go = (op: Operation | null) => (d = op ? applyOp(d, op) : d);
  const added = addSubordinate(d, ctx, find(d, 'Chief Executive Officer').id, { title: 'Chief Legal Officer' });
  go(added.op);
  go(moveRole(d, ctx, find(d, 'QA Lead').id, find(d, 'Engineering Manager, Platform').id));
  const devops = find(d, 'DevOps Engineer');
  go(assignPerson(d, ctx, devops.id, devops.seats[0].id, { name: 'New Hire' }));
  const cfo = find(d, 'Chief Financial Officer');
  go(vacateSeat(d, ctx, cfo.id, cfo.seats[0].id));
  const legal = addDepartment(d, ctx, 'Legal');
  go(legal.op);
  go(setDepartmentOnBranch(d, ctx, added.roleId, legal.departmentId));
  go(setDepartmentOnBranch(d, ctx, find(d, 'Security Engineer').id, find(d, 'Chief Technology Officer').departmentId));
  go(deleteRole(d, ctx, find(d, 'Office Manager').id, 'branch'));
  go(updateRole(d, ctx, find(d, 'VP Sales').id, { title: 'Chief Revenue Officer' }));
  go(setHeadcount(d, ctx, find(d, 'Recruiter').id, 5));
  return { before, after: d, addedId: added.roleId };
}

describe('version comparison', () => {
  it('finds each kind of change', () => {
    const { before, after, addedId } = edited();
    const diff = diffCharts(before, after);
    const titles = (k: keyof typeof diff.byKind) => diff.byKind[k].map((c) => c.title);
    expect(titles('added')).toEqual(['Chief Legal Officer']);
    expect(titles('removed')).toEqual(['Office Manager']);
    expect(titles('moved')).toEqual(['QA Lead']);
    expect(diff.byKind.moved[0]).toMatchObject({ before: 'Chief Technology Officer', after: 'Engineering Manager, Platform' });
    expect(titles('filled')).toEqual(['DevOps Engineer']);
    expect(diff.byKind.filled[0].after).toBe('New Hire');
    expect(titles('vacated')).toEqual(['Chief Financial Officer']);
    expect(diff.byKind.vacated[0].before).toBe('David Okafor');
    // The new role's department isn't a "change" (the role is new); Security Engineer's is.
    expect(titles('department')).toEqual(['Security Engineer']);
    expect(diff.byKind.department[0]).toMatchObject({ before: 'Operations › IT', after: 'Engineering' });
    expect(titles('retitled')).toEqual(['Chief Revenue Officer']);
    expect(titles('headcount')).toEqual(['Recruiter']);
    expect(diff.byRole.get(addedId)).toEqual(['added']);
  });

  it('finds nothing between identical versions', () => {
    const d = buildSampleChart(ctx);
    expect(diffCharts(d, d).changes).toEqual([]);
  });

  it('is symmetric for added/removed and filled/vacated', () => {
    const { before, after } = edited();
    const back = diffCharts(after, before);
    expect(back.byKind.added.map((c) => c.title)).toEqual(['Office Manager']);
    expect(back.byKind.removed.map((c) => c.title)).toEqual(['Chief Legal Officer']);
    expect(back.byKind.filled.map((c) => c.title)).toEqual(['Chief Financial Officer']);
    expect(back.byKind.vacated.map((c) => c.title)).toEqual(['DevOps Engineer']);
  });

  it('reports a person replaced in a seat', () => {
    const before = buildSampleChart(ctx);
    const cfo = find(before, 'Chief Financial Officer');
    let d = applyOp(before, vacateSeat(before, ctx, cfo.id, cfo.seats[0].id)!);
    d = applyOp(d, assignPerson(d, ctx, cfo.id, cfo.seats[0].id, { name: 'Jo Smith' })!);
    const diff = diffCharts(before, d);
    expect(diff.byKind.reassigned[0]).toMatchObject({ before: 'David Okafor', after: 'Jo Smith' });
    expect(diff.byKind.filled).toEqual([]);
    expect(diff.byKind.vacated).toEqual([]);
  });
});

describe('snapshot restore', () => {
  it('restores a snapshot exactly, as one undoable operation', () => {
    const { before, after } = edited();
    const op = restoreState(after, ctx, before, 'Restored')!;
    const restored = applyOp(after, op);
    expect(restored.roles).toEqual(before.roles);
    expect(restored.people).toEqual(before.people);
    expect(restored.departments).toEqual(before.departments);
    expect(diffCharts(before, restored).changes).toEqual([]);
    const undone = applyOp(restored, makeUndoOp(op, ctx));
    expect(undone.roles).toEqual(after.roles);
  });

  it('returns null when there is nothing to restore', () => {
    const d = buildSampleChart(ctx);
    expect(restoreState(d, ctx, d, 'x')).toBeNull();
  });
});
