import type { ColorBy } from '../model/coloring';
import type { TeamScope } from '../layout/teams';
// Storage interfaces. The UI depends only on these. Today they are backed by
// IndexedDB; a multi-user build would add an HTTP implementation with the
// same shape (appendOps maps naturally onto POST /charts/:id/ops).

import type { Operation } from '../model/ops';
import type { Chart, ChartData, ID } from '../model/types';

export interface Snapshot {
  id: ID;
  chartId: ID;
  name: string;
  createdAt: string;
  createdBy: string;
  /** Number of operations in the log when the snapshot was taken. */
  opSeq: number;
  data: ChartData;
}

export type SnapshotSummary = Omit<Snapshot, 'data'>;

export interface StoredOperation extends Operation {
  /** Position in the chart's log, assigned by the repository. */
  seq: number;
}

export interface ChartRepository {
  listCharts(): Promise<Chart[]>;
  /** Materialised current state of a chart. */
  loadChart(chartId: ID): Promise<ChartData | null>;
  /**
   * Persist operations (in order). The repository applies their patches to
   * its stored records and appends them to the log, atomically.
   */
  appendOps(chartId: ID, ops: Operation[]): Promise<void>;
  /** The operation log, oldest first. */
  listOps(chartId: ID, fromSeq?: number): Promise<StoredOperation[]>;
  deleteChart(chartId: ID): Promise<void>;

  saveSnapshot(s: Snapshot): Promise<void>;
  listSnapshots(chartId: ID): Promise<SnapshotSummary[]>;
  getSnapshot(id: ID): Promise<Snapshot | null>;
  deleteSnapshot(id: ID): Promise<void>;
}

export type Direction = 'tb' | 'lr';
export type LayoutMode = 'auto' | 'row' | 'stack' | 'grid';

/** Per-user, per-chart view preferences. Never part of the chart itself. */
export interface ViewState {
  userId: string;
  chartId: ID;
  transform: { x: number; y: number; k: number } | null;
  collapsed: ID[];
  layoutOverrides: Record<ID, LayoutMode>;
  direction: Direction;
  focusRootId: ID | null;
  /** What box colours show: department, sub-department or shift. */
  colorBy: ColorBy;
  /** Draw labelled regions around sub-department / shift teams. */
  teamLabels: boolean;
  /** Arrange the chart so each labelled team sits in its own block (needs teamLabels). */
  teamBlocks: boolean;
  /** Team regions for sub-departments only, or for top-level departments too. */
  teamScope: TeamScope;
  updatedAt: string;
}

export interface ViewStateRepository {
  get(userId: string, chartId: ID): Promise<ViewState | null>;
  put(v: ViewState): Promise<void>;
}

/** App-level preferences (e.g. last opened chart). Per user. */
export interface PrefsRepository {
  get<T>(userId: string, key: string): Promise<T | null>;
  set<T>(userId: string, key: string, value: T): Promise<void>;
}

export interface Storage {
  charts: ChartRepository;
  views: ViewStateRepository;
  prefs: PrefsRepository;
}

export const defaultViewState = (userId: string, chartId: ID): ViewState => ({
  userId,
  chartId,
  transform: null,
  collapsed: [],
  layoutOverrides: {},
  direction: 'tb',
  focusRootId: null,
  colorBy: 'department',
  teamLabels: true,
  teamBlocks: true,
  teamScope: 'all',
  updatedAt: new Date().toISOString(),
});
