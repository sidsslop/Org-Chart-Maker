import { useEffect, useRef, useState } from 'react';
import { renameChart } from '../model/commands';
import { downloadText, parseChartFile, pickFile, safeFilename, toChartFile, withFreshIds } from '../io/json';
import type { ChartData } from '../model/types';
import type { CanvasApi } from './ChartCanvas';
import { SearchBox } from './SearchBox';
import { useApp, type AppMode } from './store';

const MODES: [AppMode, string][] = [
  ['chart', 'Chart'],
  ['table', 'Table'],
  ['vacancies', 'Vacancies'],
  ['history', 'History'],
];

export function Toolbar({ api, maxDepth, wideHint, onHelp, onImport, onExport }: { api: React.RefObject<CanvasApi | null>; maxDepth: number; wideHint: boolean; onHelp: () => void; onImport: () => void; onExport: () => void }) {
  const mode = useApp((s) => s.mode);
  const data = useApp((s) => s.data)!;
  const view = useApp((s) => s.view)!;
  const charts = useApp((s) => s.charts);
  const canUndo = useApp((s) => s.undoStack.length > 0);
  const canRedo = useApp((s) => s.redoStack.length > 0);
  const readOnly = useApp((s) => s.readOnly);
  const s = useApp.getState();
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  const saveJson = () => downloadText(`${safeFilename(data.chart.name)}.orgchart.json`, JSON.stringify(toChartFile(data, s.ctx), null, 1));
  const openJson = async () => {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    try {
      let chart: ChartData = parseChartFile(await f.text());
      if (charts.some((c) => c.id === chart.chart.id)) chart = withFreshIds(chart, s.ctx, `${chart.chart.name} (copy)`);
      await s.importChart(chart);
    } catch (e) {
      s.notify((e as Error).message, 'error');
    }
  };

  const levels = Array.from({ length: Math.max(1, maxDepth + 1) }, (_, i) => i + 1);

  return (
    <header className="toolbar">
      <div className="chart-switch" ref={menuRef}>
        <input
          className="chart-name"
          defaultValue={data.chart.name}
          key={data.chart.id + data.chart.name}
          disabled={readOnly}
          onBlur={(e) => e.target.value !== data.chart.name && s.run((d, ctx) => renameChart(d, ctx, e.target.value))}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          title="Rename chart"
        />
        <button className="icon" onClick={() => setMenu(!menu)} title="Charts">
          ▾
        </button>
        {menu && (
          <div className="menu">
            <div className="menu-label">Your charts</div>
            {charts.map((c) => (
              <button
                key={c.id}
                className={c.id === data.chart.id ? 'current' : ''}
                onClick={() => {
                  setMenu(false);
                  s.openChart(c.id);
                }}
              >
                {c.name}
              </button>
            ))}
            <hr />
            <button onClick={() => (setMenu(false), s.newChart('blank'))}>New blank chart</button>
            <button onClick={() => (setMenu(false), s.newChart('sample'))}>New sample chart (60 roles)</button>
            <button onClick={() => (setMenu(false), s.newChart('large'))}>New large test chart (600 roles)</button>
            <hr />
            <button onClick={() => (setMenu(false), saveJson())}>Save chart as JSON file…</button>
            <button onClick={() => (setMenu(false), openJson())}>Open JSON file…</button>
            {!readOnly && <button onClick={() => (setMenu(false), onImport())}>Import from CSV or Excel…</button>}
            <hr />
            <button
              className="danger"
              onClick={() => {
                setMenu(false);
                if (confirm(`Delete “${data.chart.name}” and all its history? This cannot be undone.`)) s.deleteCurrentChart();
              }}
            >
              Delete this chart…
            </button>
          </div>
        )}
      </div>

      {!readOnly && (
        <div className="segmented tabs">
          {MODES.map(([m, label]) => (
            <button key={m} className={mode === m ? 'on' : ''} onClick={() => s.setMode(m)}>
              {label}
            </button>
          ))}
        </div>
      )}

      <div className="group">
        <button className="icon" onClick={s.undo} disabled={!canUndo} title="Undo (⌘Z)">
          ↶
        </button>
        <button className="icon" onClick={s.redo} disabled={!canRedo} title="Redo (⇧⌘Z)">
          ↷
        </button>
      </div>

      {mode === 'chart' && (
      <>
      <div className="group">
        <button onClick={s.expandAll}>Expand all</button>
        <button onClick={s.collapseAll}>Collapse all</button>
        <select
          value=""
          onChange={(e) => {
            if (e.target.value) s.expandToLevel(Number(e.target.value));
          }}
          title="Expand to level"
        >
          <option value="">Levels…</option>
          {levels.map((l) => (
            <option key={l} value={l}>
              Show {l} level{l > 1 ? 's' : ''}
            </option>
          ))}
        </select>
      </div>

      <div className="group">
        <div className="segmented">
          <button className={view.direction === 'tb' ? 'on' : ''} onClick={() => s.updateView({ direction: 'tb' })} title="Top-down">
            ↓ Top-down
          </button>
          <button className={view.direction === 'lr' ? 'on' : ''} onClick={() => s.updateView({ direction: 'lr' })} title="Left-to-right">
            → Left-right
          </button>
        </div>
        {wideHint && view.direction === 'tb' && (
          <button className="hint" onClick={() => s.updateView({ direction: 'lr' })}>
            Wide, flat chart: try left-to-right
          </button>
        )}
      </div>

      {view.focusRootId && data.roles[view.focusRootId] && (
        <div className="group focus-pill">
          Focus: <b>{data.roles[view.focusRootId].title}</b>
          <button className="icon" onClick={() => s.updateView({ focusRootId: null })} title="Show whole chart">
            ×
          </button>
        </div>
      )}

      </>
      )}

      <div className="spacer" />
      {(mode === 'chart' || readOnly) && <SearchBox />}

      {mode === 'chart' && (
        <div className="group">
          <button className="icon" onClick={() => api.current?.zoomBy(1 / 1.25)} title="Zoom out">
            −
          </button>
          <button className="icon" onClick={() => api.current?.zoomBy(1.25)} title="Zoom in">
            +
          </button>
          <button onClick={() => api.current?.fit()}>Fit</button>
        </div>
      )}
      {!readOnly && (
        <button onClick={onExport} title="Export chart or role list">
          Export
        </button>
      )}
      <button className="icon" onClick={onHelp} title="Keyboard shortcuts">
        ?
      </button>
    </header>
  );
}
