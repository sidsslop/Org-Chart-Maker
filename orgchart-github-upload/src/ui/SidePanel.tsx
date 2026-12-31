import { useMemo } from 'react';
import * as cmd from '../model/commands';
import { childrenOf, descendantIds, isInBranch, roleSeatCounts } from '../model/queries';
import type { HiringStatus, ID, Priority, Role, Seat } from '../model/types';
import type { LayoutMode } from '../storage/types';
import { deleteWithConfirm } from './actions';
import { DepartmentPicker } from './DepartmentPicker';
import { Field, TextField } from './fields';
import { ShiftSelect } from './ShiftSelect';
import { roleShift } from '../model/coloring';
import { useApp } from './store';

export function SidePanel({ effectiveMode }: { effectiveMode: Map<ID, Exclude<LayoutMode, 'auto'>> }) {
  const data = useApp((s) => s.data)!;
  const idx = useApp((s) => s.idx);
  const id = useApp((s) => s.selectedId);
  const view = useApp((s) => s.view)!;
  const stats = useApp((s) => s.stats);
  const readOnly = useApp((s) => s.readOnly);
  const role = id ? data.roles[id] : null;

  const sortedRoles = useMemo(() => Object.values(data.roles).sort((a, b) => a.title.localeCompare(b.title)), [data.roles]);

  if (!role) {
    return (
      <aside className="panel">
        <div className="panel-empty">
          <p>Select a role to see its details.</p>
          <ul className="tips">
            <li>
              <kbd>Tab</kbd> add a report · <kbd>Enter</kbd> add a peer
            </li>
            <li>
              <kbd>F2</kbd> or double-click to rename
            </li>
            <li>
              <kbd>←↑→↓</kbd> move · <kbd>Space</kbd> collapse
            </li>
            <li>
              <kbd>Del</kbd> delete · <kbd>⌘Z</kbd> undo
            </li>
          </ul>
        </div>
      </aside>
    );
  }

  const run = useApp.getState().run;
  const upd = (changes: cmd.EditableRoleFields) => run((d, ctx) => cmd.updateRole(d, ctx, role.id, changes));
  const reports = childrenOf(idx, role.id);
  const branchSize = descendantIds(idx, role.id).length;
  const counts = roleSeatCounts(role);
  const st = stats.get(role.id);
  const mode = view.layoutOverrides[role.id] ?? 'auto';
  const eff = effectiveMode.get(role.id);
  const managerOptions = sortedRoles.filter((r) => !isInBranch(data, role.id, r.id));

  return (
    <aside className="panel">
      <div className="panel-head">
        <span className="panel-kicker">Role</span>
        <button className="icon" title="Close panel" onClick={() => useApp.getState().select(null)}>
          ×
        </button>
      </div>

      <fieldset disabled={readOnly}>
        <Field label="Title">
          <TextField value={role.title} onCommit={(v) => v.trim() && upd({ title: v })} />
        </Field>

        <Field label="Department">
          <DepartmentPicker value={role.departmentId} onChange={(dep) => upd({ departmentId: dep })} />
        </Field>
        {branchSize > 0 && (
          <button className="link" onClick={() => run((d, ctx) => cmd.setDepartmentOnBranch(d, ctx, role.id, role.departmentId))}>
            Apply department to this entire reporting line ({branchSize + 1} roles)
          </button>
        )}

        <Field label="Manager">
          <select
            value={role.managerId ?? ''}
            onChange={(e) => {
              run((d, ctx) => cmd.moveRole(d, ctx, role.id, e.target.value || null));
              useApp.getState().reveal(role.id);
            }}
          >
            <option value="">— Top level —</option>
            {managerOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        </Field>

        <DottedManagers role={role} options={managerOptions.filter((r) => r.id !== role.managerId)} onChange={(ids) => upd({ dottedManagerIds: ids })} />

        <div className="two">
          <Field label="Location">
            <TextField value={role.location} onCommit={(v) => upd({ location: v })} />
          </Field>
          <Field label="Grade">
            <TextField value={role.grade} onCommit={(v) => upd({ grade: v })} />
          </Field>
        </div>
        <Field label={role.seats.length > 1 ? 'Shift (all seats)' : 'Shift'}>
          <ShiftSelect value={roleShift(data, role)} onChange={(sh) => run((d, ctx) => cmd.setRolesShift(d, ctx, [role.id], sh))} />
        </Field>
        <Field label="Notes">
          <TextField multiline value={role.notes} onCommit={(v) => upd({ notes: v })} />
        </Field>

        <div className="section-head">
          <span>
            People · {counts.filled}/{counts.total} filled
          </span>
          <label className="headcount">
            Headcount
            <input
              type="number"
              min={1}
              max={500}
              value={counts.total}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (n >= 1) run((d, ctx) => cmd.setHeadcount(d, ctx, role.id, n));
              }}
            />
          </label>
        </div>
        {role.seats.map((seat, i) => (
          <SeatEditor key={seat.id} role={role} seat={seat} index={i} />
        ))}
      </fieldset>

      {reports.length > 0 && (
        <>
          <div className="section-head">
            <span>Reporting line</span>
          </div>
          {st && (
            <p className="stat-line">
              {st.roleCount} roles beneath · {st.total} seats · {st.filled} filled · <span className={st.vacant ? 'warn' : ''}>{st.vacant} vacant</span>
            </p>
          )}
          <Field label="Arrange direct reports" hint={mode === 'auto' && eff ? `Auto is currently using: ${eff}` : undefined}>
            <div className="segmented">
              {(['auto', 'row', 'stack', 'grid'] as LayoutMode[]).map((m) => (
                <button
                  key={m}
                  className={mode === m ? 'on' : ''}
                  onClick={() => {
                    const o = { ...view.layoutOverrides };
                    if (m === 'auto') delete o[role.id];
                    else o[role.id] = m;
                    useApp.getState().updateView({ layoutOverrides: o });
                  }}
                >
                  {m === 'auto' ? 'Auto' : m === 'row' ? 'Row' : m === 'stack' ? 'Stack' : 'Grid'}
                </button>
              ))}
            </div>
          </Field>
          <div className="row">
            <button onClick={() => useApp.getState().toggleCollapse(role.id)}>{view.collapsed.includes(role.id) ? 'Expand' : 'Collapse'}</button>
            <button onClick={() => useApp.getState().updateView({ focusRootId: role.id })} disabled={view.focusRootId === role.id}>
              Focus on this branch
            </button>
          </div>
        </>
      )}

      {!readOnly && (
        <div className="panel-foot">
          <button className="danger" onClick={() => deleteWithConfirm(role.id)}>
            Delete role
          </button>
        </div>
      )}
    </aside>
  );
}

function DottedManagers({ role, options, onChange }: { role: Role; options: Role[]; onChange: (ids: ID[]) => void }) {
  const data = useApp((s) => s.data)!;
  return (
    <Field label="Dotted-line managers">
      <div className="chips">
        {role.dottedManagerIds.map((id) => (
          <span key={id} className="chip">
            {data.roles[id]?.title ?? '?'}
            <button title="Remove dotted line" onClick={() => onChange(role.dottedManagerIds.filter((x) => x !== id))}>
              ×
            </button>
          </span>
        ))}
      </div>
      <select
        value=""
        onChange={(e) => {
          if (e.target.value) onChange([...role.dottedManagerIds, e.target.value]);
        }}
      >
        <option value="">+ Add dotted-line manager…</option>
        {options
          .filter((r) => !role.dottedManagerIds.includes(r.id))
          .map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
      </select>
    </Field>
  );
}

const PRIORITIES: Priority[] = ['high', 'medium', 'low'];
const STATUSES: [HiringStatus, string][] = [
  ['not_started', 'Not started'],
  ['recruiting', 'Recruiting'],
  ['offer_made', 'Offer made'],
];

function SeatEditor({ role, seat, index }: { role: Role; seat: Seat; index: number }) {
  const data = useApp((s) => s.data)!;
  const run = useApp.getState().run;
  const person = seat.personId ? data.people[seat.personId] : null;
  const label = role.seats.length > 1 ? `Seat ${index + 1}` : 'Person';
  // Per-seat shift, only when the role has several seats and shifts exist.
  const seatShift =
    role.seats.length > 1 && Object.keys(data.shifts).length > 0 ? (
      <ShiftSelect className="seat-shift" placeholder="No shift" value={seat.shiftId ?? null} onChange={(sh) => run((d, ctx) => cmd.setSeatShift(d, ctx, role.id, seat.id, sh))} />
    ) : null;

  if (person) {
    const updP = (c: cmd.PersonFields) => run((d, ctx) => cmd.updatePerson(d, ctx, person.id, c));
    return (
      <div className="seat filled">
        <div className="seat-head">
          <span>{label}</span>
          {seatShift}
          <button className="link" onClick={() => run((d, ctx) => cmd.vacateSeat(d, ctx, role.id, seat.id))}>
            Make vacant
          </button>
        </div>
        <TextField value={person.name} placeholder="Name" onCommit={(v) => run((d, ctx) => cmd.assignPerson(d, ctx, role.id, seat.id, { name: v }))} />
        <div className="two">
          <TextField value={person.email} placeholder="Email" type="email" onCommit={(v) => updP({ email: v })} />
          <TextField value={person.startDate ?? ''} type="date" onCommit={(v) => updP({ startDate: v || null })} />
        </div>
      </div>
    );
  }

  const updV = (c: Partial<Seat['vacancy']>) => run((d, ctx) => cmd.updateSeatVacancy(d, ctx, role.id, seat.id, c));
  const v = seat.vacancy;
  return (
    <div className="seat vacant">
      <div className="seat-head">
        <span>
          {label} · <span className="vacant-tag">VACANT</span>
        </span>
        {seatShift}
      </div>
      <TextField value="" placeholder="Assign a person (type a name)" onCommit={(name) => name.trim() && run((d, ctx) => cmd.assignPerson(d, ctx, role.id, seat.id, { name }))} />
      <div className="two">
        <Field label="Opened">
          <TextField type="date" value={v.dateOpened ?? ''} onCommit={(x) => updV({ dateOpened: x || null })} />
        </Field>
        <Field label="Budgeted">
          <select value={v.budgeted ? 'yes' : 'no'} onChange={(e) => updV({ budgeted: e.target.value === 'yes' })}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </Field>
        <Field label="Priority">
          <select value={v.priority} onChange={(e) => updV({ priority: e.target.value as Priority })}>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p[0].toUpperCase() + p.slice(1)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Hiring status">
          <select value={v.hiringStatus} onChange={(e) => updV({ hiringStatus: e.target.value as HiringStatus })}>
            {STATUSES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </div>
  );
}
