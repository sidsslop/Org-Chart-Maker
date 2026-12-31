import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { buildSampleChart } from '../data/sample';
import { buildTreeIndex, departmentLabel, roleSeatCounts } from '../model/queries';
import { testContext } from '../model/testutil';
import { defaultViewState } from '../storage/types';
import { buildChartFromTable, guessMapping } from './importTable';
import { boxLines, buildPage, csvEscape, DEFAULT_FIELDS, exportPages, rolesCsv } from './exportModel';

const data = buildSampleChart(testContext());
const view = defaultViewState('u', data.chart.id);

describe('export privacy', () => {
  it('leaves hidden fields out of box text', () => {
    const cfo = Object.values(data.roles).find((r) => r.title === 'Chief Financial Officer')!;
    const shown = boxLines(data, cfo, undefined, { ...DEFAULT_FIELDS, grade: true }).map((l) => l.text).join(' ');
    expect(shown).toContain('David Okafor');
    expect(shown).toContain('G10');
    const hidden = boxLines(data, cfo, undefined, { ...DEFAULT_FIELDS, people: false, grade: false, location: false }).map((l) => l.text).join(' ');
    expect(hidden).not.toContain('David');
    expect(hidden).not.toContain('G10');
    expect(hidden).not.toContain('San Francisco');
  });

  it('leaves hidden columns out of the CSV', () => {
    const csv = rolesCsv(data, { ...DEFAULT_FIELDS, people: false, grade: false, notes: false }, false);
    expect(csv).not.toContain('Maya Chen');
    expect(csv).not.toContain('G12');
    expect(csv.split('\r\n')[0]).not.toMatch(/Name|Grade|Notes/);
  });

  it('escapes CSV values and neutralises formulas', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('=SUM(A1)')).toBe("'=SUM(A1)");
  });
});

describe('CSV round trip', () => {
  it('a per-seat CSV export imports back into the same structure', () => {
    const csv = rolesCsv(data, { ...DEFAULT_FIELDS, people: true }, true);
    const [headers, ...rows] = Papa.parse<string[]>(csv.replace(/^﻿/, ''), { skipEmptyLines: true }).data;
    const mapping = guessMapping(headers);
    expect(headers[mapping.manager]).toBe('Manager ID');
    expect(headers[mapping.roleId]).toBe('Role ID');
    const { data: back, report } = buildChartFromTable(headers, rows, mapping, { mergeSameRoles: false }, testContext(), 'Back');
    expect(report.unmatchedManagers).toEqual([]);
    expect(Object.keys(back.roles)).toHaveLength(Object.keys(data.roles).length);
    const sig = (d: typeof data) =>
      Object.values(d.roles)
        .map((r) => {
          const m = r.managerId ? d.roles[r.managerId].title : '-';
          const c = roleSeatCounts(r);
          return `${r.title}|${m}|${c.filled}/${c.total}|${departmentLabel(d, r.departmentId)}`;
        })
        .sort();
    expect(sig(back)).toEqual(sig(data));
  });
});

describe('export pages', () => {
  it('adds one page per department and per branch', () => {
    const pages = exportPages(data, view, { scope: 'all', perDepartment: true, perBranch: true });
    const tops = Object.values(data.departments).filter((d) => !d.parentId).length;
    const idx = buildTreeIndex(data);
    const ceo = idx.children.get(null)![0];
    const branches = (idx.children.get(ceo.id) ?? []).filter((c) => (idx.children.get(c.id) ?? []).length).length;
    expect(pages).toHaveLength(1 + tops + branches);
    const finance = pages.find((p) => p.title === 'Finance department')!;
    const page = buildPage(finance, view, DEFAULT_FIELDS);
    expect(page.boxes.every((b) => b.lines.some((l) => l.text.includes('Finance')))).toBe(true);
    expect(page.legend.map((l) => l.name)).toEqual(['Finance']);
  });

  it('includes collapsed branches in exports', () => {
    const ceo = Object.values(data.roles).find((r) => !r.managerId)!;
    const page = buildPage({ title: 'x', data, focusRootId: null }, { ...view, collapsed: [ceo.id] }, DEFAULT_FIELDS);
    expect(page.boxes).toHaveLength(Object.keys(data.roles).length);
  });
});
