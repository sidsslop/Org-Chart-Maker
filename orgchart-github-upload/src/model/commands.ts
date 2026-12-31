// Commands: the only way to change chart data. Each takes the current state
// and returns an Operation (or null when nothing would change). They never
// mutate their input; apply the result with applyOp().

import { nextDepartmentColor } from './colors';
import { autoShade, roleShift, SHIFT_COLORS, shiftList } from './coloring';
import type { ActorContext } from './context';
import { ChangeBuilder, type OpType, type Operation, type Patch } from './ops';
import { buildTreeIndex, childrenOf, departmentLabel, departmentSubtree, descendantIds, isInBranch } from './queries';
import type { ChartData, Department, ID, Person, Role, Seat, VacancyInfo } from './types';

export class CommandError extends Error {}

export const defaultVacancy = (ctx: ActorContext): VacancyInfo => ({
  dateOpened: ctx.today(),
  budgeted: true,
  priority: 'medium',
  hiringStatus: 'not_started',
});

export const newSeat = (ctx: ActorContext, personId: ID | null = null): Seat => ({
  id: ctx.uuid(),
  personId,
  vacancy: defaultVacancy(ctx),
});

/** Create an empty chart (no roles). */
export function emptyChartData(name: string, ctx: ActorContext): ChartData {
  const t = ctx.now();
  return {
    chart: { id: ctx.uuid(), name, createdAt: t, updatedAt: t, createdBy: ctx.userId, updatedBy: ctx.userId },
    roles: {},
    people: {},
    departments: {},
    shifts: {},
  };
}

/** An operation that creates every record of `data` from nothing (first entry of a chart's log). */
export function opFromData(data: ChartData, ctx: ActorContext, type: OpType = 'createChart', summary = 'Created chart'): Operation {
  const patches: Patch[] = [{ kind: 'chart', id: data.chart.id, before: null, after: data.chart }];
  for (const d of Object.values(data.departments)) patches.push({ kind: 'department', id: d.id, before: null, after: d });
  for (const s of Object.values(data.shifts)) patches.push({ kind: 'shift', id: s.id, before: null, after: s });
  for (const p of Object.values(data.people)) patches.push({ kind: 'person', id: p.id, before: null, after: p });
  for (const r of Object.values(data.roles)) patches.push({ kind: 'role', id: r.id, before: null, after: r });
  return { id: ctx.uuid(), chartId: data.chart.id, type, summary, patches, at: ctx.now(), by: ctx.userId };
}

const roleName = (r: Role | null | undefined) => (r ? `“${r.title || 'Untitled role'}”` : 'top level');

// ---- Roles ------------------------------------------------------------------

export interface NewRoleFields {
  title?: string;
  departmentId?: ID | null;
  location?: string;
  grade?: string;
  notes?: string;
  headcount?: number;
}

function makeRole(b: ChangeBuilder, managerId: ID | null, order: number, f: NewRoleFields): Role {
  const n = Math.max(1, f.headcount ?? 1);
  return b.create('role', {
    id: b.ctx.uuid(),
    chartId: b.data.chart.id,
    title: f.title ?? 'New role',
    managerId,
    dottedManagerIds: [],
    departmentId: f.departmentId ?? null,
    location: f.location ?? '',
    grade: f.grade ?? '',
    notes: f.notes ?? '',
    seats: Array.from({ length: n }, () => newSeat(b.ctx)),
    order,
  });
}

/** Add a role reporting to `managerId` (null = top level), after its existing reports. */
export function addSubordinate(data: ChartData, ctx: ActorContext, managerId: ID | null, fields: NewRoleFields = {}) {
  if (managerId && !data.roles[managerId]) throw new CommandError('Manager not found');
  const idx = buildTreeIndex(data);
  const sibs = childrenOf(idx, managerId);
  const order = sibs.length ? sibs[sibs.length - 1].order + 1 : 0;
  const mgr = managerId ? data.roles[managerId] : null;
  const b = new ChangeBuilder(data, ctx);
  // New reports inherit the manager's department by default.
  const role = makeRole(b, managerId, order, { departmentId: mgr?.departmentId ?? null, ...fields });
  return { op: b.build('addRole', `Added ${roleName(role)} under ${roleName(mgr)}`)!, roleId: role.id };
}

/** Add a role alongside `siblingId` (same manager), placed right after it. */
export function addPeer(data: ChartData, ctx: ActorContext, siblingId: ID, fields: NewRoleFields = {}) {
  const sib = data.roles[siblingId];
  if (!sib) throw new CommandError('Role not found');
  const idx = buildTreeIndex(data);
  const sibs = childrenOf(idx, sib.managerId && data.roles[sib.managerId] ? sib.managerId : null);
  const i = sibs.findIndex((s) => s.id === siblingId);
  const next = sibs[i + 1];
  const order = next ? (sib.order + next.order) / 2 : sib.order + 1;
  const b = new ChangeBuilder(data, ctx);
  const role = makeRole(b, sib.managerId, order, { departmentId: sib.departmentId, ...fields });
  const mgr = sib.managerId ? data.roles[sib.managerId] : null;
  return { op: b.build('addRole', `Added ${roleName(role)} under ${roleName(mgr)}`)!, roleId: role.id };
}

export type EditableRoleFields = Partial<Pick<Role, 'title' | 'location' | 'grade' | 'notes' | 'departmentId' | 'dottedManagerIds'>>;

export function updateRole(data: ChartData, ctx: ActorContext, roleId: ID, changes: EditableRoleFields): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  if (changes.dottedManagerIds) {
    changes = { ...changes, dottedManagerIds: [...new Set(changes.dottedManagerIds)].filter((id) => id !== roleId && data.roles[id]) };
  }
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, changes);
  const fields = fieldNames(changes);
  return b.build('updateRole', `Edited ${roleName(r)} (${fields})`);
}

/**
 * Change a role's manager; its whole branch moves with it.
 * `beforeSiblingId` places it before that sibling, otherwise it goes last.
 */
export function moveRole(data: ChartData, ctx: ActorContext, roleId: ID, newManagerId: ID | null, beforeSiblingId?: ID): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  if (newManagerId && !data.roles[newManagerId]) throw new CommandError('New manager not found');
  if (newManagerId && isInBranch(data, roleId, newManagerId)) throw new CommandError('A role cannot report to itself or to someone in its own branch');
  const idx = buildTreeIndex(data);
  const sibs = childrenOf(idx, newManagerId).filter((s) => s.id !== roleId);
  let order: number;
  const bi = beforeSiblingId ? sibs.findIndex((s) => s.id === beforeSiblingId) : -1;
  if (bi >= 0) order = bi === 0 ? sibs[0].order - 1 : (sibs[bi - 1].order + sibs[bi].order) / 2;
  else order = sibs.length ? sibs[sibs.length - 1].order + 1 : 0;
  const b = new ChangeBuilder(data, ctx);
  const changes: Partial<Role> = { managerId: newManagerId, order };
  // Dotted line to the new solid manager would be redundant.
  if (newManagerId && r.dottedManagerIds.includes(newManagerId)) changes.dottedManagerIds = r.dottedManagerIds.filter((d) => d !== newManagerId);
  b.update('role', roleId, changes);
  const mgr = newManagerId ? data.roles[newManagerId] : null;
  return b.build('moveRole', `Moved ${roleName(r)} under ${roleName(mgr)}`);
}

/** Remove people no longer holding any seat. */
function removeOrphanPeople(b: ChangeBuilder, personIds: ID[]) {
  if (!personIds.length) return;
  const held = new Set<ID>();
  const roleIds = new Set([...Object.keys(b.data.roles)]);
  for (const id of roleIds) {
    const r = b.get('role', id);
    if (r) for (const s of r.seats) if (s.personId) held.add(s.personId);
  }
  for (const p of personIds) if (!held.has(p)) b.remove('person', p);
}

/**
 * Delete a role. mode 'branch' deletes everything beneath it too;
 * 'reparent' moves its direct reports up to its manager.
 */
export function deleteRole(data: ChartData, ctx: ActorContext, roleId: ID, mode: 'branch' | 'reparent'): Operation | null {
  const r = data.roles[roleId];
  if (!r) return null;
  const idx = buildTreeIndex(data);
  const b = new ChangeBuilder(data, ctx);
  const doomed = mode === 'branch' ? [roleId, ...descendantIds(idx, roleId)] : [roleId];
  const doomedSet = new Set(doomed);
  const people: ID[] = [];
  for (const id of doomed) {
    for (const s of data.roles[id].seats) if (s.personId) people.push(s.personId);
    b.remove('role', id);
  }
  if (mode === 'reparent') {
    const kids = childrenOf(idx, roleId);
    const parentKey = r.managerId && data.roles[r.managerId] ? r.managerId : null;
    const sibs = childrenOf(idx, parentKey);
    const next = sibs[sibs.findIndex((s) => s.id === roleId) + 1];
    const hi = next ? next.order : r.order + 1;
    kids.forEach((k, i) => {
      b.update('role', k.id, { managerId: r.managerId, order: r.order + ((hi - r.order) * (i + 1)) / (kids.length + 1) });
    });
  }
  // Drop dotted lines pointing at deleted roles.
  for (const other of Object.values(data.roles)) {
    if (doomedSet.has(other.id)) continue;
    if (other.dottedManagerIds.some((d) => doomedSet.has(d))) {
      b.update('role', other.id, { dottedManagerIds: other.dottedManagerIds.filter((d) => !doomedSet.has(d)) });
    }
  }
  removeOrphanPeople(b, people);
  const extra = doomed.length > 1 ? ` and ${doomed.length - 1} roles beneath it` : '';
  return b.build('deleteRole', `Deleted ${roleName(r)}${extra}`);
}

/** Set the department on a role and everyone beneath it. */
export function setDepartmentOnBranch(data: ChartData, ctx: ActorContext, roleId: ID, departmentId: ID | null): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  if (departmentId && !data.departments[departmentId]) throw new CommandError('Department not found');
  const idx = buildTreeIndex(data);
  const b = new ChangeBuilder(data, ctx);
  for (const id of [roleId, ...descendantIds(idx, roleId)]) b.update('role', id, { departmentId });
  const label = departmentId ? `“${departmentLabel(data, departmentId)}”` : 'no department';
  return b.build('setDepartmentOnBranch', `Set ${label} on ${roleName(r)} and its reporting line`);
}

export type BulkRoleFields = Partial<Pick<Role, 'departmentId' | 'location' | 'grade'>>;

export function bulkUpdateRoles(data: ChartData, ctx: ActorContext, roleIds: ID[], changes: BulkRoleFields): Operation | null {
  const b = new ChangeBuilder(data, ctx);
  for (const id of roleIds) if (data.roles[id]) b.update('role', id, changes);
  return b.build('bulkUpdateRoles', `Edited ${roleIds.length} roles (${fieldNames(changes)})`);
}

// ---- Seats & people ---------------------------------------------------------

/** Change headcount. Shrinking removes vacant seats only. */
export function setHeadcount(data: ChartData, ctx: ActorContext, roleId: ID, n: number): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  n = Math.max(1, Math.floor(n));
  let seats = r.seats.slice();
  if (n > seats.length) {
    // New seats join the role's shift when all existing seats share one.
    const sh = roleShift(data, r);
    while (seats.length < n) seats.push({ ...newSeat(ctx), shiftId: sh === 'mixed' ? null : sh });
  } else if (n < seats.length) {
    const vacantIdx = seats.map((s, i) => (s.personId ? -1 : i)).filter((i) => i >= 0);
    const toRemove = seats.length - n;
    if (vacantIdx.length < toRemove) throw new CommandError(`Only ${vacantIdx.length} seat(s) are vacant; vacate seats before reducing headcount to ${n}.`);
    const drop = new Set(vacantIdx.slice(-toRemove));
    seats = seats.filter((_, i) => !drop.has(i));
  }
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, { seats });
  return b.build('setHeadcount', `Set headcount of ${roleName(r)} to ${n}`);
}

export type PersonFields = Partial<Pick<Person, 'name' | 'email' | 'photo' | 'startDate'>>;

/**
 * Put a person in a seat. If the seat already has someone, updates that
 * person instead. An empty name vacates the seat.
 */
export function assignPerson(data: ChartData, ctx: ActorContext, roleId: ID, seatId: ID, fields: PersonFields): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  const seat = r.seats.find((s) => s.id === seatId);
  if (!seat) throw new CommandError('Seat not found');
  if (fields.name !== undefined && fields.name.trim() === '') return vacateSeat(data, ctx, roleId, seatId);
  if (seat.personId && data.people[seat.personId]) return updatePerson(data, ctx, seat.personId, fields);
  if (!fields.name?.trim()) throw new CommandError('A name is required');
  const b = new ChangeBuilder(data, ctx);
  const person = b.create('person', {
    id: ctx.uuid(),
    chartId: data.chart.id,
    name: fields.name.trim(),
    email: fields.email ?? '',
    photo: fields.photo ?? '',
    startDate: fields.startDate ?? null,
  });
  b.update('role', roleId, { seats: r.seats.map((s) => (s.id === seatId ? { ...s, personId: person.id } : s)) });
  return b.build('assignPerson', `Assigned ${person.name} to ${roleName(r)}`);
}

/** Assign an existing person (e.g. someone holding another role too). */
export function assignExistingPerson(data: ChartData, ctx: ActorContext, roleId: ID, seatId: ID, personId: ID): Operation | null {
  const r = data.roles[roleId];
  const p = data.people[personId];
  if (!r || !p) throw new CommandError('Role or person not found');
  const prev = r.seats.find((s) => s.id === seatId)?.personId;
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, { seats: r.seats.map((s) => (s.id === seatId ? { ...s, personId } : s)) });
  if (prev && prev !== personId) removeOrphanPeople(b, [prev]);
  return b.build('assignPerson', `Assigned ${p.name} to ${roleName(r)}`);
}

export function vacateSeat(data: ChartData, ctx: ActorContext, roleId: ID, seatId: ID): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  const seat = r.seats.find((s) => s.id === seatId);
  if (!seat?.personId) return null;
  const who = data.people[seat.personId]?.name ?? 'person';
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, {
    seats: r.seats.map((s) => (s.id === seatId ? { ...s, personId: null, vacancy: { ...s.vacancy, dateOpened: ctx.today(), hiringStatus: 'not_started' } } : s)),
  });
  removeOrphanPeople(b, [seat.personId]);
  return b.build('vacateSeat', `Removed ${who} from ${roleName(r)}`);
}

export function updateSeatVacancy(data: ChartData, ctx: ActorContext, roleId: ID, seatId: ID, changes: Partial<VacancyInfo>): Operation | null {
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, { seats: r.seats.map((s) => (s.id === seatId ? { ...s, vacancy: { ...s.vacancy, ...changes } } : s)) });
  return b.build('updateSeat', `Edited vacancy on ${roleName(r)}`);
}

export function updatePerson(data: ChartData, ctx: ActorContext, personId: ID, changes: PersonFields): Operation | null {
  const p = data.people[personId];
  if (!p) throw new CommandError('Person not found');
  const b = new ChangeBuilder(data, ctx);
  b.update('person', personId, { ...changes, ...(changes.name !== undefined ? { name: changes.name.trim() } : {}) });
  return b.build('updatePerson', `Edited ${changes.name ?? p.name}`);
}

// ---- Departments ------------------------------------------------------------

export function addDepartment(data: ChartData, ctx: ActorContext, name: string, parentId: ID | null = null) {
  name = name.trim();
  if (!name) throw new CommandError('Department name is required');
  if (parentId && !data.departments[parentId]) throw new CommandError('Parent department not found');
  const dup = Object.values(data.departments).find((d) => d.parentId === parentId && d.name.toLowerCase() === name.toLowerCase());
  if (dup) throw new CommandError(`“${name}” already exists here`);
  const b = new ChangeBuilder(data, ctx);
  const used = Object.values(data.departments)
    .filter((d) => !d.parentId)
    .map((d) => d.color);
  const parent = parentId ? data.departments[parentId] : null;
  const dept = b.create('department', {
    id: ctx.uuid(),
    chartId: data.chart.id,
    name,
    parentId,
    color: parent ? parent.color : nextDepartmentColor(used),
  });
  return { op: b.build('addDepartment', `Added department “${departmentLabel({ ...data, departments: { ...data.departments, [dept.id]: dept } }, dept.id)}”`)!, departmentId: dept.id };
}

export function updateDepartment(data: ChartData, ctx: ActorContext, id: ID, changes: Partial<Pick<Department, 'name' | 'parentId' | 'color' | 'ownColor'>>): Operation | null {
  const d = data.departments[id];
  if (!d) throw new CommandError('Department not found');
  if (changes.parentId) {
    let cur: ID | null = changes.parentId;
    while (cur) {
      if (cur === id) throw new CommandError('A department cannot sit inside itself');
      cur = data.departments[cur]?.parentId ?? null;
    }
  }
  if (changes.name !== undefined) {
    changes = { ...changes, name: changes.name.trim() };
    if (!changes.name) throw new CommandError('Department name is required');
  }
  const b = new ChangeBuilder(data, ctx);
  b.update('department', id, changes);
  return b.build('updateDepartment', `Edited department “${d.name}”`);
}

/** Delete a department: its sub-departments and roles move up to its parent. */
export function deleteDepartment(data: ChartData, ctx: ActorContext, id: ID): Operation | null {
  const d = data.departments[id];
  if (!d) return null;
  const b = new ChangeBuilder(data, ctx);
  for (const c of Object.values(data.departments)) if (c.parentId === id) b.update('department', c.id, { parentId: d.parentId });
  for (const r of Object.values(data.roles)) if (r.departmentId === id) b.update('role', r.id, { departmentId: d.parentId });
  b.remove('department', id);
  return b.build('deleteDepartment', `Deleted department “${d.name}”`);
}

// ---- Chart ------------------------------------------------------------------

export function renameChart(data: ChartData, ctx: ActorContext, name: string): Operation | null {
  const b = new ChangeBuilder(data, ctx);
  b.update('chart', data.chart.id, { name: name.trim() || 'Untitled chart' });
  return b.build('renameChart', `Renamed chart to “${name.trim()}”`);
}

/** Move several roles under one manager as a single operation. Roles that would create a cycle are skipped. */
export function bulkMoveRoles(data: ChartData, ctx: ActorContext, roleIds: ID[], newManagerId: ID | null): { op: Operation | null; skipped: ID[] } {
  if (newManagerId && !data.roles[newManagerId]) throw new CommandError('New manager not found');
  const idx = buildTreeIndex(data);
  const sibs = childrenOf(idx, newManagerId);
  let order = sibs.length ? sibs[sibs.length - 1].order + 1 : 0;
  const b = new ChangeBuilder(data, ctx);
  const skipped: ID[] = [];
  for (const id of roleIds) {
    const r = data.roles[id];
    if (!r) continue;
    if (newManagerId && isInBranch(data, id, newManagerId)) {
      skipped.push(id);
      continue;
    }
    if ((r.managerId ?? null) === newManagerId) continue;
    b.update('role', id, { managerId: newManagerId, order: order++, dottedManagerIds: r.dottedManagerIds.filter((d) => d !== newManagerId) });
  }
  const mgr = newManagerId ? data.roles[newManagerId] : null;
  return { op: b.build('moveRole', `Moved ${roleIds.length - skipped.length} roles under ${roleName(mgr)}`), skipped };
}

/**
 * An operation that turns `data` into `target` (same chart): used to restore
 * a snapshot. It is an ordinary operation, so a restore can be undone.
 */
export function restoreState(data: ChartData, ctx: ActorContext, target: ChartData, summary: string): Operation | null {
  const patches: Patch[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const tables = [
    ['department', data.departments, target.departments],
    ['shift', data.shifts, target.shifts],
    ['person', data.people, target.people],
    ['role', data.roles, target.roles],
  ] as const;
  for (const [kind, cur, tgt] of tables) {
    for (const id of new Set([...Object.keys(cur), ...Object.keys(tgt)])) {
      const before = (cur as Record<ID, unknown>)[id] ?? null;
      const after = (tgt as Record<ID, unknown>)[id] ?? null;
      if (!same(before, after)) patches.push({ kind, id, before, after } as Patch);
    }
  }
  if (!patches.length) return null;
  return { id: ctx.uuid(), chartId: data.chart.id, type: 'restoreSnapshot', summary, patches, at: ctx.now(), by: ctx.userId };
}

const FIELD_NAMES: Record<string, string> = { departmentId: 'department', managerId: 'manager', dottedManagerIds: 'dotted-line managers' };
const fieldNames = (changes: object) =>
  Object.keys(changes)
    .map((k) => FIELD_NAMES[k] ?? k)
    .join(', ');

// ---- Sub-department colours ---------------------------------------------------------

/** Give a sub-department its own colour (starting from an automatic shade of its parent's), or go back to the parent's. */
export function setDepartmentOwnColor(data: ChartData, ctx: ActorContext, id: ID, on: boolean): Operation | null {
  const d = data.departments[id];
  if (!d) throw new CommandError('Department not found');
  if (!d.parentId) throw new CommandError('Top-level departments always have their own colour');
  const b = new ChangeBuilder(data, ctx);
  b.update('department', id, on ? { ownColor: true, color: autoShade(data, id) } : { ownColor: false });
  return b.build('updateDepartment', on ? `Gave “${d.name}” its own colour` : `“${d.name}” uses its parent's colour again`);
}

// ---- Shifts ---------------------------------------------------------------------------

export function addShift(data: ChartData, ctx: ActorContext, name: string): { op: Operation; shiftId: ID } {
  name = name.trim();
  if (!name) throw new CommandError('Shift name is required');
  if (Object.values(data.shifts).some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new CommandError(`“${name}” already exists`);
  const list = shiftList(data);
  const used = new Set(list.map((s) => s.color));
  const color = SHIFT_COLORS.find((c) => !used.has(c)) ?? nextDepartmentColor([...used]);
  const b = new ChangeBuilder(data, ctx);
  const s = b.create('shift', { id: ctx.uuid(), chartId: data.chart.id, name, color, order: list.length ? list[list.length - 1].order + 1 : 0 });
  return { op: b.build('addShift', `Added shift “${name}”`)!, shiftId: s.id };
}

export function updateShift(data: ChartData, ctx: ActorContext, id: ID, changes: { name?: string; color?: string; order?: number }): Operation | null {
  const s = data.shifts[id];
  if (!s) throw new CommandError('Shift not found');
  if (changes.name !== undefined) {
    const name = changes.name.trim();
    if (!name) throw new CommandError('Shift name is required');
    if (Object.values(data.shifts).some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new CommandError(`“${name}” already exists`);
    changes = { ...changes, name };
  }
  const b = new ChangeBuilder(data, ctx);
  b.update('shift', id, changes);
  return b.build('updateShift', `Edited shift “${s.name}”`);
}

/** Move a shift up or down the list. */
export function moveShift(data: ChartData, ctx: ActorContext, id: ID, dir: -1 | 1): Operation | null {
  const list = shiftList(data);
  const i = list.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return null;
  const b = new ChangeBuilder(data, ctx);
  list.forEach((s, k) => {
    const want = k === i ? j : k === j ? i : k;
    if (s.order !== want) b.update('shift', s.id, { order: want });
  });
  return b.build('updateShift', `Reordered shifts`);
}

/** Delete a shift; seats on it become "no shift". */
export function deleteShift(data: ChartData, ctx: ActorContext, id: ID): Operation | null {
  const s = data.shifts[id];
  if (!s) return null;
  const b = new ChangeBuilder(data, ctx);
  for (const r of Object.values(data.roles))
    if (r.seats.some((x) => x.shiftId === id)) b.update('role', r.id, { seats: r.seats.map((x) => (x.shiftId === id ? { ...x, shiftId: null } : x)) });
  b.remove('shift', id);
  return b.build('deleteShift', `Deleted shift “${s.name}”`);
}

function checkShift(data: ChartData, shiftId: ID | null) {
  if (shiftId && !data.shifts[shiftId]) throw new CommandError('Shift not found');
}

/** Put every seat of these roles on one shift (or none). */
export function setRolesShift(data: ChartData, ctx: ActorContext, roleIds: ID[], shiftId: ID | null): Operation | null {
  checkShift(data, shiftId);
  const b = new ChangeBuilder(data, ctx);
  for (const id of roleIds) {
    const r = data.roles[id];
    if (!r || r.seats.every((s) => (s.shiftId ?? null) === shiftId)) continue;
    b.update('role', id, { seats: r.seats.map((s) => ({ ...s, shiftId })) });
  }
  const label = shiftId ? `“${data.shifts[shiftId].name}”` : 'no shift';
  const what = roleIds.length === 1 && data.roles[roleIds[0]] ? roleName(data.roles[roleIds[0]]) : `${roleIds.length} roles`;
  return b.build('setShift', `Set ${what} to ${label}`);
}

/** Put one seat on a shift (or none). */
export function setSeatShift(data: ChartData, ctx: ActorContext, roleId: ID, seatId: ID, shiftId: ID | null): Operation | null {
  checkShift(data, shiftId);
  const r = data.roles[roleId];
  if (!r) throw new CommandError('Role not found');
  const b = new ChangeBuilder(data, ctx);
  b.update('role', roleId, { seats: r.seats.map((s) => (s.id === seatId ? { ...s, shiftId } : s)) });
  return b.build('setShift', `Changed a seat's shift on ${roleName(r)}`);
}

/**
 * Sub-departments that look like shifts: the same name used under two or
 * more different parents (e.g. "Shift A" under Support and under Warehouse).
 */
export function repeatedSubDepartmentNames(data: ChartData): { name: string; departmentIds: ID[] }[] {
  const by = new Map<string, Department[]>();
  for (const d of Object.values(data.departments)) {
    if (!d.parentId) continue;
    const k = d.name.trim().toLowerCase();
    by.set(k, [...(by.get(k) ?? []), d]);
  }
  return [...by.values()]
    .filter((ds) => new Set(ds.map((d) => d.parentId)).size > 1)
    .map((ds) => ({ name: ds[0].name, departmentIds: ds.map((d) => d.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Turn every department with this name into a shift: roles in those
 * departments move to the parent department and their seats join the shift
 * (created if needed). Sub-departments inside them move up too. One undoable step.
 */
export function convertDepartmentsToShift(data: ChartData, ctx: ActorContext, name: string): { op: Operation | null; roles: number; departments: number } {
  const key = name.trim().toLowerCase();
  const depts = Object.values(data.departments).filter((d) => d.name.trim().toLowerCase() === key);
  if (!depts.length) throw new CommandError(`No department called “${name}”`);
  const b = new ChangeBuilder(data, ctx);
  let shift = Object.values(data.shifts).find((s) => s.name.trim().toLowerCase() === key);
  if (!shift) {
    const added = addShift(data, ctx, depts[0].name);
    for (const p of added.op.patches) if (p.kind === 'shift') shift = b.create('shift', p.after as never);
  }
  const ids = new Set(depts.map((d) => d.id));
  // Parent to move into, skipping over any departments being converted.
  const target = (d: Department): ID | null => {
    let p = d.parentId;
    while (p && ids.has(p)) p = data.departments[p]?.parentId ?? null;
    return p;
  };
  let roles = 0;
  // Everyone inside a converted department (at any depth) joins the shift.
  const inside = new Set<ID>();
  for (const d of depts) for (const x of departmentSubtree(data, d.id)) inside.add(x);
  for (const r of Object.values(data.roles)) {
    if (!r.departmentId || !inside.has(r.departmentId)) continue;
    roles++;
    const departmentId = ids.has(r.departmentId) ? target(data.departments[r.departmentId]) : r.departmentId;
    b.update('role', r.id, { departmentId, seats: r.seats.map((s) => ({ ...s, shiftId: shift!.id })) });
  }
  for (const c of Object.values(data.departments)) if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) b.update('department', c.id, { parentId: target(c) });
  for (const d of depts) b.remove('department', d.id);
  return { op: b.build('convertToShift', `Turned ${depts.length} “${depts[0].name}” sub-department(s) into a shift`), roles, departments: depts.length };
}
