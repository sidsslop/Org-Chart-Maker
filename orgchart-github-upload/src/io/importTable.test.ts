import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { buildTreeIndex, departmentLabel, roleSeatCounts } from '../model/queries';
import { testContext } from '../model/testutil';
import { buildChartFromTable, guessMapping, parseDate } from './importTable';

function parse(csv: string) {
  const [headers, ...rows] = Papa.parse<string[]>(csv.trim(), { skipEmptyLines: true }).data;
  return { headers, rows };
}
function importCsv(csv: string, merge = true) {
  const { headers, rows } = parse(csv);
  const mapping = guessMapping(headers);
  return { mapping, headers, ...buildChartFromTable(headers, rows, mapping, { mergeSameRoles: merge }, testContext(), 'Imported') };
}
const role = (data: ReturnType<typeof importCsv>['data'], title: string) => Object.values(data.roles).find((r) => r.title === title)!;

const PEOPLE_CSV = `
Employee ID,Name,Job Title,Reports To,Department,Sub-department,Location,Grade
1,Maya Chen,CEO,,Executive,,SF,G12
2,David Okafor,CFO,1,Finance,,SF,G10
3,Priya Nair,Controller,2,Finance,Accounting,SF,G8
4,Sarah Kim,CTO,1,Engineering,,NYC,G10
5,Ben Carter,Engineer,4,Engineering,Platform,NYC,G6
6,Chloe Dubois,Engineer,4,Engineering,Platform,NYC,G6
7,,Engineer,4,Engineering,Platform,NYC,G6
8,Zed Unknown,Analyst,99,Finance,,SF,G5
`;

describe('column mapping', () => {
  it('guesses columns from common header names', () => {
    const { mapping, headers } = importCsv(PEOPLE_CSV);
    const name = (i: number) => headers[i];
    expect(name(mapping.roleId)).toBe('Employee ID');
    expect(name(mapping.person)).toBe('Name');
    expect(name(mapping.title)).toBe('Job Title');
    expect(name(mapping.manager)).toBe('Reports To');
    expect(name(mapping.department)).toBe('Department');
    expect(name(mapping.subDepartment)).toBe('Sub-department');
    expect(name(mapping.location)).toBe('Location');
    expect(name(mapping.grade)).toBe('Grade');
    expect(mapping.notes).toBe(-1);
  });
});

describe('CSV import', () => {
  it('builds the hierarchy from manager IDs', () => {
    const { data, report } = importCsv(PEOPLE_CSV);
    expect(role(data, 'CFO').managerId).toBe(role(data, 'CEO').id);
    expect(role(data, 'Controller').managerId).toBe(role(data, 'CFO').id);
    expect(role(data, 'CEO').managerId).toBeNull();
    expect(report.rowsRead).toBe(8);
    expect(report.peopleCreated).toBe(7);
  });

  it('reports rows whose manager cannot be matched, and keeps them at the top level', () => {
    const { data, report } = importCsv(PEOPLE_CSV);
    expect(report.unmatchedManagers).toHaveLength(1);
    expect(report.unmatchedManagers[0].row).toBe(9); // spreadsheet row (header is row 1)
    expect(report.unmatchedManagers[0].message).toMatch(/99/);
    expect(role(data, 'Analyst').managerId).toBeNull();
  });

  it('merges identical roles into one multi-seat role, with blank names as vacant seats', () => {
    const { data } = importCsv(PEOPLE_CSV);
    // Rows 5-7 each have their own Employee ID, so they stay separate roles.
    expect(Object.values(data.roles).filter((r) => r.title === 'Engineer')).toHaveLength(3);

    const noIds = importCsv(`
Name,Title,Manager,Department
Sarah Kim,CTO,,Engineering
Ben Carter,Engineer,Sarah Kim,Engineering
Chloe Dubois,Engineer,Sarah Kim,Engineering
,Engineer,Sarah Kim,Engineering
`);
    const eng = Object.values(noIds.data.roles).filter((r) => r.title === 'Engineer');
    expect(eng).toHaveLength(1);
    expect(roleSeatCounts(eng[0])).toEqual({ filled: 2, vacant: 1, total: 3 });
    expect(eng[0].managerId).toBe(role(noIds.data, 'CTO').id);

    const unmerged = importCsv(
      `
Name,Title,Manager
Sarah Kim,CTO,
Ben Carter,Engineer,Sarah Kim
Chloe Dubois,Engineer,Sarah Kim
`,
      false,
    );
    expect(Object.values(unmerged.data.roles).filter((r) => r.title === 'Engineer')).toHaveLength(2);
  });

  it('creates nested departments from department + sub-department and from paths', () => {
    const { data } = importCsv(PEOPLE_CSV);
    expect(departmentLabel(data, role(data, 'Controller').departmentId)).toBe('Finance › Accounting');
    const paths = importCsv(`
Title,Department
A,Sales > EMEA > UK
B,Sales > EMEA
C,sales
`);
    expect(departmentLabel(paths.data, role(paths.data, 'A').departmentId)).toBe('Sales › EMEA › UK');
    expect(role(paths.data, 'B').departmentId).toBe(paths.data.departments[role(paths.data, 'A').departmentId!].parentId);
    expect(role(paths.data, 'C').departmentId).toBe(departmentRoot(paths.data, role(paths.data, 'A').departmentId!));
  });

  it('matches managers by person name or role title, and reports ambiguous references', () => {
    const { data, report } = importCsv(`
Name,Title,Manager
Ann,CEO,
Bob,VP,Ann
Cat,VP,Ann
Dan,Analyst,VP
Eve,Assistant,CEO
`, false);
    expect(role(data, 'Assistant').managerId).toBe(role(data, 'CEO').id);
    expect(report.unmatchedManagers).toHaveLength(1);
    expect(report.unmatchedManagers[0].message).toMatch(/matches 2 roles/);
  });

  it('breaks reporting loops', () => {
    const { data, report } = importCsv(`
ID,Title,Manager
1,A,2
2,B,1
`);
    expect(report.cycles).toHaveLength(1);
    expect(buildTreeIndex(data).children.get(null)!.length).toBe(1);
  });

  it('reads vacancy fields and dotted lines', () => {
    const { data, report } = importCsv(`
ID,Title,Name,Manager,Dotted line,Priority,Budgeted,Hiring status,Date opened,Headcount
1,CEO,Ann,,,,,,,
2,CTO,Bob,1,,,,,,
3,Data Scientist,,2,1,High,No,Interviewing,15/03/2026,2
`);
    const ds = role(data, 'Data Scientist');
    expect(ds.seats).toHaveLength(2);
    expect(ds.seats[0].vacancy).toEqual({ dateOpened: '2026-03-15', budgeted: false, priority: 'high', hiringStatus: 'recruiting' });
    expect(ds.dottedManagerIds).toEqual([role(data, 'CEO').id]);
    expect(report.unmatchedDotted).toHaveLength(0);
  });

  it('treats rows with the same ID as seats of one role (round trip of a per-seat export)', () => {
    const { data } = importCsv(`
Role ID,Title,Name,Manager
r1,CEO,Ann,
r2,Rep,Bob,r1
r2,Rep,,r1
r2,Rep,Cat,r1
`);
    const rep = role(data, 'Rep');
    expect(roleSeatCounts(rep)).toEqual({ filled: 2, vacant: 1, total: 3 });
    expect(rep.managerId).toBe(role(data, 'CEO').id);
  });

  it('skips empty rows and rows with neither title nor name', () => {
    const { report } = importCsv(`
Title,Name,Location
A,Ann,X
,,Somewhere
`);
    expect(report.rolesCreated).toBe(1);
    expect(report.skipped).toHaveLength(1);
  });
});

describe('dates', () => {
  it('parses common formats', () => {
    expect(parseDate('2026-3-5')).toBe('2026-03-05');
    expect(parseDate('05/03/2026')).toBe('2026-03-05');
    expect(parseDate('03/25/2026')).toBe('2026-03-25');
    expect(parseDate('46000')).toBe('2025-12-09');
    expect(parseDate('nonsense')).toBeNull();
  });
});

function departmentRoot(data: ReturnType<typeof importCsv>['data'], id: string): string {
  let cur = data.departments[id];
  while (cur.parentId) cur = data.departments[cur.parentId];
  return cur.id;
}
