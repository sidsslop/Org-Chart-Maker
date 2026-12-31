import { useCallback, useEffect, useMemo, useState } from 'react';
import { restoreState } from '../model/commands';
import { CHANGE_LABELS, CHANGE_ORDER, diffCharts, type ChangeKind } from '../model/diff';
import type { ChartData, ID } from '../model/types';
import type { SnapshotSummary, StoredOperation } from '../storage/types';
import { useApp } from './store';

const CURRENT = '__current__';
const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function HistoryView() {
  const data = useApp((s) => s.data)!;
  const s = useApp.getState();
  const chartId = data.chart.id;
  const [snaps, setSnaps] = useState<SnapshotSummary[]>([]);
  const [name, setName] = useState('');
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>(CURRENT);
  const [cache, setCache] = useState<Record<ID, ChartData>>({});
  const [log, setLog] = useState<StoredOperation[]>([]);

  const refresh = useCallback(async () => {
    await s.flush();
    const list = await s.storage.charts.listSnapshots(chartId);
    setSnaps(list);
    const ops = await s.storage.charts.listOps(chartId);
    setLog(ops.slice(-60).reverse());
    setFrom((f) => f || list[0]?.id || '');
  }, [s, chartId]);
  useEffect(() => {
    refresh();
  }, [refresh, data]);

  const load = useCallback(
    async (id: string): Promise<ChartData | null> => {
      if (id === CURRENT) return useApp.getState().data;
      if (cache[id]) return cache[id];
      const snap = await s.storage.charts.getSnapshot(id);
      if (snap) setCache((c) => ({ ...c, [id]: snap.data }));
      return snap?.data ?? null;
    },
    [cache, s],
  );

  const [pair, setPair] = useState<{ a: ChartData; b: ChartData } | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      if (!from) return setPair(null);
      const [a, b] = await Promise.all([load(from), load(to)]);
      if (live) setPair(a && b ? { a, b } : null);
    })();
    return () => {
      live = false;
    };
  }, [from, to, load, data]);
  const diff = useMemo(() => (pair ? diffCharts(pair.a, pair.b) : null), [pair]);

  const save = async () => {
    const n = name.trim() || `Snapshot ${new Date().toLocaleDateString()}`;
    await s.flush();
    const opSeq = (await s.storage.charts.listOps(chartId)).length;
    await s.storage.charts.saveSnapshot({ id: s.ctx.uuid(), chartId, name: n, createdAt: s.ctx.now(), createdBy: s.ctx.userId, opSeq, data: useApp.getState().data! });
    setName('');
    s.notify(`Saved snapshot “${n}”`);
    refresh();
  };

  const restore = async (snap: SnapshotSummary) => {
    if (!confirm(`Restore “${snap.name}”? The current chart will be replaced by this snapshot. You can undo this, or save a snapshot of the current chart first.`)) return;
    const full = await s.storage.charts.getSnapshot(snap.id);
    if (!full) return;
    const ok = s.run((d, ctx) => restoreState(d, ctx, full.data, `Restored snapshot “${snap.name}”`));
    if (ok) s.setHighlight(null);
    if (ok) s.notify(`Restored “${snap.name}”. Undo with ⌘Z.`);
  };

  const label = (id: string) => (id === CURRENT ? 'Current chart' : snaps.find((x) => x.id === id)?.name ?? '');

  return (
    <div className="history-view">
      <section className="hist-col">
        <h4>Snapshots</h4>
        <div className="row nowrap">
          <input placeholder="Name, e.g. Q1 2027 plan" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
          <button className="primary" onClick={save}>
            Save snapshot
          </button>
        </div>
        {!snaps.length && <p className="muted">No snapshots yet. Save one to keep a version you can restore or compare against.</p>}
        <ul className="snap-list">
          {snaps.map((sn) => (
            <li key={sn.id}>
              <div>
                <b>{sn.name}</b>
                <small className="muted">{fmt(sn.createdAt)}</small>
              </div>
              <div className="row">
                <button onClick={() => (setFrom(sn.id), setTo(CURRENT))}>Compare with now</button>
                <button onClick={() => restore(sn)}>Restore</button>
                <button
                  className="icon danger"
                  title="Delete snapshot"
                  onClick={async () => {
                    if (!confirm(`Delete snapshot “${sn.name}”? This cannot be undone.`)) return;
                    await s.storage.charts.deleteSnapshot(sn.id);
                    if (from === sn.id) setFrom('');
                    if (to === sn.id) setTo(CURRENT);
                    refresh();
                  }}
                >
                  ×
                </button>
              </div>
            </li>
          ))}
        </ul>

        <h4>Recent edits</h4>
        <ul className="log-list">
          {log.map((o) => (
            <li key={o.id}>
              <span>{o.summary}</span>
              <small className="muted">{fmt(o.at)}</small>
            </li>
          ))}
        </ul>
      </section>

      <section className="hist-main">
        <h4>Compare versions</h4>
        <div className="row compare-pick">
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Choose a snapshot…</option>
            {snaps.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          <span>→</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value={CURRENT}>Current chart</option>
            {snaps.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          {diff && to === CURRENT && diff.changes.length > 0 && (
            <button
              className="primary"
              onClick={() => {
                s.setHighlight({ label: label(from), byRole: diff.byRole });
                s.setMode('chart');
              }}
            >
              Highlight on chart
            </button>
          )}
        </div>
        {!from && <p className="muted">Pick a snapshot to see what changed.</p>}
        {diff && diff.changes.length === 0 && <p className="ok">No differences.</p>}
        {diff && diff.changes.length > 0 && (
          <>
            <div className="diff-summary">
              {CHANGE_ORDER.filter((k) => diff.byKind[k].length).map((k) => (
                <a key={k} href={`#diff-${k}`} className={`ctag ${k}`}>
                  {diff.byKind[k].length} {CHANGE_LABELS[k].toLowerCase()}
                </a>
              ))}
            </div>
            {CHANGE_ORDER.filter((k) => diff.byKind[k].length).map((k) => (
              <DiffGroup key={k} kind={k} items={diff.byKind[k]} canShow={to === CURRENT && k !== 'removed'} />
            ))}
          </>
        )}
      </section>
    </div>
  );
}

function DiffGroup({ kind, items, canShow }: { kind: ChangeKind; items: { roleId: ID; title: string; before?: string; after?: string }[]; canShow: boolean }) {
  const s = useApp.getState();
  return (
    <div className="diff-group" id={`diff-${kind}`}>
      <h5>
        <span className={`ctag ${kind}`}>{CHANGE_LABELS[kind]}</span> {items.length}
      </h5>
      <table>
        <tbody>
          {items.map((c) => (
            <tr key={c.roleId + kind}>
              <td>
                {canShow ? (
                  <button
                    className="link"
                    onClick={() => {
                      s.setMode('chart');
                      s.reveal(c.roleId);
                      s.select(c.roleId);
                    }}
                  >
                    {c.title}
                  </button>
                ) : (
                  c.title
                )}
              </td>
              <td className="muted">
                {kind === 'added' && <>under {c.after}</>}
                {kind === 'removed' && <>was under {c.before}</>}
                {kind === 'filled' && c.after}
                {kind === 'vacated' && <>{c.before} left</>}
                {!['added', 'removed', 'filled', 'vacated'].includes(kind) && (
                  <>
                    {c.before} → <b>{c.after}</b>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Floating bar on the chart while changes are highlighted. */
export function HighlightBar() {
  const h = useApp((s) => s.highlight);
  if (!h) return null;
  const counts = new Map<ChangeKind, number>();
  for (const kinds of h.byRole.values()) for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  return (
    <div className="highlight-bar">
      <span>
        Changes since <b>{h.label}</b>:
      </span>
      {CHANGE_ORDER.filter((k) => counts.get(k) && k !== 'removed').map((k) => (
        <span key={k} className={`ctag ${k}`}>
          {counts.get(k)} {CHANGE_LABELS[k].toLowerCase()}
        </span>
      ))}
      <button onClick={() => useApp.getState().setHighlight(null)}>Clear</button>
    </div>
  );
}
