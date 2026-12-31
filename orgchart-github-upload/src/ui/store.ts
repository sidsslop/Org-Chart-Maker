// Application state. All chart changes go through dispatch(), which applies an
// Operation, records it for undo, and hands it to the storage layer.
// View state (collapse, layout overrides, zoom) is kept and saved separately.

import { create } from 'zustand';
import { buildLargeChart, buildSampleChart } from '../data/sample';
import { CommandError, emptyChartData, opFromData } from '../model/commands';
import { defaultContext, type ActorContext } from '../model/context';
import { applyOp, makeRedoOp, makeUndoOp, type Operation } from '../model/ops';
import { buildTreeIndex, computeBranchStats, type BranchStats, type TreeIndex } from '../model/queries';
import type { Chart, ChartData, ID } from '../model/types';
import type { ChangeKind } from '../model/diff';
import { createIndexedDBStorage } from '../storage/indexeddb';
import { defaultViewState, type Storage, type ViewState } from '../storage/types';

export type EditField = 'title' | 'person';
export type AppMode = 'chart' | 'table' | 'vacancies' | 'history';

/** Changes highlighted on the chart, relative to a snapshot. */
export interface Highlight {
  label: string;
  byRole: Map<ID, ChangeKind[]>;
}

interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
}

export interface AppState {
  storage: Storage;
  ctx: ActorContext;
  status: 'loading' | 'ready' | 'error';
  charts: Chart[];
  data: ChartData | null;
  idx: TreeIndex;
  stats: Map<ID, BranchStats>;
  undoStack: Operation[];
  redoStack: Operation[];
  view: ViewState | null;
  selectedId: ID | null;
  editing: { roleId: ID; field: EditField } | null;
  panelOpen: boolean;
  pendingDelete: ID | null;
  toast: Toast | null;
  readOnly: boolean;
  mode: AppMode;
  search: string;
  searchCursor: number;
  highlight: Highlight | null;

  init(): Promise<void>;
  openChart(id: ID): Promise<void>;
  newChart(kind: 'blank' | 'sample' | 'large'): Promise<void>;
  importChart(data: ChartData): Promise<void>;
  deleteCurrentChart(): Promise<void>;

  /** Apply an operation built from the current state. Errors become toasts. */
  run(build: (data: ChartData, ctx: ActorContext) => Operation | null): boolean;
  dispatch(op: Operation | null): void;
  undo(): void;
  redo(): void;

  select(id: ID | null): void;
  setEditing(e: { roleId: ID; field: EditField } | null): void;
  setPanelOpen(open: boolean): void;
  requestDelete(id: ID | null): void;
  notify(message: string, kind?: Toast['kind']): void;

  updateView(changes: Partial<Omit<ViewState, 'userId' | 'chartId'>>): void;
  toggleCollapse(id: ID): void;
  expandAll(): void;
  collapseAll(): void;
  expandToLevel(level: number): void;
  /** Make sure a role is visible (expand its ancestors, leave focus if needed). */
  reveal(id: ID): void;

  setMode(m: AppMode): void;
  setSearch(q: string): void;
  setSearchCursor(i: number): void;
  setHighlight(h: Highlight | null): void;
  /** Wait until all edits so far are saved. */
  flush(): Promise<void>;
}

const emptyIdx: TreeIndex = { children: new Map(), depth: new Map() };
let persistChain: Promise<unknown> = Promise.resolve();
let viewTimer: ReturnType<typeof setTimeout> | undefined;
let toastId = 0;
let initStarted = false;

const derive = (data: ChartData | null) => {
  if (!data) return { idx: emptyIdx, stats: new Map<ID, BranchStats>() };
  const idx = buildTreeIndex(data);
  return { idx, stats: computeBranchStats(data, idx) };
};

export const useApp = create<AppState>((set, get) => {
  const persist = (ops: Operation[]) => {
    const { storage, data } = get();
    if (!data) return;
    const chartId = data.chart.id;
    persistChain = persistChain
      .then(() => storage.charts.appendOps(chartId, ops))
      .catch((e) => get().notify(`Could not save: ${e?.message ?? e}`, 'error'));
  };

  const saveView = (view: ViewState) => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      get().storage.views.put(view).catch(() => {});
    }, 400);
  };

  const loadInto = async (data: ChartData) => {
    const { storage, ctx } = get();
    // Saved views from older versions lack newer settings; fill them from the defaults.
    const view = { ...defaultViewState(ctx.userId, data.chart.id), ...(await storage.views.get(ctx.userId, data.chart.id)) };
    await storage.prefs.set(ctx.userId, 'lastChartId', data.chart.id);
    set({ data, ...derive(data), view, undoStack: [], redoStack: [], selectedId: null, editing: null, pendingDelete: null, highlight: null, search: '', charts: await storage.charts.listCharts() });
  };

  const createFrom = async (data: ChartData) => {
    const { storage, ctx } = get();
    await persistChain;
    await storage.charts.appendOps(data.chart.id, [opFromData(data, ctx)]);
    await loadInto(data);
  };

  const collapsible = () => {
    const { idx } = get();
    return [...idx.children.keys()].filter((k): k is ID => k !== null && (idx.children.get(k)?.length ?? 0) > 0);
  };

  return {
    storage: createIndexedDBStorage(),
    ctx: defaultContext,
    status: 'loading',
    charts: [],
    data: null,
    idx: emptyIdx,
    stats: new Map(),
    undoStack: [],
    redoStack: [],
    view: null,
    selectedId: null,
    editing: null,
    panelOpen: true,
    pendingDelete: null,
    toast: null,
    mode: 'chart',
    search: '',
    searchCursor: 0,
    highlight: null,
    readOnly: typeof window !== 'undefined' && window.matchMedia?.('(max-width: 700px)').matches,

    async init() {
      if (initStarted) return;
      initStarted = true;
      try {
        const { storage, ctx } = get();
        const charts = await storage.charts.listCharts();
        set({ charts });
        const last = await storage.prefs.get<ID>(ctx.userId, 'lastChartId');
        const target = charts.find((c) => c.id === last) ?? charts[0];
        if (target) await get().openChart(target.id);
        else await createFrom(buildSampleChart(ctx));
        set({ status: 'ready' });
      } catch (e) {
        console.error(e);
        set({ status: 'error' });
      }
    },

    async openChart(id) {
      await persistChain;
      const data = await get().storage.charts.loadChart(id);
      if (!data) return get().notify('Chart not found', 'error');
      await loadInto(data);
    },

    async newChart(kind) {
      const { ctx } = get();
      const data = kind === 'sample' ? buildSampleChart(ctx) : kind === 'large' ? buildLargeChart(ctx, 600) : emptyChartData('Untitled chart', ctx);
      await createFrom(data);
    },

    async importChart(data) {
      await createFrom(data);
      get().notify(`Opened “${data.chart.name}”`);
    },

    async deleteCurrentChart() {
      const { data, storage } = get();
      if (!data) return;
      await persistChain;
      await storage.charts.deleteChart(data.chart.id);
      const charts = await storage.charts.listCharts();
      if (charts.length) await get().openChart(charts[0].id);
      else await get().newChart('blank');
    },

    run(build) {
      const { data, ctx, readOnly } = get();
      if (!data || readOnly) return false;
      try {
        const op = build(data, ctx);
        get().dispatch(op);
        return true;
      } catch (e) {
        if (e instanceof CommandError) get().notify(e.message, 'error');
        else {
          console.error(e);
          get().notify(String(e), 'error');
        }
        return false;
      }
    },

    dispatch(op) {
      if (!op) return;
      const data = applyOp(get().data!, op);
      set((s) => ({ data, ...derive(data), undoStack: [...s.undoStack, op].slice(-500), redoStack: [] }));
      persist([op]);
    },

    undo() {
      const { undoStack, ctx, data } = get();
      const op = undoStack[undoStack.length - 1];
      if (!op || !data) return;
      const inv = makeUndoOp(op, ctx);
      const next = applyOp(data, inv);
      set((s) => ({ data: next, ...derive(next), undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, op], editing: null, selectedId: s.selectedId && next.roles[s.selectedId] ? s.selectedId : null }));
      persist([inv]);
      get().notify(inv.summary);
    },

    redo() {
      const { redoStack, ctx, data } = get();
      const op = redoStack[redoStack.length - 1];
      if (!op || !data) return;
      const again = makeRedoOp(op, ctx);
      const next = applyOp(data, again);
      // Keep the original op on the undo stack so undo/redo can alternate.
      set((s) => ({ data: next, ...derive(next), redoStack: s.redoStack.slice(0, -1), undoStack: [...s.undoStack, op], editing: null, selectedId: s.selectedId && next.roles[s.selectedId] ? s.selectedId : null }));
      persist([again]);
      get().notify(again.summary);
    },

    select(id) {
      if (get().selectedId === id) return;
      set({ selectedId: id, editing: null });
    },
    setEditing(e) {
      if (e && get().readOnly) return;
      set(e ? { editing: e, selectedId: e.roleId } : { editing: null });
    },
    setPanelOpen(open) {
      set({ panelOpen: open });
    },
    requestDelete(id) {
      set({ pendingDelete: id });
    },
    notify(message, kind = 'info') {
      const t = { id: ++toastId, message, kind };
      set({ toast: t });
      setTimeout(() => {
        if (get().toast?.id === t.id) set({ toast: null });
      }, kind === 'error' ? 5000 : 2500);
    },

    updateView(changes) {
      const view = get().view;
      if (!view) return;
      const next = { ...view, ...changes, updatedAt: new Date().toISOString() };
      set({ view: next });
      saveView(next);
    },
    toggleCollapse(id) {
      const view = get().view;
      if (!view) return;
      const s = new Set(view.collapsed);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      get().updateView({ collapsed: [...s] });
    },
    expandAll() {
      get().updateView({ collapsed: [] });
    },
    collapseAll() {
      const { idx } = get();
      // Keep the top level visible with its direct reports.
      const roots = new Set((idx.children.get(null) ?? []).map((r) => r.id));
      get().updateView({ collapsed: collapsible().filter((id) => !roots.has(id)) });
    },
    expandToLevel(level) {
      const { idx } = get();
      get().updateView({ collapsed: collapsible().filter((id) => (idx.depth.get(id) ?? 0) >= level - 1) });
    },
    setMode(m) {
      set({ mode: m, editing: null });
    },
    setSearch(q) {
      set({ search: q, searchCursor: 0 });
    },
    setSearchCursor(i) {
      set({ searchCursor: i });
    },
    setHighlight(h) {
      set({ highlight: h });
    },
    async flush() {
      await persistChain;
    },
    reveal(id) {
      const { data, view } = get();
      if (!data || !view) return;
      const collapsed = new Set(view.collapsed);
      let changed = false;
      let cur = data.roles[id]?.managerId ?? null;
      const ancestors = new Set<ID>([id]);
      while (cur && data.roles[cur]) {
        ancestors.add(cur);
        if (collapsed.delete(cur)) changed = true;
        cur = data.roles[cur].managerId;
      }
      const leaveFocus = view.focusRootId && !isUnder(data, id, view.focusRootId);
      if (changed || leaveFocus) get().updateView({ collapsed: [...collapsed], ...(leaveFocus ? { focusRootId: null } : {}) });
    },
  };
});

function isUnder(data: ChartData, id: ID, root: ID) {
  let cur: ID | null = id;
  while (cur) {
    if (cur === root) return true;
    cur = data.roles[cur]?.managerId ?? null;
  }
  return false;
}
