# Teamwork Work Tracker: project notes for Claude

Claude reads this file at the start of every session. **Keep it current:** whenever you change code, files, sheet columns, API actions or agreed behaviour, update the matching section in the same turn and add a line to "Change log".

## 1. What it is
- Static website (GitHub Pages) + Google Sheet as the database, reached through a **Google Apps Script web app** (`Code.gs`).
- Admin signs in with a password. Employees sign in with **User ID only**.
- Site: `https://nazifzee.github.io/Work_Tracker/`. Repo: `NazifZee/Work_Tracker`.
- The owner writes in broken English and prefers a **plan or mockup first** ("if anything changes, tell me first and we discuss"). Keep replies short and plain.

## 2. Rules from the owner (do not break)
1. **Do not change `index.html`** unless the owner agrees first (stated 2026-12-21). Earlier work did edit it (see section 6); other people may also have edited it.
2. Keep the site's **existing fonts, colours and buttons** (CSS variables, dark/light theme). Never import mockup colours.
3. **Main backend file = `Code.gs` in the project root.** `apps-script/Code.gs` must be an identical copy (the test compares them): after editing run
   `Copy-Item E:\Web\Work_Tracker\Code.gs E:\Web\Work_Tracker\apps-script\Code.gs -Force`
4. Any `Code.gs` change needs a **new version** deploy (Deploy > Manage deployments > pencil > New version). Say so in the reply. Do not change `Code.gs` unless needed; if it is needed, say why first.
5. Never put the admin password or full web app URLs in chat summaries beyond what is already in `config.js`.
6. After any file change, tell the user which files to upload and to press Ctrl+F5.

## 3. Files
| File | Purpose |
|---|---|
| `index.html` | All screens (`<section id=...>`) and dialogs. Sections: login, tasks, dashboard, overview, projects, people (Team access), attendance, reports. Dialogs: assign, manage-assignments, member, password-dialog, subtask-name. |
| `tracker.js` | Main app: `api()`, `refresh()`, tasks, reports, projects, team access, attendance, assignment dialogs, generic form submit handler (uses `form.dataset.action`). |
| `tracker.css` | Main styles (theme variables `--bg --panel --raised --line --accent --ok --bad --warn ...`, dark via `:root[data-theme="dark"]`). Newer blocks are appended at the end. |
| `theme.css`, `dashboard.css`, `overview.css` | Extra styling for the dashboard and overview screens. |
| `dashboard.js`, `overview.js` | Read-only admin Dashboard and Overview (manager view). They draw from the app's own `state` and never save. **Not written by Claude in this work; read them before touching.** |
| `config.js` | `window.TRACKER_CONFIG.scriptUrl` = web app URL. Old URL is kept above it as a comment. |
| `Code.gs` | Backend (main copy). |
| `apps-script/Code.gs` | Identical copy for the test and README. |
| `tests/assignments.test.cjs` | Node test with simulated Sheets data. Not run in this environment (no Node installed); reads `apps-script/Code.gs`. |
| `README.md` | Owner-facing setup guide. |
| `assets/fonts/` | Schibsted Grotesk font files. |
| `CLAUDE.md` | This file. |

## 4. Backend (`Code.gs`)
### Sheet tabs and columns
- `Users`: UserID, Name, Role, Active, SheetName, Created, **Team**, **Level** (blank = employee, `Intern` = intern), **Mentor** (comma-separated UserIDs: one or more employees train this intern). Active `-1` means deleted/archived.
- One tab per employee (`TASK_H`): Type, ID, Project, Subtask, Assigned, Due, Status, Started, Completed, Updated, Notes, TaskID, AssignedSubtasks, Removed, **DelayReason, DelayNote**, **Seen**, Holds, ReopenNote, **DayLog** (intern notes per day, JSON `{date: text}`; Notes keeps the latest). Rows: `Daily` (intern daily task: Subtask = text, Assigned = date, Started/Completed = `yyyy-MM-dd HH:mm`, Seen = intern has been told; nothing else reads these rows), `Task` (one per project round) and `Subtask` (progress per subtask per round).
- `Project List`: Type (Project / Subtask / Common), ID, Project, Subtask, **Parent**, **Phase**, **Est**.
- `UpdateLog`: Date, UserID, TaskID, Status, Pending, CurrentWork, **SubtaskID, Kind**. Status `Extra` = extra work, Status `Note` = a subtask note (Kind: Pending, Progress, Finished, Delayed).
- `Attendance`, `Config` (AdminPassword, Help, **Teams** = comma-separated custom teams).
- New columns are added automatically by `ensureHeaders_()`.

### Key rules
- **Phases:** `R&D`, `Art`, `Development` (blank = Development). Children inherit the parent's phase.
- **Nested subtasks:** parents only group; employees are assigned and tracked on **leaf** subtasks. Progress names are paths like `Parent › Child`.
- **Due date** = task `Assigned` date + subtask `Est` working days (Mon-Fri, `addWorkdays_`). No `Est` = no due date.
- **Delay reason** is required when saving a late subtask (`DELAY_REASONS`, 7 options).
- **Teams:** built-in `Art`, `Development`, `R&D` (always exist) + custom teams in Config > Teams (max 20).
- `hasEst_()` treats blank Est as none (0 is a valid estimate).

### API actions (`handle_`)
- Anyone: `login`, `state`, `logout`, `password` (admin).
- Employee (mentor): `daily/add` and `daily/delete` also work for an employee, but only for interns whose Mentor is that employee. `state_` then adds `interns` and the interns' `daily` rows (nothing else of theirs).
- Employee: `update`/`batch`, `subtask/progress`, `extra/add`, `daily/progress` (Pending / In progress / Done, saves the time), `daily/seen`.
- Admin: `attendance/list|save|delete`, `project`, `project/delete`, `common-subtask`, `common-subtask/delete`, `common-subtask/apply`, `subtask`, `subtask/rename`, `subtask/delete` (cascades), `member`, `member/team`, `member/level`, `member/mentor` (set an intern's mentor), `member/id` (change a login ID; also renames it in UpdateLog and Attendance), `daily/add`, `daily/delete`, `daily/reopen`, `daily/rename` (change a task's name; admin or mentor), `member/delete`, `access`, `team/add`, `team/delete`, `task` (assign), `assignments/update`, `task/rework`.
- `state_()` returns: tasks, progress (per leaf subtask with dates, est, due, phase, delay), assignmentTasks, users (with team), subtasks, commonSubtasks, projects, updates, extras, history, teams.

## 5. Frontend behaviour (`tracker.js`)
- **Delete project:** `project/delete` removes it from Project List and purges its Task/Subtask rows and their UpdateLog notes from every employee tab. `state_` gives the admin `leftovers` (projects on employee rows but not in Project List); the Projects page lists them with **Erase**.
- **Hold / Resume:** employee only, per project (`task/hold` {id, hold}); Task row column `Holds` = `from>to,from>` (blank to = still held; to = resume day). Working days on hold move the due dates (`dueWithHolds_`), updates are blocked while held, tasks/progress carry `holds`, `on_hold`. The Dashboard planner leaves a gap (`holdGaps`) only when everyone with open work on that project is on hold.
- **Undo finish:** admin or mentor, `daily/reopen` {user_id, id, note}: Done task goes back to In progress; column `ReopenNote` is shown to the intern and cleared when finished again.
- **Projects page:** each project is a collapsed card (click header to open); inside, 3 phase accordions (01 R&D, 02 Art team, 03 Development team); subtasks with children are clickable bars; + Sub / Edit / Delete; Expand all / Collapse all. Common subtask library has phase tabs, "Add to library" (comma-separated) and x to remove.
- **Reports > Project progress:** project > phase > employee > subtask rows (Assigned, Started, Done, Due, Est, Timing). Everything starts **collapsed**. Click a subtask for dated notes, extra work and delay reason. Project bar shows Assigned / Started / Done. Old subtasks without saved dates fall back to task dates, then last update (`fillStepDates`). Employees also get a "By day" view. The old daily/monthly report is the second tab.
- **Tasks (employee):** subtask editor shows due date; late subtasks show a required "Why is this late?" reason.
- **Team access:** Teams box (add team, Remove on custom teams); employees grouped by team in foldable groups; Team dropdown per employee (saved to `Users.Team`); "No team yet" group.
- **Edit assignments dialog:** shows only the subtasks of the employee's team phase (Art team = Art only, Development team = Development only, R&D team = R&D only). Custom team or no team = all. Already-assigned subtasks always stay visible.
- **Interns:** Team access has a **Type** dropdown per person (Employee / Intern, saved in `Users.Level`). The Dashboard has an **Employees | Interns** switch (added by `dashboard.js`, not in `index.html`); the Intern view is the same dashboard drawn from `state.daily` (each intern = one planner row, each daily task = one item due the day it was set for) and the heading changes to "Intern dashboard". The Add employee dialog has no Type field (would need `index.html`); set Type after adding.
- **Interns tab (admin menu):** added by `tracker.js` (menu button + `<section id="interns">` created in JS, `index.html` untouched; `show()` knows `interns`). One foldable card per intern with their tasks, Add daily task / Disable / Delete, and **+ Add intern** (name + login ID, creates the user with `Level: Intern`). An intern signs in with the login ID only; the ID is case-insensitive, so using the intern's name as the ID makes it a name-only login.
- **Mentors (employee trains intern):** on the Interns tab each intern card has a **Mentors** tick-list (one or more active non-intern employees; admin only; `state.users[].mentors` is an array). That employee then gets an **Interns** tab ("My interns", shown only when `state.interns` is not empty) with their interns' cards: Add daily task, and the tasks with start/finish times, notes and late reasons. They cannot change ID, disable or delete. A mentor's own "My daily tasks" card uses only their own rows (`drawDaily` filters by `user_id`).
- **Change ID:** a **Change ID** button on Team access and on the Interns cards (`openIdDialog`) changes someone's login ID, for example when an intern joins as an employee (also set Type back to Employee). Tasks, notes, history and attendance move with them; their sheet tab name does not change. Anyone signed in under the old ID must sign in again.
- **Daily task notes and late reason:** each task the intern can work on has a Notes box, Save note, and (when late = not finished by its date, or finished after it) a "Why is it late?" reason (`DELAY_REASONS`) + details. Finishing a late task needs a reason (checked on the client and in `daily/progress`). Stored in the Daily row's existing Notes / DelayReason / DelayNote columns. `daily/progress` `status` is optional (omit it to save only the note). The admin sees the note and reason on the Interns tab.
- **Intern daily tasks (no projects):** on the Interns tab or Team access, an intern's row has **Add daily task** (dialog built by `openDaily` in `tracker.js`, with recent tasks and Delete). The task goes to that one intern only. The intern sees a **My daily tasks** card at the top of their normal Tasks screen (`drawDaily`): New tag + banner + notice when the admin adds one, Start / Finish buttons that save the time, "Coming up" for future dates. Interns use the normal Attendance page like employees (nothing intern-specific).
- Fold states live in module-level Sets (`openProjects`, `reportOpened`, `teamClosed`, `openPhases`, `openSteps`) and reset on page reload.

- **Intern updates by day:** the intern's note box is for today only (`daily/progress` note = today's entry; earlier days never change). Each task is closed until clicked (`taskFolder`; on the intern screen the task in progress or today's unfinished task starts open), buttons sit inside, and each day is its own drop-down (`dayByDay`, fold state in `taskFold` / `openDays`): "Day N", date, note, or "No update" (weekends without a note are skipped). A note saved before this counts for the day it was last saved.

## 6. Where `index.html` was edited by Claude (needed by the features)
Reports tabs and Project progress card (`#rt-progress`, `#progress-card`, `#pg-*`); common-subtask library forms; Estimate and phase fields in `#subtask-name`; Team select in `#member` dialog.

## 7. Deploying / switching sheet
- Same script, new version: URL stays the same.
- A copied sheet has its own script and web app URL; put it in `config.js` (`scriptUrl`). Currently `config.js` points to the **new sheet's** web app (ends `...eYO08nwbKs/exec`); the old URL is kept as a comment.
- `SHEET_ID` at the top of `Code.gs` can point the script at another sheet (blank = the sheet the script belongs to).
- Run `setup` once in a new sheet, then type the admin password in `Config > AdminPassword > Value`.

## 8. Environment notes
- Windows, PowerShell. **No `node` or `git` on PATH** for Claude's shell (Python is available as `py`). Syntax check used so far: a bracket-balance script in the scratchpad. Nothing has been run in a browser by Claude, so say "not run" in summaries.
- Preview server launch was blocked by the permission classifier; do not retry it without asking.
- Edit tool needs the file read first; `index.html` and `config.js` have been changed on disk by the owner at times, so re-read before editing.

## 9. Open questions / known gaps
- Employee login has no password (by design).
- Custom teams have no phase of their own, so they see all subtasks. Custom phases are not built.
- No "Days to delivery" tile, project target date or delay log list (not agreed).
- Delay reason is entered only on the Tasks screen (read-only in reports).

## 10. Change log (newest first; add a line for every change)
- 2026-12-23: Intern tasks (intern, mentor, admin) are closed rows that open on click; each day's update is a drop-down inside. Files: `tracker.js`, `tracker.css`. No Code.gs change. Checked in the browser pane with sample data.
- 2026-12-23: Intern notes are kept day by day (`DayLog` column, state `daily[].days`) with a drop-down for intern, mentor and admin. Files: `Code.gs` (+ copy), `tracker.js`, `tracker.css`. Code.gs needs a new version deploy. Drop-down checked in the browser pane with sample data; saving not run.
- 2026-12-23: Rename button on intern daily tasks (`daily/rename`, admin or mentor); intern notes show one point per line on the Interns tab. Files: `Code.gs` (+ copy), `tracker.js`. Code.gs needs a new version deploy.
- 2026-12-22: Report notes (By project and By day) and intern task notes keep their line breaks, one point per line. Files: `tracker.js`, `tracker.css`.
- 2026-12-22: Fixed attendance records of different people merging (a copied sheet restarted the `nextId` counter, so RecordIDs repeated): key now includes UserID, and `nextId_()` never goes below the clock. `Code.gs` (+ copy), needs a new version deploy.
- 2026-12-22: Project delete now erases employee rows and notes (plus Erase list for earlier deleted projects); Hold / Resume per employee project with gap on the Dashboard planner; Undo finish on intern daily tasks. Files: `Code.gs` (+ copy), `tracker.js`, `dashboard.js`, `dashboard.css`, `overview.js`. Code.gs needs a new version deploy.
- 2026-12-22: Interns tab (admin and mentor) no longer says "Late": each task shows "Took N days" (finished) or "Day N" (open), counted from the task date (calendar days, both ends); "Late because" is now "Reason". Intern screen unchanged. File: `tracker.js`.
- 2026-12-21: Several mentors per intern (Mentor column holds a comma list; tick-list UI). Files: `Code.gs` (+ copy), `tracker.js`, `tracker.css`. Code.gs needs a new version deploy.
- 2026-12-21: Mentors: `Users.Mentor`, `member/mentor`, employees can add/delete daily tasks for their own interns, `state.interns`, Interns tab for mentors, Mentor dropdown. Files: `Code.gs` (+ copy), `tracker.js`. Code.gs needs a new version deploy.
- 2026-12-21: Change login ID (`member/id`, Change ID button + dialog). Files: `Code.gs` (+ copy), `tracker.js`, `tracker.css`. Code.gs needs a new version deploy.
- 2026-12-21: Intern notes + "Why is it late?" on daily tasks (`daily/progress` takes note, delay_reason, delay_note; state `daily` items carry them). Files: `Code.gs` (+ copy), `tracker.js`, `tracker.css`. Code.gs needs a new version deploy.
- 2026-12-21: Interns tab (JS-added) with Add intern dialog and per-intern task cards; fixed daily-task dialog width. Files: `tracker.js`, `tracker.css`. No Code.gs change.
- 2026-12-21: Intern daily tasks (`Daily` rows, `daily/*` actions, My daily tasks card, Add daily task dialog) and the Intern dashboard fed from them. Files: `Code.gs` (+ copy), `tracker.js`, `tracker.css`, `dashboard.js`. `index.html` untouched. Code.gs needs a new version deploy.
- 2026-12-21: Intern support: `Users.Level` column, `member/level` action, Type dropdown on Team access, Employees | Interns switch on the Dashboard (`dashboard.js`, `dashboard.css`). `index.html` untouched. Code.gs needs a new version deploy.
- 2026-12-21: Created this file. `config.js` set to the new sheet's web app URL.
- 2026-12-21: Project progress report starts fully collapsed; project cards on Projects page fold; Team groups fold.
- 2026-12-21: Custom teams (add/remove, Config > Teams); fixed missing `out.teams` in `state_`.
- 2026-12-21: Team column on Users; Edit assignments filters by the employee's team phase.
- 2026-12-10: Phases R&D/Art/Development, nested subtasks, estimates and due dates, delay reasons, notes history, Project progress report (admin and employee).
