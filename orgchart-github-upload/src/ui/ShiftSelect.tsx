import { useMemo } from 'react';
import { shiftList } from '../model/coloring';
import * as cmd from '../model/commands';
import type { ID } from '../model/types';
import { useApp } from './store';

const NEW = '__new__';
const MIXED = '__mixed__';

/**
 * Pick a shift. `value` 'mixed' shows that a role's seats are on different
 * shifts. "+ New shift…" creates one and then selects it.
 */
export function ShiftSelect({ value, onChange, className, placeholder = '— No shift —', disabled }: { value: ID | null | 'mixed'; onChange: (id: ID | null) => void; className?: string; placeholder?: string; disabled?: boolean }) {
  const data = useApp((s) => s.data)!;
  const shifts = useMemo(() => shiftList(data), [data]);
  return (
    <select
      className={className}
      disabled={disabled}
      value={value === 'mixed' ? MIXED : value ?? ''}
      onChange={(e) => {
        const v = e.target.value;
        if (v === MIXED) return;
        if (v === NEW) {
          const name = prompt('New shift name (e.g. Shift A, Night):');
          if (!name?.trim()) return;
          let id: ID | null = null;
          const ok = useApp.getState().run((d, ctx) => {
            const r = cmd.addShift(d, ctx, name);
            id = r.shiftId;
            return r.op;
          });
          if (ok && id) onChange(id);
          return;
        }
        onChange(v || null);
      }}
    >
      <option value="">{placeholder}</option>
      {value === 'mixed' && (
        <option value={MIXED} disabled>
          Mixed (set per seat)
        </option>
      )}
      {shifts.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
      <option value={NEW}>+ New shift…</option>
    </select>
  );
}
