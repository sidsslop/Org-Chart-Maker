// High-level UI actions shared by buttons, keyboard shortcuts and menus.

import * as cmd from '../model/commands';
import { childrenOf } from '../model/queries';
import type { ID } from '../model/types';
import { useApp } from './store';

const app = () => useApp.getState();

/** Add a report under `managerId` (or a top-level role) and start editing its title. */
export function addSubordinateTo(managerId: ID | null) {
  let newId: ID | null = null;
  const ok = app().run((d, ctx) => {
    const r = cmd.addSubordinate(d, ctx, managerId);
    newId = r.roleId;
    return r.op;
  });
  if (ok && newId) {
    if (managerId) app().reveal(newId);
    app().setEditing({ roleId: newId, field: 'title' });
  }
}

export function addPeerTo(siblingId: ID) {
  let newId: ID | null = null;
  const ok = app().run((d, ctx) => {
    const r = cmd.addPeer(d, ctx, siblingId);
    newId = r.roleId;
    return r.op;
  });
  if (ok && newId) app().setEditing({ roleId: newId, field: 'title' });
}

/** Delete, asking first if the role has reports. */
export function deleteWithConfirm(id: ID) {
  const s = app();
  if (childrenOf(s.idx, id).length) return s.requestDelete(id);
  const next = s.data!.roles[id]?.managerId ?? null;
  if (s.run((d, ctx) => cmd.deleteRole(d, ctx, id, 'branch'))) s.select(next);
}

export function commitTitle(id: ID, title: string) {
  const t = title.trim();
  if (!t) return;
  app().run((d, ctx) => cmd.updateRole(d, ctx, id, { title: t }));
}

/** Inline person edit: for single-seat roles, set/rename/clear the person. */
export function commitPerson(id: ID, name: string) {
  const role = app().data?.roles[id];
  if (!role) return;
  const seat = role.seats.find((s) => !s.personId) ?? role.seats[0];
  const target = role.seats.length === 1 ? role.seats[0] : seat;
  if (!name.trim() && !target.personId) return;
  app().run((d, ctx) => cmd.assignPerson(d, ctx, id, target.id, { name }));
}
