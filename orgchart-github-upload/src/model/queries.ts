// Read-only derived views of chart data: tree indexes, rollups, departments.

import type { ChartData, Department, ID, Role } from './types';

export interface TreeIndex {
  /** Children of each role (key null = top-level roles), sorted by `order`. */
  children: Map<ID | null, Role[]>;
  depth: Map<ID, number>;
}

export function buildTreeIndex(data: ChartData): TreeIndex {
  const children = new Map<ID | null, Role[]>();
  const roles = Object.values(data.roles);
  for (const r of roles) {
    // A manager pointing at a missing role is treated as top-level.
    const key = r.managerId && data.roles[r.managerId] ? r.managerId : null;
    let list = children.get(key);
    if (!list) children.set(key, (list = []));
    list.push(r);
  }
  for (const list of children.values()) list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
  const depth = new Map<ID, number>();
  const stack: [ID | null, number][] = [[null, -1]];
  while (stack.length) {
    const [id, d] = stack.pop()!;
    for (const c of children.get(id) ?? []) {
      depth.set(c.id, d + 1);
      stack.push([c.id, d + 1]);
    }
  }
  return { children, depth };
}

export const childrenOf = (idx: TreeIndex, id: ID | null) => idx.children.get(id) ?? [];

/** All roles beneath `id` (not including it), depth-first. */
export function descendantIds(idx: TreeIndex, id: ID): ID[] {
  const out: ID[] = [];
  const stack = [...childrenOf(idx, id)].reverse();
  while (stack.length) {
    const r = stack.pop()!;
    out.push(r.id);
    const kids = childrenOf(idx, r.id);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}

/** True if `candidate` is `id` or one of its descendants. */
export function isInBranch(data: ChartData, id: ID, candidate: ID): boolean {
  let cur: ID | null = candidate;
  const seen = new Set<ID>();
  while (cur && !seen.has(cur)) {
    if (cur === id) return true;
    seen.add(cur);
    cur = data.roles[cur]?.managerId ?? null;
  }
  return false;
}

export interface SeatCounts {
  filled: number;
  vacant: number;
  total: number;
}

export const roleSeatCounts = (r: Role): SeatCounts => {
  const filled = r.seats.filter((s) => s.personId).length;
  return { filled, vacant: r.seats.length - filled, total: r.seats.length };
};

export interface BranchStats extends SeatCounts {
  /** Number of roles beneath (excluding the role itself). */
  roleCount: number;
}

/** Seat totals for everything beneath each role (excluding the role itself). */
export function computeBranchStats(data: ChartData, idx: TreeIndex): Map<ID, BranchStats> {
  const out = new Map<ID, BranchStats>();
  const visit = (r: Role): BranchStats => {
    const acc: BranchStats = { filled: 0, vacant: 0, total: 0, roleCount: 0 };
    for (const c of childrenOf(idx, r.id)) {
      const own = roleSeatCounts(c);
      const sub = visit(c);
      acc.filled += own.filled + sub.filled;
      acc.vacant += own.vacant + sub.vacant;
      acc.total += own.total + sub.total;
      acc.roleCount += 1 + sub.roleCount;
    }
    out.set(r.id, acc);
    return acc;
  };
  for (const root of childrenOf(idx, null)) visit(root);
  // Guard against cycles (roles unreachable from a root).
  for (const r of Object.values(data.roles)) if (!out.has(r.id)) out.set(r.id, { filled: 0, vacant: 0, total: 0, roleCount: 0 });
  return out;
}

// ---- Departments -----------------------------------------------------------

export function departmentPath(data: ChartData, id: ID | null): Department[] {
  const path: Department[] = [];
  const seen = new Set<ID>();
  let cur = id ? data.departments[id] : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parentId ? data.departments[cur.parentId] : undefined;
  }
  return path;
}

export const departmentLabel = (data: ChartData, id: ID | null, sep = ' › ') =>
  departmentPath(data, id)
    .map((d) => d.name)
    .join(sep);

export const topDepartment = (data: ChartData, id: ID | null): Department | null => departmentPath(data, id)[0] ?? null;

export const departmentColor = (data: ChartData, id: ID | null): string | null => topDepartment(data, id)?.color ?? null;

/** Departments in tree order with their depth, for pickers and the legend. */
export function departmentTree(data: ChartData): { dept: Department; depth: number; path: string }[] {
  const byParent = new Map<ID | null, Department[]>();
  for (const d of Object.values(data.departments)) {
    const key = d.parentId && data.departments[d.parentId] ? d.parentId : null;
    let list = byParent.get(key);
    if (!list) byParent.set(key, (list = []));
    list.push(d);
  }
  for (const l of byParent.values()) l.sort((a, b) => a.name.localeCompare(b.name));
  const out: { dept: Department; depth: number; path: string }[] = [];
  const walk = (pid: ID | null, depth: number, prefix: string) => {
    for (const d of byParent.get(pid) ?? []) {
      const path = prefix ? `${prefix} › ${d.name}` : d.name;
      out.push({ dept: d, depth, path });
      walk(d.id, depth + 1, path);
    }
  };
  walk(null, 0, '');
  return out;
}

/** Department ids that are `id` or beneath it in the department tree. */
export function departmentSubtree(data: ChartData, id: ID): Set<ID> {
  const out = new Set<ID>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of Object.values(data.departments)) {
      if (d.parentId && out.has(d.parentId) && !out.has(d.id)) {
        out.add(d.id);
        grew = true;
      }
    }
  }
  return out;
}

export const personNamesForRole = (data: ChartData, r: Role): string[] =>
  r.seats.map((s) => (s.personId ? data.people[s.personId]?.name ?? '' : '')).filter(Boolean);

/** Roles matching a search (title, person name or department), in chart order. */
export function searchRoles(data: ChartData, idx: TreeIndex, query: string): ID[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const deptText = new Map<ID, string>();
  for (const d of Object.values(data.departments)) deptText.set(d.id, departmentLabel(data, d.id).toLowerCase());
  const shiftHit = new Set(Object.values(data.shifts ?? {}).filter((s) => s.name.toLowerCase().includes(q)).map((s) => s.id));
  const out: ID[] = [];
  const visit = (id: ID | null) => {
    for (const r of childrenOf(idx, id)) {
      const hit =
        r.title.toLowerCase().includes(q) ||
        (r.departmentId && deptText.get(r.departmentId)?.includes(q)) ||
        r.seats.some((s) => (s.personId && data.people[s.personId]?.name.toLowerCase().includes(q)) || (s.shiftId && shiftHit.has(s.shiftId)));
      if (hit) out.push(r.id);
      visit(r.id);
    }
  };
  visit(null);
  return out;
}
