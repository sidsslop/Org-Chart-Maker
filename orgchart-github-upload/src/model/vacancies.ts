// Vacancy list for HR: one row per vacant seat.

import { departmentPath } from './queries';
import type { ChartData, HiringStatus, ID, Priority } from './types';

export interface VacancyRow {
  roleId: ID;
  seatId: ID;
  title: string;
  department: string;
  subDepartment: string;
  departmentId: ID | null;
  shift: string;
  shiftId: ID | null;
  manager: string;
  location: string;
  grade: string;
  dateOpened: string | null;
  daysOpen: number | null;
  budgeted: boolean;
  priority: Priority;
  hiringStatus: HiringStatus;
}

export const PRIORITY_LABEL: Record<Priority, string> = { high: 'High', medium: 'Medium', low: 'Low' };
export const STATUS_LABEL: Record<HiringStatus, string> = { not_started: 'Not started', recruiting: 'Recruiting', offer_made: 'Offer made' };

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400000);
}

export function vacancyRows(data: ChartData, today: string): VacancyRow[] {
  const rows: VacancyRow[] = [];
  for (const r of Object.values(data.roles)) {
    const path = departmentPath(data, r.departmentId);
    for (const s of r.seats) {
      if (s.personId) continue;
      const v = s.vacancy;
      rows.push({
        roleId: r.id,
        seatId: s.id,
        title: r.title,
        department: path[0]?.name ?? '',
        subDepartment: path
          .slice(1)
          .map((d) => d.name)
          .join(' › '),
        departmentId: r.departmentId,
        shift: s.shiftId ? data.shifts[s.shiftId]?.name ?? '' : '',
        shiftId: s.shiftId && data.shifts[s.shiftId] ? s.shiftId : null,
        manager: r.managerId ? data.roles[r.managerId]?.title ?? '' : '',
        location: r.location,
        grade: r.grade,
        dateOpened: v.dateOpened,
        daysOpen: v.dateOpened ? Math.max(0, daysBetween(v.dateOpened, today)) : null,
        budgeted: v.budgeted,
        priority: v.priority,
        hiringStatus: v.hiringStatus,
      });
    }
  }
  return rows;
}

export interface VacancySummary {
  total: number;
  byDepartment: { name: string; count: number }[];
  /** Empty when no vacancy has a shift. */
  byShift: { name: string; count: number }[];
  byPriority: Record<Priority, number>;
  byStatus: Record<HiringStatus, number>;
  budgeted: number;
  unbudgeted: number;
  averageDaysOpen: number | null;
}

export function summarise(rows: VacancyRow[]): VacancySummary {
  const dept = new Map<string, number>();
  const shift = new Map<string, number>();
  const byPriority: Record<Priority, number> = { high: 0, medium: 0, low: 0 };
  const byStatus: Record<HiringStatus, number> = { not_started: 0, recruiting: 0, offer_made: 0 };
  let budgeted = 0;
  let days = 0;
  let dayCount = 0;
  for (const r of rows) {
    const d = r.department || 'No department';
    dept.set(d, (dept.get(d) ?? 0) + 1);
    const sh = r.shift || 'No shift';
    shift.set(sh, (shift.get(sh) ?? 0) + 1);
    byPriority[r.priority]++;
    byStatus[r.hiringStatus]++;
    if (r.budgeted) budgeted++;
    if (r.daysOpen != null) {
      days += r.daysOpen;
      dayCount++;
    }
  }
  return {
    total: rows.length,
    byDepartment: [...dept].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    byShift: rows.some((r) => r.shift) ? [...shift].map(([name, count]) => ({ name, count })).sort((a, b) => (a.name === 'No shift' ? 1 : b.name === 'No shift' ? -1 : a.name.localeCompare(b.name))) : [],
    byPriority,
    byStatus,
    budgeted,
    unbudgeted: rows.length - budgeted,
    averageDaysOpen: dayCount ? Math.round(days / dayCount) : null,
  };
}
