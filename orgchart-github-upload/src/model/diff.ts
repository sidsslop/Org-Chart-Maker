// Compare two versions of a chart (e.g. two snapshots, or a snapshot and now).

import { departmentLabel } from './queries';
import type { ChartData, ID, Role } from './types';

export type ChangeKind = 'added' | 'removed' | 'moved' | 'filled' | 'vacated' | 'reassigned' | 'department' | 'retitled' | 'headcount' | 'shift';

export interface RoleChange {
  roleId: ID;
  kind: ChangeKind;
  /** Role title (after the change, or before for removed roles). */
  title: string;
  before?: string;
  after?: string;
}

export interface ChartDiff {
  changes: RoleChange[];
  byKind: Record<ChangeKind, RoleChange[]>;
  /** Change kinds per role id, for highlighting on the chart. */
  byRole: Map<ID, ChangeKind[]>;
}

export const CHANGE_LABELS: Record<ChangeKind, string> = {
  added: 'Roles added',
  removed: 'Roles removed',
  moved: 'Moved to a new manager',
  filled: 'Newly filled',
  vacated: 'Newly vacated',
  reassigned: 'Different person',
  department: 'Department changed',
  retitled: 'Title changed',
  headcount: 'Headcount changed',
  shift: 'Shift changed',
};

export const CHANGE_ORDER: ChangeKind[] = ['added', 'removed', 'moved', 'filled', 'vacated', 'reassigned', 'department', 'retitled', 'headcount', 'shift'];

const managerName = (d: ChartData, r: Role) => (r.managerId && d.roles[r.managerId] ? d.roles[r.managerId].title : 'Top level');
const personName = (d: ChartData, id: ID | null) => (id ? d.people[id]?.name ?? 'Someone' : '');

export function diffCharts(before: ChartData, after: ChartData): ChartDiff {
  const changes: RoleChange[] = [];
  const add = (c: RoleChange) => changes.push(c);

  for (const r of Object.values(after.roles)) {
    const b = before.roles[r.id];
    if (!b) {
      add({ roleId: r.id, kind: 'added', title: r.title, after: managerName(after, r) });
      continue;
    }
    if ((b.managerId ?? null) !== (r.managerId ?? null)) add({ roleId: r.id, kind: 'moved', title: r.title, before: managerName(before, b), after: managerName(after, r) });
    if ((b.departmentId ?? null) !== (r.departmentId ?? null))
      add({ roleId: r.id, kind: 'department', title: r.title, before: departmentLabel(before, b.departmentId) || 'None', after: departmentLabel(after, r.departmentId) || 'None' });
    if (b.title !== r.title) add({ roleId: r.id, kind: 'retitled', title: r.title, before: b.title, after: r.title });
    if (b.seats.length !== r.seats.length) add({ roleId: r.id, kind: 'headcount', title: r.title, before: String(b.seats.length), after: String(r.seats.length) });

    const shiftsOf = (d: ChartData, x: Role) => {
      const names = [...new Set(x.seats.map((s) => (s.shiftId && d.shifts?.[s.shiftId] ? d.shifts[s.shiftId].name : 'No shift')))].sort();
      return names.join(', ');
    };
    const bs = shiftsOf(before, b);
    const as = shiftsOf(after, r);
    if (bs !== as) add({ roleId: r.id, kind: 'shift', title: r.title, before: bs, after: as });

    // Seats: compare by seat id; seats added/removed count as headcount changes.
    const bSeats = new Map(b.seats.map((s) => [s.id, s.personId]));
    const filled: string[] = [];
    const vacated: string[] = [];
    const reassigned: [string, string][] = [];
    for (const s of r.seats) {
      if (!bSeats.has(s.id)) {
        if (s.personId) filled.push(personName(after, s.personId));
        continue;
      }
      const prev = bSeats.get(s.id) ?? null;
      if (!prev && s.personId) filled.push(personName(after, s.personId));
      else if (prev && !s.personId) vacated.push(personName(before, prev));
      else if (prev && s.personId && prev !== s.personId) reassigned.push([personName(before, prev), personName(after, s.personId)]);
    }
    for (const s of b.seats) if (s.personId && !r.seats.some((x) => x.id === s.id)) vacated.push(personName(before, s.personId));
    if (filled.length) add({ roleId: r.id, kind: 'filled', title: r.title, after: filled.join(', ') });
    if (vacated.length) add({ roleId: r.id, kind: 'vacated', title: r.title, before: vacated.join(', ') });
    if (reassigned.length)
      add({ roleId: r.id, kind: 'reassigned', title: r.title, before: reassigned.map((x) => x[0]).join(', '), after: reassigned.map((x) => x[1]).join(', ') });
  }
  for (const b of Object.values(before.roles)) {
    if (!after.roles[b.id]) add({ roleId: b.id, kind: 'removed', title: b.title, before: managerName(before, b) });
  }

  const byKind = Object.fromEntries(CHANGE_ORDER.map((k) => [k, [] as RoleChange[]])) as Record<ChangeKind, RoleChange[]>;
  const byRole = new Map<ID, ChangeKind[]>();
  for (const c of changes) {
    byKind[c.kind].push(c);
    const list = byRole.get(c.roleId) ?? [];
    list.push(c.kind);
    byRole.set(c.roleId, list);
  }
  for (const k of CHANGE_ORDER) byKind[k].sort((a, b) => a.title.localeCompare(b.title));
  return { changes, byKind, byRole };
}
