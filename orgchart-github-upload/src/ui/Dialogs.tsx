import { useEffect } from 'react';
import * as cmd from '../model/commands';
import { descendantIds } from '../model/queries';
import { useApp } from './store';

export function DeleteDialog() {
  const id = useApp((s) => s.pendingDelete);
  const data = useApp((s) => s.data);
  const idx = useApp((s) => s.idx);
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && useApp.getState().requestDelete(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id]);
  if (!id || !data?.roles[id]) return null;
  const role = data.roles[id];
  const n = descendantIds(idx, id).length;
  const mgr = role.managerId ? data.roles[role.managerId] : null;
  const s = useApp.getState();
  const go = (mode: 'branch' | 'reparent') => {
    s.requestDelete(null);
    if (s.run((d, ctx) => cmd.deleteRole(d, ctx, id, mode))) s.select(role.managerId);
  };
  return (
    <div className="modal-backdrop" onMouseDown={() => s.requestDelete(null)}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Delete “{role.title}”?</h3>
        <p>
          This role has {n} role{n === 1 ? '' : 's'} beneath it.
        </p>
        <div className="modal-actions">
          <button autoFocus onClick={() => go('reparent')}>
            Delete only this role, move its reports to {mgr ? `“${mgr.title}”` : 'the top level'}
          </button>
          <button className="danger" onClick={() => go('branch')}>
            Delete the whole branch ({n + 1} roles)
          </button>
          <button onClick={() => s.requestDelete(null)}>Cancel</button>
        </div>
        <p className="muted small">You can undo either choice with ⌘Z / Ctrl+Z.</p>
      </div>
    </div>
  );
}

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ['Tab', 'Add a report under the selected role'],
    ['Enter', 'Add a peer next to the selected role'],
    ['F2 / double-click', 'Rename the selected role'],
    ['Click title or name of a selected role', 'Edit it inline'],
    ['Tab (while renaming)', 'Move on to the person’s name'],
    ['Arrow keys', 'Move the selection'],
    ['Space', 'Collapse / expand the selected role'],
    ['Delete / Backspace', 'Delete the selected role'],
    ['⌘Z / Ctrl+Z', 'Undo'],
    ['⇧⌘Z / Ctrl+Shift+Z', 'Redo'],
    ['Esc', 'Cancel editing / clear the selection'],
    ['Scroll / two-finger drag', 'Pan'],
    ['Pinch / ⌘ or Ctrl + scroll', 'Zoom'],
  ];
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Keyboard shortcuts</h3>
        <table className="keys">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td>
                  <kbd>{k}</kbd>
                </td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="modal-actions">
          <button autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toast() {
  const t = useApp((s) => s.toast);
  if (!t) return null;
  return <div className={`toast ${t.kind}`}>{t.message}</div>;
}
