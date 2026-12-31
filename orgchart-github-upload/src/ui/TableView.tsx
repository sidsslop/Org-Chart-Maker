// Spreadsheet-style view of all roles. Reads and writes the same chart data
// as the chart view, through the same commands, so the two are always in sync.

import { useMemo, useRef, useState } from 'react';
import * as cmd from '../model/commands';
import { departmentLabel, departmentTree, roleSeatCounts } from '../model/queries';
import type { ChartData, ID, Role } from '../model/types';
import { DepartmentPicker } from './DepartmentPicker';
import { ShiftSelect } from './ShiftSelect';
import { roleShift, roleShiftIds } from '../model/coloring';
import { useApp } from './store';

interface Row {
  role: Role;
  title: string;
  people: string;
  filled: number;
  total: number;
  vacant: number;
  department: string;
  shift: string;
  manager: string;
  location: string;
  grade: string;
  notes: string;
  depth: number;
}

type ColKey = 'title' | 'people' | 'seats' | 'department' | 'shift' | 'manager' | 'location' | 'grade' | 'notes';
const COLS: { key: ColKey; label: string; width: number }[] = [
  { key: 'title', label: 'Role title', width: 230 },
  { key: 'people', label: 'Person', width: 190 },
  { key: 'seats', label: 'Filled', width: 80 },
  { key: 'department', label: 'Department', width: 220 },
  { key: 'shift', label: 'Shift', width: 130 },
  { key: 'manager', label: 'Manager', width: 200 },
  { key: 'location', label: 'Location', width: 130 },
  { key: 'grade', label: 'Grade', width: 80 },
  { key: 'notes', label: 'Notes', width: 220 },
];
const ROW_H = 34;

function buildRows(data: ChartData, depth: Map<ID, number>): Row[] {
  return Object.values(data.roles).map((r) => {
    const c = roleSeatCounts(r);
    return {
      role: r,
      title: r.title,
      people: r.seats
        .map((s) => (s.personId ? data.people[s.personId]?.name : ''))
        .filter(Boolean)
        .join(', '),
      filled: c.filled,
      total: c.total,
      vacant: c.vacant,
      department: departmentLabel(data, r.departmentId),
      shift: roleShiftIds(data, r)
        .map((id) => data.shifts[id].name)
        .join(', '),
      manager: r.managerId ? data.roles[r.managerId]?.title ?? '' : '',
      location: r.location,
      grade: r.grade,
      notes: r.notes,
      depth: depth.get(r.id) ?? 0,
    };
  });
}

export function TableView() {
  const data = useApp((s) => s.data)!;
  const idx = useApp((s) => s.idx);
  const selectedId = useApp((s) => s.selectedId);
  const [sort, setSort] = useState<{ key: ColKey | 'order'; dir: 1 | -1 }>({ key: 'order', dir: 1 });
  const [filters, setFilters] = useState<Partial<Record<ColKey, string>>>({});
  const [query, setQuery] = useState('');
  const [vacantOnly, setVacantOnly] = useState(false);
  const [checked, setChecked] = useState<Set<ID>>(new Set());
  const lastChecked = useRef<ID | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const scrollRef = useRef<HTMLDivElement>(null);

  const allRows = useMemo(() => buildRows(data, idx.depth), [data, idx]);

  // Chart order (depth-first) as the default sort.
  const chartOrder = useMemo(() => {
    const m = new Map<ID, number>();
    let i = 0;
    const walk = (id: ID | null) => {
      for (const c of idx.children.get(id) ?? []) {
        m.set(c.id, i++);
        walk(c.id);
      }
    };
    walk(null);
    return m;
  }, [idx]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let out = allRows.filter((r) => {
      if (vacantOnly && !r.vacant) return false;
      if (q && ![r.title, r.people, r.department, r.shift, r.manager, r.location, r.grade, r.notes].some((v) => v.toLowerCase().includes(q))) return false;
      for (const [k, v] of Object.entries(filters) as [ColKey, string][]) {
        if (!v) continue;
        const cell = k === 'seats' ? `${r.filled}/${r.total}` : (r[k] as string);
        if (!cell.toLowerCase().includes(v.toLowerCase())) return false;
      }
      return true;
    });
    const { key, dir } = sort;
    out = out.slice().sort((a, b) => {
      if (key === 'order') return (chartOrder.get(a.role.id)! - chartOrder.get(b.role.id)!) * dir;
      if (key === 'seats') return (a.filled / a.total - b.filled / b.total || a.total - b.total) * dir;
      return (a[key] as string).localeCompare(b[key] as string, undefined, { numeric: true }) * dir || a.title.localeCompare(b.title);
    });
    return out;
  }, [allRows, query, vacantOnly, filters, sort, chartOrder]);

  // Drop selections of rows that no longer exist.
  const checkedLive = useMemo(() => new Set([...checked].filter((id) => data.roles[id])), [checked, data]);
  const allVisibleChecked = rows.length > 0 && rows.every((r) => checkedLive.has(r.role.id));

  const toggle = (id: ID, shift: boolean) => {
    const next = new Set(checkedLive);
    const turnOn = !next.has(id);
    if (shift && lastChecked.current) {
      const a = rows.findIndex((r) => r.role.id === lastChecked.current);
      const b = rows.findIndex((r) => r.role.id === id);
      if (a >= 0 && b >= 0) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
          if (turnOn) next.add(rows[i].role.id);
          else next.delete(rows[i].role.id);
        }
      }
    } else if (turnOn) next.add(id);
    else next.delete(id);
    lastChecked.current = id;
    setChecked(next);
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 10);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_H) + 10);
  const totalW = 36 + COLS.reduce((s, c) => s + c.width, 0);

  const header = (key: ColKey, label: string) => (
    <button className="th-btn" onClick={() => setSort((s) => (s.key === key ? (s.dir === 1 ? { key, dir: -1 } : { key: 'order', dir: 1 }) : { key, dir: 1 }))}>
      {label}
      {sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
    </button>
  );

  return (
    <div className="table-view">
      <div className="table-tools">
        <input className="table-search" placeholder="Filter all columns…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="check">
          <input type="checkbox" checked={vacantOnly} onChange={(e) => setVacantOnly(e.target.checked)} /> Only roles with vacancies
        </label>
        <span className="muted">
          {rows.length} of {allRows.length} roles
          {sort.key !== 'order' ? '' : ' · chart order'}
        </span>
        {(query || vacantOnly || Object.values(filters).some(Boolean)) && (
          <button
            className="link"
            onClick={() => {
              setQuery('');
              setFilters({});
              setVacantOnly(false);
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      <div
        className="table-scroll"
        ref={(el) => {
          scrollRef.current = el;
          if (el && el.clientHeight !== height) setHeight(el.clientHeight);
        }}
        onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      >
        <div style={{ width: totalW }}>
          <div className="thead">
            <div className="tr">
              <div className="td cb">
                <input
                  type="checkbox"
                  checked={allVisibleChecked}
                  title="Select all shown"
                  onChange={() => setChecked(allVisibleChecked ? new Set() : new Set([...checkedLive, ...rows.map((r) => r.role.id)]))}
                />
              </div>
              {COLS.map((c) => (
                <div key={c.key} className="td" style={{ width: c.width }}>
                  {header(c.key, c.label)}
                </div>
              ))}
            </div>
            <div className="tr filters">
              <div className="td cb" />
              {COLS.map((c) => (
                <div key={c.key} className="td" style={{ width: c.width }}>
                  <input placeholder="Filter" value={filters[c.key] ?? ''} onChange={(e) => setFilters({ ...filters, [c.key]: e.target.value })} />
                </div>
              ))}
            </div>
          </div>
          <div className="tbody" style={{ height: rows.length * ROW_H, position: 'relative' }}>
            {rows.slice(first, last).map((r, i) => (
              <TableRow
                key={r.role.id}
                row={r}
                top={(first + i) * ROW_H}
                checked={checkedLive.has(r.role.id)}
                selected={selectedId === r.role.id}
                indent={sort.key === 'order' && !query && !Object.values(filters).some(Boolean)}
                onCheck={(shift) => toggle(r.role.id, shift)}
              />
            ))}
          </div>
        </div>
        {!rows.length && <p className="muted pad">No roles match these filters.</p>}
      </div>
      {checkedLive.size > 0 && <BulkBar ids={[...checkedLive]} onDone={() => setChecked(new Set())} />}
    </div>
  );
}

function TableRow({ row, top, checked, selected, indent, onCheck }: { row: Row; top: number; checked: boolean; selected: boolean; indent: boolean; onCheck: (shift: boolean) => void }) {
  const s = useApp.getState();
  const r = row.role;
  const upd = (c: cmd.EditableRoleFields) => s.run((d, ctx) => cmd.updateRole(d, ctx, r.id, c));
  return (
    <div className={`tr row${selected ? ' selected' : ''}${row.vacant === row.total ? ' vacant' : ''}`} style={{ top, height: ROW_H }} onMouseDown={() => s.select(r.id)}>
      <div className="td cb">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => {}}
          onClick={(e) => {
            e.stopPropagation();
            onCheck(e.shiftKey);
          }}
        />
      </div>
      <div className="td" style={{ width: COLS[0].width, paddingLeft: indent ? 6 + Math.min(row.depth, 8) * 12 : 6 }}>
        <Cell value={row.title} onCommit={(v) => v.trim() && upd({ title: v })} />
      </div>
      <div className="td" style={{ width: COLS[1].width }}>
        {row.total === 1 ? (
          <Cell value={row.people} placeholder="Vacant" onCommit={(v) => (v.trim() || r.seats[0].personId) && s.run((d, ctx) => cmd.assignPerson(d, ctx, r.id, r.seats[0].id, { name: v }))} />
        ) : (
          <span className="cell-text" title={row.people}>
            {row.people || <span className="muted">Vacant</span>}
          </span>
        )}
      </div>
      <div className="td" style={{ width: COLS[2].width }}>
        <span className={`seats-tag ${row.filled === 0 ? 'vacant' : row.filled < row.total ? 'partial' : ''}`}>
          {row.filled}/{row.total}
        </span>
      </div>
      <div className="td" style={{ width: COLS[3].width }}>
        <DepartmentPicker value={r.departmentId} onChange={(id) => upd({ departmentId: id })} />
      </div>
      <div className="td" style={{ width: COLS[4].width }} title={row.shift}>
        <ShiftSelect placeholder="—" value={roleShift(s.data!, r)} onChange={(sh) => s.run((d, ctx) => cmd.setRolesShift(d, ctx, [r.id], sh))} />
      </div>
      <div className="td" style={{ width: COLS[5].width }}>
        <ManagerSelect role={r} />
      </div>
      <div className="td" style={{ width: COLS[6].width }}>
        <Cell value={row.location} onCommit={(v) => upd({ location: v })} />
      </div>
      <div className="td" style={{ width: COLS[7].width }}>
        <Cell value={row.grade} onCommit={(v) => upd({ grade: v })} />
      </div>
      <div className="td" style={{ width: COLS[8].width }}>
        <Cell value={row.notes} onCommit={(v) => upd({ notes: v })} />
      </div>
    </div>
  );
}

/** Text cell that commits on blur/Enter. */
function Cell({ value, onCommit, placeholder }: { value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="cell"
      value={draft ?? value}
      placeholder={placeholder}
      title={value}
      onFocus={() => setDraft(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && draft !== value) onCommit(draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setDraft(value);
          setTimeout(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

function ManagerSelect({ role }: { role: Role }) {
  const data = useApp((s) => s.data)!;
  const options = useManagerOptions(data);
  return (
    <select
      value={role.managerId ?? ''}
      onChange={(e) => useApp.getState().run((d, ctx) => cmd.moveRole(d, ctx, role.id, e.target.value || null))}
    >
      <option value="">— Top level —</option>
      {options.map((o) => (
        <option key={o.id} value={o.id} disabled={o.id === role.id}>
          {o.title}
        </option>
      ))}
    </select>
  );
}

const optionCache = new WeakMap<ChartData['roles'], { id: ID; title: string }[]>();
function useManagerOptions(data: ChartData) {
  let o = optionCache.get(data.roles);
  if (!o) {
    o = Object.values(data.roles)
      .map((r) => ({ id: r.id, title: r.title }))
      .sort((a, b) => a.title.localeCompare(b.title));
    optionCache.set(data.roles, o);
  }
  return o;
}

function BulkBar({ ids, onDone }: { ids: ID[]; onDone: () => void }) {
  const data = useApp((s) => s.data)!;
  const s = useApp.getState();
  const [dept, setDept] = useState<ID | null>(null);
  const [location, setLocation] = useState('');
  const [grade, setGrade] = useState('');
  const [manager, setManager] = useState<string>('');
  const [shift, setShift] = useState<ID | null>(null);
  const options = useManagerOptions(data);
  const hasDepts = departmentTree(data).length > 0;
  return (
    <div className="bulk-bar">
      <b>{ids.length} selected</b>
      <span className="bulk-item">
        Department
        <span className="w180">
          <DepartmentPicker value={dept} onChange={setDept} />
        </span>
        <button disabled={!hasDepts} onClick={() => s.run((d, ctx) => cmd.bulkUpdateRoles(d, ctx, ids, { departmentId: dept }))}>
          Apply
        </button>
      </span>
      <span className="bulk-item">
        Shift
        <span className="w120">
          <ShiftSelect value={shift} onChange={setShift} />
        </span>
        <button onClick={() => s.run((d, ctx) => cmd.setRolesShift(d, ctx, ids, shift))}>Apply</button>
      </span>
      <span className="bulk-item">
        Location
        <input className="w120" value={location} onChange={(e) => setLocation(e.target.value)} />
        <button onClick={() => s.run((d, ctx) => cmd.bulkUpdateRoles(d, ctx, ids, { location }))}>Apply</button>
      </span>
      <span className="bulk-item">
        Grade
        <input className="w80" value={grade} onChange={(e) => setGrade(e.target.value)} />
        <button onClick={() => s.run((d, ctx) => cmd.bulkUpdateRoles(d, ctx, ids, { grade }))}>Apply</button>
      </span>
      <span className="bulk-item">
        Manager
        <select className="w180" value={manager} onChange={(e) => setManager(e.target.value)}>
          <option value="">— choose —</option>
          <option value="__top">Top level</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.title}
            </option>
          ))}
        </select>
        <button
          disabled={!manager}
          onClick={() => {
            let skipped: ID[] = [];
            const ok = s.run((d, ctx) => {
              const r = cmd.bulkMoveRoles(d, ctx, ids, manager === '__top' ? null : manager);
              skipped = r.skipped;
              return r.op;
            });
            if (ok && skipped.length) s.notify(`${skipped.length} role(s) skipped: they can’t report to someone in their own branch.`, 'error');
          }}
        >
          Move
        </button>
      </span>
      <button className="link" onClick={onDone}>
        Clear selection
      </button>
    </div>
  );
}
