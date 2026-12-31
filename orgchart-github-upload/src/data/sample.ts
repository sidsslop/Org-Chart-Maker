import { buildTreeIndex, childrenOf } from '../model/queries';
// Sample charts: a ~60-role company to try the app, and a large generated
// chart for performance testing.

import { nextDepartmentColor } from '../model/colors';
import { emptyChartData, newSeat } from '../model/commands';
import type { ActorContext } from '../model/context';
import type { ChartData, HiringStatus, ID, Priority, Role, Seat } from '../model/types';

type Vac = { p?: Priority; s?: HiringStatus; b?: boolean; days?: number };
/** [title, people (null = vacant seat), department path, children, options] */
type Node = [string, (string | null)[] | string | null, string, Node[]?, { vac?: Vac; dotted?: string[]; loc?: string; grade?: string }?];

class Builder {
  data: ChartData;
  ctx: ActorContext;
  private deptByPath = new Map<string, ID>();
  private roleByTitle = new Map<string, ID>();
  private order = 0;
  constructor(name: string, ctx: ActorContext) {
    this.ctx = ctx;
    this.data = emptyChartData(name, ctx);
  }
  private meta() {
    const t = this.ctx.now();
    return { createdAt: t, updatedAt: t, createdBy: this.ctx.userId, updatedBy: this.ctx.userId };
  }
  dept(path: string): ID | null {
    if (!path) return null;
    const existing = this.deptByPath.get(path);
    if (existing) return existing;
    const parts = path.split(' › ');
    const parentId = parts.length > 1 ? this.dept(parts.slice(0, -1).join(' › ')) : null;
    const used = Object.values(this.data.departments)
      .filter((d) => !d.parentId)
      .map((d) => d.color);
    const color = parentId ? this.data.departments[parentId].color : nextDepartmentColor(used);
    const id = this.ctx.uuid();
    this.data.departments[id] = { id, chartId: this.data.chart.id, name: parts[parts.length - 1], parentId, color, ...this.meta() };
    this.deptByPath.set(path, id);
    return id;
  }
  person(name: string): ID {
    const id = this.ctx.uuid();
    const first = name.split(' ')[0].toLowerCase();
    this.data.people[id] = { id, chartId: this.data.chart.id, name, email: `${first}@example.com`, photo: '', startDate: null, ...this.meta() };
    return id;
  }
  daysAgo(n: number) {
    const d = new Date(this.ctx.today());
    d.setDate(d.getDate() - n);
    return d.toISOString().slice(0, 10);
  }
  role(managerId: ID | null, title: string, people: (string | null)[], dept: string, opts: { vac?: Vac; loc?: string; grade?: string } = {}): Role {
    const seats: Seat[] = people.map((p) => {
      const s = newSeat(this.ctx, p ? this.person(p) : null);
      if (!p && opts.vac) {
        s.vacancy = {
          dateOpened: this.daysAgo(opts.vac.days ?? 30),
          budgeted: opts.vac.b ?? true,
          priority: opts.vac.p ?? 'medium',
          hiringStatus: opts.vac.s ?? 'not_started',
        };
      }
      return s;
    });
    const id = this.ctx.uuid();
    const r: Role = {
      id,
      chartId: this.data.chart.id,
      title,
      managerId,
      dottedManagerIds: [],
      departmentId: this.dept(dept),
      location: opts.loc ?? '',
      grade: opts.grade ?? '',
      notes: '',
      seats,
      order: this.order++,
      ...this.meta(),
    };
    this.data.roles[id] = r;
    this.roleByTitle.set(title, id);
    return r;
  }
  tree(n: Node, managerId: ID | null, dotted: [ID, string[]][], loc: string) {
    const [title, ppl, dept, kids = [], opts = {}] = n;
    const people = Array.isArray(ppl) ? ppl : [ppl];
    const here = opts.loc ?? loc;
    const r = this.role(managerId, title, people, dept, { ...opts, loc: here });
    if (opts.dotted) dotted.push([r.id, opts.dotted]);
    for (const k of kids) this.tree(k, r.id, dotted, here);
  }
  /** Create shifts as needed and put seats on them, by role title (one entry per seat). */
  shifts(byTitle: Record<string, string[]>) {
    const ids = new Map<string, ID>();
    const colors = ['#0f766e', '#6d28d9', '#b45309'];
    for (const [title, names] of Object.entries(byTitle)) {
      const r = this.data.roles[this.roleByTitle.get(title)!];
      r.seats = r.seats.map((seat, i) => {
        const n = names[i % names.length];
        let id = ids.get(n);
        if (!id) {
          id = this.ctx.uuid();
          this.data.shifts[id] = { id, chartId: this.data.chart.id, name: n, color: colors[ids.size % colors.length], order: ids.size, ...this.meta() };
          ids.set(n, id);
        }
        return { ...seat, shiftId: id };
      });
    }
  }
  resolveDotted(dotted: [ID, string[]][]) {
    for (const [id, titles] of dotted) this.data.roles[id].dottedManagerIds = titles.map((t) => this.roleByTitle.get(t)!).filter(Boolean);
  }
}

const V = null; // vacant seat

const SAMPLE: Node = [
  'Chief Executive Officer', 'Maya Chen', 'Executive', [
    ['Executive Assistant', 'Tom Reid', 'Executive'],
    ['Chief Financial Officer', 'David Okafor', 'Finance', [
      ['Financial Controller', 'Priya Nair', 'Finance › Accounting', [
        ['Senior Accountant', V, 'Finance › Accounting', [], { vac: { p: 'high', s: 'recruiting', days: 41 }, grade: 'G6' }],
        ['Accountant', ['Leah Gold', 'Omar Haddad', V], 'Finance › Accounting', [], { vac: { p: 'medium', days: 12 }, grade: 'G5' }],
        ['Payroll Specialist', 'Ana Lopez', 'Finance › Accounting', [], { grade: 'G5' }],
      ], { grade: 'G8' }],
      ['FP&A Manager', 'James Wu', 'Finance › FP&A', [
        ['Financial Analyst', ['Rita Moreno', V], 'Finance › FP&A', [], { vac: { p: 'low', b: false, days: 75 }, grade: 'G5' }],
      ], { grade: 'G7', dotted: ['VP Sales'] }],
    ], { grade: 'G10' }],
    ['Chief Technology Officer', 'Sarah Kim', 'Engineering', [
      ['Engineering Manager, Platform', 'Leo Martins', 'Engineering › Platform', [
        ['Senior Backend Engineer', 'Nina Walsh', 'Engineering › Platform', [], { grade: 'G7' }],
        ['Backend Engineer', ['Paulo Reis', 'Quinn Doyle', 'Sam Patel'], 'Engineering › Platform', [], { grade: 'G6' }],
        ['DevOps Engineer', V, 'Engineering › Platform', [], { vac: { p: 'high', s: 'offer_made', days: 58 }, grade: 'G6' }],
        ['Site Reliability Engineer', 'Tariq Aziz', 'Engineering › Platform', [], { grade: 'G6' }],
      ], { grade: 'G8' }],
      ['Engineering Manager, Web', 'Hannah Fischer', 'Engineering › Product Engineering › Web', [
        ['Senior Frontend Engineer', 'Emma Lund', 'Engineering › Product Engineering › Web'],
        ['Frontend Engineer', 'Ben Carter', 'Engineering › Product Engineering › Web'],
        ['Frontend Engineer II', 'Chloe Dubois', 'Engineering › Product Engineering › Web'],
        ['Full-stack Engineer', 'Diego Alvarez', 'Engineering › Product Engineering › Web'],
        ['Full-stack Engineer II', V, 'Engineering › Product Engineering › Web', [], { vac: { p: 'medium', s: 'recruiting', days: 20 } }],
        ['UI Engineer', 'Farah Haq', 'Engineering › Product Engineering › Web'],
        ['Junior Frontend Engineer', 'George Lam', 'Engineering › Product Engineering › Web'],
        ['Accessibility Engineer', V, 'Engineering › Product Engineering › Web', [], { vac: { p: 'low', b: false, days: 96 } }],
      ], { grade: 'G8' }],
      ['Engineering Manager, Mobile', 'Ivan Petrov', 'Engineering › Product Engineering › Mobile', [
        ['iOS Engineer', ['Jade Morris', 'Kai Yoshida'], 'Engineering › Product Engineering › Mobile'],
        ['Android Engineer', ['Lena Novak', V], 'Engineering › Product Engineering › Mobile', [], { vac: { p: 'high', s: 'recruiting', days: 33 } }],
        ['Mobile QA Engineer', V, 'Engineering › Product Engineering › Mobile', [], { vac: { p: 'medium', days: 9 } }],
      ], { grade: 'G8' }],
      ['QA Lead', 'Julia Santos', 'Engineering › QA', [
        ['QA Engineer', ['Mateo Ruiz', V], 'Engineering › QA', [], { vac: { p: 'low', days: 50 } }],
      ]],
      ['Security Engineer', 'Kenji Ito', 'Operations › IT'],
    ], { grade: 'G10' }],
    ['Chief Product Officer', 'Laura Bennett', 'Product', [
      ['Product Manager, Growth', 'Marcus Hall', 'Product › Product Management'],
      ['Product Manager, Core', 'Nadia Rahman', 'Product › Product Management'],
      ['Design Lead', 'Oliver Grant', 'Product › Design', [
        ['Product Designer', ['Pia Larsen', V], 'Product › Design', [], { vac: { p: 'medium', s: 'recruiting', days: 27 } }],
        ['UX Researcher', V, 'Product › Design', [], { vac: { p: 'low', b: false, days: 110 } }],
      ]],
    ], { grade: 'G10' }],
    ['VP Sales', 'Rachel Adams', 'Sales', [
      ['Sales Director, EMEA', 'Stefan Müller', 'Sales › EMEA', [
        ['Account Executive, EMEA', ['Ines Costa', 'Jonas Berg', 'Kim Larsen', V], 'Sales › EMEA', [], { vac: { p: 'high', s: 'recruiting', days: 18 } }],
        ['Sales Development Rep, EMEA', ['Luca Romano', 'Mia Schulz', V], 'Sales › EMEA', [], { vac: { p: 'medium', days: 6 } }],
      ], { loc: 'London' }],
      ['Sales Director, North America', 'Tanya Brooks', 'Sales › North America', [
        ['Account Executive, NA', ['Noah King', 'Olivia Price', 'Peter Shaw', V, V], 'Sales › North America', [], { vac: { p: 'high', s: 'recruiting', days: 22 } }],
        ['Sales Engineer', 'Umar Siddiqui', 'Sales › North America', [], { dotted: ['Chief Technology Officer'] }],
      ], { loc: 'New York' }],
      ['Sales Operations Analyst', V, 'Sales', [], { vac: { p: 'medium', b: false, days: 64 } }],
    ], { grade: 'G9' }],
    ['VP Marketing', 'Victoria Lane', 'Marketing', [
      ['Content Marketing Manager', 'Will Turner', 'Marketing'],
      ['Performance Marketing Manager', V, 'Marketing', [], { vac: { p: 'high', s: 'not_started', days: 3 } }],
      ['Brand Designer', 'Xena Park', 'Marketing'],
      ['Events Coordinator', 'Yusuf Ali', 'Marketing'],
    ], { grade: 'G9' }],
    ['VP People', 'Zara Ahmed', 'People', [
      ['Talent Acquisition Lead', 'Aaron Cole', 'People › Recruiting', [
        ['Recruiter', ['Bianca Rossi', 'Caleb Young', V], 'People › Recruiting', [], { vac: { p: 'medium', s: 'recruiting', days: 15 } }],
      ]],
      ['HR Business Partner, Engineering', 'Bella Ortiz', 'People › HR Operations', [], { dotted: ['Chief Technology Officer'] }],
      ['People Operations Specialist', 'Carl Jensen', 'People › HR Operations'],
    ], { grade: 'G9' }],
    ['Chief Operating Officer', 'Dana Whitfield', 'Operations', [
      ['Customer Support Manager', 'Eli Novak', 'Operations › Customer Support', [
        ['Support Team Lead', 'Fiona Burke', 'Operations › Customer Support', [
          ['Support Agent', ['Hugo Blanc', 'Isla Reed', 'Jack Moore', 'Kara Singh', V, V], 'Operations › Customer Support', [], { vac: { p: 'medium', s: 'recruiting', days: 25 } }],
        ]],
        ['Support Agent, Tier 2', ['Liam Foster', 'Maya Brooks'], 'Operations › Customer Support'],
      ]],
      ['IT Manager', 'Gabe Russo', 'Operations › IT', [
        ['IT Support Specialist', ['Hana Sato', V], 'Operations › IT', [], { vac: { p: 'low', days: 40 } }],
      ]],
      ['Office Manager', 'Helen Moss', 'Operations'],
    ], { grade: 'G10' }],
  ],
  { loc: 'San Francisco', grade: 'G12' },
];

export function buildSampleChart(ctx: ActorContext): ChartData {
  const b = new Builder('Acme Corp (sample)', ctx);
  const dotted: [ID, string[]][] = [];
  b.tree(SAMPLE, null, dotted, 'San Francisco');
  b.resolveDotted(dotted);
  b.shifts({
    'Support Team Lead': ['Day'],
    'Support Agent': ['Day', 'Day', 'Night', 'Night', 'Day', 'Night'],
    'Support Agent, Tier 2': ['Day', 'Night'],
  });
  return b.data;
}

/** A large random-but-deterministic chart for performance testing. */
export function buildLargeChart(ctx: ActorContext, size = 600): ChartData {
  const b = new Builder(`Large test chart (${size} roles)`, ctx);
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const depts = ['Engineering', 'Sales', 'Operations', 'Finance', 'Marketing', 'People', 'Product', 'Legal', 'Support', 'Data'];
  const root = b.role(null, 'CEO', ['Alex Root'], 'Executive');
  const queue: { id: ID; depth: number; dept: string }[] = [];
  let count = 1;
  for (let i = 0; i < depts.length && count < size; i++, count++) {
    const r = b.role(root.id, `Head of ${depts[i]}`, [`Head ${i + 1}`], depts[i]);
    queue.push({ id: r.id, depth: 1, dept: depts[i] });
  }
  while (count < size && queue.length) {
    const m = queue.shift()!;
    const n = m.depth >= 4 ? 0 : 2 + Math.floor(rnd() * (m.depth === 3 ? 9 : 5));
    for (let i = 0; i < n && count < size; i++, count++) {
      const vacant = rnd() < 0.15;
      const r = b.role(m.id, `${m.dept} ${['Manager', 'Lead', 'Specialist', 'Analyst', 'Engineer'][Math.floor(rnd() * 5)]} ${count}`, [vacant ? null : `Person ${count}`], m.dept, { vac: { p: 'medium', days: Math.floor(rnd() * 90) } });
      queue.push({ id: r.id, depth: m.depth + 1, dept: m.dept });
    }
    if (!queue.length && count < size) queue.push({ id: root.id, depth: 3, dept: 'Engineering' });
  }
  return b.data;
}

/** A generated chart with each department head's reports split into 2–3 sub-department teams. */
export function withSubDepartments(d: ChartData): ChartData {
  d = structuredClone(d);
  const idx = buildTreeIndex(d);
  const ceo = childrenOf(idx, null)[0];
  let n = 0;
  for (const head of childrenOf(idx, ceo.id)) {
    const parent = d.departments[head.departmentId!];
    const reports = childrenOf(idx, head.id);
    const teams = Math.min(3, Math.max(2, Math.ceil(reports.length / 2)));
    const ids = Array.from({ length: teams }, (_, i) => {
      const id = `sub-${n++}`;
      d.departments[id] = { ...parent, id, name: `${parent.name} ${['North', 'South', 'Central'][i]}`, parentId: parent.id };
      return id;
    });
    reports.forEach((r, i) => {
      if (i % 4 === 3) return; // every fourth report stays outside any team
      const dep = ids[i % teams];
      const walk = (id: string) => { d.roles[id] = { ...d.roles[id], departmentId: dep }; for (const k of childrenOf(idx, id)) walk(k.id); };
      walk(r.id);
    });
  }
  return d;
}
