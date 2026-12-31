import { describe, expect, it } from 'vitest';
import { buildLargeChart, buildSampleChart } from '../data/sample';
import { buildTreeIndex } from '../model/queries';
import { testContext } from '../model/testutil';
import type { ChartData } from '../model/types';
import type { Direction, LayoutMode } from '../storage/types';
import { computeLayout, groupColumns, navigate, type PlacedBox } from './layout';

function run(data: ChartData, opts: { direction?: Direction; overrides?: Record<string, LayoutMode>; collapsed?: string[]; focus?: string } = {}) {
  return computeLayout({
    data,
    idx: buildTreeIndex(data),
    collapsed: new Set(opts.collapsed ?? []),
    overrides: opts.overrides ?? {},
    direction: opts.direction ?? 'tb',
    focusRootId: opts.focus ?? null,
  });
}

function overlaps(boxes: Iterable<PlacedBox>) {
  const list = [...boxes];
  const bad: [string, string][] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) bad.push([a.id, b.id]);
    }
  return bad;
}

const byTitle = (data: ChartData, t: string) => Object.values(data.roles).find((r) => r.title === t)!.id;

describe('layout', () => {
  const data = buildSampleChart(testContext());

  it('places every role without overlaps, in both directions', () => {
    for (const direction of ['tb', 'lr'] as const) {
      const l = run(data, { direction });
      expect(l.boxes.size).toBe(Object.keys(data.roles).length);
      expect(overlaps(l.boxes.values())).toEqual([]);
    }
  });

  it('stacks more than 6 leaf reports automatically', () => {
    const l = run(data);
    const web = byTitle(data, 'Engineering Manager, Web'); // 8 leaf reports
    const platform = byTitle(data, 'Engineering Manager, Platform'); // 4
    expect(l.effectiveMode.get(web)).toBe('stack');
    expect(['row', 'stack']).toContain(l.effectiveMode.get(platform));
    const kids = [...l.boxes.values()].filter((b) => data.roles[b.id].managerId === web);
    expect(kids).toHaveLength(8);
    expect(new Set(kids.map((k) => k.x)).size).toBe(1); // one column
  });

  it('honours per-branch overrides', () => {
    const web = byTitle(data, 'Engineering Manager, Web');
    const platform = byTitle(data, 'Engineering Manager, Platform');
    const l = run(data, { overrides: { [web]: 'row', [platform]: 'grid' } });
    expect(l.effectiveMode.get(web)).toBe('row');
    expect(l.effectiveMode.get(platform)).toBe('grid');
    const grid = [...l.boxes.values()].filter((b) => b.groupOf === platform);
    expect(new Set(grid.map((k) => k.x)).size).toBe(2);
    expect(overlaps(l.boxes.values())).toEqual([]);
  });

  it('chooses grid columns sensibly', () => {
    expect(groupColumns('auto', 6)).toBe(0);
    expect(groupColumns('auto', 7)).toBe(1);
    expect(groupColumns('auto', 12)).toBe(2);
    expect(groupColumns('auto', 30)).toBe(3);
    expect(groupColumns('row', 30)).toBe(0);
    expect(groupColumns('stack', 3)).toBe(1);
  });

  it('hides collapsed branches and supports focus mode', () => {
    const cto = byTitle(data, 'Chief Technology Officer');
    const collapsed = run(data, { collapsed: [cto] });
    expect(collapsed.boxes.has(cto)).toBe(true);
    expect(collapsed.boxes.has(byTitle(data, 'QA Lead'))).toBe(false);
    const focused = run(data, { focus: cto });
    expect(focused.boxes.has(byTitle(data, 'Chief Executive Officer'))).toBe(false);
    expect(focused.boxes.has(byTitle(data, 'QA Lead'))).toBe(true);
  });

  it('draws dotted lines between visible roles', () => {
    const l = run(data);
    expect(l.dotted.length).toBeGreaterThanOrEqual(3);
  });

  it('lays out 1,000 roles quickly with no overlaps', () => {
    const big = buildLargeChart(testContext(), 1000);
    const t0 = performance.now();
    const l = run(big);
    const ms = performance.now() - t0;
    expect(l.boxes.size).toBe(1000);
    expect(overlaps(l.boxes.values())).toEqual([]);
    expect(ms).toBeLessThan(500);
  });

  it('navigates spatially', () => {
    const l = run(data);
    const ceo = byTitle(data, 'Chief Executive Officer');
    const down = navigate(l.boxes, data, ceo, 'down', 'tb')!;
    expect(data.roles[down].managerId).toBe(ceo);
    expect(navigate(l.boxes, data, down, 'up', 'tb')).toBe(ceo);
    const web = byTitle(data, 'Engineering Manager, Web');
    const first = navigate(l.boxes, data, web, 'down', 'tb')!;
    expect(data.roles[first].managerId).toBe(web);
    const second = navigate(l.boxes, data, first, 'down', 'tb')!;
    expect(data.roles[second].managerId).toBe(web);
    expect(l.boxes.get(second)!.y).toBeGreaterThan(l.boxes.get(first)!.y);
    expect(navigate(l.boxes, data, first, 'up', 'tb')).toBe(web);
  });
});

describe('adaptive compaction', () => {
  it('uses the plain >6 rule when the chart already fits', () => {
    const data = buildSampleChart(testContext());
    const web = byTitle(data, 'Engineering Manager, Web');
    const l = run(data, { focus: web });
    expect(l.compaction).toBe(0);
    expect(l.effectiveMode.get(web)).toBe('stack');
  });

  it('compacts wide charts until they are no wider than about a screen shape', () => {
    for (const data of [buildSampleChart(testContext()), buildLargeChart(testContext(), 600)]) {
      const l = run(data);
      const w = l.bounds.maxX - l.bounds.minX;
      const h = l.bounds.maxY - l.bounds.minY;
      expect(l.compaction).toBeGreaterThan(0);
      expect(w / h).toBeLessThan(2.3);
      expect(overlaps(l.boxes.values())).toEqual([]);
      expect(l.boxes.size).toBe(Object.keys(data.roles).length);
    }
  });

  it('never compacts branches the user pinned to a row', () => {
    const data = buildSampleChart(testContext());
    const platform = byTitle(data, 'Engineering Manager, Platform');
    const l = run(data, { overrides: { [platform]: 'row' } });
    expect(l.effectiveMode.get(platform)).toBe('row');
    const kids = [...l.boxes.values()].filter((b) => data.roles[b.id].managerId === platform);
    expect(new Set(kids.map((k) => k.y)).size).toBe(1); // one row
  });
});
