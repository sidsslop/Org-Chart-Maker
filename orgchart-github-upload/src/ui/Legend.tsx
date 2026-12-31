import { useMemo, useState } from 'react';
import { COLOR_BY_LABELS, departmentColorIn, legendEntries, shiftList, type ColorBy } from '../model/coloring';
import * as cmd from '../model/commands';
import { departmentTree } from '../model/queries';
import { useApp } from './store';

/** Colour legend, colour mode, team labels, and managers for departments and shifts. */
export function Legend() {
  const data = useApp((s) => s.data)!;
  const view = useApp((s) => s.view)!;
  const readOnly = useApp((s) => s.readOnly);
  const [open, setOpen] = useState(!readOnly);
  const [manage, setManage] = useState<null | 'departments' | 'shifts'>(null);
  const entries = useMemo(() => legendEntries(data, view.colorBy), [data, view.colorBy]);
  const repeated = useMemo(() => cmd.repeatedSubDepartmentNames(data), [data]);
  const s = useApp.getState();
  const hasShifts = Object.keys(data.shifts).length > 0;

  if (!Object.keys(data.roles).length && !manage) return null;

  return (
    <div className={`legend${open ? '' : ' closed'}${manage ? ' managing' : ''}`}>
      <div className="legend-head">
        <button className="link" onClick={() => setOpen(!open)} title={open ? 'Hide legend' : 'Show legend'}>
          {open ? '▾' : '▸'}
        </button>
        {manage ? (
          <div className="segmented small">
            <button className={manage === 'departments' ? 'on' : ''} onClick={() => setManage('departments')}>
              Departments
            </button>
            <button className={manage === 'shifts' ? 'on' : ''} onClick={() => setManage('shifts')}>
              Shifts
            </button>
          </div>
        ) : (
          <label className="color-by">
            Colour by
            <select value={view.colorBy} onChange={(e) => s.updateView({ colorBy: e.target.value as ColorBy })}>
              {(Object.keys(COLOR_BY_LABELS) as ColorBy[]).map((k) => (
                <option key={k} value={k} disabled={k === 'shift' && !hasShifts}>
                  {COLOR_BY_LABELS[k]}
                  {k === 'shift' && !hasShifts ? ' (none yet)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {open && !readOnly && (
          <button className="link" onClick={() => setManage(manage ? null : view.colorBy === 'shift' ? 'shifts' : 'departments')}>
            {manage ? 'Done' : 'Edit'}
          </button>
        )}
      </div>

      {open && !manage && (
        <>
          <ul>
            {entries.map((e) => (
              <li key={e.key} className={e.heading ? 'heading' : ''} style={{ paddingLeft: Math.min(e.depth, 4) * 12 }} title={e.label}>
                <span className={`swatch${e.color ? '' : ' none'}`} style={e.color ? { background: e.color } : undefined} />
                <span className="lname">{e.depth ? e.label.split(' › ').pop() : e.label}</span>
                <span className="muted">{e.heading ? '' : e.count}</span>
              </li>
            ))}
          </ul>
          {!readOnly && repeated.length > 0 && (
            <div className="legend-hint">
              {quoteList(repeated.map((r) => r.name))} {repeated.length > 1 ? 'appear' : 'appears'} under several departments. Shifts?{' '}
              <button className="link" onClick={() => setManage('shifts')}>
                Convert…
              </button>
            </div>
          )}
          <div className="legend-key">
            <span className="mini filled" /> filled <span className="mini vacant" /> vacant <span className="dash" /> dotted line
          </div>
          <label className="check legend-toggle" title="Shade and label groups of boxes that belong to the same sub-department (or shift, when colouring by shift)">
            <input type="checkbox" checked={view.teamLabels} onChange={(e) => s.updateView({ teamLabels: e.target.checked })} /> Label teams on the chart
          </label>
          {view.colorBy !== 'shift' && (
            <label className="check legend-toggle sub" title="Which departments get a labelled region">
              <select disabled={!view.teamLabels} value={view.teamScope ?? 'all'} onChange={(e) => s.updateView({ teamScope: e.target.value as 'sub' | 'all' })}>
                <option value="all">Departments and sub-departments</option>
                <option value="sub">Sub-departments only</option>
              </select>
            </label>
          )}
          <label className="check legend-toggle sub" title="Move other boxes aside so every team gets its own labelled block. Off: the most compact layout; teams that can't be outlined cleanly are left unlabelled.">
            <input type="checkbox" disabled={!view.teamLabels} checked={view.teamBlocks !== false} onChange={(e) => s.updateView({ teamBlocks: e.target.checked })} /> Make room for teams
          </label>
        </>
      )}
      {open && manage === 'departments' && <DepartmentManager colorBy={view.colorBy} />}
      {open && manage === 'shifts' && <ShiftManager />}
    </div>
  );
}

const quoteList = (xs: string[]) => {
  const q = xs.map((x) => `“${x}”`);
  return q.length <= 2 ? q.join(' and ') : `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}`;
};

function DepartmentManager({ colorBy }: { colorBy: ColorBy }) {
  const data = useApp((s) => s.data)!;
  const tree = useMemo(() => departmentTree(data), [data]);
  const run = useApp.getState().run;
  const [newName, setNewName] = useState('');
  const mode = colorBy === 'subdepartment' ? 'subdepartment' : 'department';
  return (
    <div className="dept-manager">
      <p className="muted small">Sub-departments use a shade of their parent’s colour. Click a sub-department’s swatch to give it its own colour.</p>
      {tree.map((t) => {
        const own = !t.dept.parentId || t.dept.ownColor;
        return (
          <div key={t.dept.id} className="dept-row" style={{ paddingLeft: Math.min(t.depth, 5) * 14 }}>
            {own ? (
              <span className="own-color">
                <input type="color" value={t.dept.color} onChange={(e) => run((d, ctx) => cmd.updateDepartment(d, ctx, t.dept.id, { color: e.target.value }))} title="Colour" />
                {t.dept.parentId && (
                  <button className="icon tiny" title="Use the parent’s colour again" onClick={() => run((d, ctx) => cmd.setDepartmentOwnColor(d, ctx, t.dept.id, false))}>
                    ↺
                  </button>
                )}
              </span>
            ) : (
              <button
                className="inherited-swatch"
                style={{ background: departmentColorIn(data, t.dept.id, 'subdepartment') ?? undefined }}
                title={`Uses ${mode === 'department' ? 'its parent’s colour' : 'a shade of its parent’s colour'}. Click to give it its own colour.`}
                onClick={() => run((d, ctx) => cmd.setDepartmentOwnColor(d, ctx, t.dept.id, true))}
              />
            )}
            <input
              defaultValue={t.dept.name}
              key={t.dept.name}
              onBlur={(e) => e.target.value !== t.dept.name && run((d, ctx) => cmd.updateDepartment(d, ctx, t.dept.id, { name: e.target.value }))}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <button
              className="icon"
              title="Add sub-department"
              onClick={() => {
                const name = prompt(`New sub-department inside “${t.path}”:`);
                if (name) run((d, ctx) => cmd.addDepartment(d, ctx, name, t.dept.id).op);
              }}
            >
              +
            </button>
            <button className="icon" title="Delete (roles move to the parent department)" onClick={() => run((d, ctx) => cmd.deleteDepartment(d, ctx, t.dept.id))}>
              ×
            </button>
          </div>
        );
      })}
      <div className="dept-row">
        <input placeholder="New top-level department" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button
          className="icon"
          disabled={!newName.trim()}
          onClick={() => {
            if (run((d, ctx) => cmd.addDepartment(d, ctx, newName).op)) setNewName('');
          }}
        >
          +
        </button>
      </div>
    </div>
  );
}

function ShiftManager() {
  const data = useApp((s) => s.data)!;
  const shifts = useMemo(() => shiftList(data), [data]);
  const repeated = useMemo(() => cmd.repeatedSubDepartmentNames(data), [data]);
  const s = useApp.getState();
  const run = s.run;
  const [newName, setNewName] = useState('');
  const seatCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of Object.values(data.roles)) for (const x of r.seats) if (x.shiftId) m.set(x.shiftId, (m.get(x.shiftId) ?? 0) + 1);
    return m;
  }, [data]);

  const convert = (name: string, n: number) => {
    if (!confirm(`Turn the ${n} “${name}” sub-departments into one shift?\n\nRoles in them move up to the parent department (e.g. Support › ${name} → Support) and are put on the “${name}” shift. You can undo this.`)) return;
    let result: { roles: number; departments: number } | null = null;
    const ok = run((d, ctx) => {
      const r = cmd.convertDepartmentsToShift(d, ctx, name);
      result = r;
      return r.op;
    });
    if (ok && result) {
      const r = result as { roles: number; departments: number };
      s.notify(`“${name}” is now a shift: ${r.roles} role${r.roles === 1 ? '' : 's'} moved from ${r.departments} sub-department${r.departments === 1 ? '' : 's'}.`);
    }
  };

  return (
    <div className="dept-manager">
      <p className="muted small">Shifts are one shared list for the whole chart. Set a role’s shift (or each seat’s) in the side panel or the table.</p>
      {repeated.length > 0 && (
        <div className="convert-box">
          <div className="small">These sub-department names repeat under different departments. If they are shifts, convert them:</div>
          {repeated.map((r) => (
            <div key={r.name} className="convert-row">
              <span>
                “{r.name}” <span className="muted">× {r.departmentIds.length}</span>
              </span>
              <button onClick={() => convert(r.name, r.departmentIds.length)}>Make a shift</button>
            </div>
          ))}
        </div>
      )}
      {shifts.map((sh, i) => (
        <div key={sh.id} className="dept-row">
          <input type="color" value={sh.color} onChange={(e) => run((d, ctx) => cmd.updateShift(d, ctx, sh.id, { color: e.target.value }))} title="Colour" />
          <input
            defaultValue={sh.name}
            key={sh.name}
            onBlur={(e) => e.target.value !== sh.name && run((d, ctx) => cmd.updateShift(d, ctx, sh.id, { name: e.target.value }))}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <span className="muted small" title="Seats on this shift">
            {seatCount.get(sh.id) ?? 0}
          </span>
          <button className="icon tiny" disabled={i === 0} title="Move up" onClick={() => run((d, ctx) => cmd.moveShift(d, ctx, sh.id, -1))}>
            ↑
          </button>
          <button className="icon tiny" disabled={i === shifts.length - 1} title="Move down" onClick={() => run((d, ctx) => cmd.moveShift(d, ctx, sh.id, 1))}>
            ↓
          </button>
          <button className="icon" title="Delete (seats on it get no shift)" onClick={() => run((d, ctx) => cmd.deleteShift(d, ctx, sh.id))}>
            ×
          </button>
        </div>
      ))}
      <div className="dept-row">
        <input
          placeholder="New shift, e.g. Shift A or Night"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newName.trim() && run((d, ctx) => cmd.addShift(d, ctx, newName).op)) setNewName('');
          }}
        />
        <button
          className="icon"
          disabled={!newName.trim()}
          onClick={() => {
            if (run((d, ctx) => cmd.addShift(d, ctx, newName).op)) setNewName('');
          }}
        >
          +
        </button>
      </div>
    </div>
  );
}
