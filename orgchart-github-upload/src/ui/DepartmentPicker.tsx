import { useMemo, useState } from 'react';
import * as cmd from '../model/commands';
import { departmentTree } from '../model/queries';
import type { ID } from '../model/types';
import { useApp } from './store';

const NEW = '__new__';

/** Select a department at any depth, or create one (optionally inside another). */
export function DepartmentPicker({ value, onChange, disabled }: { value: ID | null; onChange: (id: ID | null) => void; disabled?: boolean }) {
  const data = useApp((s) => s.data)!;
  const tree = useMemo(() => departmentTree(data), [data]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [parent, setParent] = useState<ID | ''>('');

  if (creating) {
    const create = () => {
      let id: ID | null = null;
      const ok = useApp.getState().run((d, ctx) => {
        const r = cmd.addDepartment(d, ctx, name, parent || null);
        id = r.departmentId;
        return r.op;
      });
      if (ok && id) {
        onChange(id);
        setCreating(false);
        setName('');
      }
    };
    return (
      <div className="dept-create">
        <input autoFocus placeholder="New department name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <select value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">Top level</option>
          {tree.map((t) => (
            <option key={t.dept.id} value={t.dept.id}>
              inside {t.path}
            </option>
          ))}
        </select>
        <div className="row">
          <button className="primary" onClick={create} disabled={!name.trim()}>
            Create
          </button>
          <button onClick={() => setCreating(false)}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <select
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === NEW) {
          setParent(value ?? '');
          setCreating(true);
        } else onChange(e.target.value || null);
      }}
    >
      <option value="">— None —</option>
      {tree.map((t) => (
        <option key={t.dept.id} value={t.dept.id}>
          {t.path}
        </option>
      ))}
      <option value={NEW}>+ New department…</option>
    </select>
  );
}
