// What goes into an export: privacy-controlled fields, which roles, and the
// text shown on each box. Shared by the PNG, PDF and PowerPoint renderers.

import { computeLayout, type LayoutResult } from '../layout/layout';
import { roleColorKey, roleShiftIds } from '../model/coloring';
import { teamRegions, type TeamRegion } from '../layout/teams';
import { buildTreeIndex, computeBranchStats, departmentLabel, departmentSubtree, roleSeatCounts, type BranchStats } from '../model/queries';
import type { ChartData, ID, Role, Seat } from '../model/types';
import type { ViewState } from '../storage/types';

/** Which fields may appear in exports. Saved per user. */
export interface ExportFields {
  people: boolean;
  department: boolean;
  location: boolean;
  grade: boolean;
  notes: boolean;
  shift: boolean;
  headcount: boolean;
  email: boolean;
  startDate: boolean;
  vacancyDetails: boolean;
}

export const DEFAULT_FIELDS: ExportFields = {
  people: true,
  department: true,
  location: true,
  grade: false,
  notes: false,
  shift: true,
  headcount: true,
  email: false,
  startDate: false,
  vacancyDetails: true,
};

export const FIELD_LABELS: Record<keyof ExportFields, string> = {
  people: 'Person names',
  department: 'Department',
  location: 'Location',
  grade: 'Grade',
  notes: 'Notes',
  shift: 'Shift',
  headcount: 'Headcount totals',
  email: 'Email (CSV only)',
  startDate: 'Start date (CSV only)',
  vacancyDetails: 'Vacancy details (CSV only)',
};

/** One positioned box ready to draw. */
export interface ExportBox {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string | null;
  vacant: boolean;
  title: string;
  lines: { text: string; style: 'person' | 'vacant' | 'meta' | 'stats' | 'seats' }[];
  changes?: string[];
}

export interface ExportPage {
  title: string;
  boxes: ExportBox[];
  solidPath: string;
  dotted: string[];
  bounds: LayoutResult['bounds'];
  legend: { name: string; color: string }[];
  /** Labelled team regions (drawn behind boxes); empty when team labels are off. */
  teams: TeamRegion[];
}

/** Text lines for a box, honouring the field choices. */
export function boxLines(data: ChartData, r: Role, stats: BranchStats | undefined, f: ExportFields): ExportBox['lines'] {
  const c = roleSeatCounts(r);
  const names = r.seats.map((s) => (s.personId ? data.people[s.personId]?.name : '')).filter(Boolean) as string[];
  const lines: ExportBox['lines'] = [];
  if (c.total === 1) {
    if (c.filled) lines.push(f.people ? { text: names[0], style: 'person' } : { text: 'Filled', style: 'meta' });
    else lines.push({ text: 'VACANT', style: 'vacant' });
  } else {
    lines.push({ text: `${c.filled}/${c.total} filled${f.people && names.length ? ' · ' + names.join(', ') : ''}`, style: 'seats' });
  }
  const shifts = f.shift
    ? roleShiftIds(data, r)
        .map((id) => data.shifts[id].name)
        .join(', ')
    : '';
  const meta = [shifts, f.department ? departmentLabel(data, r.departmentId) : '', f.location ? r.location : '', f.grade ? r.grade : ''].filter(Boolean).join(' · ');
  if (meta) lines.push({ text: meta, style: 'meta' });
  if (f.notes && r.notes) lines.push({ text: r.notes, style: 'meta' });
  if (f.headcount && stats && stats.roleCount > 0) lines.push({ text: `${stats.total} seats · ${stats.filled} filled · ${stats.vacant} vacant`, style: 'stats' });
  return lines;
}

/** Restrict a chart to some roles; managers outside the set are skipped over. */
export function subChart(data: ChartData, keep: Set<ID>): ChartData {
  const roles: ChartData['roles'] = {};
  for (const id of keep) {
    const r = data.roles[id];
    let m = r.managerId;
    while (m && !keep.has(m)) m = data.roles[m]?.managerId ?? null;
    roles[id] = { ...r, managerId: m, dottedManagerIds: r.dottedManagerIds.filter((d) => keep.has(d)) };
  }
  return { ...data, roles };
}

export interface PageSpec {
  title: string;
  data: ChartData;
  focusRootId: ID | null;
}

/** Pages for an export: the full chart, plus optional per-department / per-branch pages. */
export function exportPages(data: ChartData, view: ViewState, opts: { scope: 'all' | 'focus'; perDepartment: boolean; perBranch: boolean }): PageSpec[] {
  const pages: PageSpec[] = [];
  const focus = opts.scope === 'focus' && view.focusRootId && data.roles[view.focusRootId] ? view.focusRootId : null;
  pages.push({ title: focus ? data.roles[focus].title : data.chart.name, data, focusRootId: focus });
  if (opts.perDepartment) {
    for (const d of Object.values(data.departments)
      .filter((d) => !d.parentId)
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const set = departmentSubtree(data, d.id);
      const keep = new Set(Object.values(data.roles).filter((r) => r.departmentId && set.has(r.departmentId)).map((r) => r.id));
      if (keep.size) pages.push({ title: `${d.name} department`, data: subChart(data, keep), focusRootId: null });
    }
  }
  if (opts.perBranch) {
    const idx = buildTreeIndex(data);
    const roots = idx.children.get(focus ? data.roles[focus].managerId : null) ?? [];
    const top = focus ? [data.roles[focus]] : roots;
    for (const t of top) for (const c of idx.children.get(t.id) ?? []) if ((idx.children.get(c.id) ?? []).length) pages.push({ title: `${c.title} branch`, data, focusRootId: c.id });
  }
  return pages;
}

/** Lay out one page for drawing. All branches are expanded; per-branch layout choices are kept. */
export function buildPage(spec: PageSpec, view: ViewState, f: ExportFields): ExportPage {
  const { data } = spec;
  const idx = buildTreeIndex(data);
  const stats = computeBranchStats(data, idx);
  const mode0 = view.colorBy ?? 'department';
  const layout = computeLayout({
    data,
    idx,
    collapsed: new Set(),
    overrides: view.layoutOverrides,
    direction: view.direction,
    focusRootId: spec.focusRootId,
    teamScope: view.teamScope ?? 'all',
    teams: view.teamLabels !== false && view.teamBlocks !== false && (mode0 === 'shift' ? f.shift : f.department) ? mode0 : null,
  });
  const boxes: ExportBox[] = [];
  // Colours follow the chart's "Colour by" setting, unless that field is hidden.
  const mode = view.colorBy ?? 'department';
  const showColor = mode === 'shift' ? f.shift : f.department;
  const used = new Map<string, { name: string; color: string }>();
  for (const b of layout.boxes.values()) {
    const r = data.roles[b.id];
    const k = roleColorKey(data, r, mode);
    if (showColor && k.color) used.set(k.key, { name: k.label, color: k.color });
    // In shift mode, list every shift a seat works, not only each box's main shift.
    if (showColor && mode === 'shift') for (const id of roleShiftIds(data, r)) used.set(id, { name: data.shifts[id].name, color: data.shifts[id].color });
    boxes.push({ x: b.x, y: b.y, w: b.w, h: b.h, color: showColor ? k.color : null, vacant: roleSeatCounts(r).filled === 0, title: r.title, lines: boxLines(data, r, stats.get(r.id), f) });
  }
  const teams = view.teamLabels !== false && showColor ? teamRegions(data, idx, layout, mode, view.teamScope ?? 'all') : [];
  const bounds = { ...layout.bounds };
  for (const t of teams) {
    bounds.minX = Math.min(bounds.minX, t.x);
    bounds.minY = Math.min(bounds.minY, t.y);
    bounds.maxX = Math.max(bounds.maxX, t.x + t.w);
    bounds.maxY = Math.max(bounds.maxY, t.y + t.h);
  }
  return {
    title: spec.title,
    boxes,
    solidPath: layout.solidPath,
    dotted: layout.dotted.map((d) => d.d),
    bounds,
    legend: [...used.entries()]
      .sort(([ka, a], [kb, b]) => (mode === 'shift' ? (data.shifts[ka]?.order ?? 0) - (data.shifts[kb]?.order ?? 0) : 0) || a.name.localeCompare(b.name))
      .map(([, v]) => v),
    teams,
  };
}

// ---- CSV ----------------------------------------------------------------------

export function csvEscape(v: string | number | boolean | null | undefined): string {
  const s = v == null ? '' : String(v);
  // Guard against spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const toCsv = (rows: (string | number | boolean | null | undefined)[][]) => '﻿' + rows.map((r) => r.map(csvEscape).join(',')).join('\r\n');

const STATUS: Record<string, string> = { not_started: 'Not started', recruiting: 'Recruiting', offer_made: 'Offer made' };

/** Role list as CSV: one row per role, or one row per seat (re-importable). */
export function rolesCsv(data: ChartData, f: ExportFields, perSeat: boolean): string {
  const idx = buildTreeIndex(data);
  const ordered: Role[] = [];
  const walk = (id: ID | null) => {
    for (const r of idx.children.get(id) ?? []) {
      ordered.push(r);
      walk(r.id);
    }
  };
  walk(null);
  const head = ['Role ID', 'Title', ...(f.people ? ['Name'] : []), ...(f.email ? ['Email'] : []), ...(f.startDate ? ['Start date'] : []), 'Manager ID', 'Manager', 'Dotted-line managers'];
  if (f.department) head.push('Department');
  if (f.location) head.push('Location');
  if (f.grade) head.push('Grade');
  if (f.notes) head.push('Notes');
  const withShift = f.shift && Object.keys(data.shifts).length > 0;
  if (withShift) head.push('Shift');
  head.push(...(perSeat ? ['Seat'] : ['Headcount', 'Filled', 'Vacant']));
  if (f.vacancyDetails) head.push('Date opened', 'Budgeted', 'Priority', 'Hiring status');

  const rows: (string | number)[][] = [head];
  for (const r of ordered) {
    const mgr = r.managerId ? data.roles[r.managerId] : null;
    const common = (seats: Seat[]) => {
      const personIds = seats.map((x) => x.personId);
      const shiftNames = [...new Set(seats.map((x) => (x.shiftId ? data.shifts[x.shiftId]?.name : '')).filter(Boolean))].join('; ');
      const people = personIds.map((p) => (p ? data.people[p] : null)).filter(Boolean);
      return [
        r.id,
        r.title,
        ...(f.people ? [people.map((p) => p!.name).join('; ')] : []),
        ...(f.email ? [people.map((p) => p!.email).filter(Boolean).join('; ')] : []),
        ...(f.startDate ? [people.map((p) => p!.startDate ?? '').filter(Boolean).join('; ')] : []),
        mgr?.id ?? '',
        mgr?.title ?? '',
        r.dottedManagerIds.map((d) => data.roles[d]?.title ?? '').join('; '),
        ...(f.department ? [departmentLabel(data, r.departmentId, ' > ')] : []),
        ...(f.location ? [r.location] : []),
        ...(f.grade ? [r.grade] : []),
        ...(f.notes ? [r.notes] : []),
        ...(withShift ? [shiftNames] : []),
      ];
    };
    if (perSeat) {
      for (const s of r.seats) {
        const v = s.vacancy;
        rows.push([
          ...common([s]),
          s.personId ? 'Filled' : 'Vacant',
          ...(f.vacancyDetails ? (s.personId ? ['', '', '', ''] : [v.dateOpened ?? '', v.budgeted ? 'Yes' : 'No', v.priority, STATUS[v.hiringStatus]]) : []),
        ]);
      }
    } else {
      const c = roleSeatCounts(r);
      const firstVacant = r.seats.find((s) => !s.personId)?.vacancy;
      rows.push([
        ...common(r.seats),
        c.total,
        c.filled,
        c.vacant,
        ...(f.vacancyDetails ? (firstVacant ? [firstVacant.dateOpened ?? '', firstVacant.budgeted ? 'Yes' : 'No', firstVacant.priority, STATUS[firstVacant.hiringStatus]] : ['', '', '', '']) : []),
      ]);
    }
  }
  return toCsv(rows);
}
