# Agent instructions

- Never add Codex as a co-author on a git commit or PR.
- Never use an em-dash.

When creating a plan, break implementation into explicit, actionable steps. When implementation begins, register those steps with the native plan tracking tool (`update_plan`, when available) so the status line's `task-progress` item can reflect progress. Keep exactly one step `in_progress` while actively working and mark steps `completed` as they finish, leaving future steps `pending`. Update the tracked plan at each step transition and whenever scope changes, including verification and PR creation where applicable. Mark verification complete only after the required checks pass, and leave unfinished work pending. If native plan tracking is unavailable, state that limitation and maintain a visible checklist without claiming the status line was updated.

During implementation, treat nullability and type safety as acceptance criteria. Validate external requests, responses, and persisted JSON before use. Declare intentional nulls explicitly and check required database values and collection lookups. Never replace missing scheduling data with fabricated zero, false, or empty values. Resolve new nullability warnings before declaring work complete. Do not weaken checks or add broad suppressions to obtain a clean build. Add regression coverage for actual null failure paths and run the nullability, lint, typecheck, and relevant test gates.

Workspace hygiene (owner's rule, 2026-10-22): never write files outside this repository, and never into the parent `waterflex` folder, which syncs to OneDrive. Command output and scratch files go to the session scratchpad or the gitignored `.scratch/`; study and run output goes to `experiments/runs/<run-id>/`. Tokens and other secrets are never written to files. Create study and review worktrees under `C:\Projects\waterflex-worktrees\<name>`, outside OneDrive, so syncing does not add noise to benchmark runs. On macOS, create feature worktrees in this checkout's gitignored `.claude/worktrees/<name>` (owner's rule, 2026-12-15). Every worktree, wherever it lives, is temporary: once its branch is merged into `main`, remove it with `git worktree remove` and delete its branch, as described below. Before removing a worktree, check its gitignored files (`git status --ignored`) and move run output, recordings and logs into this checkout's `experiments/runs/`, because `git worktree remove` deletes ignored files without asking. Remove each worktree with `git worktree remove` as soon as its run or review ends, and list the remaining ones in the handoff. Once a branch is merged into `main` (feature, `bench/*`, `claude/*`, `codex/*` or any other agent or study branch), remove any worktree still on it and delete the branch locally and on `origin`. Before deleting, confirm with `git merge-base --is-ancestor <branch> main` or the merged PR. Unmerged `bench/*` branches stay until the study's write-up records their commits and the treatment is rejected, then delete them with `git branch -D`.

Benchmarks and studies (owner's rule, 2026-11-25, replacing the workstation-harness rule of 2026-10-20): run every test and paired study directly on the scheduler VM, on the production stack in a window agreed with WaterFlex, with images pinned to the commits under test (`infra/deploy-vm.ps1 -Test <commit>`, or `infra/vm-perf/vm-stage.sh` with `SCHEDULER_REVISION` and `ROUTING_REVISION` for a study's stages), alternating order and repeated runs, and the promotion bars written before the run; a speed treatment is promoted at a median 1.05x paired moves per second on the phase it targets and not slower on the other. Arm the dead-man timer before the first change and put the live release back at the end (`infra/deploy-vm.ps1 -Restore`). Never let a commit's new migrations reach the production database without the backup `-AllowMigration` takes. Report the VM's noise (CPU steal, disk stalls) beside its results. The owner starts long runs; prepare a start script.

Capitalization of application text (owner's rule, 2026-12-18): short text in the portal's interface is written in title case, so "New work order" becomes "New Work Order" and "Ready to optimize" becomes "Ready to Optimize". This covers page and breadcrumb titles, card, section, panel and dialog headings, buttons, tabs, navigation and menu items, form labels, select options, table and list column headers, legend entries and status labels. Capitalize the first letter of every word, and of each part of a hyphenated word ("Follow-Up", "Time-Off Request"), except these small words when they are neither the first nor the last word: a, an, the, and, but, or, nor, as, at, by, for, in, of, off, on, per, to, via, vs. Keep acronyms, codes, units and names as they are (ZIP, RO, mi, metro IDs, a technician's name). Sentences stay in sentence case: hints, help text, messages, notices, errors, confirmations, toasts, tooltips that explain, placeholders, and any text that ends in a period. Text a screen reader alone hears (an icon button's `aria-label`) may stay in sentence case, but a label that repeats a visible title matches it. A test that finds an element by its text uses the same capitalization. Markdown files keep their own rule below: their headings use sentence case.

Live updates (owner's rule, 2026-12-21): every portal page that shows data another person or process can change follows those changes while it is open, without a reload. Build on the push channel in `web/app/portal/LiveChanges.tsx`, never a new poll. A table's writes are announced by a deferred trigger that calls `portal_changed` with the row's client and a topic, which also bumps the client's live version. The page reads `liveVersion(clientId)` before its data and renders `LiveData` with its topics, which reloads the page when a hint for its topics arrives and the version differs, and checks again on reconnect, on focus and on a timer. A page whose data changes often may use a finer version endpoint with `useLiveVersion`, as the Schedule and Optimize pages do. While the user is dragging, saving or running something the page holds with `useLiveHold`. A form never overwrites what the user is typing: untouched, it takes the new values; edited, it keeps the draft, says the values changed elsewhere and offers Load Their Changes; a save over a newer change is refused. Each feature adds a browser test that a change made in the database reaches the open page within 5 seconds.

Design system (owner's rule, 2026-12-23): before making an artifact, mockup, slide or document for WaterFlex, read `project/README.md` in the [Waterflex Design System](https://claude.ai/artifact/29HD8efqTCmwn34U3yP2yx) artifact, then the notes and preview of each component you use. Take colors, type, spacing and markup from it rather than from memory. Where it and the portal's code differ, the code is right: say so, so that the design system can be corrected. An agent that cannot open the artifact starts from `web/app/globals.css` and `web/app/portal/theme.module.css`.

## Markdown

These rules apply to every `.md` file except the frozen and generated files listed at the end.

### General

- One H1 per file, on the first line. Headings use sentence case, never skip a level and have no trailing punctuation.
- One paragraph per line; do not hard-wrap prose. Put a blank line between every block: headings, paragraphs, lists, tables, code and diagrams.
- No trailing spaces. Each file ends with a single newline.
- Link repo files with relative paths and URLs as `[text](url)`, never bare. Link text names the target, never "here".

### Lists

- Bullets use `-`, never `*` or `+`. Use an ordered list only when order matters, numbered `1.`, `2.`, `3.` in sequence.
- Indent nested items, continuation lines, tables and code inside an item to the parent's text: 2 spaces under `-`, 3 under `1.`. An unindented paragraph ends the list.
- A bold lead-in is written `- **Label:** text`, with the colon inside the bold.
- Items in one list are parallel: all sentences (each ending in a period) or all fragments (no periods).

### Tables

- Every row has a leading and trailing pipe and the same number of cells.
- Align the table in the source: pad every cell to its column's widest entry so the pipes line up in every row, with one space inside each pipe. The separator row's dashes fill the column width.
- Right-align numeric columns (`---:` at full width) and left-align text columns. Left-aligned cells pad on the right and right-aligned cells pad on the left.
- When a cell changes width, realign the whole table. Keep cells ASCII so character count matches display width.
- In new tables, put a shared unit in the header, as in `p95 (s)`, rather than in every cell.
- Escape `|` inside a cell as `\|`, including inside code.
- Write a missing value as `not measured` and a value that does not apply as `n/a`. Never write `0`, `-`, `none` or a blank cell for missing data.
- Introduce a table with a sentence that says what it shows.
- Use a table for short values. Keep each aligned row within 160 characters:
  - A results table that is too wide because of its column count splits into narrower tables that each repeat the first column, the later ones introduced as "The same rows with ...:".
  - A table whose cells are sentences, or one with three columns or fewer that is too wide, becomes a list instead. Two columns become `- **First:** second.`; more columns become a bullet with the first column in bold and each other column as a labeled sub-bullet (`  - **Header:** value.`). A first-column value that is only a number keeps its column name (`Step 1`).
  - Two parallel columns (such as "WaterFlex Software owns" and "The scheduler owns") become two lists.
- No lists, line breaks or HTML inside cells.

### Diagrams

- Draw diagrams in plain ASCII inside a `text` fence: `+`, `-` and `|` for boxes, `-->` and `<--` for flow, `v` and `^` for vertical flow, and labels inline as `--201-->`. No Unicode box characters, no tabs.
- Keep diagrams within 100 columns and use the component names from the code and Compose files (`scheduler-service`, `routing-service`).
- Introduce each diagram with a sentence that says what it shows.
- Use images only for generated report figures. Give them alt text that states what the figure shows and keep their source beside them.

### Code blocks

- Every fence names a language: `powershell` for workstation commands, `sh` for Linux, CI and containers, `json`, `yaml`, `sql`, `http`, and `text` for output, logs and diagrams.
- Commands have no prompt characters (`$`, `PS>`). Placeholders look like `<run-id>`. Show command output in its own `text` block.

### Generated and frozen files

- `docs/` holds only the OpenAPI contract and the runtime, setup and integration docs, and is committed. Study reports, evidence, explainers, the Timefold audit and the vendored Timefold documentation live in the gitignored `research/` folder, which is never committed. Study scripts write their evidence to `research/evidence/`.
- Change a generated report through its generator and regenerate it; never hand-edit the output. `research/scheduler-field-validation.md` comes from `research/tools/report-field-validation.py` and `research/scheduler-algorithm-comparison-2026-09-29.md` from `research/tools/build-scheduler-algorithm-comparison.py`.
- Never edit frozen evidence: `research/timefold-audit/README.md`, `Timefold_Audit.md` and `Timefold_Second_Review.md` (byte-checked by `research/timefold-audit/remediation/verify_baseline.py`) and the vendored `research/timefold-documentation/`.
- Some docs are read by scripts. Rebuild and verify after editing them: `research/booking-experiment-explainer/report.md` and `research/scheduler-explainer/expansions.md` (their `build_report.py` and `verify_report.py`) and `research/api-load.md` (`research/president-briefing-2026-10-22/verify_report.py`).
