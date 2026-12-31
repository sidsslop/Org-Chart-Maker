import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import { addDepartment, addSubordinate, deleteDepartment, emptyChartData, setDepartmentOnBranch, updateDepartment } from './commands';
import { applyOp, makeUndoOp } from './ops';
import { buildTreeIndex, departmentColor, departmentLabel, departmentTree, descendantIds } from './queries';
import { testContext } from './testutil';

const ctx = testContext();
const find = (data: ReturnType<typeof buildSampleChart>, title: string) => Object.values(data.roles).find((r) => r.title === title)!;

describe('department propagation', () => {
  it('sets the department on a role and everyone beneath it, and nobody else', () => {
    let data = buildSampleChart(ctx);
    const { op, departmentId } = addDepartment(data, ctx, 'Revenue');
    data = applyOp(data, op);
    const sales = find(data, 'VP Sales');
    const branch = new Set([sales.id, ...descendantIds(buildTreeIndex(data), sales.id)]);
    const before = data;
    data = applyOp(data, setDepartmentOnBranch(data, ctx, sales.id, departmentId)!);

    for (const r of Object.values(data.roles)) {
      if (branch.has(r.id)) expect(r.departmentId).toBe(departmentId);
      else expect(r.departmentId).toBe(before.roles[r.id].departmentId);
    }
    expect(branch.size).toBeGreaterThan(5);
  });

  it('only touches roles whose department actually changes', () => {
    let data = buildSampleChart(ctx);
    const lead = find(data, 'Talent Acquisition Lead');
    const op = setDepartmentOnBranch(data, ctx, lead.id, lead.departmentId);
    expect(op).toBeNull(); // whole branch already in that department
    const people = find(data, 'VP People');
    const op2 = setDepartmentOnBranch(data, ctx, people.id, lead.departmentId)!;
    // VP People, HR BP, People Ops Specialist change; Recruiter/TA Lead already Recruiting
    expect(op2.patches.map((p) => (p.after as { title: string }).title).sort()).toEqual(
      ['HR Business Partner, Engineering', 'People Operations Specialist', 'VP People'].sort(),
    );
    data = applyOp(data, op2);
  });

  it('is undone as a single step', () => {
    const data = buildSampleChart(ctx);
    const ceo = Object.values(data.roles).find((r) => !r.managerId)!;
    const op = setDepartmentOnBranch(data, ctx, ceo.id, null)!;
    const after = applyOp(data, op);
    expect(Object.values(after.roles).every((r) => r.departmentId === null)).toBe(true);
    expect(applyOp(after, makeUndoOp(op, ctx))).toEqual(data);
  });

  it('lets a role sit in one department while reporting into another', () => {
    const data = buildSampleChart(ctx);
    const sec = find(data, 'Security Engineer');
    const cto = find(data, 'Chief Technology Officer');
    expect(sec.managerId).toBe(cto.id);
    expect(departmentLabel(data, sec.departmentId)).toBe('Operations › IT');
    expect(departmentLabel(data, cto.departmentId)).toBe('Engineering');
  });
});

describe('department tree', () => {
  it('supports any depth; colour comes from the top-level department', () => {
    let data = emptyChartData('T', ctx);
    const eng = addDepartment(data, ctx, 'Engineering');
    data = applyOp(data, eng.op);
    const pe = addDepartment(data, ctx, 'Product Eng', eng.departmentId);
    data = applyOp(data, pe.op);
    const web = addDepartment(data, ctx, 'Web', pe.departmentId);
    data = applyOp(data, web.op);
    const fe = addDepartment(data, ctx, 'Frontend Platform', web.departmentId);
    data = applyOp(data, fe.op);
    expect(departmentLabel(data, fe.departmentId)).toBe('Engineering › Product Eng › Web › Frontend Platform');
    expect(departmentColor(data, fe.departmentId)).toBe(data.departments[eng.departmentId].color);
    expect(departmentTree(data).map((d) => d.depth)).toEqual([0, 1, 2, 3]);
  });

  it('gives top-level departments distinct colours', () => {
    let data = emptyChartData('T', ctx);
    for (let i = 0; i < 15; i++) data = applyOp(data, addDepartment(data, ctx, `D${i}`).op);
    const colours = Object.values(data.departments).map((d) => d.color);
    expect(new Set(colours).size).toBe(15);
  });

  it('rejects duplicates and cycles', () => {
    let data = emptyChartData('T', ctx);
    const a = addDepartment(data, ctx, 'A');
    data = applyOp(data, a.op);
    const b = addDepartment(data, ctx, 'B', a.departmentId);
    data = applyOp(data, b.op);
    expect(() => addDepartment(data, ctx, 'a')).toThrow();
    expect(() => updateDepartment(data, ctx, a.departmentId, { parentId: b.departmentId })).toThrow();
  });

  it('deleting a department moves its roles and sub-departments up to its parent', () => {
    let data = emptyChartData('T', ctx);
    const a = addDepartment(data, ctx, 'A');
    data = applyOp(data, a.op);
    const b = addDepartment(data, ctx, 'B', a.departmentId);
    data = applyOp(data, b.op);
    const c = addDepartment(data, ctx, 'C', b.departmentId);
    data = applyOp(data, c.op);
    const role = addSubordinate(data, ctx, null, { departmentId: b.departmentId });
    data = applyOp(data, role.op);
    data = applyOp(data, deleteDepartment(data, ctx, b.departmentId)!);
    expect(data.roles[role.roleId].departmentId).toBe(a.departmentId);
    expect(data.departments[c.departmentId].parentId).toBe(a.departmentId);
  });
});
