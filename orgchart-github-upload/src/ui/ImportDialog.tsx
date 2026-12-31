import { useState } from 'react';
import { buildChartFromTable, guessMapping, IMPORT_FIELDS, readTable, type ImportReport, type Mapping } from '../io/importTable';
import type { ChartData } from '../model/types';
import { useApp } from './store';

type Step = { kind: 'pick' } | { kind: 'map'; fileName: string; headers: string[]; rows: string[][]; mapping: Mapping } | { kind: 'done'; data: ChartData; report: ImportReport };

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'pick' });
  const [merge, setMerge] = useState(true);
  const [error, setError] = useState('');
  const s = useApp.getState();

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    try {
      const { headers, rows } = await readTable(f);
      setStep({ kind: 'map', fileName: f.name, headers, rows, mapping: guessMapping(headers) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Import from CSV or Excel</h3>

        {step.kind === 'pick' && (
          <>
            <p>
              Use one row per role or per person. You’ll match your columns to fields in the next step. A <b>Manager</b> column can contain the manager’s
              ID, name or role title.
            </p>
            <label className="dropzone">
              <input type="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm" onChange={(e) => onFile(e.target.files?.[0])} />
              Choose a .csv or .xlsx file
            </label>
            {error && <p className="error">{error}</p>}
            <div className="modal-actions row-actions">
              <button onClick={onClose}>Cancel</button>
            </div>
          </>
        )}

        {step.kind === 'map' && (
          <>
            <p className="muted">
              {step.fileName}: {step.rows.length} rows. Check the column for each field. Unused fields can stay at “—”.
            </p>
            <div className="map-grid">
              {IMPORT_FIELDS.map((f) => (
                <label key={f.key} className="map-row">
                  <span>
                    {f.label}
                    {f.required && <b className="req"> *</b>}
                    {f.hint && <small className="muted"> · {f.hint}</small>}
                  </span>
                  <select value={step.mapping[f.key]} onChange={(e) => setStep({ ...step, mapping: { ...step.mapping, [f.key]: Number(e.target.value) } })}>
                    <option value={-1}>—</option>
                    {step.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <label className="check">
              <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} /> Combine rows with the same title, manager and
              department into one role with several seats (rows with their own ID stay separate)
            </label>
            <div className="preview">
              <table>
                <thead>
                  <tr>
                    {step.headers.map((h, i) => (
                      <th key={i}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {step.rows.slice(0, 5).map((r, i) => (
                    <tr key={i}>
                      {step.headers.map((_, j) => (
                        <td key={j}>{r[j]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions row-actions">
              <button onClick={() => setStep({ kind: 'pick' })}>Back</button>
              <button
                className="primary"
                disabled={step.mapping.title < 0 && step.mapping.person < 0}
                onClick={() => {
                  const name = step.fileName.replace(/\.[^.]+$/, '');
                  const res = buildChartFromTable(step.headers, step.rows, step.mapping, { mergeSameRoles: merge }, s.ctx, name);
                  setStep({ kind: 'done', ...res });
                }}
              >
                Build chart
              </button>
            </div>
          </>
        )}

        {step.kind === 'done' && (
          <>
            <p>
              Read {step.report.rowsRead} rows: <b>{step.report.rolesCreated} roles</b> and {step.report.peopleCreated} people.
            </p>
            <Problems title="Manager not found" items={step.report.unmatchedManagers} />
            <Problems title="Reporting loops broken" items={step.report.cycles} />
            <Problems title="Dotted-line manager not found" items={step.report.unmatchedDotted} />
            <Problems title="Rows skipped" items={step.report.skipped} />
            {!step.report.unmatchedManagers.length && !step.report.cycles.length && !step.report.skipped.length && <p className="ok">Every manager was matched.</p>}
            <div className="modal-actions row-actions">
              <button onClick={onClose}>Cancel</button>
              <button
                className="primary"
                disabled={!step.report.rolesCreated}
                onClick={async () => {
                  await s.importChart(step.data);
                  s.setMode('chart');
                  onClose();
                }}
              >
                Open as new chart
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Problems({ title, items }: { title: string; items: { row: number; message: string }[] }) {
  if (!items.length) return null;
  return (
    <details open className="problems">
      <summary>
        {title} ({items.length})
      </summary>
      <ul>
        {items.map((p, i) => (
          <li key={i}>
            <span className="muted">Row {p.row}:</span> {p.message}
          </li>
        ))}
      </ul>
    </details>
  );
}
