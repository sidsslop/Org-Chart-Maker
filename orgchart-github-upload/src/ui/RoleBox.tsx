import { memo, useEffect, useRef, useState } from 'react';
import type { PlacedBox } from '../layout/layout';
import type { BranchStats } from '../model/queries';
import type { Role } from '../model/types';
import type { Direction } from '../storage/types';
import type { ChangeKind } from '../model/diff';
import { dragFlag } from './search';
import { addPeerTo, addSubordinateTo, commitPerson, commitTitle } from './actions';
import { useApp, type EditField } from './store';

export interface RoleBoxProps {
  box: PlacedBox;
  role: Role;
  people: string[];
  deptColor: string | null;
  deptName: string;
  /** Shifts the role's seats work. */
  shifts: { id: string; name: string; color: string }[];
  stats: BranchStats;
  hasReports: boolean;
  collapsed: boolean;
  selected: boolean;
  editing: EditField | null;
  direction: Direction;
  readOnly: boolean;
  /** Extra state classes: search match/dim, drag source/target. */
  flags: string;
  changes: ChangeKind[] | undefined;
}

export const RoleBox = memo(function RoleBox(p: RoleBoxProps) {
  const { box, role, people, stats } = p;
  const filled = people.length;
  const total = role.seats.length;
  const state = filled === 0 ? 'vacant' : filled < total ? 'partial' : 'filled';
  // Inside stacks and outlines the next box is directly below, so controls go to the side.
  const lr = p.direction === 'lr' || box.groupOf !== null;

  // Editing on click needs the box to have been selected before this click began.
  const selectedAtMouseDown = useRef(false);
  const onClickField = (field: EditField) => (e: React.MouseEvent) => {
    const s = useApp.getState();
    if (selectedAtMouseDown.current && p.selected && !p.readOnly && !dragFlag.active) {
      e.stopPropagation();
      if (field === 'person' && total > 1) return s.setPanelOpen(true);
      s.setEditing({ roleId: role.id, field });
    }
  };

  return (
    <div
      className={`role-box ${state}${p.selected ? ' selected' : ''}${p.flags ? ' ' + p.flags : ''}${p.changes ? ' changed' : ''}`}
      data-role-id={role.id}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, ['--dept' as string]: p.deptColor ?? 'var(--no-dept)' }}
      onMouseDown={(e) => {
        selectedAtMouseDown.current = p.selected;
        if (e.button === 0) useApp.getState().select(role.id);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        useApp.getState().setEditing({ roleId: role.id, field: 'title' });
      }}
    >
      <div className="band" />
      {p.changes && (
        <div className="change-tags">
          {p.changes.map((c) => (
            <span key={c} className={`ctag ${c}`}>
              {CHANGE_SHORT[c]}
            </span>
          ))}
        </div>
      )}
      <div className="body">
        {p.editing === 'title' ? (
          <InlineInput className="title" initial={role.title} onCommit={(v) => commitTitle(role.id, v)} next="person" roleId={role.id} />
        ) : (
          <div className="title" title={role.title} onClick={onClickField('title')}>
            {role.title || 'Untitled role'}
          </div>
        )}
        {p.editing === 'person' ? (
          <InlineInput className="person" initial={total === 1 ? people[0] ?? '' : ''} placeholder="Person’s name (empty = vacant)" onCommit={(v) => commitPerson(role.id, v)} roleId={role.id} />
        ) : (
          <div className="person" onClick={onClickField('person')}>
            {total === 1 ? (
              filled ? <span className="name">{people[0]}</span> : <span className="vacant-tag">VACANT</span>
            ) : (
              <>
                <span className={`seats-tag ${state}`}>
                  {filled}/{total}
                </span>
                <span className="name names">{filled ? people.join(', ') : 'All seats vacant'}</span>
              </>
            )}
          </div>
        )}
        <div className="meta" title={[p.shifts.map((s) => s.name).join(', '), p.deptName].filter(Boolean).join(' · ')}>
          {p.shifts.map((s) => (
            <span key={s.id} className="shift-chip" style={{ ['--shift' as string]: s.color }}>
              {s.name}
            </span>
          ))}
          {p.deptName || <span className="muted">No department</span>}
          {role.location && <span className="muted"> · {role.location}</span>}
        </div>
        {p.hasReports && (
          <div className="branch" title={`Beneath this role: ${stats.roleCount} roles, ${stats.total} seats (${stats.filled} filled, ${stats.vacant} vacant)`}>
            <span>{stats.total} seats</span>
            <span>· {stats.filled} filled</span>
            <span className={stats.vacant ? 'warn' : ''}>· {stats.vacant} vacant</span>
          </div>
        )}
      </div>

      {p.hasReports && (
        <button
          className={`toggle ${lr ? 'lr' : 'tb'}${p.collapsed ? ' is-collapsed' : ''}`}
          title={p.collapsed ? `Expand (${stats.roleCount} roles beneath)` : 'Collapse'}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            useApp.getState().toggleCollapse(role.id);
          }}
        >
          {p.collapsed ? `+${stats.roleCount}` : '−'}
        </button>
      )}

      {!p.readOnly && (
        <>
          <button
            className={`add add-sub ${lr ? 'lr' : 'tb'}${p.hasReports ? ' has-toggle' : ''}`}
            title="Add report (Tab)"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              addSubordinateTo(role.id);
            }}
          >
            +
          </button>
          <button
            className={`add add-peer ${lr ? 'lr' : 'tb'}`}
            title="Add peer (Enter)"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              addPeerTo(role.id);
            }}
          >
            +
          </button>
        </>
      )}
    </div>
  );
});

const CHANGE_SHORT: Record<ChangeKind, string> = {
  added: 'New',
  removed: 'Removed',
  moved: 'Moved',
  filled: 'Filled',
  vacated: 'Vacated',
  reassigned: 'New person',
  department: 'Dept',
  retitled: 'Renamed',
  headcount: 'Headcount',
  shift: 'Shift',
};

function InlineInput(props: { className: string; initial: string; placeholder?: string; onCommit: (v: string) => void; next?: EditField; roleId: string }) {
  const [value, setValue] = useState(props.initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean, then?: EditField) => {
    if (done.current) return;
    done.current = true;
    if (commit && value !== props.initial) props.onCommit(value);
    const s = useApp.getState();
    if (then && s.data?.roles[props.roleId]) s.setEditing({ roleId: props.roleId, field: then });
    else s.setEditing(null);
  };
  return (
    <input
      ref={ref}
      className={`inline-edit ${props.className}`}
      value={value}
      placeholder={props.placeholder}
      onChange={(e) => setValue(e.target.value)}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
        else if (e.key === 'Tab') {
          e.preventDefault();
          finish(true, e.shiftKey ? undefined : props.next);
        }
      }}
    />
  );
}
