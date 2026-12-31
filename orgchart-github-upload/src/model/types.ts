// Core domain types. Pure data: no React, no storage.

export type ID = string;

/** Audit fields carried by every persisted record. */
export interface Meta {
  createdAt: string; // ISO timestamp
  updatedAt: string;
  createdBy: string; // user id ("local-user" until accounts exist)
  updatedBy: string;
}

export interface Chart extends Meta {
  id: ID;
  name: string;
}

/**
 * Departments form a tree of any depth (department → sub-department → …).
 * A role points at any node of that tree. By default the colour shown on a
 * role comes from the top-level ancestor; a sub-department with ownColor set
 * shows its own colour instead (see queries.departmentColor).
 */
export interface Department extends Meta {
  id: ID;
  chartId: ID;
  name: string;
  parentId: ID | null;
  color: string; // used for top-level departments, and sub-departments with ownColor
  /** Sub-departments only: show this department's own colour instead of the parent's. */
  ownColor?: boolean;
}

/**
 * A shift (or similar cross-department team: Shift A, Night, Weekend…). One
 * shared list per chart; seats point at it. Independent of departments.
 */
export interface Shift extends Meta {
  id: ID;
  chartId: ID;
  name: string;
  color: string;
  order: number;
}

export type Priority = 'high' | 'medium' | 'low';
export type HiringStatus = 'not_started' | 'recruiting' | 'offer_made';

export interface VacancyInfo {
  dateOpened: string | null; // YYYY-MM-DD
  budgeted: boolean;
  priority: Priority;
  hiringStatus: HiringStatus;
}

/** One unit of headcount within a role. Filled when personId is set. */
export interface Seat {
  id: ID;
  personId: ID | null;
  /** The shift this seat works, if any. */
  shiftId?: ID | null;
  /** Only meaningful while the seat is vacant. */
  vacancy: VacancyInfo;
}

export interface Role extends Meta {
  id: ID;
  chartId: ID;
  title: string;
  managerId: ID | null;
  dottedManagerIds: ID[];
  departmentId: ID | null;
  location: string;
  grade: string;
  notes: string;
  seats: Seat[]; // headcount = seats.length (always >= 1)
  /** Sort key among siblings (fractional, so concurrent inserts merge). */
  order: number;
}

export interface Person extends Meta {
  id: ID;
  chartId: ID;
  name: string;
  email: string;
  photo: string; // data URL or ''
  startDate: string | null;
}

/** The full materialised state of one chart. */
export interface ChartData {
  chart: Chart;
  roles: Record<ID, Role>;
  people: Record<ID, Person>;
  departments: Record<ID, Department>;
  shifts: Record<ID, Shift>;
}

export type EntityKind = 'chart' | 'role' | 'person' | 'department' | 'shift';
export type EntityOf<K extends EntityKind> = K extends 'chart'
  ? Chart
  : K extends 'role'
    ? Role
    : K extends 'person'
      ? Person
      : K extends 'department'
        ? Department
        : Shift;

/** Fill in collections added after version 1, so older files and snapshots load. */
export function normalizeChartData(d: ChartData): ChartData {
  return d.shifts ? d : { ...d, shifts: {} };
}
