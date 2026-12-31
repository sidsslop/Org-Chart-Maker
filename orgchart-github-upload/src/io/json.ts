// Whole-chart JSON files for backup and sharing.

import type { ActorContext } from '../model/context';
import type { ChartData, ID } from '../model/types';
import { normalizeChartData } from '../model/types';

export const FILE_FORMAT = 'orgchart';
export const FILE_VERSION = 1;

export interface ChartFile {
  format: typeof FILE_FORMAT;
  version: number;
  exportedAt: string;
  chart: ChartData;
}

export function toChartFile(data: ChartData, ctx: ActorContext): ChartFile {
  return { format: FILE_FORMAT, version: FILE_VERSION, exportedAt: ctx.now(), chart: data };
}

export function parseChartFile(text: string): ChartData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const f = raw as Partial<ChartFile>;
  if (f?.format !== FILE_FORMAT || !f.chart) throw new Error('This is not an org chart file.');
  if ((f.version ?? 0) > FILE_VERSION) throw new Error('This file was made by a newer version of the app.');
  const c = f.chart;
  if (!c.chart?.id || typeof c.roles !== 'object' || typeof c.people !== 'object' || typeof c.departments !== 'object') {
    throw new Error('The chart file is incomplete.');
  }
  return normalizeChartData(c);
}

/** Give every record a fresh UUID (for importing a copy next to the original). */
export function withFreshIds(data: ChartData, ctx: ActorContext, name?: string): ChartData {
  const map = new Map<ID, ID>();
  const m = (id: ID | null) => {
    if (!id) return id;
    let n = map.get(id);
    if (!n) map.set(id, (n = ctx.uuid()));
    return n;
  };
  const chartId = m(data.chart.id)!;
  const out: ChartData = { chart: { ...data.chart, id: chartId, name: name ?? data.chart.name }, roles: {}, people: {}, departments: {}, shifts: {} };
  for (const s of Object.values(data.shifts)) {
    const id = m(s.id)!;
    out.shifts[id] = { ...s, id, chartId };
  }
  for (const d of Object.values(data.departments)) {
    const id = m(d.id)!;
    out.departments[id] = { ...d, id, chartId, parentId: m(d.parentId) };
  }
  for (const p of Object.values(data.people)) {
    const id = m(p.id)!;
    out.people[id] = { ...p, id, chartId };
  }
  for (const r of Object.values(data.roles)) {
    const id = m(r.id)!;
    out.roles[id] = {
      ...r,
      id,
      chartId,
      managerId: m(r.managerId),
      departmentId: m(r.departmentId),
      dottedManagerIds: r.dottedManagerIds.map((x) => m(x)!),
      seats: r.seats.map((s) => ({ ...s, id: ctx.uuid(), personId: m(s.personId), shiftId: m(s.shiftId ?? null) })),
    };
  }
  return out;
}

export function downloadText(filename: string, text: string, mime = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export const safeFilename = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'chart';
