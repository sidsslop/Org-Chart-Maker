// How boxes are coloured. Three modes:
//  - department:    the top-level department's colour, except sub-departments
//                   marked "own colour", which show their own.
//  - subdepartment: every sub-department gets a colour. Those without their
//                   own get an automatic shade of their parent's colour.
//  - shift:         the colour of the shift the role's seats work.

import { departmentLabel } from './queries';
import type { ChartData, Department, ID, Role } from './types';

/** Default shift colours: distinct from the department palette's typical hues. */
export const SHIFT_COLORS = ['#0f766e', '#b45309', '#6d28d9', '#be185d', '#1d4ed8', '#4d7c0f', '#9f1239', '#475569'];

export type ColorBy = 'department' | 'subdepartment' | 'shift';

export const COLOR_BY_LABELS: Record<ColorBy, string> = {
  department: 'Department',
  subdepartment: 'Sub-department',
  shift: 'Shift',
};

/** One legend entry. key is stable for counting; color may be null ("none"). */
export interface ColorKey {
  key: string;
  label: string;
  color: string | null;
  /** Indent level in the legend (sub-departments under their parent). */
  depth: number;
}

// ---- colour maths ---------------------------------------------------------------

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
}

// Lightness / hue steps for siblings, alternating darker and lighter so
// neighbours differ clearly while staying in the parent's colour family.
const STEPS: [number, number][] = [
  [-13, -6],
  [12, 7],
  [-24, 10],
  [21, -11],
  [-5, 15],
  [5, -16],
  [-18, -14],
  [17, 14],
];

/** The i-th shade of a parent colour, for a sub-department. */
export function shadeOf(parent: string, i: number): string {
  const [h, s, l] = hexToHsl(parent);
  const [dl, dh] = STEPS[i % STEPS.length];
  const round = Math.floor(i / STEPS.length);
  return hslToHex((h + dh + round * 5 + 360) % 360, Math.min(85, s + 4), Math.max(24, Math.min(68, l + dl + round * 3)));
}

// ---- department colours -------------------------------------------------------------

function siblingIndex(data: ChartData, d: Department): number {
  const sibs = Object.values(data.departments)
    .filter((x) => x.parentId === d.parentId)
    .sort((a, b) => a.name.localeCompare(b.name));
  return Math.max(0, sibs.findIndex((x) => x.id === d.id));
}

/** The colour a sub-department would get automatically (a shade of its parent's colour). */
export function autoShade(data: ChartData, id: ID): string {
  const d = data.departments[id];
  const parent = d?.parentId ? data.departments[d.parentId] : null;
  if (!d || !parent) return d?.color ?? '#888888';
  return shadeOf(subDepartmentColor(data, parent.id), siblingIndex(data, d));
}

/** Colour of a department in sub-department mode: own colour, or a shade of the parent's. */
function subDepartmentColor(data: ChartData, id: ID, seen = new Set<ID>()): string {
  const d = data.departments[id];
  if (!d) return '#888888';
  const parent = d.parentId ? data.departments[d.parentId] : null;
  if (!parent || d.ownColor || seen.has(id)) return d.color;
  seen.add(id);
  return shadeOf(subDepartmentColor(data, parent.id, seen), siblingIndex(data, d));
}

/**
 * Which department's colour a role shows in "department" mode: the nearest
 * department (itself or an ancestor) marked ownColor, else the top level.
 */
export function colorSourceDepartment(data: ChartData, id: ID | null): Department | null {
  let cur = id ? data.departments[id] : undefined;
  const seen = new Set<ID>();
  let last: Department | null = null;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.ownColor && cur.parentId) return cur;
    last = cur;
    cur = cur.parentId ? data.departments[cur.parentId] : undefined;
  }
  return last;
}

/** The colour shown for a department in the given mode. */
export function departmentColorIn(data: ChartData, id: ID | null, mode: Exclude<ColorBy, 'shift'>): string | null {
  if (!id || !data.departments[id]) return null;
  if (mode === 'subdepartment') return subDepartmentColor(data, id);
  return colorSourceDepartment(data, id)?.color ?? null;
}

// ---- shifts -------------------------------------------------------------------------

/** Shifts in display order. */
export const shiftList = (data: ChartData) => Object.values(data.shifts).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

/** Distinct shifts a role's seats work, in shift order. */
export function roleShiftIds(data: ChartData, r: Role): ID[] {
  const set = new Set(r.seats.map((s) => s.shiftId).filter((x): x is ID => !!x && !!data.shifts[x]));
  return shiftList(data)
    .filter((s) => set.has(s.id))
    .map((s) => s.id);
}

/** The role-level shift: the shift every seat shares, 'mixed', or null. */
export function roleShift(data: ChartData, r: Role): ID | 'mixed' | null {
  const ids = new Set(r.seats.map((s) => (s.shiftId && data.shifts[s.shiftId] ? s.shiftId : null)));
  if (ids.size !== 1) return 'mixed';
  return [...ids][0];
}

/** Most common shift among a role's seats (for the box colour). */
function dominantShift(data: ChartData, r: Role): ID | null {
  const n = new Map<ID, number>();
  for (const s of r.seats) if (s.shiftId && data.shifts[s.shiftId]) n.set(s.shiftId, (n.get(s.shiftId) ?? 0) + 1);
  let best: ID | null = null;
  for (const [id, c] of n) if (!best || c > n.get(best)!) best = id;
  return best;
}

// ---- per role -------------------------------------------------------------------------

/** The legend entry a role belongs to in a colouring mode. */
export function roleColorKey(data: ChartData, r: Role, mode: ColorBy): ColorKey {
  if (mode === 'shift') {
    const id = dominantShift(data, r);
    const s = id ? data.shifts[id] : null;
    return s ? { key: s.id, label: s.name, color: s.color, depth: 0 } : { key: 'none', label: 'No shift', color: null, depth: 0 };
  }
  const d = mode === 'subdepartment' ? (r.departmentId ? data.departments[r.departmentId] : null) : colorSourceDepartment(data, r.departmentId);
  if (!d) return { key: 'none', label: 'No department', color: null, depth: 0 };
  return { key: d.id, label: departmentLabel(data, d.id), color: departmentColorIn(data, d.id, mode), depth: 0 };
}

/**
 * Legend entries for a mode, with seat counts, in tree / shift order.
 * Only entries that some role uses are listed.
 */
export function legendEntries(data: ChartData, mode: ColorBy): (ColorKey & { count: number; heading?: boolean })[] {
  const counts = new Map<string, number>();
  const keys = new Map<string, ColorKey>();
  for (const r of Object.values(data.roles)) {
    if (mode === 'shift') {
      // Count seats per shift, so a role split across shifts counts in each.
      for (const s of r.seats) {
        const sh = s.shiftId ? data.shifts[s.shiftId] : null;
        const k: ColorKey = sh ? { key: sh.id, label: sh.name, color: sh.color, depth: 0 } : { key: 'none', label: 'No shift', color: null, depth: 0 };
        keys.set(k.key, k);
        counts.set(k.key, (counts.get(k.key) ?? 0) + 1);
      }
      continue;
    }
    const k = roleColorKey(data, r, mode);
    keys.set(k.key, k);
    counts.set(k.key, (counts.get(k.key) ?? 0) + r.seats.length);
  }
  // In sub-department mode, list the parents of used departments too (as headings),
  // so the indentation shows the real hierarchy.
  const headings = new Set<string>();
  if (mode === 'subdepartment') {
    for (const k of [...keys.keys()]) {
      if (k === 'none') continue;
      let p = data.departments[k]?.parentId;
      while (p && data.departments[p] && !keys.has(p)) {
        keys.set(p, { key: p, label: departmentLabel(data, p), color: departmentColorIn(data, p, mode), depth: 0 });
        headings.add(p);
        p = data.departments[p].parentId;
      }
    }
  }
  const order = (k: ColorKey): [number, string] => {
    if (k.key === 'none') return [1, ''];
    if (mode === 'shift') return [0, String(data.shifts[k.key]?.order ?? 0).padStart(8, '0') + k.label];
    return [0, k.label.toLowerCase().split(' › ').join('\u0000')];
  };
  return [...keys.values()]
    .map((k) => {
      const depth = mode === 'shift' || k.key === 'none' ? 0 : k.label.split(' › ').length - 1;
      return { ...k, depth, count: counts.get(k.key) ?? 0, heading: headings.has(k.key) };
    })
    .sort((a, b) => {
      const [ga, sa] = order(a);
      const [gb, sb] = order(b);
      return ga - gb || sa.localeCompare(sb);
    });
}
