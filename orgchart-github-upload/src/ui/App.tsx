import { useCallback, useEffect, useRef, useState } from 'react';
import { isWideAndShallow, type LayoutResult } from '../layout/layout';
import type { ID } from '../model/types';
import type { LayoutMode } from '../storage/types';
import { ChartCanvas, type CanvasApi } from './ChartCanvas';
import { DeleteDialog, HelpDialog, Toast } from './Dialogs';
import { ExportDialog } from './ExportDialog';
import { HighlightBar, HistoryView } from './HistoryView';
import { ImportDialog } from './ImportDialog';
import { Legend } from './Legend';
import { SidePanel } from './SidePanel';
import { TableView } from './TableView';
import { Toolbar } from './Toolbar';
import { VacancyView } from './VacancyView';
import { useApp } from './store';

export default function App() {
  const status = useApp((s) => s.status);
  const hasData = useApp((s) => !!s.data && !!s.view);
  const readOnly = useApp((s) => s.readOnly);
  const mode = useApp((s) => (s.readOnly ? 'chart' : s.mode));
  const api = useRef<CanvasApi | null>(null);
  const [dialog, setDialog] = useState<'help' | 'import' | 'export' | null>(null);
  const [layoutInfo, setLayoutInfo] = useState<{ maxDepth: number; wide: boolean; modes: Map<ID, Exclude<LayoutMode, 'auto'>> }>({ maxDepth: 0, wide: false, modes: new Map() });

  useEffect(() => {
    useApp.getState().init();
  }, []);

  // Undo / redo work in every view (but not while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable=true]')) return;
      const k = e.key.toLowerCase();
      const s = useApp.getState();
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (k === 'y') {
        e.preventDefault();
        s.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onLayout = useCallback((l: LayoutResult) => {
    setLayoutInfo({ maxDepth: l.maxDepth, wide: isWideAndShallow(l), modes: l.effectiveMode });
  }, []);

  if (status === 'error') return <div className="splash">Could not open local storage. Is this a private window with storage disabled?</div>;
  if (!hasData) return <div className="splash">Loading…</div>;

  return (
    <div className={`app${readOnly ? ' read-only' : ''}`}>
      <Toolbar api={api} maxDepth={layoutInfo.maxDepth} wideHint={layoutInfo.wide} onHelp={() => setDialog('help')} onImport={() => setDialog('import')} onExport={() => setDialog('export')} />
      <main>
        <div className="stage">
          {mode === 'chart' && (
            <>
              <ChartCanvas apiRef={api} onLayout={onLayout} />
              <Legend />
              <HighlightBar />
            </>
          )}
          {mode === 'table' && <TableView />}
          {mode === 'vacancies' && <VacancyView />}
          {mode === 'history' && <HistoryView />}
        </div>
        {!readOnly && (mode === 'chart' || mode === 'table') && <SidePanel effectiveMode={layoutInfo.modes} />}
      </main>
      <DeleteDialog />
      {dialog === 'help' && <HelpDialog onClose={() => setDialog(null)} />}
      {dialog === 'import' && <ImportDialog onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(null)} />}
      <Toast />
    </div>
  );
}
