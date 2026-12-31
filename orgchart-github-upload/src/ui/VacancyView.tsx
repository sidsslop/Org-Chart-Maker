import { useMemo, useState } from 'react';
import { downloadBlob } from '../io/exportChart';
import { toCsv } from '../io/exportModel';
import { safeFilename } from '../io/json';
import { updateSeatVacancy } from '../model/commands';
import type { HiringStatus, Priority } from '../model/types';
import { PRIORITY_LABEL, STATUS_LABEL, summarise, vacancyRows, type VacancyRow } from '../model/vacancies';
import { useApp } from './store';

type Key = 'title' | 'department' | 'subDepartment' | 'shift' | 'manager' | 'location' | 'grade' | 'dateOpened' | 'daysOpen' | 'budgeted' | 'priority' | 'hiringStatus';
const COLS: { key: Key; label: string }[] = [
  { key: 'title', label: 'Role' },
  { key: 'department', label: 'Department' },
  { key: 'subDepartment', label: 'Sub-department' },
  { key: 'shift', label: 'Shift' },
  { key: 'manager', label: 'Manager' },
  { key: 'location', label: 'Location' },
  { key: 'grade', label: 'Grade' },
  { key: 'dateOpened', label: 'Opened' },
  { key: 'daysOpen', label: 'Days open' },
  { key: 'budgeted', label: 'Budgeted' },
  { key: 'priority', label: 'Priority' },
  { key: 'hiringStatus', label: 'Status' },
];
const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const STATUS_RANK: Record<HiringStatus, number> = { not_started: 0, recruiting: 1, offer_made: 2 };

export function VacancyView() {
  const data = useApp((s) => s.data)!;
  const s = useApp.getState();
  const today = s.ctx.today();
  const all = useMemo(() => vacancyRows(data, today), [data, today]);
  const [dept, setDept] = useState('');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [budget, setBudget] = useState<'' | 'yes' | 'no'>('');
  const [status, setStatus] = useState<HiringStatus | ''>('');
  const [shift, setShift] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: 'priority', dir: 1 });

  const rows = useMemo(() => {
    const qq = q.trim().toLowerCase();
    const out = all.filter(
      (r) =>
        (!dept || (r.department || 'No department') === dept) &&
        (!priority || r.priority === priority) &&
        (!budget || r.budgeted === (budget === 'yes')) &&
        (!status || r.hiringStatus === status) &&
        (!shift || (r.shift || 'No shift') === shift) &&
        (!qq || [r.title, r.manager, r.location, r.department, r.subDepartment].some((v) => v.toLowerCase().includes(qq))),
    );
    const { key, dir } = sort;
    const val = (r: VacancyRow): number | string =>
      key === 'priority' ? PRIORITY_RANK[r.priority] : key === 'hiringStatus' ? STATUS_RANK[r.hiringStatus] : key === 'budgeted' ? (r.budgeted ? 0 : 1) : key === 'daysOpen' ? r.daysOpen ?? -1 : (r[key] ?? '');
    return out.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return c * dir || (b.daysOpen ?? 0) - (a.daysOpen ?? 0);
    });
  }, [all, dept, priority, budget, status, shift, q, sort]);

  const sumAll = useMemo(() => summarise(all), [all]);
  const sum = useMemo(() => summarise(rows), [rows]);
  const filtered = rows.length !== all.length;
  const maxDept = Math.max(1, ...sumAll.byDepartment.map((d) => d.count));

  const csvRows = () => [
    COLS.map((c) => c.label),
    ...rows.map((r) => [r.title, r.department, r.subDepartment, r.shift, r.manager, r.location, r.grade, r.dateOpened ?? '', r.daysOpen ?? '', r.budgeted ? 'Yes' : 'No', PRIORITY_LABEL[r.priority], STATUS_LABEL[r.hiringStatus]]),
  ];
  const fileBase = `${safeFilename(data.chart.name)}-vacancies-${today}`;
  const exportCsv = () => downloadBlob(`${fileBase}.csv`, new Blob([toCsv(csvRows())], { type: 'text/csv;charset=utf-8' }));
  const exportPdf = async () => {
    const { jsPDF } = await import('jspdf');
    const { autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFontSize(16);
    doc.text(`${data.chart.name}: vacancies`, 40, 40);
    doc.setFontSize(10);
    doc.setTextColor(100);
    const lines = [
      `${today}${filtered ? ' · filtered view' : ''} · ${sum.total} vacancies · ${sum.budgeted} budgeted, ${sum.unbudgeted} unbudgeted · average ${sum.averageDaysOpen ?? '-'} days open`,
      `Priority: ${sum.byPriority.high} high, ${sum.byPriority.medium} medium, ${sum.byPriority.low} low`,
      `By department: ${sum.byDepartment.map((d) => `${d.name} ${d.count}`).join(', ')}`,
      ...(sum.byShift.length ? [`By shift: ${sum.byShift.map((d) => `${d.name} ${d.count}`).join(', ')}`] : []),
    ];
    doc.text(doc.splitTextToSize(lines.join('\n'), 760), 40, 58);
    const [head, ...body] = csvRows();
    autoTable(doc, { head: [head as string[]], body: body as string[][], startY: 100, styles: { fontSize: 8, cellPadding: 3 }, headStyles: { fillColor: [47, 111, 219] } });
    downloadBlob(`${fileBase}.pdf`, doc.output('blob'));
  };

  const th = (c: { key: Key; label: string }) => (
    <th key={c.key}>
      <button className="th-btn" onClick={() => setSort((p) => ({ key: c.key, dir: p.key === c.key ? (-p.dir as 1 | -1) : 1 }))}>
        {c.label}
        {sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );
  const upd = (r: VacancyRow, c: Parameters<typeof updateSeatVacancy>[4]) => s.run((d, ctx) => updateSeatVacancy(d, ctx, r.roleId, r.seatId, c));

  return (
    <div className="vacancy-view">
      <div className="cards">
        <div className="card big">
          <span className="num">{sumAll.total}</span>
          <span>vacancies</span>
          {sumAll.averageDaysOpen != null && <small className="muted">avg {sumAll.averageDaysOpen} days open</small>}
        </div>
        <div className="card">
          <div className="card-title">By priority</div>
          {(['high', 'medium', 'low'] as Priority[]).map((p) => (
            <button key={p} className={`stat-row link-row${priority === p ? ' on' : ''}`} onClick={() => setPriority(priority === p ? '' : p)}>
              <span className={`pill ${p}`}>{PRIORITY_LABEL[p]}</span>
              <b>{sumAll.byPriority[p]}</b>
            </button>
          ))}
        </div>
        <div className="card">
          <div className="card-title">Budget</div>
          <button className={`stat-row link-row${budget === 'yes' ? ' on' : ''}`} onClick={() => setBudget(budget === 'yes' ? '' : 'yes')}>
            Budgeted <b>{sumAll.budgeted}</b>
          </button>
          <button className={`stat-row link-row${budget === 'no' ? ' on' : ''}`} onClick={() => setBudget(budget === 'no' ? '' : 'no')}>
            Unbudgeted <b>{sumAll.unbudgeted}</b>
          </button>
          <div className="card-title" style={{ marginTop: 8 }}>
            Status
          </div>
          {(['not_started', 'recruiting', 'offer_made'] as HiringStatus[]).map((st) => (
            <button key={st} className={`stat-row link-row${status === st ? ' on' : ''}`} onClick={() => setStatus(status === st ? '' : st)}>
              {STATUS_LABEL[st]} <b>{sumAll.byStatus[st]}</b>
            </button>
          ))}
        </div>
        {sumAll.byShift.length > 0 && (
          <div className="card">
            <div className="card-title">By shift</div>
            {sumAll.byShift.map((d) => (
              <button key={d.name} className={`stat-row link-row${shift === d.name ? ' on' : ''}`} onClick={() => setShift(shift === d.name ? '' : d.name)}>
                {d.name} <b>{d.count}</b>
              </button>
            ))}
          </div>
        )}
        <div className="card wide-card">
          <div className="card-title">By department</div>
          {sumAll.byDepartment.map((d) => (
            <button key={d.name} className={`bar-row link-row${dept === d.name ? ' on' : ''}`} onClick={() => setDept(dept === d.name ? '' : d.name)}>
              <span className="bar-label">{d.name}</span>
              <span className="bar">
                <span style={{ width: `${(d.count / maxDept) * 100}%` }} />
              </span>
              <b>{d.count}</b>
            </button>
          ))}
          {!sumAll.byDepartment.length && <span className="muted">No vacancies</span>}
        </div>
      </div>

      <div className="table-tools">
        <input className="table-search" placeholder="Filter by role, manager, location…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={dept} onChange={(e) => setDept(e.target.value)}>
          <option value="">All departments</option>
          {sumAll.byDepartment.map((d) => (
            <option key={d.name}>{d.name}</option>
          ))}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value as Priority | '')}>
          <option value="">Any priority</option>
          {(['high', 'medium', 'low'] as Priority[]).map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABEL[p]}
            </option>
          ))}
        </select>
        <select value={budget} onChange={(e) => setBudget(e.target.value as '' | 'yes' | 'no')}>
          <option value="">Budgeted or not</option>
          <option value="yes">Budgeted</option>
          <option value="no">Unbudgeted</option>
        </select>
        {sumAll.byShift.length > 0 && (
          <select value={shift} onChange={(e) => setShift(e.target.value)}>
            <option value="">All shifts</option>
            {sumAll.byShift.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        )}
        <select value={status} onChange={(e) => setStatus(e.target.value as HiringStatus | '')}>
          <option value="">Any status</option>
          {(['not_started', 'recruiting', 'offer_made'] as HiringStatus[]).map((st) => (
            <option key={st} value={st}>
              {STATUS_LABEL[st]}
            </option>
          ))}
        </select>
        <span className="muted">
          {rows.length} of {all.length}
        </span>
        <span className="spacer" />
        <button onClick={exportCsv} disabled={!rows.length}>
          Export CSV
        </button>
        <button onClick={exportPdf} disabled={!rows.length}>
          Export PDF
        </button>
      </div>

      <div className="vac-scroll">
        <table className="vac-table">
          <thead>
            <tr>{COLS.map(th)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.seatId}>
                <td>
                  <button
                    className="link"
                    title="Show on chart"
                    onClick={() => {
                      s.setMode('chart');
                      s.reveal(r.roleId);
                      s.select(r.roleId);
                    }}
                  >
                    {r.title}
                  </button>
                </td>
                <td>{r.department}</td>
                <td>{r.subDepartment}</td>
                <td>{r.shift}</td>
                <td>{r.manager}</td>
                <td>{r.location}</td>
                <td>{r.grade}</td>
                <td>
                  <input type="date" value={r.dateOpened ?? ''} onChange={(e) => upd(r, { dateOpened: e.target.value || null })} />
                </td>
                <td className={r.daysOpen != null && r.daysOpen > 60 ? 'warn' : ''}>{r.daysOpen ?? '–'}</td>
                <td>
                  <select value={r.budgeted ? 'yes' : 'no'} onChange={(e) => upd(r, { budgeted: e.target.value === 'yes' })}>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                </td>
                <td>
                  <select className={`pill-select ${r.priority}`} value={r.priority} onChange={(e) => upd(r, { priority: e.target.value as Priority })}>
                    {(['high', 'medium', 'low'] as Priority[]).map((p) => (
                      <option key={p} value={p}>
                        {PRIORITY_LABEL[p]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={r.hiringStatus} onChange={(e) => upd(r, { hiringStatus: e.target.value as HiringStatus })}>
                    {(['not_started', 'recruiting', 'offer_made'] as HiringStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABEL[st]}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="muted pad">{all.length ? 'No vacancies match these filters.' : 'No vacancies: every seat is filled.'}</p>}
      </div>
    </div>
  );
}
