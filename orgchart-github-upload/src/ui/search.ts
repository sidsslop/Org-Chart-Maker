import { useMemo } from 'react';
import { searchRoles } from '../model/queries';
import { useApp } from './store';

/** Search matches for the current query, plus the "current" one. */
export function useSearchMatches() {
  const data = useApp((s) => s.data);
  const idx = useApp((s) => s.idx);
  const search = useApp((s) => s.search);
  const cursor = useApp((s) => s.searchCursor);
  const matches = useMemo(() => (data ? searchRoles(data, idx, search) : []), [data, idx, search]);
  const current = matches.length ? matches[((cursor % matches.length) + matches.length) % matches.length] : null;
  return { matches, current, active: search.trim().length > 0 };
}

/** Set by the canvas while a drag is in progress or just ended, so a drop doesn't count as a click. */
export const dragFlag = { active: false };
