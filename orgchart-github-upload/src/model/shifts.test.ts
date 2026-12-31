import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import { buildPage, DEFAULT_FIELDS, rolesCsv } from '../io/exportModel';
import { buildChartFromTable, guessMapping } from '../io/importTable';
import { parseChartFile, toChartFile } from '../io/json';
import { teamRegions } from '../layout/teams';
import { computeLayout } from '../layout/layout';
import { defaultViewState } from '../storage/types';
import { colorSourceDepartment, departmentColorIn, legendEntries, roleColorKey, roleShift, shadeOf } from './coloring';
import * as cmd from './commands';
import { diffCharts } from './diff';
import { applyOp, makeUndoOp, type Operation } from './ops';
import { buildTreeIndex, departmentLabel, searchRoles } from './queries';
import { testContext } from './testutil';
import type { ChartData } from './types';

const ctx = testContext();
const find = (d: ChartData, t: string) => Object.values(d.roles).find((r) => r.title === t)!;
const dept = (d: ChartData, name: string) => Object.values(d.departments).find((x) => x.name === name)!;
const apply = (d: ChartData, op: Operation | null) => (op ? applyOp(d, op) : d);

describe('sub-department colours', () => {
  it('uses the top-level colour until a sub-department is given its own', () => {
    let d = buildSampleChart(ctx);
    const ops = dept(d, 'Operations');
    const cs = dept(d, 'Customer Support');
    expect(departmentColorIn(d, cs.id, 'department')).toBe(ops.color);
    d = apply(d, cmd.setDepartmentOwnColor(d, ctx, cs.id, true));
    const own = d.departments[cs.id].color;
    expect(own).not.toBe(ops.color);
    expect(departmentColorIn(d, cs.id, 'department')).toBe(own);
    expect(colorSourceDepartment(d, cs.id)?.id).toBe(cs.id);
    // Sibling still uses the parent colour.
    expect(departmentColorIn(d, dept(d, 'IT').id, 'department')).toBe(ops.color);
    // A role in the sub-department now shows (and is listed under) its colour.
    const agent = find(d, 'Support Agent');
    expect(roleColorKey(d, agent, 'department')).toMatchObject({ key: cs.id, color: own });
    expect(legendEntries(d, 'department').map((e) => e.label)).toContain('Operations › Customer Support');
    // Turning it off goes back to the parent's colour.
    d = apply(d, cmd.setDepartmentOwnColor(d, ctx, cs.id, false));
    expect(departmentColorIn(d, cs.id, 'department')).toBe(ops.color);
  });

  it('cannot toggle own colour on a top-level department', () => {
    const d = buildSampleChart(ctx);
    expect(() => cmd.setDepartmentOwnColor(d, ctx, dept(d, 'Sales').id, true)).toThrow();
  });

  it('gives every sub-department a distinct shade in sub-department mode', () => {
    const d = buildSampleChart(ctx);
    const eng = dept(d, 'Engineering');
    const subs = Object.values(d.departments).filter((x) => x.parentId === eng.id);
    const colors = subs.map((x) => departmentColorIn(d, x.id, 'subdepartment'));
    expect(new Set(colors).size).toBe(subs.length);
    expect(colors).not.toContain(eng.color);
    expect(shadeOf('#2f6fdb', 0)).toMatch(/^#[0-9a-f]{6}$/);
    // Legend lists parents as headings so the hierarchy is clear.
    const entries = legendEntries(d, 'subdepartment');
    const pe = entries.find((e) => e.label === 'Engineering › Product Engineering')!;
    expect(pe.heading).toBe(true);
    const labels = entries.map((e) => e.label);
    expect(labels.indexOf('Engineering › Product Engineering')).toBeLessThan(labels.indexOf('Engineering › Product Engineering › Web'));
  });
});

describe('shifts', () => {
  it('sample chart has Day and Night shifts on support seats', () => {
    const d = buildSampleChart(ctx);
    expect(Object.values(d.shifts).map((s) => s.name)).toEqual(['Day', 'Night']);
    expect(roleShift(d, find(d, 'Support Agent'))).toBe('mixed');
    expect(roleShift(d, find(d, 'Support Team Lead'))).toBe(Object.values(d.shifts)[0].id);
    expect(roleShift(d, find(d, 'Chief Executive Officer'))).toBeNull();
  });

  it('adds, renames, recolours, reorders and deletes shifts', () => {
    let d = buildSampleChart(ctx);
    const { op, shiftId } = cmd.addShift(d, ctx, 'Weekend');
    d = apply(d, op);
    expect(() => cmd.addShift(d, ctx, 'weekend')).toThrow(/already exists/);
    d = apply(d, cmd.updateShift(d, ctx, shiftId, { name: 'Weekends', color: '#123456' }));
    expect(d.shifts[shiftId]).toMatchObject({ name: 'Weekends', color: '#123456' });
    d = apply(d, cmd.moveShift(d, ctx, shiftId, -1));
    expect(Object.values(d.shifts).sort((a, b) => a.order - b.order).map((s) => s.name)).toEqual(['Day', 'Weekends', 'Night']);
    // Deleting a shift clears it from seats.
    const night = Object.values(d.shifts).find((s) => s.name === 'Night')!;
    d = apply(d, cmd.deleteShift(d, ctx, night.id));
    expect(d.shifts[night.id]).toBeUndefined();
    expect(Object.values(d.roles).some((r) => r.seats.some((s) => s.shiftId === night.id))).toBe(false);
  });

  it('sets a shift for whole roles or single seats, and new seats inherit it', () => {
    let d = buildSampleChart(ctx);
    const day = Object.values(d.shifts)[0].id;
    const night = Object.values(d.shifts)[1].id;
    const rec = find(d, 'Recruiter');
    d = apply(d, cmd.setRolesShift(d, ctx, [rec.id], night));
    expect(roleShift(d, d.roles[rec.id])).toBe(night);
    d = apply(d, cmd.setSeatShift(d, ctx, rec.id, rec.seats[0].id, day));
    expect(roleShift(d, d.roles[rec.id])).toBe('mixed');
    // Bulk, then headcount growth inherits the shared shift.
    d = apply(d, cmd.setRolesShift(d, ctx, [rec.id, find(d, 'Office Manager').id], day));
    d = apply(d, cmd.setHeadcount(d, ctx, rec.id, 5));
    expect(d.roles[rec.id].seats.every((s) => s.shiftId === day)).toBe(true);
    // Search finds roles by shift name.
    expect(searchRoles(d, buildTreeIndex(d), 'night').map((id) => d.roles[id].title)).toContain('Support Agent');
  });

  it('colours by the most common shift and counts seats per shift', () => {
    const d = buildSampleChart(ctx);
    const agent = find(d, 'Support Agent');
    expect(roleColorKey(d, agent, 'shift').label).toBe('Day');
    const entries = legendEntries(d, 'shift');
    expect(entries.map((e) => [e.label, e.count])).toEqual([
      ['Day', 5],
      ['Night', 4],
      ['No shift', expect.any(Number)],
    ]);
  });
});

describe('converting repeated sub-departments into a shift', () => {
  function withShiftDepartments() {
    let d = buildSampleChart(ctx);
    const support = dept(d, 'Customer Support');
    const it = dept(d, 'IT');
    const a1 = cmd.addDepartment(d, ctx, 'Shift A', support.id);
    d = apply(d, a1.op);
    const a2 = cmd.addDepartment(d, ctx, 'Shift A', it.id);
    d = apply(d, a2.op);
    const b1 = cmd.addDepartment(d, ctx, 'Shift B', support.id);
    d = apply(d, b1.op);
    // A nested team inside one of them.
    const team = cmd.addDepartment(d, ctx, 'Escalations', a1.departmentId);
    d = apply(d, team.op);
    d = apply(d, cmd.updateRole(d, ctx, find(d, 'Support Agent, Tier 2').id, { departmentId: a1.departmentId }));
    d = apply(d, cmd.updateRole(d, ctx, find(d, 'IT Support Specialist').id, { departmentId: a2.departmentId }));
    d = apply(d, cmd.updateRole(d, ctx, find(d, 'Support Agent').id, { departmentId: team.departmentId }));
    return d;
  }

  it('detects names repeated under different parents only', () => {
    const d = withShiftDepartments();
    expect(cmd.repeatedSubDepartmentNames(d).map((r) => [r.name, r.departmentIds.length])).toEqual([['Shift A', 2]]);
  });

  it('moves roles to the parent, puts them on the shift, and can be undone', () => {
    const before = withShiftDepartments();
    const { op, roles, departments } = cmd.convertDepartmentsToShift(before, ctx, 'Shift A');
    const d = apply(before, op);
    expect([roles, departments]).toEqual([3, 2]);
    const shift = Object.values(d.shifts).find((s) => s.name === 'Shift A')!;
    expect(shift).toBeTruthy();
    const t2 = find(d, 'Support Agent, Tier 2');
    expect(departmentLabel(d, t2.departmentId)).toBe('Operations › Customer Support');
    expect(roleShift(d, t2)).toBe(shift.id);
    expect(departmentLabel(d, find(d, 'IT Support Specialist').departmentId)).toBe('Operations › IT');
    // The nested team keeps its own department (moved up), and its people join the shift.
    const agent = find(d, 'Support Agent');
    expect(departmentLabel(d, agent.departmentId)).toBe('Operations › Customer Support › Escalations');
    expect(roleShift(d, agent)).toBe(shift.id);
    expect(Object.values(d.departments).some((x) => x.name === 'Shift A')).toBe(false);
    expect(Object.values(d.departments).some((x) => x.name === 'Shift B')).toBe(true);
    // Undo restores everything.
    const undone = applyOp(d, makeUndoOp(op!, ctx));
    expect(undone.roles).toEqual(before.roles);
    expect(undone.departments).toEqual(before.departments);
    expect(undone.shifts).toEqual(before.shifts);
  });

  it('reuses an existing shift with the same name', () => {
    let d = withShiftDepartments();
    const added = cmd.addShift(d, ctx, 'shift a');
    d = apply(d, added.op);
    d = apply(d, cmd.convertDepartmentsToShift(d, ctx, 'Shift A').op);
    expect(Object.values(d.shifts).filter((s) => s.name.toLowerCase() === 'shift a')).toHaveLength(1);
    expect(roleShift(d, find(d, 'IT Support Specialist'))).toBe(added.shiftId);
  });
});

describe('team regions', () => {
  const layoutOf = (d: ChartData) => {
    const idx = buildTreeIndex(d);
    return { idx, layout: computeLayout({ data: d, idx, collapsed: new Set(), overrides: {}, direction: 'tb', focusRootId: null }) };
  };

  it('labels sub-department teams without covering other boxes', () => {
    const d = buildSampleChart(ctx);
    const { idx, layout } = layoutOf(d);
    const teams = teamRegions(d, idx, layout, 'department');
    const support = teams.find((t) => t.label === 'Customer Support')!;
    expect(support).toBeTruthy();
    expect(support.members.map((id) => d.roles[id].title).sort()).toEqual(['Customer Support Manager', 'Support Agent', 'Support Agent, Tier 2', 'Support Team Lead']);
    for (const t of teams) {
      const members = new Set(t.members);
      for (const b of layout.boxes.values()) {
        if (members.has(b.id)) continue;
        const overlap = t.x < b.x + b.w && t.x + t.w > b.x && t.y < b.y + b.h && t.y + t.h > b.y;
        expect(overlap, `${t.label} covers ${d.roles[b.id].title}`).toBe(false);
      }
    }
    // Top-level departments are not labelled (their colour already shows them).
    expect(teams.some((t) => t.label === 'Engineering')).toBe(false);
  });

  it('groups by shift when colouring by shift', () => {
    let d = buildSampleChart(ctx);
    const day = Object.values(d.shifts)[0].id;
    d = apply(d, cmd.setRolesShift(d, ctx, [find(d, 'Support Agent').id], day));
    const { idx, layout } = layoutOf(d);
    const teams = teamRegions(d, idx, layout, 'shift');
    const t = teams.find((x) => x.label === 'Day')!;
    expect(t.members.map((id) => d.roles[id].title).sort()).toEqual(['Support Agent', 'Support Team Lead']);
  });
});

describe('shifts in files, import, export and history', () => {
  it('older chart files without shifts still open', () => {
    const d = buildSampleChart(ctx);
    const file = JSON.parse(JSON.stringify(toChartFile(d, ctx)));
    delete file.chart.shifts;
    const back = parseChartFile(JSON.stringify(file));
    expect(back.shifts).toEqual({});
    const full = parseChartFile(JSON.stringify(toChartFile(d, ctx)));
    expect(Object.keys(full.shifts)).toHaveLength(2);
  });

  it('imports a Shift column per row, so one role can span shifts', () => {
    const headers = ['Title', 'Name', 'Reports to', 'Department', 'Shift'];
    const rows = [
      ['Supervisor', 'Ann', '', 'Warehouse', ''],
      ['Picker', 'Bo', 'Supervisor', 'Warehouse', 'Shift A'],
      ['Picker', 'Cy', 'Supervisor', 'Warehouse', 'Shift B'],
      ['Picker', '', 'Supervisor', 'Warehouse', 'shift a'],
    ];
    const m = guessMapping(headers);
    expect(headers[m.shift]).toBe('Shift');
    const { data } = buildChartFromTable(headers, rows, m, { mergeSameRoles: true }, ctx, 'x');
    expect(Object.values(data.shifts).map((s) => s.name)).toEqual(['Shift A', 'Shift B']);
    const picker = find(data, 'Picker');
    expect(picker.seats.map((s) => data.shifts[s.shiftId!].name)).toEqual(['Shift A', 'Shift B', 'Shift A']);
  });

  it('per-seat CSV export round-trips shifts; hiding the field removes them', () => {
    const d = buildSampleChart(ctx);
    const csv = rolesCsv(d, DEFAULT_FIELDS, true);
    const [headers, ...rows] = Papa.parse<string[]>(csv.replace(/^﻿/, ''), { skipEmptyLines: true }).data;
    expect(headers).toContain('Shift');
    const { data: back } = buildChartFromTable(headers, rows, guessMapping(headers), { mergeSameRoles: false }, ctx, 'b');
    const sig = (x: ChartData) =>
      Object.values(x.roles)
        .map((r) => `${r.title}:${r.seats.map((s) => (s.shiftId ? x.shifts[s.shiftId].name : '-')).sort().join(',')}`)
        .sort();
    expect(sig(back)).toEqual(sig(d));
    expect(rolesCsv(d, { ...DEFAULT_FIELDS, shift: false }, true)).not.toContain('Night');
  });

  it('chart exports follow the colour mode and include team regions', () => {
    const d = buildSampleChart(ctx);
    const view = { ...defaultViewState('u', d.chart.id), colorBy: 'shift' as const };
    const page = buildPage({ title: 'x', data: d, focusRootId: null }, view, DEFAULT_FIELDS);
    expect(page.legend.map((l) => l.name)).toEqual(['Day', 'Night']);
    expect(page.boxes.some((b) => b.lines.some((l) => l.text.includes('Day')))).toBe(true);
    const hidden = buildPage({ title: 'x', data: d, focusRootId: null }, view, { ...DEFAULT_FIELDS, shift: false });
    expect(hidden.legend).toEqual([]);
    expect(hidden.boxes.some((b) => b.lines.some((l) => l.text.includes('Night')))).toBe(false);
    const dep = buildPage({ title: 'x', data: d, focusRootId: null }, defaultViewState('u', d.chart.id), DEFAULT_FIELDS);
    expect(dep.teams.map((t) => t.label)).toContain('Customer Support');
    const off = buildPage({ title: 'x', data: d, focusRootId: null }, { ...defaultViewState('u', d.chart.id), teamLabels: false }, DEFAULT_FIELDS);
    expect(off.teams).toEqual([]);
  });

  it('version comparison reports shift changes', () => {
    const before = buildSampleChart(ctx);
    const night = Object.values(before.shifts)[1].id;
    const after = apply(before, cmd.setRolesShift(before, ctx, [find(before, 'Support Team Lead').id], night));
    const diff = diffCharts(before, after);
    expect(diff.byKind.shift).toHaveLength(1);
    expect(diff.byKind.shift[0]).toMatchObject({ title: 'Support Team Lead', before: 'Day', after: 'Night' });
  });
});

describe('team regions performance', () => {
  it('computes regions for a 600-role chart quickly', async () => {
    const { buildLargeChart } = await import('../data/sample');
    const d = buildLargeChart(ctx, 600);
    const idx = buildTreeIndex(d);
    const layout = computeLayout({ data: d, idx, collapsed: new Set(), overrides: {}, direction: 'tb', focusRootId: null });
    const t0 = performance.now();
    const teams = teamRegions(d, idx, layout, 'subdepartment');
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(150);
    expect(Array.isArray(teams)).toBe(true);
  });
});
