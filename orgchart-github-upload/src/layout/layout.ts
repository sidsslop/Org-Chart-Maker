// Automatic layout. Pure function: chart data + view preferences in,
// positioned boxes and connector paths out. No React, no DOM.
//
// Approach: d3-flextree computes a tidy tree with variable node sizes. Before
// running it, each manager's leaf reports (reports with no reports of their
// own) may be packed into a single "group" block — a vertical stack or a grid
// of 2–3 columns — which flextree then treats as one large node. That keeps
// all spacing and overlap handling inside the library while allowing a
// different arrangement per branch.

import { flextree, type FlexNode } from 'd3-flextree';
import { childrenOf, type TreeIndex } from '../model/queries';
import type { ChartData, ID, Role } from '../model/types';
import type { ColorBy } from '../model/coloring';
import { teamGrouping, type TeamScope } from './teams';
import type { Direction, LayoutMode } from '../storage/types';

export const BOX_W = 220;
export const BOX_H = 92;
const SIBLING_GAP = 24; // between neighbouring boxes (TB)
const SIBLING_GAP_LR = 14;
const LEVEL_GAP = 56; // between levels (TB)
const LEVEL_GAP_LR = 72;
const COUSIN_EXTRA = 20; // extra gap between different families
// Group blocks
const INDENT = 22; // spine to box
const COL_GAP = 22;
const ROW_GAP = 10;
const TOP_PAD = 14;

/** More than this many leaf reports switches a manager to a stacked/grid list. */
export const AUTO_GROUP_THRESHOLD = 6;

export interface PlacedBox {
  id: ID;
  x: number; // top-left
  y: number;
  w: number;
  h: number;
  depth: number;
  /** Manager whose stack, grid or outline block this box sits in, if any. */
  groupOf: ID | null;
}

export interface DottedEdge {
  from: ID;
  to: ID;
  d: string;
}

export interface LayoutResult {
  boxes: Map<ID, PlacedBox>;
  /** One SVG path for all solid reporting lines. */
  solidPath: string;
  dotted: DottedEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  /** The arrangement actually used for each manager's reports. */
  effectiveMode: Map<ID, Exclude<LayoutMode, 'auto'>>;
  maxDepth: number;
  /** How far the automatic layout had to compact the chart (0 = plain rule). */
  compaction: number;
  /** Team blocks, when the layout was asked to keep teams together (else null). */
  teams: LayoutTeam[] | null;
}

export interface LayoutInput {
  data: ChartData;
  idx: TreeIndex;
  collapsed: ReadonlySet<ID>;
  overrides: Readonly<Record<ID, LayoutMode>>;
  direction: Direction;
  focusRootId: ID | null;
  /**
   * Keep sub-department (or shift) teams together as labelled blocks, grouped
   * as for this colour mode. Off (null) gives the plain compact layout.
   */
  teams?: ColorBy | null;
  /** Which departments count as teams (default: sub-departments only). */
  teamScope?: TeamScope;
}

/** One box inside an outline block; `parent` is the index of its manager's item (-1 = block owner). */
interface OutlineItem {
  id: ID;
  level: number;
  parent: number;
}

type TNode =
  | { kind: 'root'; children: TNode[] }
  | { kind: 'role'; id: ID; children: TNode[] }
  | { kind: 'grid'; managerId: ID; ids: ID[]; cols: number; rows: number; w: number; h: number; children: TNode[] }
  | { kind: 'outline'; managerId: ID; items: OutlineItem[]; w: number; h: number; children: TNode[] }
  | { kind: 'team'; managerId: ID; teamKey: string; sub: Placed; w: number; h: number; children: TNode[] }
  | { kind: 'column'; managerId: ID; subs: Placed[]; w: number; h: number; children: TNode[] };

/** Columns for a group of `n` leaves under a given mode, or 0 for no grouping. */
export function groupColumns(mode: LayoutMode, n: number, threshold = AUTO_GROUP_THRESHOLD): number {
  if (mode === 'row') return 0;
  if (mode === 'stack') return n > 0 ? 1 : 0;
  if (mode === 'grid') return n === 0 ? 0 : n > 12 ? 3 : 2;
  // auto
  if (n <= threshold) return 0;
  return n <= 8 ? 1 : n <= 18 ? 2 : 3;
}

const OUT_STEP = 26; // indent per level inside an outline
const OUT_GAP = 14; // vertical gap inside an outline

const gridSize = (n: number, cols: number) => {
  const rows = Math.ceil(n / cols);
  return { rows, w: cols * (INDENT + BOX_W) + (cols - 1) * COL_GAP, h: TOP_PAD + rows * BOX_H + (rows - 1) * ROW_GAP };
};

const outlineSize = (items: OutlineItem[]) => {
  const maxLevel = items.reduce((m, i) => Math.max(m, i.level), 0);
  return { w: INDENT + maxLevel * OUT_STEP + BOX_W, h: TOP_PAD + items.length * BOX_H + (items.length - 1) * OUT_GAP };
};

/**
 * How compact "auto" branches are. The first policy is the stated rule (stack
 * a manager's leaf reports when there are more than 6). If the chart is still
 * much wider than a screen, later policies stack smaller leaf teams, then
 * show whole lower branches (up to `outlineHeight` levels deep) as an
 * indented vertical list. Explicit per-branch overrides are always honoured.
 */
interface Policy {
  leafThreshold: number;
  outlineHeight: number;
}
const POLICIES: Policy[] = [
  { leafThreshold: AUTO_GROUP_THRESHOLD, outlineHeight: 0 },
  { leafThreshold: 3, outlineHeight: 0 },
  { leafThreshold: 1, outlineHeight: 0 },
  { leafThreshold: 1, outlineHeight: 2 },
  { leafThreshold: 1, outlineHeight: 3 },
  { leafThreshold: 1, outlineHeight: 99 },
];
const MAX_ASPECT = 2.2;
const MIN_WIDTH_TO_COMPACT = 2400;

export function computeLayout(input: LayoutInput): LayoutResult {
  let result: LayoutResult | null = null;
  for (let i = 0; i < POLICIES.length; i++) {
    result = layoutWithPolicy(input, POLICIES[i]);
    result.compaction = i;
    const w = result.bounds.maxX - result.bounds.minX;
    const h = result.bounds.maxY - result.bounds.minY;
    if (input.direction === 'lr' || w <= h * MAX_ASPECT || w < MIN_WIDTH_TO_COMPACT) break;
  }
  return result!;
}

/** A team placed as one block by the layout (only when team blocks are on). */
export interface LayoutTeam {
  /** Unique per block. */
  key: string;
  /** The sub-department (or shift) id the team stands for. */
  teamKey: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Baseline of the label. */
  labelY: number;
  members: ID[];
}

// Team blocks
const TEAM_PAD = 10;
const TEAM_LABEL_H = 20;

interface Placed {
  boxes: Map<ID, PlacedBox>;
  segs: string[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  teams: LayoutTeam[];
  maxDepth: number;
  /** Where a manager's connector attaches to each top-level node (sub-layouts only). */
  entries: { x: number; y: number }[];
  /** Where a spine to the left attaches, when this sub-layout has one top-level node. */
  left: { x: number; y: number } | null;
}

/** Shift an SVG path made of M/H/V commands. */
function translatePath(d: string, dx: number, dy: number): string {
  return d.replace(/([MHV])([^MHV]*)/g, (_, c: string, args: string) => {
    const n = args.split(/[ ,]+/).filter(Boolean).map(Number);
    if (c === 'M') return `M${n[0] + dx},${n[1] + dy}`;
    if (c === 'H') return `H${n[0] + dx}`;
    return `V${n[0] + dy}`;
  });
}

function layoutWithPolicy(input: LayoutInput, policy: Policy): LayoutResult {
  const { data, idx, collapsed, overrides, direction } = input;
  const effectiveMode = new Map<ID, Exclude<LayoutMode, 'auto'>>();
  const visibleKids = (id: ID) => (collapsed.has(id) ? [] : childrenOf(idx, id));
  const teamG = input.teams ? teamGrouping(data, input.teams, input.teamScope) : null;

  // Height of each visible subtree (leaf = 0), visible box count, and whether it holds explicit overrides.
  const height = new Map<ID, number>();
  const size = new Map<ID, number>();
  const pinned = new Map<ID, boolean>();
  const hasTeam = new Map<ID, boolean>();
  /** Does a reporting line from `id` to `k` enter a team? */
  const startsTeam = (id: ID, k: Role) => {
    if (!teamG) return false;
    const kk = teamG.keyOf(k);
    if (!kk) return false;
    const mgr = data.roles[id];
    const mk = mgr ? teamG.keyOf(mgr) : null;
    return !(mk && teamG.within(mk, kk));
  };
  const measure = (id: ID): void => {
    let h = 0;
    let n = 1;
    let p = false;
    let t = false;
    for (const k of visibleKids(id)) {
      // A branch holding a team is stacked as a column rather than folded into a plain indented list.
      if (startsTeam(id, k)) t = true;
      measure(k.id);
      t = t || hasTeam.get(k.id)!;
      h = Math.max(h, height.get(k.id)! + 1);
      n += size.get(k.id)!;
      const o = overrides[k.id];
      p = p || pinned.get(k.id)! || (!!o && o !== 'auto');
    }
    height.set(id, h);
    size.set(id, n);
    hasTeam.set(id, t);
    pinned.set(id, p);
  };

  const outlineOf = (id: ID): TNode => {
    const items: OutlineItem[] = [];
    const walk = (mid: ID, level: number, parent: number) => {
      for (const k of visibleKids(mid)) {
        const i = items.push({ id: k.id, level, parent }) - 1;
        walk(k.id, level + 1, i);
      }
    };
    walk(id, 0, -1);
    for (const it of items) if (visibleKids(it.id).length) effectiveMode.set(it.id, 'stack');
    return { kind: 'outline', managerId: id, items, ...outlineSize(items), children: [] };
  };
  const leafList = (managerId: ID, leaves: ID[]): TNode => {
    const items: OutlineItem[] = leaves.map((id) => ({ id, level: 0, parent: -1 }));
    return { kind: 'outline', managerId, items, ...outlineSize(items), children: [] };
  };

  const isLeaf = (id: ID) => childrenOf(idx, id).length === 0;

  /**
   * Arrange a manager's (visible) reports. With team blocks on, reports that
   * start a sub-department team are first gathered into one team block each,
   * placed where the team's first member was.
   */
  /** Reports of `mid` that start a team of 2+ boxes, grouped by team (keyed by the first head). */
  const teamGroups = (mid: ID, kids: Role[]) => {
    const groups = new Map<string, Role[]>();
    for (const k of kids) {
      if (!startsTeam(mid, k)) continue;
      const kk = teamG!.keyOf(k)!;
      const list = groups.get(kk) ?? [];
      list.push(k);
      groups.set(kk, list);
    }
    const at = new Map<ID, { key: string; heads: Role[] }>();
    const inTeam = new Set<ID>();
    for (const [key, heads] of groups) {
      if (heads.reduce((s, h) => s + size.get(h.id)!, 0) < 2) continue;
      at.set(heads[0].id, { key, heads });
      for (const h of heads) inTeam.add(h.id);
    }
    return { at, inTeam };
  };

  const arrange = (mid: ID, kids: Role[], depth: number, allowTeams: boolean): TNode[] => {
    const teamAt = new Map<ID, TNode>();
    let inTeam = new Set<ID>();
    if (teamG && allowTeams) {
      const g = teamGroups(mid, kids);
      inTeam = g.inTeam;
      for (const [first, t] of g.at) teamAt.set(first, teamNode(mid, t.key, arrange(mid, t.heads, depth, false)));
    }
    const rest = kids.filter((k) => !inTeam.has(k.id));
    const inOrder = (keep: (k: Role) => boolean) => kids.flatMap((k) => (teamAt.has(k.id) ? [teamAt.get(k.id)!] : inTeam.has(k.id) || !keep(k) ? [] : [build(k.id, depth + 1)]));
    const mode = overrides[mid] ?? 'auto';
    const leaves = rest.filter((k) => isLeaf(k.id)).map((k) => k.id);
    const cols = groupColumns(mode, leaves.length, policy.leafThreshold);
    if (cols === 0) {
      effectiveMode.set(mid, 'row');
      return inOrder(() => true);
    }
    if (cols === 1) {
      effectiveMode.set(mid, 'stack');
      return [leafList(mid, leaves), ...inOrder((k) => !isLeaf(k.id))];
    }
    effectiveMode.set(mid, 'grid');
    const { rows, w, h } = gridSize(leaves.length, cols);
    return [{ kind: 'grid', managerId: mid, ids: leaves, cols, rows, w, h, children: [] }, ...inOrder((k) => !isLeaf(k.id))];
  };

  const build = (id: ID, depth: number): TNode => {
    const node: TNode = { kind: 'role', id, children: [] };
    const kids = visibleKids(id);
    if (!kids.length) return node;
    const mode = overrides[id] ?? 'auto';
    const h = height.get(id)!;
    const wholeBranch = mode === 'stack' ? h > 1 : mode === 'auto' && depth > 0 && h <= policy.outlineHeight && !pinned.get(id);
    if (wholeBranch && hasTeam.get(id) && !lr) {
      effectiveMode.set(id, 'stack');
      node.children = [columnOf(id, kids, depth)];
      return node;
    }
    if (wholeBranch && !hasTeam.get(id)) {
      effectiveMode.set(id, 'stack');
      node.children = [outlineOf(id)];
      return node;
    }
    node.children = arrange(id, kids, depth, true);
    return node;
  };

  /** Lay out a team's members on their own, then wrap them as one block. */
  function teamNode(mid: ID, teamKey: string, inner: TNode[]): TNode {
    const sub = place({ kind: "root", children: inner }, 0);
    const w = sub.bounds.maxX - sub.bounds.minX + TEAM_PAD * 2;
    const h = sub.bounds.maxY - sub.bounds.minY + TEAM_PAD * 2 + TEAM_LABEL_H;
    return { kind: 'team', managerId: mid, teamKey, sub, w, h, children: [] };
  }

  /**
   * A compact branch that holds teams: its reports (and team blocks) are
   * stacked in one column under the manager, joined by a spine, the way an
   * indented list is.
   */
  function columnOf(mid: ID, kids: Role[], depth: number, allowTeams = true): TNode {
    const g = teamG && allowTeams ? teamGroups(mid, kids) : { at: new Map(), inTeam: new Set<ID>() };
    const nodes: TNode[] = [];
    for (const k of kids) {
      const t = g.at.get(k.id);
      if (t) {
        const inner = t.heads.length > 1 ? [columnOf(mid, t.heads, depth, false)] : [build(t.heads[0].id, depth + 1)];
        nodes.push(teamNode(mid, t.key, inner));
      } else if (!g.inTeam.has(k.id)) nodes.push(build(k.id, depth + 1));
    }
    const subs = nodes.map((n) => place({ kind: "root", children: [n] }, 0));
    const w = INDENT + Math.max(...subs.map((p) => p.bounds.maxX - p.bounds.minX));
    const h = TOP_PAD + subs.reduce((s, p) => s + p.bounds.maxY - p.bounds.minY, 0) + (subs.length - 1) * OUT_GAP;
    return { kind: 'column', managerId: mid, subs, w, h, children: [] };
  }

  const lr = direction === 'lr';
  const dims = (d: TNode): [number, number] => (d.kind === 'role' || d.kind === 'root' ? [BOX_W, BOX_H] : [d.w, d.h]);
  const sizeOf = (d: TNode): [number, number] => {
    if (d.kind === 'root') return [0, 0];
    const [w, h] = dims(d);
    // flextree works in [breadth, depth]
    return lr ? [h + SIBLING_GAP_LR, w + LEVEL_GAP_LR] : [w + SIBLING_GAP, h + LEVEL_GAP];
  };

  /** Run flextree on a tree of nodes and turn it into boxes and connector paths. */
  function place(rootData: TNode, depthBase: number): Placed {
    const layout = flextree<TNode>({
      nodeSize: (n) => sizeOf(n.data),
      spacing: (a, b) => (a.parent === b.parent ? 0 : COUSIN_EXTRA),
      children: (d) => d.children,
    });
    const tree = layout.hierarchy(rootData, (d) => d.children);
    layout(tree);

    const boxes = new Map<ID, PlacedBox>();
    const segs: string[] = [];
    const teams: LayoutTeam[] = [];
    const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    let maxDepth = 0;
    const grow = (x: number, y: number, w: number, h: number) => {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxX = Math.max(bounds.maxX, x + w);
      bounds.maxY = Math.max(bounds.maxY, y + h);
    };

    /** Top-left of a node's content in real coordinates. */
    const realPos = (n: FlexNode<TNode>) => {
      const [w, h] = dims(n.data);
      return lr ? { x: n.y, y: n.x - h / 2, w, h } : { x: n.x - w / 2, y: n.y, w, h };
    };

    // Connector entry points of each team block, in real coordinates.
    const teamEntries = new Map<TNode, { x: number; y: number }[]>();
    const lefts = new Map<TNode, { x: number; y: number }>();
    /** Copy a sub-layout's boxes, lines and teams in, moved by (dx, dy). */
    const merge = (s: Placed, dx: number, dy: number, depth: number) => {
      for (const b of s.boxes.values()) boxes.set(b.id, { ...b, x: b.x + dx, y: b.y + dy, depth: b.depth + depth });
      for (const sg of s.segs) segs.push(translatePath(sg, dx, dy));
      for (const t of s.teams) teams.push({ ...t, x: t.x + dx, y: t.y + dy, labelY: t.labelY + dy });
      maxDepth = Math.max(maxDepth, s.maxDepth + depth);
    };
    const depthOffset = rootData.kind === 'root' ? 1 : 0;
    tree.each((n) => {
      const d = n.data;
      if (d.kind === 'root') return;
      const p = realPos(n);
      const depth = n.depth - depthOffset + depthBase;
      grow(p.x, p.y, p.w, p.h);
      if (d.kind === 'role') {
        boxes.set(d.id, { id: d.id, ...p, depth, groupOf: null });
        maxDepth = Math.max(maxDepth, depth);
      } else if (d.kind === 'team') {
        const s = d.sub;
        const dx = p.x + TEAM_PAD - s.bounds.minX;
        const dy = p.y + TEAM_PAD + TEAM_LABEL_H - s.bounds.minY;
        merge(s, dx, dy, depth);
        teams.push({ key: `${d.managerId}|${d.teamKey}`, teamKey: d.teamKey, ...p, labelY: p.y + 15, members: [...s.boxes.keys()] });
        teamEntries.set(d, s.entries.map((e) => ({ x: e.x + dx, y: e.y + dy })));
        if (s.left) lefts.set(d, { x: s.left.x + dx, y: s.left.y + dy });
      } else if (d.kind === 'column') {
        const spineX = p.x + INDENT / 2;
        let y = p.y + TOP_PAD;
        let lastMid = p.y;
        for (const s of d.subs) {
          const dx = p.x + INDENT - s.bounds.minX;
          const dy = y - s.bounds.minY;
          merge(s, dx, dy, depth);
          if (s.left) {
            lastMid = s.left.y + dy;
            segs.push(`M${spineX},${lastMid}H${s.left.x + dx}`);
          }
          y += s.bounds.maxY - s.bounds.minY + OUT_GAP;
        }
        segs.push(`M${spineX},${p.y}V${lastMid}`);
      } else if (d.kind === 'grid') {
        maxDepth = Math.max(maxDepth, depth);
        // Column-major placement, a spine per column, a bar across the top.
        for (let c = 0; c < d.cols; c++) {
          const colX = p.x + c * (INDENT + BOX_W + COL_GAP);
          const spineX = colX + INDENT / 2;
          let lastMid = p.y;
          for (let r = 0; r < d.rows; r++) {
            const i = c * d.rows + r;
            if (i >= d.ids.length) break;
            const bx = colX + INDENT;
            const by = p.y + TOP_PAD + r * (BOX_H + ROW_GAP);
            boxes.set(d.ids[i], { id: d.ids[i], x: bx, y: by, w: BOX_W, h: BOX_H, depth, groupOf: d.managerId });
            lastMid = by + BOX_H / 2;
            segs.push(`M${spineX},${lastMid}H${bx}`);
          }
          segs.push(`M${spineX},${p.y}V${lastMid}`);
        }
        const lastSpine = p.x + (d.cols - 1) * (INDENT + BOX_W + COL_GAP) + INDENT / 2;
        segs.push(`M${p.x + INDENT / 2},${p.y}H${lastSpine}`);
      } else {
        // Outline: indented vertical list with a spine under each manager.
        const pos = d.items.map((it, i) => ({ x: p.x + INDENT + it.level * OUT_STEP, y: p.y + TOP_PAD + i * (BOX_H + OUT_GAP) }));
        const lastChildMid = new Map<number, number>();
        d.items.forEach((it, i) => {
          boxes.set(it.id, { id: it.id, x: pos[i].x, y: pos[i].y, w: BOX_W, h: BOX_H, depth: depth + it.level, groupOf: d.managerId });
          maxDepth = Math.max(maxDepth, depth + it.level);
          const mid = pos[i].y + BOX_H / 2;
          const spineX = it.parent < 0 ? p.x + INDENT / 2 : pos[it.parent].x + 12;
          segs.push(`M${spineX},${mid}H${pos[i].x}`);
          lastChildMid.set(it.parent, mid);
        });
        for (const [parent, mid] of lastChildMid) {
          const x = parent < 0 ? p.x + INDENT / 2 : pos[parent].x + 12;
          const top = parent < 0 ? p.y : pos[parent].y + BOX_H;
          segs.push(`M${x},${top}V${mid}`);
        }
      }
    });

    // Manager → report connectors (elbows).
    tree.each((n) => {
      if (n.data.kind !== 'role' || !n.children) return;
      const pb = boxes.get(n.data.id)!;
      for (const c of n.children) {
        const cp = realPos(c);
        const isBlock = c.data.kind === 'grid' || c.data.kind === 'outline' || c.data.kind === 'column';
        if (c.data.kind === 'team') {
          // A bus from the manager to each member at the top of the team block.
          const ents = teamEntries.get(c.data)!;
          if (!lr) {
            const px = pb.x + pb.w / 2;
            const py = pb.y + pb.h;
            const midY = py + LEVEL_GAP / 2;
            const xs = ents.map((e) => e.x).concat(px);
            segs.push(`M${px},${py}V${midY}`, `M${Math.min(...xs)},${midY}H${Math.max(...xs)}`);
            for (const e of ents) segs.push(`M${e.x},${midY}V${e.y}`);
          } else {
            const px = pb.x + pb.w;
            const py = pb.y + pb.h / 2;
            const midX = px + LEVEL_GAP_LR / 2;
            const ys = ents.map((e) => e.y).concat(py);
            segs.push(`M${px},${py}H${midX}`, `M${midX},${Math.min(...ys)}V${Math.max(...ys)}`);
            for (const e of ents) segs.push(`M${midX},${e.y}H${e.x}`);
          }
          continue;
        }
        if (!lr) {
          const px = pb.x + pb.w / 2;
          const py = pb.y + pb.h;
          const midY = py + LEVEL_GAP / 2;
          let tx = cp.x + cp.w / 2;
          if (isBlock) {
            const first = cp.x + INDENT / 2;
            const last = c.data.kind === 'grid' ? cp.x + (c.data.cols - 1) * (INDENT + BOX_W + COL_GAP) + INDENT / 2 : first;
            tx = Math.min(Math.max(px, first), last);
          }
          segs.push(`M${px},${py}V${midY}H${tx}V${cp.y}`);
        } else {
          const px = pb.x + pb.w;
          const py = pb.y + pb.h / 2;
          const midX = px + LEVEL_GAP_LR / 2;
          if (isBlock) segs.push(`M${px},${py}H${midX}V${cp.y}H${cp.x + INDENT / 2}`);
          else segs.push(`M${px},${py}H${midX}V${cp.y + cp.h / 2}H${cp.x}`);
        }
      }
    });

    // Attachment points of the top-level nodes (used when this is a team's inside).
    const entries: { x: number; y: number }[] = [];
    if (rootData.kind === 'root')
      for (const c of tree.children ?? []) {
        const p = realPos(c);
        if (c.data.kind === 'grid' || c.data.kind === 'outline' || c.data.kind === 'column') entries.push({ x: p.x + INDENT / 2, y: p.y });
        else if (c.data.kind === 'team') entries.push(...teamEntries.get(c.data)!);
        else entries.push(lr ? { x: p.x, y: p.y + p.h / 2 } : { x: p.x + p.w / 2, y: p.y });
      }
    let left: { x: number; y: number } | null = null;
    const top = rootData.kind === 'root' && tree.children?.length === 1 ? tree.children[0] : null;
    if (top) {
      const p = realPos(top);
      if (top.data.kind === 'role') left = { x: p.x, y: p.y + BOX_H / 2 };
      else if (top.data.kind === 'team') left = lefts.get(top.data) ?? null;
      else left = { x: p.x + INDENT / 2, y: p.y };
    }

    if (!boxes.size) Object.assign(bounds, { minX: 0, minY: 0, maxX: 0, maxY: 0 });
    return { boxes, segs, bounds, teams, maxDepth, entries, left };
  }

  const focus = input.focusRootId && data.roles[input.focusRootId] ? input.focusRootId : null;
  const roots = focus ? [focus] : childrenOf(idx, null).map((r) => r.id);
  for (const r of roots) measure(r);
  const rootData: TNode = focus ? build(focus, 0) : { kind: 'root', children: roots.map((r) => build(r, 0)) };
  const placed = place(rootData, 0);
  const { boxes } = placed;

  // Dotted-line reporting.
  const dotted: DottedEdge[] = [];
  for (const id of boxes.keys()) {
    const r = data.roles[id];
    for (const m of r.dottedManagerIds) {
      const a = boxes.get(m);
      const b = boxes.get(id);
      if (a && b) dotted.push({ from: m, to: id, d: dottedPath(a, b) });
    }
  }

  return {
    boxes,
    solidPath: placed.segs.join(''),
    dotted,
    bounds: placed.bounds,
    effectiveMode,
    maxDepth: placed.maxDepth,
    compaction: 0,
    teams: input.teams ? placed.teams : null,
  };
}

function dottedPath(a: PlacedBox, b: PlacedBox): string {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  const dx = bcx - acx;
  const dy = bcy - acy;
  let x1, y1, x2, y2, c1x, c1y, c2x, c2y;
  if (Math.abs(dy) > a.h && Math.abs(dy) >= Math.abs(dx) * 0.25) {
    // vertical-ish
    const down = dy > 0;
    x1 = acx + 30;
    y1 = down ? a.y + a.h : a.y;
    x2 = bcx + 30;
    y2 = down ? b.y : b.y + b.h;
    const k = Math.max(40, Math.abs(y2 - y1) / 2);
    c1x = x1;
    c1y = y1 + (down ? k : -k);
    c2x = x2;
    c2y = y2 - (down ? k : -k);
  } else {
    const right = dx > 0;
    x1 = right ? a.x + a.w : a.x;
    y1 = acy + 14;
    x2 = right ? b.x : b.x + b.w;
    y2 = bcy + 14;
    const k = Math.max(40, Math.abs(x2 - x1) / 2);
    c1x = x1 + (right ? k : -k);
    c1y = y1;
    c2x = x2 - (right ? k : -k);
    c2y = y2;
  }
  return `M${x1},${y1}C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2}`;
}

/** Heuristic for offering the left-to-right layout. */
export function isWideAndShallow(l: LayoutResult): boolean {
  const w = l.bounds.maxX - l.bounds.minX;
  const h = l.bounds.maxY - l.bounds.minY;
  return l.maxDepth <= 3 && w > 3 * h && w > 2500;
}

export type NavDir = 'up' | 'down' | 'left' | 'right';

/**
 * Keyboard navigation that follows the tree: towards the manager, towards the
 * nearest report, or sideways along the same level. Inside a stacked/grid
 * list, moves spatially between the list's boxes first.
 */
export function navigate(boxes: Map<ID, PlacedBox>, data: ChartData, from: ID, dir: NavDir, direction: Direction): ID | null {
  const a = boxes.get(from);
  if (!a) return null;
  const toParent = direction === 'tb' ? 'up' : 'left';
  const toChild = direction === 'tb' ? 'down' : 'right';
  if (a.groupOf) {
    const inGroup = nearestInDirection(boxes, from, dir, (b) => b.groupOf === a.groupOf);
    if (inGroup) return inGroup;
    if (dir === toParent) return a.groupOf;
  }
  if (dir === toParent) {
    const m = data.roles[from]?.managerId;
    return m && boxes.has(m) ? m : null;
  }
  if (dir === toChild) {
    const kids = [...boxes.values()].filter((b) => data.roles[b.id]?.managerId === from);
    let best: ID | null = null;
    let bestD = Infinity;
    for (const k of kids) {
      const d = Math.hypot(k.x - a.x, k.y - a.y);
      if (d < bestD) {
        bestD = d;
        best = k.id;
      }
    }
    return best;
  }
  return nearestInDirection(boxes, from, dir, (b) => b.depth === a.depth && !b.groupOf) ?? nearestInDirection(boxes, from, dir, (b) => b.depth === a.depth);
}

/** Spatial navigation: nearest box in a direction. */
export function nearestInDirection(boxes: Map<ID, PlacedBox>, from: ID, dir: NavDir, filter: (b: PlacedBox) => boolean = () => true): ID | null {
  const a = boxes.get(from);
  if (!a) return null;
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  let best: ID | null = null;
  let bestScore = Infinity;
  for (const b of boxes.values()) {
    if (b.id === from || !filter(b)) continue;
    const dx = b.x + b.w / 2 - ax;
    const dy = b.y + b.h / 2 - ay;
    const primary = dir === 'up' ? -dy : dir === 'down' ? dy : dir === 'left' ? -dx : dx;
    const secondary = dir === 'up' || dir === 'down' ? Math.abs(dx) : Math.abs(dy);
    if (primary <= 4) continue;
    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = b.id;
    }
  }
  return best;
}
