import { useEffect, useState } from 'react';
import { downloadBlob, pagesToPdf, pagesToPptx, pageToPng } from '../io/exportChart';
import { buildPage, DEFAULT_FIELDS, exportPages, FIELD_LABELS, rolesCsv, type ExportFields } from '../io/exportModel';
import { safeFilename } from '../io/json';
import { useApp } from './store';

type Format = 'png' | 'pdf' | 'pptx' | 'csv';
const CHART_FIELDS: (keyof ExportFields)[] = ['people', 'department', 'shift', 'location', 'grade', 'notes', 'headcount'];
const CSV_ONLY: (keyof ExportFields)[] = ['email', 'startDate', 'vacancyDetails'];

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const data = useApp((s) => s.data)!;
  const view = useApp((s) => s.view)!;
  const s = useApp.getState();
  const [format, setFormat] = useState<Format>('pdf');
  const [fields, setFields] = useState<ExportFields>(DEFAULT_FIELDS);
  const [scope, setScope] = useState<'all' | 'focus'>(view.focusRootId ? 'focus' : 'all');
  const [perDepartment, setPerDepartment] = useState(false);
  const [perBranch, setPerBranch] = useState(false);
  const [perSeat, setPerSeat] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    s.storage.prefs.get<ExportFields>(s.ctx.userId, 'exportFields').then((f) => f && setFields({ ...DEFAULT_FIELDS, ...f }));
  }, [s]);
  const setField = (k: keyof ExportFields, v: boolean) => {
    const next = { ...fields, [k]: v };
    setFields(next);
    s.storage.prefs.set(s.ctx.userId, 'exportFields', next);
  };

  const run = async () => {
    setBusy(true);
    try {
      const base = safeFilename(data.chart.name);
      const date = new Date().toISOString().slice(0, 10);
      if (format === 'csv') {
        downloadBlob(`${base}-roles-${date}.csv`, new Blob([rolesCsv(data, fields, perSeat)], { type: 'text/csv;charset=utf-8' }));
      } else {
        const specs = exportPages(data, view, { scope, perDepartment: format !== 'png' && perDepartment, perBranch: format !== 'png' && perBranch });
        const pages = specs.map((p) => buildPage(p, view, fields));
        const subtitle = `${Object.keys(data.roles).length} roles · exported ${date}`;
        if (format === 'png') downloadBlob(`${base}-${date}.png`, await pageToPng(pages[0], subtitle));
        if (format === 'pdf') downloadBlob(`${base}-${date}.pdf`, await pagesToPdf(pages, subtitle));
        if (format === 'pptx') downloadBlob(`${base}-${date}.pptx`, await pagesToPptx(pages, subtitle));
      }
      s.notify('Export ready');
      onClose();
    } catch (e) {
      console.error(e);
      s.notify(`Export failed: ${(e as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const formats: [Format, string, string][] = [
    ['pdf', 'PDF', 'Vector, prints well'],
    ['pptx', 'PowerPoint', 'Editable boxes and lines'],
    ['png', 'PNG image', 'For chat and email'],
    ['csv', 'CSV role list', 'For spreadsheets'],
  ];

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Export</h3>
        <div className="format-grid">
          {formats.map(([f, label, hint]) => (
            <button key={f} className={`format${format === f ? ' on' : ''}`} onClick={() => setFormat(f)}>
              <b>{label}</b>
              <small>{hint}</small>
            </button>
          ))}
        </div>

        {format !== 'csv' && (
          <div className="export-section">
            {view.focusRootId && data.roles[view.focusRootId] && (
              <div className="row">
                <label className="check">
                  <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} /> Whole chart
                </label>
                <label className="check">
                  <input type="radio" checked={scope === 'focus'} onChange={() => setScope('focus')} /> Focused branch: {data.roles[view.focusRootId].title}
                </label>
              </div>
            )}
            {format !== 'png' && (
              <>
                <label className="check">
                  <input type="checkbox" checked={perDepartment} onChange={(e) => setPerDepartment(e.target.checked)} /> Add a {format === 'pdf' ? 'page' : 'slide'} for each department
                </label>
                <label className="check">
                  <input type="checkbox" checked={perBranch} onChange={(e) => setPerBranch(e.target.checked)} /> Add a {format === 'pdf' ? 'page' : 'slide'} for each top-level branch
                </label>
              </>
            )}
            <p className="muted small">Collapsed branches are included. Per-branch layout choices and the chart direction are kept.</p>
          </div>
        )}
        {format === 'csv' && (
          <div className="export-section row">
            <label className="check">
              <input type="radio" checked={!perSeat} onChange={() => setPerSeat(false)} /> One row per role
            </label>
            <label className="check">
              <input type="radio" checked={perSeat} onChange={() => setPerSeat(true)} /> One row per seat (can be imported again)
            </label>
          </div>
        )}

        <div className="export-section">
          <div className="field-label">Include these fields (choices are remembered)</div>
          <div className="field-checks">
            {[...CHART_FIELDS, ...(format === 'csv' ? CSV_ONLY : [])].map((k) => (
              <label key={k} className="check">
                <input type="checkbox" checked={fields[k]} onChange={(e) => setField(k, e.target.checked)} /> {FIELD_LABELS[k].replace(' (CSV only)', '')}
              </label>
            ))}
          </div>
          <p className="muted small">Role titles are always included.{format === 'csv' ? ' Role and manager IDs are included so the file can be re-imported.' : ''}</p>
        </div>

        <div className="modal-actions row-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy} onClick={run}>
            {busy ? 'Exporting…' : 'Export'}
          </button>
        </div>
      </div>
    </div>
  );
}
