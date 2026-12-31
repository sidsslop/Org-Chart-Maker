// Change operations. Every edit to a chart is one Operation: a named, typed
// change carrying the before/after value of each record it touches. This
// makes every operation invertible (undo/redo), replayable (version history),
// auditable, and later reviewable as a change proposal.

import type { ActorContext } from './context';
import type { ChartData, EntityKind, EntityOf, ID } from './types';

export type OpType =
  | 'createChart'
  | 'addShift'
  | 'updateShift'
  | 'deleteShift'
  | 'setShift'
  | 'convertToShift'
  | 'renameChart'
  | 'addRole'
  | 'updateRole'
  | 'moveRole'
  | 'deleteRole'
  | 'setDepartmentOnBranch'
  | 'bulkUpdateRoles'
  | 'setHeadcount'
  | 'assignPerson'
  | 'vacateSeat'
  | 'updateSeat'
  | 'updatePerson'
  | 'addDepartment'
  | 'updateDepartment'
  | 'deleteDepartment'
  | 'import'
  | 'restoreSnapshot'
  | 'undo'
  | 'redo';

export interface Patch<K extends EntityKind = EntityKind> {
  kind: K;
  id: ID;
  before: EntityOf<K> | null; // null = record did not exist
  after: EntityOf<K> | null; // null = record deleted
}

export interface Operation {
  id: ID;
  chartId: ID;
  type: OpType;
  /** Human-readable description, e.g. "Moved Sales Rep under VP Sales". */
  summary: string;
  patches: Patch[];
  at: string;
  by: string;
  /** For undo/redo ops: the operation being reverted or re-applied. */
  refOpId?: ID;
}

const tableOf = (data: ChartData, kind: EntityKind): Record<ID, unknown> | null =>
  kind === 'role'
    ? data.roles
    : kind === 'person'
      ? data.people
      : kind === 'department'
        ? data.departments
        : kind === 'shift'
          ? data.shifts
          : null;

/** Apply an operation, returning new state (structural sharing; input untouched). */
export function applyOp(data: ChartData, op: Operation): ChartData {
  const next: ChartData = { ...data };
  const copied = new Set<EntityKind>();
  for (const p of op.patches) {
    if (p.kind === 'chart') {
      if (p.after) next.chart = p.after as ChartData['chart'];
      continue;
    }
    if (!copied.has(p.kind)) {
      copied.add(p.kind);
      if (p.kind === 'role') next.roles = { ...next.roles };
      if (p.kind === 'person') next.people = { ...next.people };
      if (p.kind === 'department') next.departments = { ...next.departments };
      if (p.kind === 'shift') next.shifts = { ...next.shifts };
    }
    const table = tableOf(next, p.kind)!;
    if (p.after) table[p.id] = p.after;
    else delete table[p.id];
  }
  return next;
}

/** The patches that undo `op`. */
export function invertPatches(patches: Patch[]): Patch[] {
  return patches
    .slice()
    .reverse()
    .map((p) => ({ ...p, before: p.after, after: p.before }) as Patch);
}

export function makeUndoOp(op: Operation, ctx: ActorContext): Operation {
  return {
    id: ctx.uuid(),
    chartId: op.chartId,
    type: 'undo',
    summary: `Undo: ${op.summary}`,
    patches: invertPatches(op.patches),
    at: ctx.now(),
    by: ctx.userId,
    refOpId: op.id,
  };
}

export function makeRedoOp(op: Operation, ctx: ActorContext): Operation {
  return {
    ...op,
    id: ctx.uuid(),
    type: 'redo',
    summary: `Redo: ${op.summary}`,
    at: ctx.now(),
    by: ctx.userId,
    refOpId: op.id,
  };
}

/**
 * Collects changes while a command runs. Reads see earlier writes from the
 * same command; several writes to one record collapse into a single patch.
 * Audit fields are stamped automatically.
 */
export class ChangeBuilder {
  private patches = new Map<string, Patch>();
  private order: string[] = [];
  readonly data: ChartData;
  readonly ctx: ActorContext;

  constructor(data: ChartData, ctx: ActorContext) {
    this.data = data;
    this.ctx = ctx;
  }

  get<K extends EntityKind>(kind: K, id: ID): EntityOf<K> | null {
    const key = `${kind}:${id}`;
    const p = this.patches.get(key);
    if (p) return p.after as EntityOf<K> | null;
    if (kind === 'chart') return (this.data.chart.id === id ? this.data.chart : null) as EntityOf<K> | null;
    return ((tableOf(this.data, kind) as Record<ID, EntityOf<K>>)[id] ?? null) as EntityOf<K> | null;
  }

  private record<K extends EntityKind>(kind: K, id: ID, after: EntityOf<K> | null) {
    const key = `${kind}:${id}`;
    const existing = this.patches.get(key);
    if (existing) {
      existing.after = after;
      return;
    }
    const before = this.get(kind, id);
    this.patches.set(key, { kind, id, before, after } as Patch);
    this.order.push(key);
  }

  /** Create a record (audit fields are filled in). */
  create<K extends EntityKind>(kind: K, value: Omit<EntityOf<K>, 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy'>): EntityOf<K> {
    const t = this.ctx.now();
    const full = { ...value, createdAt: t, updatedAt: t, createdBy: this.ctx.userId, updatedBy: this.ctx.userId } as EntityOf<K>;
    this.record(kind, (value as { id: ID }).id, full);
    return full;
  }

  /** Shallow-merge changes into an existing record. No-op if nothing changes. */
  update<K extends EntityKind>(kind: K, id: ID, changes: Partial<EntityOf<K>>): EntityOf<K> | null {
    const cur = this.get(kind, id);
    if (!cur) return null;
    let changed = false;
    for (const k of Object.keys(changes) as (keyof EntityOf<K>)[]) {
      if (!shallowEqual(cur[k], changes[k])) changed = true;
    }
    if (!changed) return cur;
    const next = { ...cur, ...changes, updatedAt: this.ctx.now(), updatedBy: this.ctx.userId } as EntityOf<K>;
    this.record(kind, id, next);
    return next;
  }

  remove(kind: EntityKind, id: ID) {
    if (this.get(kind, id)) this.record(kind, id, null);
  }

  /** Finish; returns null if nothing actually changed. */
  build(type: OpType, summary: string): Operation | null {
    const patches = this.order
      .map((k) => this.patches.get(k)!)
      .filter((p) => !(p.before === null && p.after === null));
    if (patches.length === 0) return null;
    return {
      id: this.ctx.uuid(),
      chartId: this.data.chart.id,
      type,
      summary,
      patches,
      at: this.ctx.now(),
      by: this.ctx.userId,
    };
  }
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
