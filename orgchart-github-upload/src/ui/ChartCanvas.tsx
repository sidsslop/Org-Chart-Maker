import { select } from 'd3-selection';
import 'd3-transition';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computeLayout, navigate, type LayoutResult, type NavDir } from '../layout/layout';
import { moveRole } from '../model/commands';
import { childrenOf, departmentPath, isInBranch, personNamesForRole } from '../model/queries';
import { roleColorKey, roleShiftIds } from '../model/coloring';
import { teamRegions } from '../layout/teams';
import type { ID } from '../model/types';
import { addPeerTo, addSubordinateTo, deleteWithConfirm } from './actions';
import { RoleBox } from './RoleBox';
import { dragFlag, useSearchMatches } from './search';
import { useApp } from './store';

export interface CanvasApi {
  fit(): void;
  zoomBy(f: number): void;
  centerOn(id: ID): void;
}

const MIN_K = 0.08;
const MAX_K = 2;
const CULL_MARGIN = 300;

export function ChartCanvas({ apiRef, onLayout }: { apiRef: React.RefObject<CanvasApi | null>; onLayout?: (l: LayoutResult) => void }) {
  const data = useApp((s) => s.data)!;
  const idx = useApp((s) => s.idx);
  const stats = useApp((s) => s.stats);
  const view = useApp((s) => s.view)!;
  const selectedId = useApp((s) => s.selectedId);
  const editing = useApp((s) => s.editing);
  const readOnly = useApp((s) => s.readOnly);
  const highlight = useApp((s) => s.highlight);
  const { matches, current: currentMatch, active: searching } = useSearchMatches();
  const matchSet = useMemo(() => new Set(matches), [matches]);
  const [drag, setDrag] = useState<{ id: ID; x: number; y: number; target: ID | null; ok: boolean } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<ZoomBehavior<HTMLDivElement, unknown> | null>(null);
  const tRef = useRef<ZoomTransform>(zoomIdentity);
  const [viewport, setViewport] = useState({ x: 0, y: 0, w: 0, h: 0, k: 1 });

  const collapsed = useMemo(() => new Set(view.collapsed), [view.collapsed]);
  const layout = useMemo(
    () =>
      computeLayout({
        data,
        idx,
        collapsed,
        overrides: view.layoutOverrides,
        direction: view.direction,
        focusRootId: view.focusRootId,
        teams: view.teamLabels && view.teamBlocks !== false ? view.colorBy : null,
        teamScope: view.teamScope,
      }),
    [data, idx, collapsed, view.layoutOverrides, view.direction, view.focusRootId, view.teamLabels, view.teamBlocks, view.teamScope, view.colorBy],
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  useEffect(() => onLayout?.(layout), [layout, onLayout]);

  // --- pan & zoom ---------------------------------------------------------
  const updateViewport = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const t = tRef.current;
    setViewport({ x: -t.x / t.k, y: -t.y / t.k, w: el.clientWidth / t.k, h: el.clientHeight / t.k, k: t.k });
  }, []);

  useEffect(() => {
    const el = containerRef.current!;
    let raf = 0;
    const z = d3zoom<HTMLDivElement, unknown>()
      .scaleExtent([MIN_K, MAX_K])
      .filter((ev: Event) => {
        if (ev.type === 'wheel') return (ev as WheelEvent).ctrlKey || (ev as WheelEvent).metaKey; // pinch / ctrl+wheel zooms
        if (ev.type === 'dblclick') return false;
        const target = ev.target as HTMLElement;
        if (target.closest('.role-box')) return false; // boxes are for selecting/dragging
        return !(ev as MouseEvent).button;
      })
      .on('zoom', (ev) => {
        tRef.current = ev.transform;
        if (worldRef.current) worldRef.current.style.transform = `translate(${ev.transform.x}px,${ev.transform.y}px) scale(${ev.transform.k})`;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(updateViewport);
      })
      .on('end', () => {
        const t = tRef.current;
        useApp.getState().updateView({ transform: { x: t.x, y: t.y, k: t.k } });
      });
    zoomRef.current = z;
    const sel = select(el);
    sel.call(z);
    // Two-finger scroll / mouse wheel pans.
    const onWheel = (ev: WheelEvent) => {
      if (ev.ctrlKey || ev.metaKey) return;
      ev.preventDefault();
      const k = tRef.current.k;
      z.translateBy(sel, -ev.deltaX / k, -ev.deltaY / k);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const ro = new ResizeObserver(updateViewport);
    ro.observe(el);
    return () => {
      el.removeEventListener('wheel', onWheel);
      sel.on('.zoom', null);
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [updateViewport]);

  const setTransform = useCallback((t: ZoomTransform, animate = true) => {
    const el = containerRef.current;
    const z = zoomRef.current;
    if (!el || !z) return;
    const sel = select(el);
    if (animate) sel.transition().duration(280).call(z.transform, t);
    else sel.call(z.transform, t);
  }, []);

  const fit = useCallback(
    (animate = true) => {
      const el = containerRef.current;
      if (!el) return;
      const b = layoutRef.current.bounds;
      const pad = 40;
      const w = b.maxX - b.minX || 1;
      const h = b.maxY - b.minY || 1;
      const k = Math.max(MIN_K, Math.min(1.1, (el.clientWidth - pad * 2) / w, (el.clientHeight - pad * 2) / h));
      const x = (el.clientWidth - w * k) / 2 - b.minX * k;
      const y = Math.max(pad, (el.clientHeight - h * k) / 2) - b.minY * k;
      setTransform(zoomIdentity.translate(x, y).scale(k), animate);
    },
    [setTransform],
  );

  const centerOn = useCallback(
    (id: ID, onlyIfHidden = false) => {
      const el = containerRef.current;
      const box = layoutRef.current.boxes.get(id);
      if (!el || !box) return;
      const t = tRef.current;
      const sx = box.x * t.k + t.x;
      const sy = box.y * t.k + t.y;
      const m = 40;
      if (onlyIfHidden && sx > m && sy > m && sx + box.w * t.k < el.clientWidth - m && sy + box.h * t.k < el.clientHeight - m) return;
      const k = Math.max(t.k, 0.6);
      setTransform(zoomIdentity.translate(el.clientWidth / 2 - (box.x + box.w / 2) * k, el.clientHeight / 2 - (box.y + box.h / 2) * k).scale(k));
    },
    [setTransform],
  );

  useEffect(() => {
    apiRef.current = {
      fit: () => fit(true),
      zoomBy: (f) => {
        const el = containerRef.current;
        if (el && zoomRef.current) select(el).transition().duration(200).call(zoomRef.current.scaleBy, f);
      },
      centerOn: (id) => centerOn(id),
    };
  }, [apiRef, fit, centerOn]);

  // Restore saved transform, or fit, when a chart opens.
  const chartId = data.chart.id;
  useEffect(() => {
    const s = useApp.getState();
    const t = s.view?.transform;
    if (t && !s.readOnly) setTransform(zoomIdentity.translate(t.x, t.y).scale(t.k), false);
    else fit(false);
  }, [chartId, fit, setTransform]);

  // Re-fit when the layout direction or focused branch changes.
  const shape = `${view.direction}|${view.focusRootId ?? ''}`;
  const lastShape = useRef(shape);
  useEffect(() => {
    if (lastShape.current === shape) return;
    lastShape.current = shape;
    fit(true);
  }, [shape, fit]);

  // Keep the selection on screen.
  useEffect(() => {
    if (selectedId) centerOn(selectedId, true);
  }, [selectedId, layout, centerOn]);

  // Search: reveal, select and centre the current match.
  const lastCentered = useRef<ID | null>(null);
  useEffect(() => {
    if (!currentMatch) {
      lastCentered.current = null;
      return;
    }
    if (lastCentered.current === currentMatch) return;
    if (!layout.boxes.has(currentMatch)) {
      useApp.getState().reveal(currentMatch);
      return;
    }
    lastCentered.current = currentMatch;
    useApp.getState().select(currentMatch);
    centerOn(currentMatch);
  }, [currentMatch, layout, centerOn]);

  // --- drag and drop: drop a box onto another to change its manager ----------
  const pending = useRef<{ id: ID; sx: number; sy: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  useEffect(() => {
    const toWorld = (cx: number, cy: number) => {
      const r = containerRef.current!.getBoundingClientRect();
      const t = tRef.current;
      return { x: (cx - r.left - t.x) / t.k, y: (cy - r.top - t.y) / t.k, r };
    };
    const onMove = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      if (!dragRef.current && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 6) return;
      dragFlag.active = true;
      const { x, y, r } = toWorld(e.clientX, e.clientY);
      const data = useApp.getState().data!;
      let target: ID | null = null;
      for (const b of layoutRef.current.boxes.values()) {
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) target = b.id;
      }
      if (target === p.id) target = null;
      const ok = !!target && !isInBranch(data, p.id, target) && data.roles[p.id].managerId !== target;
      setDrag({ id: p.id, x: e.clientX, y: e.clientY, target, ok });
      // Pan when dragging near an edge.
      const edge = 36;
      const dx = e.clientX < r.left + edge ? 18 : e.clientX > r.right - edge ? -18 : 0;
      const dy = e.clientY < r.top + edge ? 18 : e.clientY > r.bottom - edge ? -18 : 0;
      if ((dx || dy) && zoomRef.current) zoomRef.current.translateBy(select(containerRef.current!), dx / tRef.current.k, dy / tRef.current.k);
    };
    const end = (commit: boolean) => {
      const d = dragRef.current;
      pending.current = null;
      setDrag(null);
      if (d && commit && d.target && d.ok) {
        const s = useApp.getState();
        if (s.run((data, ctx) => moveRole(data, ctx, d.id, d.target))) {
          s.reveal(d.id);
          s.select(d.id);
        }
      }
      setTimeout(() => (dragFlag.active = false), 0);
    };
    const onUp = () => end(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pending.current) end(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // --- keyboard -------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      const target = e.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable=true], .modal')) return;
      if (e.metaKey || e.ctrlKey || e.altKey || dragRef.current) return;
      const sel = s.selectedId && s.data?.roles[s.selectedId] ? s.selectedId : null;
      const arrows: Record<string, NavDir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
      if (arrows[e.key]) {
        e.preventDefault();
        if (!sel) {
          const first = childrenOf(s.idx, s.view?.focusRootId ?? null)[0]?.id ?? (s.view?.focusRootId || null);
          if (first) s.select(first);
          return;
        }
        const next = navigate(layoutRef.current.boxes, s.data!, sel, arrows[e.key], s.view!.direction);
        if (next) s.select(next);
        return;
      }
      if (s.readOnly) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        if (sel) addSubordinateTo(sel);
        else if (!Object.keys(s.data!.roles).length) addSubordinateTo(null);
        return;
      }
      if (!sel) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        addPeerTo(sel);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteWithConfirm(sel);
      } else if (e.key === 'F2') {
        e.preventDefault();
        s.setEditing({ roleId: sel, field: 'title' });
      } else if (e.key === ' ') {
        e.preventDefault();
        if (childrenOf(s.idx, sel).length) s.toggleCollapse(sel);
      } else if (e.key === 'Escape') {
        s.select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // --- render ---------------------------------------------------------------
  const visible = useMemo(() => {
    const out = [];
    const { x, y, w, h } = viewport;
    for (const b of layout.boxes.values()) {
      if (b.id !== selectedId && b.id !== editing?.roleId && w && (b.x + b.w < x - CULL_MARGIN || b.x > x + w + CULL_MARGIN || b.y + b.h < y - CULL_MARGIN || b.y > y + h + CULL_MARGIN)) continue;
      out.push(b);
    }
    return out;
  }, [layout, viewport, selectedId, editing]);

  const deptNames = useMemo(() => {
    const m = new Map<ID | null, string>();
    for (const d of Object.values(data.departments))
      m.set(
        d.id,
        departmentPath(data, d.id)
          .map((p) => p.name)
          .join(' › '),
      );
    return m;
  }, [data]);

  const colorBy = view.colorBy;
  const roleInfo = useMemo(() => {
    const m = new Map<ID, { color: string | null; shifts: { id: string; name: string; color: string }[] }>();
    for (const r of Object.values(data.roles))
      m.set(r.id, {
        color: roleColorKey(data, r, colorBy).color,
        shifts: shiftChips(roleShiftIds(data, r).map((id) => data.shifts[id])),
      });
    return m;
  }, [data, colorBy]);

  const teams = useMemo(() => (view.teamLabels ? teamRegions(data, idx, layout, colorBy, view.teamScope) : []), [view.teamLabels, view.teamScope, data, idx, layout, colorBy]);

  const peopleByRole = useMemo(() => {
    const m = new Map<ID, string[]>();
    for (const r of Object.values(data.roles)) m.set(r.id, personNamesForRole(data, r));
    return m;
  }, [data]);

  const lod = viewport.k < 0.45 ? 'lod-low' : '';
  const empty = Object.keys(data.roles).length === 0;

  return (
    <div
      ref={containerRef}
      className={`canvas ${lod}${drag ? ' dragging' : ''}${searching ? ' searching' : ''}`}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('.role-box')) useApp.getState().select(null);
      }}
      onPointerDown={(e) => {
        const t = e.target as HTMLElement;
        const box = t.closest('.role-box') as HTMLElement | null;
        if (!box || readOnly || e.button !== 0 || t.closest('button, input')) return;
        pending.current = { id: box.dataset.roleId!, sx: e.clientX, sy: e.clientY };
      }}
    >
      <div ref={worldRef} className="world">
        <svg className="edges" width="1" height="1">
          {teams.map((t) => (
            <g key={t.key} className="team" style={{ ['--team' as string]: t.color }}>
              <rect x={t.x} y={t.y} width={t.w} height={t.h} rx={12} />
            </g>
          ))}
          <path className="solid" d={layout.solidPath} />
          {layout.dotted.map((e) => (
            <path key={`${e.from}-${e.to}`} className={`dotted${selectedId === e.from || selectedId === e.to ? ' hl' : ''}`} d={e.d} />
          ))}
          {/* Team labels on top of the lines, with a halo so lines passing behind stay readable. */}
          {teams.map((t) =>
            t.labelY !== null ? (
              <text key={t.key} className="team-label" x={t.x + 10} y={t.labelY} style={{ ['--team' as string]: t.color }}>
                {t.label}
              </text>
            ) : null,
          )}
        </svg>
        {visible.map((b) => {
          const role = data.roles[b.id];
          const ri = roleInfo.get(b.id);
          const hasReports = childrenOf(idx, b.id).length > 0;
          let flags = '';
          if (searching) flags += matchSet.has(b.id) ? (b.id === currentMatch ? ' match current' : ' match') : ' dim';
          if (drag) {
            if (drag.id === b.id || isInBranch(data, drag.id, b.id)) flags += ' drag-source';
            else if (drag.target === b.id) flags += drag.ok ? ' drop-ok' : ' drop-bad';
          }
          return (
            <RoleBox
              key={b.id}
              box={b}
              role={role}
              people={peopleByRole.get(b.id)!}
              deptColor={ri?.color ?? null}
              deptName={deptNames.get(role.departmentId) ?? ''}
              shifts={ri?.shifts ?? NO_SHIFTS}
              stats={stats.get(b.id)!}
              hasReports={hasReports}
              collapsed={collapsed.has(b.id)}
              selected={selectedId === b.id}
              editing={editing?.roleId === b.id ? editing.field : null}
              direction={view.direction}
              readOnly={readOnly}
              flags={flags.trim()}
              changes={highlight?.byRole.get(b.id)}
            />
          );
        })}
      </div>
      {drag && (
        <div className={`drag-ghost${drag.target ? (drag.ok ? ' ok' : ' bad') : ''}`} style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {data.roles[drag.id]?.title}
          <small>{drag.target ? (drag.ok ? `→ report to ${data.roles[drag.target].title}` : 'Can’t move here') : 'Drop on the new manager'}</small>
        </div>
      )}
      {empty && (
        <div className="empty-state">
          <p>This chart is empty.</p>
          {!readOnly && (
            <button className="primary" onClick={() => addSubordinateTo(null)}>
              Add the first role
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type Chip = { id: string; name: string; color: string };
const NO_SHIFTS: Chip[] = [];
// Same shifts → same array, so memoised boxes don't re-render on unrelated edits.
const chipCache = new Map<string, Chip[]>();
function shiftChips(list: Chip[]): Chip[] {
  if (!list.length) return NO_SHIFTS;
  const key = list.map((c) => c.id + '|' + c.name + '|' + c.color).join('§');
  let v = chipCache.get(key);
  if (!v) {
    if (chipCache.size > 500) chipCache.clear();
    chipCache.set(key, (v = list.map(({ id, name, color }) => ({ id, name, color }))));
  }
  return v;
}
