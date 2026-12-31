// Build a chart from a spreadsheet (CSV or Excel), given a column mapping.
// Pure: no DOM, no storage. File reading lives in readTable() below.

import { nextDepartmentColor } from '../model/colors';
import { emptyChartData, newSeat } from '../model/commands';
import { SHIFT_COLORS } from '../model/coloring';
import type { ActorContext } from '../model/context';
import type { ChartData, HiringStatus, ID, Priority, Role } from '../model/types';

export type ImportField =
  | 'roleId'
  | 'title'
  | 'person'
  | 'email'
  | 'startDate'
  | 'manager'
  | 'dottedManager'
  | 'department'
  | 'subDepartment'
  | 'shift'
  | 'location'
  | 'grade'
  | 'notes'
  | 'headcount'
  | 'dateOpened'
  | 'budgeted'
  | 'priority'
  | 'hiringStatus';

export const IMPORT_FIELDS: { key: ImportField; label: string; hint?: string; required?: boolean }[] = [
  { key: 'title', label: 'Role title', required: true },
  { key: 'person', label: 'Person name', hint: 'Empty = vacant' },
  { key: 'manager', label: 'Manager', hint: 'Manager’s ID, name or role title' },
  { key: 'roleId', label: 'Role / employee ID', hint: 'Lets the Manager column refer to IDs' },
  { key: 'department', label: 'Department', hint: 'May be a path, e.g. Sales > EMEA' },
  { key: 'subDepartment', label: 'Sub-department' },
  { key: 'shift', label: 'Shift', hint: 'e.g. Shift A, Night' },
  { key: 'dottedManager', label: 'Dotted-line manager(s)', hint: 'Separate several with ;' },
  { key: 'location', label: 'Location' },
  { key: 'grade', label: 'Grade' },
  { key: 'notes', label: 'Notes' },
  { key: 'email', label: 'Email' },
  { key: 'startDate', label: 'Start date' },
  { key: 'headcount', label: 'Headcount' },
  { key: 'dateOpened', label: 'Vacancy: date opened' },
  { key: 'budgeted', label: 'Vacancy: budgeted' },
  { key: 'priority', label: 'Vacancy: priority' },
  { key: 'hiringStatus', label: 'Vacancy: hiring status' },
];

/** Column index per field (-1 = not mapped). */
export type Mapping = Record<ImportField, number>;

const SYNONYMS: Record<ImportField, string[]> = {
  roleId: ['id', 'role id', 'employee id', 'emp id', 'position id', 'employee number', 'staff id'],
  title: ['title', 'role', 'job title', 'position', 'role title', 'job', 'position title'],
  person: ['name', 'person', 'employee', 'employee name', 'full name', 'person name', 'incumbent'],
  email: ['email', 'e-mail', 'email address', 'work email'],
  startDate: ['start date', 'start', 'hire date', 'joined', 'date joined'],
  manager: ['manager', 'reports to', 'manager name', 'line manager', 'supervisor', 'manager id', 'reports to id', 'parent'],
  dottedManager: ['dotted line', 'dotted-line manager', 'dotted manager', 'dotted line manager', 'matrix manager'],
  department: ['department', 'dept', 'division', 'function', 'team'],
  subDepartment: ['sub-department', 'sub department', 'subdepartment', 'sub dept', 'sub-team', 'unit'],
  shift: ['shift', 'shift name', 'shift pattern', 'rota', 'crew', 'roster'],
  location: ['location', 'office', 'site', 'city', 'country'],
  grade: ['grade', 'level', 'band', 'job grade'],
  notes: ['notes', 'comments', 'note', 'comment'],
  headcount: ['headcount', 'hc', 'seats', 'fte', 'positions'],
  dateOpened: ['date opened', 'opened', 'vacancy opened', 'open date', 'open since', 'vacant since', 'requisition date', 'req date'],
  budgeted: ['budgeted', 'budget', 'approved', 'funded'],
  priority: ['priority', 'hiring priority'],
  hiringStatus: ['hiring status', 'status', 'recruitment status', 'req status'],
};

const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, ' ').trim();

/** Guess a mapping from header names. */
export function guessMapping(headers: string[]): Mapping {
  const m = Object.fromEntries(IMPORT_FIELDS.map((f) => [f.key, -1])) as Mapping;
  const used = new Set<number>();
  const h = headers.map(norm);
  // Exact matches first, then "contains" matches.
  for (const pass of ['exact', 'contains'] as const) {
    for (const f of IMPORT_FIELDS) {
      if (m[f.key] >= 0) continue;
      const i = h.findIndex((col, i) => !used.has(i) && SYNONYMS[f.key].some((syn) => (pass === 'exact' ? col === syn : col.includes(syn))));
      if (i >= 0) {
        m[f.key] = i;
        used.add(i);
      }
    }
  }
  return m;
}

export interface ImportOptions {
  /** Merge rows with the same title, manager and department into one role with several seats. */
  mergeSameRoles: boolean;
}

export interface ImportProblem {
  row: number; // spreadsheet row number (the header is row 1)
  message: string;
}

export interface ImportReport {
  rowsRead: number;
  rolesCreated: number;
  peopleCreated: number;
  skipped: ImportProblem[];
  unmatchedManagers: ImportProblem[];
  unmatchedDotted: ImportProblem[];
  cycles: ImportProblem[];
}

const cell = (row: string[], i: number) => (i >= 0 ? String(row[i] ?? '').trim() : '');

function parseBool(s: string): boolean | null {
  const v = s.toLowerCase();
  if (['y', 'yes', 'true', '1', 'budgeted', 'approved'].includes(v)) return true;
  if (['n', 'no', 'false', '0', 'unbudgeted', 'not budgeted'].includes(v)) return false;
  return null;
}
function parsePriority(s: string): Priority | null {
  const v = s.toLowerCase();
  if (v.startsWith('h') || v === '1' || v === 'p1') return 'high';
  if (v.startsWith('m') || v === '2' || v === 'p2') return 'medium';
  if (v.startsWith('l') || v === '3' || v === 'p3') return 'low';
  return null;
}
function parseStatus(s: string): HiringStatus | null {
  const v = s.toLowerCase();
  if (v.includes('offer')) return 'offer_made';
  if (v.includes('recruit') || v.includes('interview') || v.includes('open') || v.includes('sourcing')) return 'recruiting';
  if (v.includes('not') || v.includes('hold') || v.includes('new')) return 'not_started';
  return null;
}
/** Accepts YYYY-MM-DD, DD/MM/YYYY, MM/DD/YYYY (when unambiguous) and Excel serial numbers. */
export function parseDate(s: string): string | null {
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (m) {
    let [a, b] = [Number(m[1]), Number(m[2])];
    if (a <= 12 && b > 12) [a, b] = [b, a]; // clearly MM/DD
    return `${m[3]}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
  }
  if (/^\d{5}$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export function buildChartFromTable(headers: string[], rows: string[][], mapping: Mapping, options: ImportOptions, ctx: ActorContext, chartName: string): { data: ChartData; report: ImportReport } {
  const data = emptyChartData(chartName, ctx);
  const chartId = data.chart.id;
  const t = ctx.now();
  const meta = { createdAt: t, updatedAt: t, createdBy: ctx.userId, updatedBy: ctx.userId };
  const report: ImportReport = { rowsRead: 0, rolesCreated: 0, peopleCreated: 0, skipped: [], unmatchedManagers: [], unmatchedDotted: [], cycles: [] };
  void headers;

  // Departments (paths of any depth).
  const deptByPath = new Map<string, ID>();
  const deptFor = (path: string[]): ID | null => {
    const parts = path.map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    let parentId: ID | null = null;
    for (let i = 0; i < parts.length; i++) {
      const key = parts
        .slice(0, i + 1)
        .join(' › ')
        .toLowerCase();
      let id = deptByPath.get(key);
      if (!id) {
        id = ctx.uuid();
        const color = parentId
          ? data.departments[parentId].color
          : nextDepartmentColor(
              Object.values(data.departments)
                .filter((d) => !d.parentId)
                .map((d) => d.color),
            );
        data.departments[id] = { id, chartId, name: parts[i], parentId, color, ...meta };
        deptByPath.set(key, id);
      }
      parentId = id;
    }
    return parentId;
  };

  // Shifts, by name (case-insensitive), created as they appear.
  const shiftByName = new Map<string, ID>();
  const shiftFor = (name: string): ID | null => {
    name = name.trim();
    if (!name) return null;
    let id = shiftByName.get(name.toLowerCase());
    if (!id) {
      id = ctx.uuid();
      const n = shiftByName.size;
      data.shifts[id] = { id, chartId, name, color: SHIFT_COLORS[n % SHIFT_COLORS.length], order: n, ...meta };
      shiftByName.set(name.toLowerCase(), id);
    }
    return id;
  };

  interface Pending {
    role: Role;
    rowNums: number[];
    managerRef: string;
    dottedRefs: string[];
    ids: string[]; // values of the ID column for rows in this role
  }
  const pendings: Pending[] = [];
  const mergeKey = new Map<string, Pending>();

  rows.forEach((row, ri) => {
    const rowNum = ri + 2;
    if (row.every((c) => !String(c ?? '').trim())) return;
    report.rowsRead++;
    const title = cell(row, mapping.title);
    const personName = cell(row, mapping.person);
    if (!title && !personName) {
      report.skipped.push({ row: rowNum, message: 'No role title or person name' });
      return;
    }
    const deptPath = cell(row, mapping.department)
      .split(/\s*(?:›|>|\/|\\)\s*/)
      .concat(cell(row, mapping.subDepartment).split(/\s*(?:›|>|\/|\\)\s*/));
    const departmentId = deptFor(deptPath);
    const managerRef = cell(row, mapping.manager);
    const shiftId = shiftFor(cell(row, mapping.shift));
    const headcount = Math.max(1, Math.floor(Number(cell(row, mapping.headcount)) || 1));
    const vacancy = {
      dateOpened: parseDate(cell(row, mapping.dateOpened)) ?? ctx.today(),
      budgeted: parseBool(cell(row, mapping.budgeted)) ?? true,
      priority: parsePriority(cell(row, mapping.priority)) ?? 'medium',
      hiringStatus: parseStatus(cell(row, mapping.hiringStatus)) ?? 'not_started',
    } as const;

    let personId: ID | null = null;
    if (personName) {
      personId = ctx.uuid();
      data.people[personId] = {
        id: personId,
        chartId,
        name: personName,
        email: cell(row, mapping.email),
        photo: '',
        startDate: parseDate(cell(row, mapping.startDate)),
        ...meta,
      };
      report.peopleCreated++;
    }
    const roleId = cell(row, mapping.roleId);

    const mk = `${title.toLowerCase()}|${managerRef.toLowerCase()}|${departmentId ?? ''}`;
    // Rows sharing an ID are seats of one role; otherwise optionally merge identical roles.
    const existing = roleId ? mergeKey.get(`id:${roleId.toLowerCase()}`) : options.mergeSameRoles && title ? mergeKey.get(mk) : undefined;
    if (existing) {
      // Each row adds its own seat(s) to the merged role.
      for (let i = 0; i < headcount; i++) existing.role.seats.push({ ...newSeat(ctx, i === 0 ? personId : null), shiftId, vacancy: { ...vacancy } });
      existing.rowNums.push(rowNum);
      return;
    }

    const seats = Array.from({ length: headcount }, (_, i) => ({ ...newSeat(ctx, i === 0 ? personId : null), shiftId, vacancy: { ...vacancy } }));
    const role: Role = {
      id: ctx.uuid(),
      chartId,
      title: title || 'Untitled role',
      managerId: null,
      dottedManagerIds: [],
      departmentId,
      location: cell(row, mapping.location),
      grade: cell(row, mapping.grade),
      notes: cell(row, mapping.notes),
      seats,
      order: ri,
      ...meta,
    };
    const p: Pending = {
      role,
      rowNums: [rowNum],
      managerRef,
      dottedRefs: cell(row, mapping.dottedManager)
        .split(/[;|]/)
        .map((x) => x.trim())
        .filter(Boolean),
      ids: roleId ? [roleId] : [],
    };
    pendings.push(p);
    if (roleId) mergeKey.set(`id:${roleId.toLowerCase()}`, p);
    else if (options.mergeSameRoles && title) mergeKey.set(mk, p);
  });

  // Reference lookup: by ID, then person name, then role title.
  const byId = new Map<string, Pending[]>();
  const byPerson = new Map<string, Pending[]>();
  const byTitle = new Map<string, Pending[]>();
  const push = (m: Map<string, Pending[]>, k: string, p: Pending) => {
    const key = k.toLowerCase();
    const l = m.get(key) ?? [];
    if (!l.includes(p)) l.push(p);
    m.set(key, l);
  };
  for (const p of pendings) {
    for (const k of p.ids) push(byId, k, p);
    for (const s of p.role.seats) if (s.personId) push(byPerson, data.people[s.personId].name, p);
    push(byTitle, p.role.title, p);
  }
  const resolve = (ref: string, self: Pending): { target?: Pending; reason?: string } => {
    const k = ref.toLowerCase();
    for (const [m, what] of [
      [byId, 'ID'],
      [byPerson, 'person name'],
      [byTitle, 'role title'],
    ] as const) {
      const hits = (m.get(k) ?? []).filter((p) => p !== self);
      if (hits.length === 1) return { target: hits[0] };
      if (hits.length > 1) return { reason: `“${ref}” matches ${hits.length} roles by ${what}` };
    }
    return { reason: `No role or person called “${ref}”` };
  };

  for (const p of pendings) {
    if (p.managerRef) {
      const { target, reason } = resolve(p.managerRef, p);
      if (target) p.role.managerId = target.role.id;
      else report.unmatchedManagers.push({ row: p.rowNums[0], message: `${p.role.title}: ${reason}. Placed at the top level.` });
    }
    for (const ref of p.dottedRefs) {
      const { target, reason } = resolve(ref, p);
      if (target) p.role.dottedManagerIds.push(target.role.id);
      else report.unmatchedDotted.push({ row: p.rowNums[0], message: `${p.role.title}: dotted line ${reason}` });
    }
  }

  // Break reporting cycles.
  const roleById = new Map(pendings.map((p) => [p.role.id, p]));
  for (const p of pendings) {
    const seen = new Set<ID>();
    let cur: ID | null = p.role.id;
    while (cur) {
      if (seen.has(cur)) {
        const culprit = roleById.get(cur)!;
        report.cycles.push({ row: culprit.rowNums[0], message: `${culprit.role.title}: reporting loop. Placed at the top level.` });
        culprit.role.managerId = null;
        break;
      }
      seen.add(cur);
      cur = roleById.get(cur)?.role.managerId ?? null;
    }
  }

  for (const p of pendings) data.roles[p.role.id] = p.role;
  report.rolesCreated = pendings.length;
  return { data, report };
}

/** Read a CSV or Excel file into header + rows of strings. */
export async function readTable(file: File): Promise<{ headers: string[]; rows: string[][] }> {
  const name = file.name.toLowerCase();
  let grid: string[][];
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
    const { readSheet } = await import('read-excel-file/browser');
    const raw = (await readSheet(file)) as unknown[][];
    grid = raw.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c == null ? '' : String(c))));
  } else if (name.endsWith('.xls')) {
    throw new Error('Old .xls files are not supported. Save the sheet as .xlsx or CSV and try again.');
  } else {
    const Papa = (await import('papaparse')).default;
    const res = Papa.parse<string[]>(await file.text(), { skipEmptyLines: 'greedy' });
    grid = res.data.map((r) => r.map((c) => String(c ?? '')));
  }
  if (!grid.length) throw new Error('The file is empty.');
  const [headers, ...rows] = grid;
  return { headers: headers.map((h, i) => h.trim() || `Column ${i + 1}`), rows };
}
