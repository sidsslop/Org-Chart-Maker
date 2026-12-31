import { useEffect, useRef } from 'react';
import { useSearchMatches } from './search';
import { useApp } from './store';

/** Search by role title, person name or department. Enter / ⇧Enter step through matches. */
export function SearchBox() {
  const search = useApp((s) => s.search);
  const cursor = useApp((s) => s.searchCursor);
  const { matches } = useSearchMatches();
  const ref = useRef<HTMLInputElement>(null);
  const s = useApp.getState();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select');
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing)) {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const n = matches.length;
  const step = (d: number) => n && s.setSearchCursor((((cursor + d) % n) + n) % n);
  return (
    <div className={`search${search ? ' has-query' : ''}`}>
      <input
        ref={ref}
        value={search}
        placeholder="Search roles, people, departments  ( / )"
        onChange={(e) => s.setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            s.setSearch('');
            ref.current?.blur();
          }
        }}
      />
      {search && (
        <>
          <span className="count">{n ? `${(cursor % n) + 1} of ${n}` : 'No matches'}</span>
          <button className="icon" disabled={!n} onClick={() => step(-1)} title="Previous (⇧Enter)">
            ‹
          </button>
          <button className="icon" disabled={!n} onClick={() => step(1)} title="Next (Enter)">
            ›
          </button>
          <button className="icon" onClick={() => s.setSearch('')} title="Clear (Esc)">
            ×
          </button>
        </>
      )}
    </div>
  );
}
