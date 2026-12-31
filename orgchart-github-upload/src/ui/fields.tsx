// Small form controls that commit on blur / Enter (one operation per edit).

import { useEffect, useState } from 'react';

export function TextField(props: { value: string; onCommit: (v: string) => void; placeholder?: string; multiline?: boolean; type?: string; disabled?: boolean }) {
  const [v, setV] = useState(props.value);
  useEffect(() => setV(props.value), [props.value]);
  const commit = () => {
    if (v !== props.value) props.onCommit(v);
  };
  if (props.multiline)
    return (
      <textarea
        value={v}
        disabled={props.disabled}
        placeholder={props.placeholder}
        rows={3}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setV(props.value);
        }}
      />
    );
  return (
    <input
      type={props.type ?? 'text'}
      value={v}
      disabled={props.disabled}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setV(props.value);
      }}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
