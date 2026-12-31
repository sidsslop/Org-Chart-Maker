// Team labels: a shaded, labelled region around boxes that form one
// sub-department (or one shift) within a reporting line. For example, the
// Platform team under the CTO gets a light green region labelled "Platform".

import { departmentColorIn, roleShift, type ColorBy } from '../model/coloring';
import { childrenOf, departmentPath, type TreeIndex } from '../model/queries';
import type { ChartData, ID, Role } from '../model/types';
import type { LayoutResult, PlacedBox } from './layout';

export interface TeamRegion {
  key: string;
  label: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Baseline of the label, or null when there was no room (label shown as a tooltip). */
  labelY: number | null;
  members: ID[];
}

const PAD = 9;
const LABEL_H = 20;

export interface Grouping {
  /** The group a role belongs to, or null. */
  keyOf(r: Role): string | null;
  /** Does group `inner` lie within group `outer` (so a member can belong to both)? */
  within(inner: string, outer: string): boolean;
  label(key: string): string;
  color(key: string): string;
}

/** Which departments get team regions: only sub-departments, or top-level departments too. */
export type TeamScope = 'sub' | 'all';

export function teamGrouping(data: ChartData, mode: ColorBy, scope: TeamScope = 'sub'): Grouping {
  if (mode === 'shift') {
    return {
      keyOf: (r) => {
        const s = roleShift(data, r);
        return s && s !== 'mixed' ? s : null;
      },
      within: (a, b) => a === b,
      label: (k) => data.shifts[k]?.name ?? '',
      color: (k) => data.shifts[k]?.color ?? '#888888',
    };
  }
  const colorMode = mode;
  return {
    // With scope 'sub', only sub-departments get team labels (top-level departments are shown by colour).
    keyOf: (r) => (r.departmentId && data.departments[r.departmentId] && (scope === 'all' || data.departments[r.departmentId].parentId) ? r.departmentId : null),
    within: (a, b) => a === b || departmentPath(data, a).some((d) => d.id === b),
    label: (k) => data.departments[k]?.name ?? '',
    color: (k) => departmentColorIn(data, k, colorMode) ?? '#888888',
  };
}

const intersects = (a: { x: number; y: number; w: number; h: number }, b: PlacedBox) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * Regions for visible teams of two or more boxes. A team starts where a
 * reporting line enters a sub-department (the manager is outside it) and
 * includes everyone below who stays inside it. Siblings entering the same
 * sub-department under one manager form one team. Regions that would cover
 * an unrelated box are left out rather than drawn misleadingly.
 */
export function teamRegions(data: ChartData, idx: TreeIndex, layout: LayoutResult, mode: ColorBy, scope: TeamScope = 'sub'): TeamRegion[] {
  const g = teamGrouping(data, mode, scope);
  // When the layout kept teams together, its blocks are the regions.
  if (layout.teams)
    return layout.teams
      .map((t) => ({ key: t.key, label: g.label(t.teamKey), color: g.color(t.teamKey), x: t.x, y: t.y, w: t.w, h: t.h, labelY: t.labelY, members: t.members }))
      .sort((a, b) => b.w * b.h - a.w * a.h);
  const boxes = layout.boxes;
  const groups = new Map<string, { key: string; members: Set<ID> }>();

  for (const b of boxes.values()) {
    const r = data.roles[b.id];
    const k = r && g.keyOf(r);
    if (!k) continue;
    const mgr = r.managerId ? data.roles[r.managerId] : null;
    const mk = mgr && g.keyOf(mgr);
    if (mgr && boxes.has(mgr.id) && mk && g.within(mk, k)) continue; // not where the team starts
    const gid = `${r.managerId ?? 'root'}|${k}`;
    let grp = groups.get(gid);
    if (!grp) groups.set(gid, (grp = { key: k, members: new Set() }));
    // Everyone below who stays inside the group.
    const stack = [r.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (!boxes.has(id)) continue;
      grp.members.add(id);
      for (const c of childrenOf(idx, id)) {
        const ck = g.keyOf(c);
        if (ck && g.within(ck, k)) stack.push(c.id);
      }
    }
  }

  const out: TeamRegion[] = [];
  for (const [gid, grp] of groups) {
    if (grp.members.size < 2) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of grp.members) {
      const b = boxes.get(id)!;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    // Try the label above the team, then below it, then a tight outline with no label space.
    const w = maxX - minX;
    const h = maxY - minY;
    const candidates: { rect: { x: number; y: number; w: number; h: number }; labelY: number | null }[] = [
      { rect: { x: minX - PAD, y: minY - PAD - LABEL_H, w: w + PAD * 2, h: h + PAD * 2 + LABEL_H }, labelY: minY - PAD - LABEL_H + 15 },
      { rect: { x: minX - PAD, y: minY - PAD, w: w + PAD * 2, h: h + PAD * 2 + LABEL_H }, labelY: maxY + PAD + 14 },
      { rect: { x: minX - 5, y: minY - 5, w: w + 10, h: h + 10 }, labelY: null },
    ];
    const fits = (rect: { x: number; y: number; w: number; h: number }) => {
      for (const b of boxes.values()) if (!grp.members.has(b.id) && intersects(rect, b)) return false;
      return true;
    };
    const ok = candidates.find((c) => fits(c.rect));
    if (!ok) continue;
    out.push({ key: gid, label: g.label(grp.key), color: g.color(grp.key), ...ok.rect, labelY: ok.labelY, members: [...grp.members] });
  }
  // Larger regions first, so nested ones are drawn on top.
  return out.sort((a, b) => b.w * b.h - a.w * a.h);
}
