# Org Chart

A fast, structured org-chart builder. You add roles and reporting lines, and the app does all the layout. Everything is stored in your browser (IndexedDB). You can save and open a whole chart as a JSON file.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run build      # production build in dist/
```

On first launch the app creates a sample company with about 60 roles. To start fresh, use the chart menu (▾ next to the chart name), which also has a 600-role test chart.

## Architecture

```
src/
  model/     Domain types, commands, operations, derived queries. Pure TypeScript, no React or storage.
  storage/   Storage interfaces + the IndexedDB implementation.
  layout/    Automatic layout: chart + view settings → positioned boxes and connector paths.
  data/      Sample charts.
  io/        File formats: JSON save/open, CSV/Excel import, PNG/PDF/PPTX/CSV export.
  ui/        React components and the app store (Zustand).
```

### Data model (`model/types.ts`)
- **Chart**: one per org chart. Every other record has a `chartId`, so many charts can live side by side.
- **Role**: one box. Fields: title, `managerId` (solid line), `dottedManagerIds`, `departmentId`, location, grade, notes, `order` among siblings, and `seats`.
- **Seat**: one unit of headcount. A seat is filled when it has a `personId`. A vacant seat has its own vacancy details: date opened, budgeted, priority and hiring status. Headcount is the number of seats, so "3/5" means 3 of 5 seats are filled.
- **Person**: name, email, photo and start date. Stored apart from roles, so one person can hold two roles.
- **Department**: a tree of any depth (`parentId`). A role can point to any level of it. Departments are a field on the role, not taken from the reporting tree. A sub-department shows its parent's colour unless `ownColor` is set.
- **Shift**: one shared list per chart (Shift A, Night, …), independent of departments. Each **seat** has an optional `shiftId`, so one role can be split across shifts. Setting a role's shift sets all its seats.

All IDs are UUIDs. Every record has `createdAt`, `updatedAt`, `createdBy` and `updatedBy`. The user is `"local-user"` until accounts exist, supplied by `ActorContext` in `model/context.ts`.

### Every edit is an operation (`model/ops.ts`, `model/commands.ts`)
Commands (`addSubordinate`, `moveRole`, `setDepartmentOnBranch`, …) take the current state and return an **Operation**. An operation has:
- a type and a human-readable summary
- the before and after value of every record it touches.

`applyOp` produces the new state. Because each operation holds both versions:
- **Undo** applies the inverse patches, and redo applies them again. Both are recorded as new `undo`/`redo` operations, so the log is a complete audit trail.
- The **log can be replayed** from empty to rebuild any past state. Version history and comparison (coming later) build on this.
- **Proposals and approvals** later become "operations not yet applied". Their `before` values let a server detect edits that conflict.

The UI never changes data directly. It calls `store.run(command)`, which applies the operation, pushes it onto the undo stack and passes it to storage.

### Storage (`storage/types.ts`)
- `ChartRepository`: `listCharts`, `loadChart`, `appendOps`, `listOps`, snapshots.
- `ViewStateRepository`: per-user, per-chart view settings.
- `PrefsRepository`: small per-user preferences.

`indexeddb.ts` keeps one row per record, not one blob per chart. `appendOps` applies the patches and appends to the log in a single transaction. To move to a server, write an HTTP version of these interfaces (for example `appendOps` becomes `POST /charts/:id/ops`) and swap it in `ui/store.ts`. Nothing else changes.

### Chart data vs. view state
Chart data (roles, people, departments) is shared. **View state** belongs to one user: zoom, collapsed branches, layout overrides per branch, top-down vs left-to-right, and focus branch. It is stored separately, keyed by `(userId, chartId)`, so different people can view the same chart differently.

### Layout (`layout/layout.ts`)
- **d3-flextree** computes a tidy tree with boxes of different sizes.
- Before it runs, a manager's reports may be packed into one larger block. That block can be a vertical stack, a grid of 2–3 columns, or an indented outline of a whole lower branch. flextree positions it like any other box, so spacing and overlap stay with the library.
- **Auto** first applies the stated rule: stack a manager's leaf reports when there are more than 6.
- If the chart is still much wider than a screen, auto steps up gradually: it stacks smaller leaf teams, then shows lower branches as indented lists. This keeps 60–1,000-role charts readable.
- A per-branch override (row / stack / grid) always wins and is saved in view state.
- Only boxes inside the viewport are rendered.

### Colours, shifts and team labels (`model/coloring.ts`, `layout/teams.ts`)
- "Colour by" (saved in view state) has three modes:
  - **Department**: top-level colours, plus any sub-department given its own colour.
  - **Sub-department**: every sub-department gets an automatic shade of its parent's colour.
  - **Shift**: shift colours.
- **Team labels**: a shaded, labelled region around each group of 2+ boxes where a reporting line enters a department (or a shift, in shift mode). By default both top-level departments and sub-departments get regions, with sub-departments nested inside; the legend can limit regions to sub-departments only (`teamScope`). A region is drawn only if it doesn't cover an unrelated box. Its label goes above the team if there's room, otherwise below; if neither fits it is left as a plain outline.
- **Make room for teams** (on by default): the layout keeps each team together as one block (`kind: 'team'` in `layout/layout.ts`), so every team gets a clean, labelled region. Wide branches that hold teams are stacked as a column of blocks under the manager instead of being folded into an indented list. Costs about 4–12% more width and 15% more height on the sample and a 100-role test chart. Turning it off gives the compact layout above. In left-to-right layout, branches with teams aren't stacked yet.
- **Shift converter**: sub-department names that repeat under different parents are offered for conversion into a shift. Roles move up to the parent department and are put on the shift, as one step you can undo.

### Version history (`model/diff.ts`, `ui/HistoryView.tsx`)
- A snapshot stores a full copy of the chart and how many operations had happened by then.
- Comparing two versions (`diffCharts`) matches roles and seats by their IDs. A move, a newly filled seat or a department change is therefore not mistaken for a delete followed by an add.
- Restoring a snapshot is an ordinary operation (`restoreState`), so it shows in the edit log and can be undone.

### Import and export (`io/`)
- `importTable.ts` guesses the column mapping from header names, then builds a chart.
  - Managers are matched by ID, then by person name, then by role title.
  - Anything that can't be matched is reported by spreadsheet row number, and the role is placed at the top level.
- `exportModel.ts` decides what goes into an export: which roles, which fields, and the text on each box.
  - PNG, PDF and PowerPoint are all drawn from this one model, so the field-privacy choices apply the same way in every format.
  - A per-seat CSV export can be imported back unchanged (tested).
- `exportChart.ts` draws the pages. PDF and PowerPoint are vector, and PowerPoint boxes and lines are native shapes you can edit.

## Keyboard
`Tab` add a report · `Enter` add a peer · `F2`/double-click rename · arrows move · `Space` collapse · `Delete` remove · `⌘Z` / `⇧⌘Z` undo/redo · `⌘F` or `/` search · `Esc` cancel. Press `?` in the app for the full list.

## Status
Everything in the brief is built:
- Chart editing: inline, keyboard, drag and drop, undo/redo
- Search, focus on a branch, collapse/expand
- Departments of any depth
- Automatic layout with per-branch overrides
- Table view with sort, filters and bulk edit
- CSV/Excel import with column mapping and a problems report
- Export to PNG, PDF and PowerPoint (with optional per-department and per-branch pages) and to CSV, all with field privacy
- HR vacancy view with summaries, filters, and CSV/PDF export
- Named snapshots, version comparison and change highlighting on the chart
- Sub-department colours, colour by department / sub-department / shift, labelled team regions
- Shifts per seat, with a converter for existing "Shift A/B" sub-departments

Tests: `npm test` (93 tests: data model, departments, shifts and colours, storage, layout, team labels, import, export, version comparison).

Known limits:
- PDF export uses the built-in Helvetica font, so names in non-Latin scripts (Chinese, Arabic, …) won't show correctly in PDFs. PNG and PowerPoint are fine.
- On a large chart the single full-chart slide gets small; use the per-department or per-branch slides.
- Old `.xls` files must be saved as `.xlsx` or CSV first.
