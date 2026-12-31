import { describe, expect, it } from 'vitest';
import { testContext } from '../model/testutil';
import { buildSampleChart, buildLargeChart, withSubDepartments } from '../data/sample';
import { buildTreeIndex } from '../model/queries';
import { computeLayout } from './layout';
import { teamRegions, type TeamScope } from './teams';
import type { ColorBy } from '../model/coloring';
import type { Direction } from '../storage/types';

const ctx = testContext();
const charts = { 'sample (63 roles)': buildSampleChart(ctx), 'generated (100 roles)': withSubDepartments(buildLargeChart(ctx, 100)) };
const hit = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('team blocks ("make room for teams")', () => {
  for (const [name, d] of Object.entries(charts))
    for (const direction of ['tb', 'lr'] as Direction[])
      for (const [mode, scope] of [['subdepartment', 'sub'], ['department', 'all'], ['shift', 'all']] as [ColorBy, TeamScope][])
        it(`${name}, ${direction}, ${mode}/${scope}: every team gets a clean labelled block`, () => {
          const idx = buildTreeIndex(d);
          const base = { data: d, idx, collapsed: new Set<string>(), overrides: {}, direction, focusRootId: null, teamScope: scope };
          const off = computeLayout(base);
          const on = computeLayout({ ...base, teams: mode });
          expect(on.boxes.size).toBe(off.boxes.size);
          const bs = [...on.boxes.values()];
          for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(hit(bs[i], bs[j])).toBe(false);
          const regions = teamRegions(d, idx, on, mode, scope);
          for (const r of regions) {
            expect(r.labelY).not.toBeNull();
            const m = new Set(r.members);
            for (const b of bs) if (!m.has(b.id)) expect(hit(r, b), `${r.label} covers ${d.roles[b.id].title}`).toBe(false);
          }
          // Every member sits inside its block.
          for (const r of regions) for (const id of r.members) { const b = on.boxes.get(id)!; expect(b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h).toBe(true); }
        });

  it('gives top-level departments their own regions, with sub-departments nested inside', () => {
    const d = charts['sample (63 roles)'];
    const idx = buildTreeIndex(d);
    const base = { data: d, idx, collapsed: new Set<string>(), overrides: {}, direction: 'tb' as Direction, focusRootId: null };
    const all = teamRegions(d, idx, computeLayout({ ...base, teams: 'department', teamScope: 'all' }), 'department', 'all');
    const sub = teamRegions(d, idx, computeLayout({ ...base, teams: 'department', teamScope: 'sub' }), 'department', 'sub');
    const labels = all.map((r) => r.label);
    expect(labels).toEqual(expect.arrayContaining(['Sales', 'Engineering', 'EMEA', 'Platform']));
    expect(sub.map((r) => r.label)).not.toContain('Sales');
    const sales = all.find((r) => r.label === 'Sales')!;
    const emea = all.find((r) => r.label === 'EMEA')!;
    expect(emea.x >= sales.x && emea.y >= sales.y && emea.x + emea.w <= sales.x + sales.w && emea.y + emea.h <= sales.y + sales.h).toBe(true);
    // The CEO's own department (Executive) doesn't box the CEO's assistant on its own.
    expect(labels).not.toContain('Executive');
  });

  it('leaves the plain layout untouched when off', () => {
    const d = charts['sample (63 roles)'];
    const idx = buildTreeIndex(d);
    const base = { data: d, idx, collapsed: new Set<string>(), overrides: {}, direction: 'tb' as Direction, focusRootId: null };
    const a = computeLayout(base);
    const b = computeLayout({ ...base, teams: null });
    expect(b.solidPath).toBe(a.solidPath);
    expect(a.teams).toBeNull();
  });
});
