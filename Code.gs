/**
 * Teamwork Work Tracker - Google Sheets backend (Google Apps Script web app)
 *
 * Every user, project and task lives in this Google Sheet:
 *   Users           one row per employee (User ID, Name, Active, name of their own tab)
 *   <employee tabs> one tab per employee, named after the employee - their tasks and progress
 *   Project List    ONE tab for projects, subtasks and common subtasks (Type column says which)
 *   UpdateLog       history of every progress update
 *   Config          the admin password (type it in the Value cell; it is scrambled after first login)
 *
 * Only the admin has a password. Employees sign in with their User ID only.
 */
const SHEET_ID = "";            // empty = use the sheet this script was opened from. Or paste another sheet's ID here (the long code in its link between /d/ and /edit)
const TZ = "Asia/Kolkata";
const STATUSES = ["Pending", "In progress", "Done", "Delayed"];
const ATTENDANCE_TYPES = ["Off", "First half", "Second half", "Half day", "Permission", "Work from home"];
const H = {
  Attendance: ["Date", "Day", "UserID", "Name", "Status", "Notes", "RecordID", "Hours"],
  Users: ["UserID", "Name", "Role", "Active", "SheetName", "Created", "Team", "Level", "Mentor"],   // Mentor = UserID of the employee who trains this intern
  Config: ["Setting", "Value"],
  // Type = Project | Subtask | Common; Parent = ID of the parent subtask (blank = top level);
  // Phase = R&D | Art | Development (blank = Development); Est = estimated working days (blank = none)
  "Project List": ["Type", "ID", "Project", "Subtask", "Parent", "Phase", "Est"],
  // Status "Note" rows are subtask notes: SubtaskID says which subtask, Kind is Pending | Progress | Finished | Delayed
  UpdateLog: ["Date", "UserID", "TaskID", "Status", "Pending", "CurrentWork", "SubtaskID", "Kind"],
};
const PL = "Project List";
const PHASES = ["R&D", "Art", "Development"];
const DELAY_REASONS = ["Waiting on feedback or approval", "Waiting on assets or files", "Scope or concept change", "Technical issue", "Not enough people or time", "Underestimated the work", "Other"];
const TASK_H = ["Type", "ID", "Project", "Subtask", "Assigned", "Due", "Status", "Started", "Completed", "Updated", "Notes", "TaskID", "AssignedSubtasks", "Removed", "DelayReason", "DelayNote", "Seen", "Holds", "ReopenNote", "DayLog"];
// Intern daily tasks live in the intern's own tab as Type = "Daily" rows (Subtask = the task, Started/Completed = "yyyy-MM-dd HH:mm").
// They are not projects: nothing else in this file reads Type "Daily".
function stamp_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"); }
const ensured_ = {};
function team_(v) { return clean_(v, 40); }
/** Teams you add yourself are kept as a comma-separated list in Config > Teams. Art, Development and R&D always exist. */
function customTeams_() {
  const row = read_(sheet_("Config", H.Config)).filter(function (r) { return r.Setting === "Teams"; })[0];
  return row && row.Value ? String(row.Value).split(",").map(function (t) { return t.trim(); }).filter(String) : [];
}
function saveTeams_(list) {
  const cfg = sheet_("Config", H.Config), row = read_(cfg).filter(function (r) { return r.Setting === "Teams"; })[0];
  if (row) cfg.getRange(row._row, 2).setValue(list.join(",")); else cfg.appendRow(["Teams", list.join(",")]);
}
function knownTeam_(t) { return !t || ["Art", "Development", "R&D"].indexOf(t) >= 0 || customTeams_().indexOf(t) >= 0; }
function level_(v) { return v === "Intern" ? "Intern" : ""; }   // "" = employee
/** Mentor column = comma-separated UserIDs of the employees who train this intern */
function mentorList_(v) { return String(v || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean); }
/** valid mentors = active employees who are not interns; returns the cleaned comma list, or null when one is not valid (v = array or string) */
function mentorIds_(users, v) {
  const ids = (Array.isArray(v) ? v : mentorList_(v)).map(function (x) { return clean_(x, 80); }).filter(Boolean);
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    const m = users.filter(function (r) { return r.UserID === ids[i] && r.Role === "employee" && r.Active === "1" && level_(r.Level) !== "Intern"; })[0];
    if (!m) return null;
    if (out.indexOf(m.UserID) < 0) out.push(m.UserID);
  }
  return out.slice(0, 10).join(",");
}
/* Hold periods of a project (Task row, Holds column): "from>to,from>" ; a blank "to" = still on hold. "to" is the day work resumed. */
function holds_(v) { return String(v || "").split(",").map(function (x) { const p = x.split(">"); return { from: p[0] || "", to: p[1] || "" }; }).filter(function (h) { return h.from; }); }
function holdText_(list) { return list.map(function (h) { return h.from + ">" + h.to; }).join(","); }
function onHold_(task) { return task.Status !== "Done" && holds_(task.Holds).some(function (h) { return !h.to; }); }
/** Mon-Fri days from `from` (counted) to `to` (not counted) */
function workdaysBetween_(from, to) {
  const d = new Date(from + "T00:00:00Z"), end = new Date(to + "T00:00:00Z");
  let n = 0;
  for (let i = 0; d < end && i < 2000; i++) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; d.setUTCDate(d.getUTCDate() + 1); }
  return n;
}
/** hold days are not counted as late: a hold that began on or before the due date moves the due date forward */
function dueWithHolds_(due, task, today) {
  const end = task.Status === "Done" ? (task.Completed || today) : today;
  holds_(task.Holds).forEach(function (h) { if (due && h.from <= due) due = addWorkdays_(due, workdaysBetween_(h.from, h.to || end)); });
  return due;
}
/** removes one project's task and subtask rows, and their notes, from every employee tab; returns how many rows went */
function purgeProject_(users, name) {
  const key = lc_(name), ss = ss_(), logSh = sheet_("UpdateLog", H.UpdateLog), log = read_(logSh), gone = [];
  let count = 0;
  users.filter(function (u) { return u.Role === "employee"; }).forEach(function (u) {
    const sh = ss.getSheetByName(u.SheetName);
    if (!sh) return;
    const del = read_(sh).filter(function (r) { return (r.Type === "Task" || r.Type === "Subtask") && lc_(r.Project) === key; });
    if (!del.length) return;
    const ids = del.filter(function (r) { return r.Type === "Task"; }).map(function (r) { return r.ID; });
    log.forEach(function (r) { if (r.UserID === u.UserID && r.TaskID && ids.indexOf(r.TaskID) >= 0) gone.push(r); });
    deleteRows_(sh, del);
    count += del.length;
  });
  if (gone.length) deleteRows_(logSh, gone);
  return count;
}
function hasEst_(v) { return v !== undefined && v !== null && String(v) !== ""; }
function phase_(v) { return PHASES.indexOf(v) >= 0 ? v : "Development"; }
/** adds any missing column headers to an existing tab (older sheets get the new columns automatically) */
function ensureHeaders_(sh, headers) {
  const key = sh.getName();
  if (ensured_[key]) return;
  ensured_[key] = true;
  const cur = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), headers.length)).getValues()[0];
  headers.forEach(function (h, i) {
    if (String(cur[i]) === h) return;
    sh.getRange(1, i + 1).setValue(h).setFontWeight("bold");
    if (!cur[i]) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat("@");
  });
}
/** date `n` working days (Mon-Fri) after `str` (YYYY-MM-DD); "" when the date is unknown */
function addWorkdays_(str, n) {
  const p = String(str || "").split("-").map(Number);
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return "";
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  let left = Math.max(0, Number(n) || 0);
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d.toISOString().slice(0, 10);
}
const SESSION_SECONDS = 21600; // 6 hours (Apps Script cache maximum)

/* ------------------------------------------------------------------ */
/* Run this ONCE from the editor (select "setup" > Run) to authorize and create the tabs. */
function setup() {
  Object.keys(H).forEach(function (n) { sheet_(n, H[n]); });
  const cfg = sheet_("Config", H.Config);
  const rows = read_(cfg);
  if (!rows.some(function (r) { return r.Setting === "AdminPassword"; })) cfg.appendRow(["AdminPassword", ""]);
  if (!rows.some(function (r) { return r.Setting === "Help"; })) {
    cfg.appendRow(["Help", "Type your admin password (10+ characters) in the Value cell next to AdminPassword. It is scrambled automatically the first time you sign in. To change it later, type a new one here."]);
  }
  migrateOld_();
  return "Setup complete. Now type the admin password in Config > AdminPassword > Value.";
}

/** Copies data from the old separate tabs (Projects / Subtasks / CommonSubtasks) into "Project List" once. */
function migrateOld_() {
  const ss = ss_(), pl = sheet_(PL, H[PL]);
  if (read_(pl).length) return;
  const old = function (name, firstHeader) {
    const sh = ss.getSheetByName(name);
    return sh && sh.getLastRow() > 1 && String(sh.getRange(1, 1).getValue()) === firstHeader ? read_(sh) : [];
  };
  old("Projects", "Project").forEach(function (r) { append_(pl, H[PL], { Type: "Project", Project: r.Project }); });
  old("Subtasks", "SubtaskID").forEach(function (r) { append_(pl, H[PL], { Type: "Subtask", ID: r.SubtaskID, Project: r.Project, Subtask: r.Name }); });
  old("CommonSubtasks", "Name").forEach(function (r) { append_(pl, H[PL], { Type: "Common", Subtask: r.Name }); });
}

function doGet() {
  return out_({ ok: true, service: "Teamwork Work Tracker", note: "Use the website to sign in." });
}

function doPost(e) {
  let result;
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const action = String(req.action || "");
    if (action !== "state") { lock.waitLock(25000); locked = true; }
    const data = req.data && typeof req.data === "object" && !Array.isArray(req.data) ? req.data : {};
    result = handle_(action, data, String(req.token || ""));
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    result = fail_(String(err && err.message).indexOf("lock") >= 0 ? "Server is busy. Try again." : "Something went wrong. Try again.", 500);
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (x) { /* ignore */ } }
  }
  return out_(result);
}

/* ---------------------------- helpers ---------------------------- */
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function fail_(msg, status) { return { error: msg, status: status || 400 }; }
function ok_(data) { return { data: data || {} }; }
function ss_() {
  if (SHEET_ID) return SpreadsheetApp.openById(SHEET_ID);   // a sheet ID here wins (use it to point at ANOTHER sheet)
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  throw new Error("Set SHEET_ID at the top of Code.gs (or create the script from the sheet).");
}
function today_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"); }
function str_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, "yyyy-MM-dd") : (v === null || v === undefined ? "" : String(v)); }
function clean_(v, max) { return typeof v === "string" ? v.trim().slice(0, max) : ""; }
function lc_(v) { return String(v || "").toLowerCase(); }

function sheet_(name, headers) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat("@"); // keep everything as plain text
  }
  if (H[name]) ensureHeaders_(sh, H[name]);
  return sh;
}
// intern notes by day: {"yyyy-MM-dd": "text"}. A note saved before this existed counts for the day it was last saved.
function dayLog_(row) {
  if (row.DayLog) { try { return JSON.parse(row.DayLog) || {}; } catch (e) { return {}; } }
  const log = {};
  if (row.Notes) log[row.Updated || row.Assigned] = row.Notes;
  return log;
}
function read_(sh) {
  const last = sh.getLastRow(), cols = sh.getLastColumn();
  if (last < 2 || cols < 1) return [];
  const vals = sh.getRange(1, 1, last, cols).getValues();
  const head = vals[0].map(str_);
  return vals.slice(1).map(function (r, i) {
    const o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = str_(r[j]); });
    return o;
  }).filter(function (o) { return head.some(function (h) { return o[h] !== ""; }); });
}
function put_(sh, headers, o) { sh.getRange(o._row, 1, 1, headers.length).setValues([headers.map(function (h) { return o[h] === undefined ? "" : o[h]; })]); }
function append_(sh, headers, o) { sh.appendRow(headers.map(function (h) { return o[h] === undefined ? "" : o[h]; })); }
function deleteRows_(sh, rows) { rows.map(function (r) { return r._row; }).sort(function (a, b) { return b - a; }).forEach(function (n) { sh.deleteRow(n); }); }
function nextId_() {
  const p = PropertiesService.getScriptProperties();
  // a copied sheet starts this counter again, so also go by the clock (seconds since 2025, under 10 digits): old numbers are never reused
  const n = Math.max(Number(p.getProperty("nextId") || "0") + 1, Math.floor((Date.now() - Date.UTC(2025, 0, 1)) / 1000));
  p.setProperty("nextId", String(n));
  return n;
}
function tabName_(base, id) {
  const taken = ss_().getSheets().map(function (s) { return lc_(s.getName()); });
  const reserved = Object.keys(H).map(lc_).concat(["projects", "subtasks", "commonsubtasks"]);
  let tab = String(base || "").replace(/[\[\]\*\?:\/\\]/g, "-").trim().slice(0, 60) || id;
  if (taken.indexOf(lc_(tab)) >= 0 || reserved.indexOf(lc_(tab)) >= 0) tab = (tab + " (" + id + ")").slice(0, 95);
  let n = 2, candidate = tab;
  while (taken.indexOf(lc_(candidate)) >= 0) candidate = tab + " " + (n++);
  return candidate;
}
function throttle_(key, max) {
  const c = CacheService.getScriptCache();
  const n = Number(c.get(key) || 0);
  if (n >= max) return false;
  c.put(key, String(n + 1), 60);
  return true;
}
function hex_(bytes) { return bytes.map(function (b) { return ("0" + (b & 255).toString(16)).slice(-2); }).join(""); }
function hash_(pw, salt) {
  salt = salt || Utilities.getUuid().replace(/-/g, "");
  return "sha256:" + salt + ":" + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + pw, Utilities.Charset.UTF_8));
}
function adminRow_() {
  const cfg = sheet_("Config", H.Config);
  let row = read_(cfg).filter(function (r) { return r.Setting === "AdminPassword"; })[0];
  if (!row) { cfg.appendRow(["AdminPassword", ""]); row = read_(cfg).filter(function (r) { return r.Setting === "AdminPassword"; })[0]; }
  return { cfg: cfg, row: row };
}
/** returns true / false / "unset" */
function checkAdmin_(pw) {
  const a = adminRow_(), stored = a.row.Value;
  if (!stored) return "unset";
  if (stored.indexOf("sha256:") === 0) return hash_(pw, stored.split(":")[1]) === stored;
  if (pw === stored) { a.cfg.getRange(a.row._row, 2).setValue(hash_(pw)); return true; } // scramble the typed password
  return false;
}
function userSheet_(u) {
  let sh = ss_().getSheetByName(u.SheetName);
  if (!sh) sh = sheet_(u.SheetName, TASK_H);
  ensureHeaders_(sh, TASK_H);   // older tabs get any new column headers
  return sh;
}
// Blank means a legacy assignment: retain its original all-subtasks behavior.
function assignedSubtask_(task, id) {
  return !task.AssignedSubtasks || JSON.parse(task.AssignedSubtasks).map(String).indexOf(String(id)) >= 0;
}
/** id of the first (oldest) round of a project in one employee tab */
function firstTaskId_(rows, project) {
  const ids = rows.filter(function (r) { return r.Type === "Task" && lc_(r.Project) === lc_(project); }).map(function (r) { return Number(r.ID); });
  return ids.length ? String(Math.min.apply(null, ids)) : "";
}
/** key that ties a subtask progress row to one subtask AND one round of the project */
function subKey_(rows, r) { return r.ID + "|" + (r.TaskID || firstTaskId_(rows, r.Project)); }

/* ------------------------------ api ------------------------------ */
function login_(d) {
  const id = lc_(clean_(d.id, 40));
  const pw = typeof d.password === "string" && d.password.length <= 200 ? d.password : "";
  if (!id) return fail_("Enter your user ID.", 400);
  if (!throttle_("a_all", 60) || !throttle_("a_" + id.replace(/[^a-z0-9._-]/g, "_"), 12)) return fail_("Too many attempts. Try again in one minute.", 429);
  let sid;
  if (id === "admin") {
    const good = checkAdmin_(pw);
    if (good === "unset") return fail_("Admin password is not set. Open the Config tab in your sheet and type it next to AdminPassword.", 401);
    if (!good) return fail_("Invalid user ID or password.", 401);
    sid = "admin";
  } else {
    const u = read_(sheet_("Users", H.Users)).filter(function (r) { return r.UserID === id && r.Role === "employee" && r.Active === "1"; })[0];
    if (!u) return fail_("Invalid user ID.", 401);
    sid = u.UserID;
  }
  const token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
  const cache = CacheService.getScriptCache();
  cache.put("s_" + token, sid, SESSION_SECONDS);
  cache.remove("a_" + id.replace(/[^a-z0-9._-]/g, "_"));
  return ok_({ token: token });
}

function me_(sid) {
  if (sid === "admin") return { id: "admin", name: "Administrator", role: "admin" };
  const u = read_(sheet_("Users", H.Users)).filter(function (r) { return r.UserID === sid && r.Role === "employee" && r.Active === "1"; })[0];
  return u ? { id: u.UserID, name: u.Name, role: "employee", SheetName: u.SheetName, level: level_(u.Level) } : null;
}

function handle_(action, d, token) {
  if (action === "login") return login_(d);
  const cache = CacheService.getScriptCache();
  const sid = token ? cache.get("s_" + token) : null;
  const me = sid ? me_(sid) : null;
  if (!me) return fail_("Sign in to continue.", 401);
  const admin = me.role === "admin";
  const today = today_();

  if (action === "state") return ok_(state_(me, today));
  if (action === "logout") { cache.remove("s_" + token); return ok_(); }
  if (action === "password") {
    if (!admin) return fail_("Employees sign in with their user ID only. There is no password to change.", 403);
    const current = typeof d.current === "string" ? d.current : "";
    if (checkAdmin_(current) !== true) return fail_("Current password is incorrect.", 400);
    const pw = typeof d.password === "string" ? d.password : "";
    if (pw.length < 10 || pw.length > 200) return fail_("Enter a new password of 10 to 200 characters.", 400);
    const a = adminRow_();
    a.cfg.getRange(a.row._row, 2).setValue(hash_(pw));
    return ok_();
  }

  /* ---------- employee actions ---------- */
  if (action === "update" || action === "batch") {
    if (admin) return fail_("Only employees can update their task progress.", 403);
    const list = action === "batch" ? d.updates : [d];
    if (!Array.isArray(list) || !list.length || list.length > 200) return fail_("Check the selected task updates.", 400);
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it || typeof it !== "object" || !/^\d{1,9}$/.test(String(it.id)) || STATUSES.indexOf(it.status) < 0 ||
          typeof it.note !== "string" || it.note.length > 3000 ||
          (it.pending !== undefined && (typeof it.pending !== "string" || it.pending.length > 3000))) return fail_("Check the selected task updates.", 400);
      if (it.project !== undefined) return fail_("Project changes are unavailable in task updates.", 403);
    }
    const sh = userSheet_(me), rows = read_(sh);
    const targets = list.map(function (it) {
      return rows.filter(function (r) { return r.Type === "Task" && r.ID === String(Number(it.id)); })[0];
    });
    if (targets.some(function (t) { return !t || t.Removed === "1"; })) return fail_("One or more tasks are unavailable.", 404);
    if (targets.some(onHold_)) return fail_("This project is on hold. Press Resume first.", 400);
    const log = sheet_("UpdateLog", H.UpdateLog);
    list.forEach(function (it, i) {
      const t = targets[i], pending = (it.pending || "").trim(), note = it.note.trim();
      t.Status = it.status;
      t.Notes = [pending ? "Pending: " + pending : "", note].filter(Boolean).join("\n");
      t.Updated = today;
      if (it.status === "In progress" || it.status === "Done") t.Started = t.Started || today;
      t.Completed = it.status === "Done" ? (t.Completed || today) : "";
      put_(sh, TASK_H, t);
      append_(log, H.UpdateLog, { Date: today, UserID: me.id, TaskID: t.ID, Status: it.status, Pending: pending, CurrentWork: note });
    });
    return ok_();
  }

  if (action === "subtask/progress") {
    if (admin) return fail_("Only employees can update subtask progress.", 403);
    const status = clean_(d.status, 20);
    if (STATUSES.indexOf(status) < 0) return fail_("Choose a status.", 400);
    if (!/^\d{1,9}$/.test(String(d.id)) || !/^\d{1,9}$/.test(String(d.task_id))) return fail_("Subtask unavailable.", 404);
    const sub0 = read_(sheet_(PL, H[PL])).filter(function (r) { return r.Type === "Subtask" && r.ID === String(Number(d.id)); })[0];
    const sub = sub0 && { SubtaskID: sub0.ID, Project: sub0.Project, Name: sub0.Subtask, Est: sub0.Est };
    const sh = userSheet_(me), rows = read_(sh);
    const task = rows.filter(function (r) { return r.Type === "Task" && r.ID === String(Number(d.task_id)); })[0];
    if (!sub || !task || task.Removed === "1" || lc_(task.Project) !== lc_(sub.Project) || !assignedSubtask_(task, sub.SubtaskID)) return fail_("Subtask unavailable.", 404);
    if (onHold_(task)) return fail_("This project is on hold. Press Resume first.", 400);
    const prev = rows.filter(function (r) { return r.Type === "Subtask" && subKey_(rows, r) === sub.SubtaskID + "|" + task.ID; })[0];
    // timing: due date = assigned date + estimate (working days); a reason is needed when the work runs past it
    const due = hasEst_(sub.Est) && task.Assigned ? dueWithHolds_(addWorkdays_(task.Assigned, sub.Est), task, (prev && prev.Completed) || today) : "";
    const doneOn = status === "Done" ? ((prev && prev.Completed) || today) : "";
    const isLate = !!due && status !== "Pending" && (status === "Done" ? doneOn : today) > due;
    const reason = typeof d.delay_reason === "string" && DELAY_REASONS.indexOf(d.delay_reason) >= 0 ? d.delay_reason : "";
    const reasonNow = reason || (prev && prev.DelayReason) || "";
    if (isLate && !reasonNow) return fail_("This subtask is past its due date (" + due + "). Pick a reason for the delay.", 400);
    const note = clean_(d.note, 3000);
    const rec = { Type: "Subtask", ID: sub.SubtaskID, Project: sub.Project, Subtask: sub.Name, Assigned: task.Assigned, Due: due, Status: status, Updated: today,
      Started: (prev && prev.Started) || (status !== "Pending" ? today : ""), Completed: doneOn, Notes: note, TaskID: task.ID,
      DelayReason: reasonNow, DelayNote: typeof d.delay_note === "string" ? clean_(d.delay_note, 300) : ((prev && prev.DelayNote) || "") };
    if (prev) { rec._row = prev._row; put_(sh, TASK_H, rec); } else append_(sh, TASK_H, rec);
    // history: one log line for every note that is new or changed since the last save
    const parseNotes = function (s) { try { const o = JSON.parse(String(s || "").replace(/^Work notes: /, "")); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } };
    const was = parseNotes(prev && prev.Notes), now = parseNotes(note), kinds = { "Pending": "Pending", "In progress": "Progress", "Finish task": "Finished", "Delayed": "Delayed" };
    const logSh = sheet_("UpdateLog", H.UpdateLog);
    let finished = false;
    Object.keys(kinds).forEach(function (k) {
      const text = typeof now[k] === "string" ? now[k].trim() : "";
      if (!text || text === String(was[k] || "").trim()) return;
      if (kinds[k] === "Finished") finished = true;
      append_(logSh, H.UpdateLog, { Date: today, UserID: me.id, TaskID: task.ID, Status: "Note", CurrentWork: text, SubtaskID: sub.SubtaskID, Kind: kinds[k] });
    });
    if (status === "Done" && !finished && !(prev && prev.Status === "Done")) append_(logSh, H.UpdateLog, { Date: today, UserID: me.id, TaskID: task.ID, Status: "Note", CurrentWork: "Marked done", SubtaskID: sub.SubtaskID, Kind: "Finished" });
    task.Updated = today;
    if (status !== "Pending" && task.Status === "Pending") {
      task.Status = "In progress";
      task.Started = task.Started || today;
    }
    put_(sh, TASK_H, task);
    return ok_();
  }

  if (action === "task/hold") {
    // the employee puts one of their projects on hold (other work came in) or resumes it
    if (admin) return fail_("Only employees can put their work on hold.", 403);
    const sh = userSheet_(me);
    const t = read_(sh).filter(function (r) { return r.Type === "Task" && r.ID === String(Number(d.id)) && r.Removed !== "1"; })[0];
    if (!t) return fail_("Project unavailable.", 404);
    if (t.Status === "Done") return fail_("This project is already done.", 400);
    const list = holds_(t.Holds), last = list[list.length - 1], open = last && !last.to;
    if (d.hold === true) {
      if (open) return fail_("It is already on hold.", 400);
      if (last && last.to === today) last.to = ""; else list.push({ from: today, to: "" });
    } else {
      if (!open) return fail_("It is not on hold.", 400);
      if (last.from === today) list.pop(); else last.to = today;
    }
    t.Holds = holdText_(list); t.Updated = today; put_(sh, TASK_H, t);
    return ok_();
  }

  if (action === "daily/progress" || action === "daily/seen") {
    if (admin) return fail_("Only employees can update their daily tasks.", 403);
    const sh = userSheet_(me), rows = read_(sh).filter(function (r) { return r.Type === "Daily" && r.Removed !== "1"; });
    if (action === "daily/seen") {
      rows.filter(function (r) { return r.Seen !== "1"; }).forEach(function (r) { r.Seen = "1"; put_(sh, TASK_H, r); });
      return ok_();
    }
    const t = rows.filter(function (r) { return r.ID === String(Number(d.id)); })[0];
    if (!t) return fail_("Daily task unavailable.", 404);
    // status is optional: leaving it out only saves the note / late reason
    const asked = clean_(d.status, 20);
    if (asked && ["Pending", "In progress", "Done"].indexOf(asked) < 0) return fail_("Choose Pending, In progress or Done.", 400);
    const status = asked || (STATUSES.indexOf(t.Status) >= 0 ? t.Status : "Pending");
    const now = stamp_();
    const started = status === "Pending" ? "" : (t.Started || now);
    const completed = status === "Done" ? (t.Status === "Done" && t.Completed ? t.Completed : now) : "";
    // late = not finished by the day it was set for; a reason is needed to finish a late task
    const late = !!t.Assigned && (status === "Done" ? completed.slice(0, 10) > t.Assigned : today > t.Assigned);
    const reason = typeof d.delay_reason === "string" && DELAY_REASONS.indexOf(d.delay_reason) >= 0 ? d.delay_reason : (t.DelayReason || "");
    if (status === "Done" && late && !reason) return fail_("This task is past its date (" + t.Assigned + "). Pick a reason for the delay.", 400);
    const log = dayLog_(t);   // read before Updated changes
    if (typeof d.note === "string") {
      // the note sent is today's entry; earlier days are never changed
      const note = clean_(d.note, 1000);
      if (note) log[today] = note; else delete log[today];
      const json = JSON.stringify(log), dates = Object.keys(log).sort();
      if (json.length > 45000) return fail_("This task has too many notes. Ask for a new task to be added.", 400);
      t.DayLog = json;
      t.Notes = dates.length ? log[dates[dates.length - 1]] : "";
    }
    t.Status = status; t.Started = started; t.Completed = completed; t.Updated = today; t.Seen = "1";
    if (status === "Done") t.ReopenNote = "";
    t.DelayReason = reason;
    if (typeof d.delay_note === "string") t.DelayNote = clean_(d.delay_note, 300);
    put_(sh, TASK_H, t);
    return ok_();
  }

  if (action === "extra/add") {
    if (admin) return fail_("Only employees can add extra work.", 403);
    const note = clean_(d.note, 3000);
    if (!note) return fail_("Describe the extra work you did.", 400);
    const date = typeof d.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.date <= today ? d.date : today;
    append_(sheet_("UpdateLog", H.UpdateLog), H.UpdateLog, { Date: date, UserID: me.id, TaskID: "", Status: "Extra", Pending: "", CurrentWork: note });
    return ok_();
  }

  if (action === "daily/add" || action === "daily/delete" || action === "daily/reopen" || action === "daily/rename") {
    // the admin can set a daily task for any intern; an employee only for the interns they mentor
    const u = read_(sheet_("Users", H.Users)).filter(function (r) { return r.UserID === clean_(d.user_id, 80) && r.Role === "employee" && Number(r.Active) >= 0; })[0];
    if (!u || (!admin && (mentorList_(u.Mentor).indexOf(me.id) < 0 || level_(u.Level) !== "Intern"))) return fail_("Employee unavailable.", 404);
    const sh = userSheet_(u);
    if (action === "daily/reopen") {
      // undo "finished": the work was not really done or needs changes
      const t = read_(sh).filter(function (r) { return r.Type === "Daily" && r.ID === String(Number(d.id)) && r.Removed !== "1"; })[0];
      if (!t) return fail_("Daily task unavailable.", 404);
      if (t.Status !== "Done") return fail_("Only a finished task can be undone.", 400);
      t.DayLog = JSON.stringify(dayLog_(t));
      t.Status = "In progress"; t.Completed = ""; t.ReopenNote = clean_(d.note, 300) || "Please check this again."; t.Updated = today;
      put_(sh, TASK_H, t); return ok_();
    }
    if (action === "daily/rename") {
      const t = read_(sh).filter(function (r) { return r.Type === "Daily" && r.ID === String(Number(d.id)) && r.Removed !== "1"; })[0];
      if (!t) return fail_("Daily task unavailable.", 404);
      const name = clean_(d.title, 200);
      if (!name) return fail_("Enter the task.", 400);
      t.Subtask = name; put_(sh, TASK_H, t); return ok_();
    }
    if (action === "daily/delete") {
      const t = read_(sh).filter(function (r) { return r.Type === "Daily" && r.ID === String(Number(d.id)) && r.Removed !== "1"; })[0];
      if (!t) return fail_("Daily task unavailable.", 404);
      t.Removed = "1"; put_(sh, TASK_H, t); return ok_();
    }
    if (u.Active !== "1" || level_(u.Level) !== "Intern") return fail_("Daily tasks are for active interns. Set this person's Type to Intern on Team access first.", 400);
    const title = clean_(d.title, 200);
    if (!title) return fail_("Enter the task.", 400);
    const date = typeof d.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : today;
    append_(sh, TASK_H, { Type: "Daily", ID: String(nextId_()), Subtask: title, Assigned: date, Status: "Pending", Updated: today, Seen: "" });
    return ok_();
  }

  /* ---------- admin only ---------- */
  if (!admin) return fail_("Administrator access required.", 403);
  const plSh = sheet_(PL, H[PL]);
  const usersSh = sheet_("Users", H.Users);
  const rowsOf_ = function (type) { return read_(plSh).filter(function (r) { return r.Type === type; }); };
  const findProject = function (name) { return rowsOf_("Project").filter(function (r) { return lc_(r.Project) === lc_(name); })[0]; };

  switch (action) {
    case "attendance/list":
    case "attendance/save":
    case "attendance/delete":
      return attendance_(action, d, usersSh);

    case "project": {
      const name = clean_(d.name, 100);
      if (!name) return fail_("Enter a project name.", 400);
      if (lc_(name) === "others") return fail_("\"Others\" is built in: employees add extra work from their own screen.", 400);
      if (findProject(name)) return fail_("That project already exists.", 409);
      append_(plSh, H[PL], { Type: "Project", Project: name });
      return ok_();
    }
    case "project/delete": {
      // also erases it from the employee tabs; works for a project deleted earlier whose rows are still there
      const name = clean_(d.name, 100);
      if (!name || lc_(name) === "others") return fail_("Project unavailable.", 404);
      const p = findProject(name);
      const erased = purgeProject_(read_(usersSh), name);
      if (!p && !erased) return fail_("Project unavailable.", 404);
      if (p) deleteRows_(plSh, [p].concat(rowsOf_("Subtask").filter(function (r) { return lc_(r.Project) === lc_(p.Project); })));
      return ok_();
    }
    case "common-subtask": {
      // one or several names (separated by commas or new lines) go into the library of one phase
      const phase = phase_(d.phase);
      const names = String(d.name || "").split(/[,\n]/).map(function (n) { return clean_(n, 100); }).filter(Boolean).slice(0, 30);
      if (!names.length) return fail_("Enter a common subtask name.", 400);
      const have = rowsOf_("Common").filter(function (r) { return phase_(r.Phase) === phase; }).map(function (r) { return lc_(r.Subtask); });
      let added = 0;
      names.forEach(function (n) {
        if (have.indexOf(lc_(n)) >= 0) return;
        have.push(lc_(n));
        append_(plSh, H[PL], { Type: "Common", Subtask: n, Phase: phase }); added++;
      });
      if (!added) return fail_(names.length > 1 ? "Those common subtasks already exist in this phase." : "That common subtask already exists in this phase.", 409);
      return ok_({ added: added, skipped: names.length - added });
    }
    case "common-subtask/delete": {
      const phase = phase_(d.phase), name = clean_(d.name, 100);
      const c = rowsOf_("Common").filter(function (r) { return phase_(r.Phase) === phase && lc_(r.Subtask) === lc_(name); })[0];
      if (!c) return fail_("Common subtask unavailable.", 404);
      deleteRows_(plSh, [c]);
      return ok_();
    }
    case "common-subtask/apply": {
      const okList = function (l) { return Array.isArray(l) && l.length > 0 && l.length <= 200 && l.every(function (x) { return typeof x === "string"; }); };
      if (!okList(d.projects) || !okList(d.subtasks)) return fail_("Select at least one project and one common subtask.", 400);
      const phase = phase_(d.phase);
      const projects = d.projects.map(function (n) { const p = findProject(n); return p && p.Project; });
      const commons = rowsOf_("Common").filter(function (r) { return phase_(r.Phase) === phase; });
      const names = d.subtasks.map(function (n) { const c = commons.filter(function (r) { return lc_(r.Subtask) === lc_(n); })[0]; return c && c.Subtask; });
      if (projects.some(function (p) { return !p; }) || names.some(function (n) { return !n; })) return fail_("A selected project or common subtask is unavailable.", 400);
      const existing = rowsOf_("Subtask");
      let added = 0;
      projects.filter(function (p, i) { return projects.indexOf(p) === i; }).forEach(function (p) {
        names.filter(function (n, i) { return names.indexOf(n) === i; }).forEach(function (n) {
          if (existing.some(function (r) { return lc_(r.Project) === lc_(p) && lc_(r.Subtask) === lc_(n) && !r.Parent && phase_(r.Phase) === phase; })) return;
          const rec = { Type: "Subtask", ID: String(nextId_()), Project: p, Subtask: n, Phase: phase };
          append_(plSh, H[PL], rec); existing.push(rec); added++;
        });
      });
      return ok_({ added: added });
    }
    case "subtask": case "subtask/rename": case "subtask/delete": {
      const id = /^\d{1,9}$/.test(String(d.id)) ? String(Number(d.id)) : "";
      const all = rowsOf_("Subtask");
      if (action === "subtask/delete") {
        const s = all.filter(function (r) { return r.ID === id; })[0];
        if (!s) return fail_("Subtask unavailable.", 404);
        const doomed = [s];   // a subtask takes all of its nested subtasks with it
        for (let i = 0; i < doomed.length; i++) all.forEach(function (r) { if (r.Parent === doomed[i].ID && doomed.indexOf(r) < 0) doomed.push(r); });
        deleteRows_(plSh, doomed);
        return ok_();
      }
      const name = clean_(d.name, 100);
      if (!name) return fail_("Enter a subtask name.", 400);
      let project, current, parent = "", phase = phase_(d.phase);
      const estText = d.est === undefined || d.est === null ? "" : String(d.est).trim();
      if (estText !== "" && !/^\d{1,3}$/.test(estText)) return fail_("Estimate must be a whole number of days (0-999), or blank.", 400);
      if (action === "subtask/rename") {
        current = all.filter(function (r) { return r.ID === id; })[0];
        project = current && current.Project;
        parent = current ? current.Parent : "";
        phase = current ? phase_(current.Phase) : phase;
      } else {
        const p = findProject(clean_(d.project, 100));
        project = p && p.Project;
        if (d.parent !== undefined && String(d.parent) !== "") {
          const par = /^\d{1,9}$/.test(String(d.parent)) && all.filter(function (r) { return r.ID === String(Number(d.parent)); })[0];
          if (!par || lc_(par.Project) !== lc_(project)) return fail_("Parent subtask unavailable.", 404);
          parent = par.ID;
          phase = phase_(par.Phase);   // a nested subtask always stays in its parent's phase
        }
      }
      if (!project) return fail_("Project or subtask unavailable.", 404);
      if (all.some(function (r) { return lc_(r.Project) === lc_(project) && lc_(r.Subtask) === lc_(name) && (r.Parent || "") === parent && phase_(r.Phase) === phase && r.ID !== id; })) return fail_("That subtask already exists here.", 409);
      if (current) { current.Subtask = name; if (d.est !== undefined) current.Est = estText; put_(plSh, H[PL], current); }
      else append_(plSh, H[PL], { Type: "Subtask", ID: String(nextId_()), Project: project, Subtask: name, Parent: parent, Phase: phase, Est: estText });
      return ok_();
    }
    case "member": {
      const id = lc_(clean_(d.id, 40)), name = clean_(d.name, 100);
      if (!/^[a-z0-9._-]{3,40}$/.test(id) || id === "admin" || !name) return fail_("Enter a valid user ID (3-40 letters, numbers . _ -) and a name.", 400);
      if (read_(usersSh).some(function (r) { return lc_(r.UserID) === id; })) return fail_("That user ID already exists.", 409);
      const tab = tabName_(name, id);
      sheet_(tab, TASK_H);                       // <- the employee's own sheet tab
      append_(usersSh, H.Users, { UserID: id, Name: name, Role: "employee", Active: "1", SheetName: tab, Created: today, Team: team_(d.team), Level: level_(d.level) });
      return ok_();
    }
    case "member/team": {
      const u = read_(usersSh).filter(function (r) { return r.UserID === clean_(d.id, 80) && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      if (!knownTeam_(team_(d.team))) return fail_("Unknown team.", 400);
      u.Team = team_(d.team); put_(usersSh, H.Users, u); return ok_();
    }
    case "member/mentor": {
      const all = read_(usersSh);
      const u = all.filter(function (r) { return r.UserID === clean_(d.id, 80) && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      if (level_(u.Level) !== "Intern") return fail_("Only interns have a mentor. Set Type to Intern first.", 400);
      const mentor = mentorIds_(all, d.mentor);
      if (mentor === null) return fail_("Choose active employees as mentors.", 400);
      u.Mentor = mentor; put_(usersSh, H.Users, u); return ok_();
    }
    case "member/id": {
      // change a person's login ID (for example when an intern joins as an employee). Their tab, tasks and history stay with them.
      const oldId = clean_(d.id, 80), newId = lc_(clean_(d.new_id, 40));
      const all = read_(usersSh);
      const u = all.filter(function (r) { return r.UserID === oldId && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      if (!/^[a-z0-9._-]{3,40}$/.test(newId) || newId === "admin") return fail_("Enter a valid login ID (3-40 letters, numbers . _ -).", 400);
      if (newId === lc_(oldId)) return fail_("That is already the login ID.", 400);
      if (all.some(function (r) { return lc_(r.UserID) === newId; })) return fail_("That login ID is already used.", 409);
      u.UserID = newId; put_(usersSh, H.Users, u);
      const logSh = sheet_("UpdateLog", H.UpdateLog);
      read_(logSh).filter(function (r) { return r.UserID === oldId; }).forEach(function (r) { r.UserID = newId; put_(logSh, H.UpdateLog, r); });
      const attendance = ss_().getSheetByName("Attendance");
      if (attendance) read_(attendance).filter(function (r) { return r.UserID === oldId; }).forEach(function (r) { r.UserID = newId; put_(attendance, H.Attendance, r); });
      return ok_();
    }
    case "member/level": {
      const u = read_(usersSh).filter(function (r) { return r.UserID === clean_(d.id, 80) && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      u.Level = level_(d.level); put_(usersSh, H.Users, u); return ok_();
    }
    case "team/add": {
      const name = team_(d.name), list = customTeams_();
      if (!name || name.indexOf(",") >= 0) return fail_("Enter a team name (no commas).", 400);
      if (["Art", "Development", "R&D"].concat(list).some(function (t) { return lc_(t) === lc_(name); })) return fail_("That team already exists.", 409);
      if (list.length >= 20) return fail_("You can add up to 20 teams.", 400);
      list.push(name); saveTeams_(list); return ok_();
    }
    case "team/delete": {
      const name = team_(d.name);
      saveTeams_(customTeams_().filter(function (t) { return t !== name; }));
      read_(usersSh).forEach(function (r) { if (r.Team === name) { r.Team = ""; put_(usersSh, H.Users, r); } });
      return ok_();
    }
    case "member/close": {
      // Admin: mark every open task and assigned subtask of one employee Done (e.g. when they leave).
      const u = read_(usersSh).filter(function (r) { return r.UserID === clean_(d.id, 80) && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      const tab = ss_().getSheetByName(u.SheetName);
      if (!tab) return ok_({ closed: 0 });
      const pl = read_(sheet_(PL, H[PL])).filter(function (r) { return r.Type === "Subtask"; });
      const hasKids = {}; pl.forEach(function (r) { if (r.Parent) hasKids[r.Parent] = true; });
      const leaves = pl.filter(function (r) { return !hasKids[r.ID]; });
      const rows = read_(tab), logSh = sheet_("UpdateLog", H.UpdateLog);
      let closed = 0;
      rows.filter(function (r) { return r.Type === "Task" && r.Removed !== "1"; }).forEach(function (t) {
        leaves.forEach(function (s) {
          if (lc_(s.Project) !== lc_(t.Project) || !assignedSubtask_(t, s.ID)) return;
          const prev = rows.filter(function (r) { return r.Type === "Subtask" && subKey_(rows, r) === s.ID + "|" + t.ID; })[0];
          if (prev && prev.Status === "Done") return;
          const rec = { Type: "Subtask", ID: s.ID, Project: s.Project, Subtask: s.Subtask, Assigned: t.Assigned, Due: (prev && prev.Due) || "", Status: "Done", Updated: today,
            Started: (prev && prev.Started) || today, Completed: today, Notes: (prev && prev.Notes) || "", TaskID: t.ID,
            DelayReason: (prev && prev.DelayReason) || "", DelayNote: (prev && prev.DelayNote) || "" };
          if (prev) { rec._row = prev._row; put_(tab, TASK_H, rec); } else append_(tab, TASK_H, rec);
          append_(logSh, H.UpdateLog, { Date: today, UserID: u.UserID, TaskID: t.ID, Status: "Note", CurrentWork: "Closed by admin", SubtaskID: s.ID, Kind: "Finished" });
          closed++;
        });
        if (t.Status !== "Done") { t.Status = "Done"; t.Started = t.Started || today; t.Completed = t.Completed || today; t.Updated = today; put_(tab, TASK_H, t); }
      });
      return ok_({ closed: closed });
    }
    case "member/delete": case "access": {
      const id = clean_(d.id, 80);
      const u = read_(usersSh).filter(function (r) { return r.UserID === id && r.Role === "employee" && Number(r.Active) >= 0; })[0];
      if (!u) return fail_("Employee unavailable.", 404);
      if (action === "access") { u.Active = d.active === true ? "1" : "0"; put_(usersSh, H.Users, u); return ok_(); }
      const stamp = String(Date.now());
      const tab = ss_().getSheetByName(u.SheetName);
      if (tab) { u.SheetName = tabName_(u.SheetName.slice(0, 50) + " (archived)", stamp); tab.setName(u.SheetName); }
      const logSh = sheet_("UpdateLog", H.UpdateLog), oldId = u.UserID;
      read_(logSh).filter(function (r) { return r.UserID === oldId; }).forEach(function (r) { r.UserID = oldId + "~" + stamp; put_(logSh, H.UpdateLog, r); });
      const attendance = ss_().getSheetByName("Attendance");
      if (attendance) read_(attendance).filter(function (r) {
        return r.UserID === oldId;
      }).forEach(function (r) {
        r.UserID = oldId + "~" + stamp;
        put_(attendance, H.Attendance, r);
      });
      u.UserID = u.UserID + "~" + stamp; u.Active = "-1";
      put_(usersSh, H.Users, u);
      return ok_();
    }
    case "task": {
      const okList = function (l) { return Array.isArray(l) && l.length > 0 && l.length <= 100 && l.every(function (x) { return typeof x === "string"; }); };
      if (!okList(d.projects) || !okList(d.employees)) return fail_("Select at least one project and one employee.", 400);
      const projects = d.projects.map(function (n) { const p = findProject(n); return p && p.Project; });
      const users = read_(usersSh), subs = rowsOf_("Subtask");
      const emps = d.employees.map(function (id) { return users.filter(function (r) { return r.UserID === id && r.Role === "employee" && r.Active === "1"; })[0]; });
      if (projects.some(function (p) { return !p || lc_(p) === "others"; }) || emps.some(function (u) { return !u; })) return fail_("Choose existing projects and active employees.", 400);
      const explicit = d.assignments !== undefined;
      if (explicit && (!Array.isArray(d.assignments) || d.assignments.length !== projects.length * emps.length)) return fail_("Choose subtasks for every employee and project.", 400);
      const plans = [];
      for (const u of emps) for (const p of projects) {
        const available = subs.filter(function (s) { return lc_(s.Project) === lc_(p); }).map(function (s) { return String(s.ID); });
        let ids = available;
        if (explicit) {
          const matches = d.assignments.filter(function (a) { return a && a.user_id === u.UserID && a.project === p; });
          if (matches.length !== 1 || !Array.isArray(matches[0].subtasks)) return fail_("Choose subtasks for every employee and project.", 400);
          ids = matches[0].subtasks.map(String);
          if ((available.length && !ids.length) || ids.some(function (id) { return available.indexOf(id) < 0; })) return fail_("Select at least one valid subtask for " + u.Name + " / " + p + ".", 400);
        }
        plans.push({user: u, project: p, ids: Array.from(new Set(ids))});
      }
      let added = 0, updated = 0;
      plans.forEach(function (plan) {
        const sh = userSheet_(plan.user), rows = read_(sh);
        const open = rows.find(function (r) { return r.Type === "Task" && lc_(r.Project) === lc_(plan.project) && r.Status !== "Done" && r.Removed !== "1"; });
        if (open) {
          // Keep legacy assignments and saved progress; new selections only add work.
          if (explicit && open.AssignedSubtasks) {
            const previous = JSON.parse(open.AssignedSubtasks).map(String);
            const merged = Array.from(new Set(previous.concat(plan.ids)));
            if (merged.length !== previous.length) {
              open.AssignedSubtasks = JSON.stringify(merged);
              put_(sh, TASK_H, open);
              updated++;
            }
          }
          return;
        }
        append_(sh, TASK_H, {Type: "Task", ID: String(nextId_()), Project: plan.project, Assigned: today, Due: "", Status: "Pending", AssignedSubtasks: explicit ? JSON.stringify(plan.ids) : ""});
        added++;
      });
      return ok_({added: added, updated: updated});
    }

    case "assignments/update": {
      const u = read_(usersSh).find(function (r) { return r.UserID === d.user_id && r.Role === "employee" && Number(r.Active) >= 0; });
      if (!u) return fail_("Employee unavailable.", 404);
      if (!Array.isArray(d.assignments) || d.assignments.length > 500) return fail_("Invalid assignments.", 400);
      const sh = userSheet_(u), rows = read_(sh), subs = rowsOf_("Subtask"), seen = {};
      const plans = [];
      for (const a of d.assignments) {
        if (!a || typeof a.enabled !== "boolean" || !Array.isArray(a.subtasks)) return fail_("Invalid assignment selection.", 400);
        const task = a.id ? rows.find(function (r) { return r.Type === "Task" && r.ID === String(a.id); }) : null;
        const project = task ? task.Project : (findProject(a.project) || {}).Project;
        const key = task ? "task:" + task.ID : "project:" + lc_(project);
        if ((a.id && !task) || !project || lc_(project) === "others" || seen[key]) return fail_("Project or assignment unavailable.", 400);
        seen[key] = true;
        const ids = Array.from(new Set(a.subtasks.map(String)));
        const available = subs.filter(function (r) { return lc_(r.Project) === lc_(project); }).map(function (r) { return String(r.ID); });
        if (a.enabled && ids.some(function (id) { return available.indexOf(id) < 0; })) return fail_("A selected subtask is unavailable. Refresh and try again.", 400);
        if (!task && a.enabled && rows.some(function (r) { return r.Type === "Task" && lc_(r.Project) === lc_(project); })) return fail_("This project is already listed. Update its existing assignment.", 409);
        plans.push({task:task,project:project,ids:ids,enabled:a.enabled});
      }
      // All selections are validated before changing any assignment. Progress rows are never deleted.
      plans.forEach(function (plan) {
        if (plan.task) {
          const t = plan.task;
          if (plan.enabled) {
            const added = plan.ids.some(function (id) { return !assignedSubtask_(t,id); });
            t.AssignedSubtasks = JSON.stringify(plan.ids);
            if (added && t.Status === "Done") { t.Status = "In progress"; t.Completed = ""; }
          }
          t.Removed = plan.enabled ? "" : "1";
          put_(sh,TASK_H,t);
        } else if (plan.enabled) {
          append_(sh,TASK_H,{Type:"Task",ID:String(nextId_()),Project:plan.project,Assigned:today,Status:"Pending",AssignedSubtasks:JSON.stringify(plan.ids)});
        }
      });
      return ok_();
    }
    case "task/rework": {
      const u = read_(usersSh).filter(function (r) { return r.UserID === clean_(d.user_id, 80) && r.Role === "employee" && r.Active === "1"; })[0];
      if (!u) return fail_("Employee unavailable (disabled or archived).", 404);
      const sh = userSheet_(u), rows = read_(sh);
      const t = rows.filter(function (r) { return r.Type === "Task" && r.ID === String(Number(d.id)); })[0];
      if (!t || t.Removed === "1") return fail_("Task unavailable.", 404);
      if (t.Status !== "Done") return fail_("Only a finished (Done) project can be reworked.", 400);
      if (rows.some(function (r) { return r.Type === "Task" && lc_(r.Project) === lc_(t.Project) && r.Status !== "Done" && r.Removed !== "1"; })) return fail_("A rework round is already open for this project.", 409);
      append_(sh, TASK_H, { Type: "Task", ID: String(nextId_()), Project: t.Project, Assigned: today, Due: "", Status: "Pending", AssignedSubtasks: t.AssignedSubtasks || "" });
      return ok_();
    }
  }
  return fail_("Page unavailable.", 404);
}

function attendanceKey_(row) {
  // the person is part of the key: two people's records that got the same number must never merge
  return row.RecordID ? JSON.stringify([row.RecordID,row.UserID,""]) : JSON.stringify([row.UserID,row.Date]);
}

function attendance_(action, d, usersSh) {
  const members = new Map(read_(usersSh).filter(function (row) {
    return row.Role === "employee" && row.Active === "1";
  }).map(function (row) { return [row.UserID,row]; }));
  const sh = sheet_("Attendance", H.Attendance);
  const rows = read_(sh);
  const groups = new Map();
  rows.forEach(function (row) {
    if (!members.has(row.UserID)) return;
    const key = attendanceKey_(row);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  });

  if (action === "attendance/list") {
    const from = d.month, to = d.end_month || from;
    const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!monthPattern.test(from) || !monthPattern.test(to) || to < from) return fail_("Choose a valid month range.", 400);
    const records = [];
    groups.forEach(function (group,id) {
      group.sort(function (a,b) { return a.Date.localeCompare(b.Date); });
      const first = group[0], last = group[group.length-1];
      const inPeriod = group.filter(function (row) {
        const month = row.Date.slice(0,7);
        return month >= from && month <= to;
      });
      if (!inPeriod.length) return;
      const counted = inPeriod.filter(function (row) {
        return first.Status !== "Off" || new Date(row.Date + "T00:00:00Z").getUTCDay() !== 0;
      });
      const count = counted.length;
      records.push({id:id,date:first.Date,end_date:last.Date,day:first.Day,days:group.length,count:count,
        weekdays:counted.length <= 6 ? counted.map(function (row) { return row.Day; }) : [],
        user_id:first.UserID,name:first.Name,status:/^(First|Second) half$/.test(first.Status) ? "Half day" : first.Status,
        hours_per_day:first.Hours === undefined || first.Hours === "" ? null : Number(first.Hours),
        hours:counted.reduce(function (sum,row) { return sum + (Number(row.Hours) || 0); },0),
        missing_hours:first.Status === "Permission" ? counted.filter(function (row) { return !Number(row.Hours); }).length : 0,
        notes:first.Notes || ""});
    });
    return ok_({records:records});
  }

  const original = groups.get(d.id) || [];
  if (d.id && !original.length) return fail_("Attendance record unavailable. Refresh and try again.", 404);
  if (action === "attendance/delete") {
    if (!original.length) return fail_("Choose a record to delete.", 400);
    deleteRows_(sh, original);
    return ok_();
  }

  function parseDate(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const value = new Date(date + "T00:00:00Z");
    return Number.isFinite(value.getTime()) && value.toISOString().slice(0,10) === date ? value : null;
  }
  const start = parseDate(d.date), end = parseDate(d.end_date || d.date);
  const dayMs = 86400000;
  if (!start || !end || end < start || end - start >= 366 * dayMs) return fail_("Choose a valid date range of up to 366 days.", 400);
  if (!ATTENDANCE_TYPES.includes(d.status)) return fail_("Choose an attendance status.", 400);
  const hours = d.status === "Permission" ? Number(d.hours) : "";
  if (d.status === "Permission" && (!Number.isFinite(hours) || hours <= 0 || hours > 24 || Math.abs(hours * 100 - Math.round(hours * 100)) > 0.000001)) {
    return fail_("Enter permission hours greater than 0 and up to 24 per day (up to two decimals).", 400);
  }
  const user = members.get(d.user_id);
  if (!user) return fail_("Choose an active employee.", 404);

  const lastDate = d.end_date || d.date;
  const overlap = rows.filter(function (row) {
    return row.UserID === user.UserID && row.Date >= d.date && row.Date <= lastDate && !original.includes(row);
  });
  // Keep the single-day save behavior for an existing standalone record.
  if (!d.id && d.date === lastDate && overlap.length === 1 && groups.get(attendanceKey_(overlap[0])).length === 1) {
    original.push(overlap.pop());
  }
  if (overlap.length) return fail_("This employee already has attendance in that range. Edit the existing record or choose different dates.", 409);

  sh.getRange(1, 6, 1, 3).setValues([H.Attendance.slice(5)]);
  const id = original.length && original[0].RecordID || String(nextId_());
  const notes = clean_(d.notes, 1000);
  const safeNotes = notes.startsWith("=") ? "'" + notes : notes;
  const days = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const values = [];
  for (let time = start.getTime(); time <= end.getTime(); time += dayMs) {
    const date = new Date(time);
    values.push([date.toISOString().slice(0,10),days[date.getUTCDay()],user.UserID,user.Name,d.status,safeNotes,id,hours]);
  }
  const first = sh.getLastRow() + 1;
  const required = first + values.length - 1;
  if (required > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), required - sh.getMaxRows());
  sh.getRange(first,1,values.length,H.Attendance.length).setValues(values);
  deleteRows_(sh,original);
  const countedDays = values.filter(function (row) { return d.status !== "Off" || row[1] !== "Sunday"; }).length;
  return ok_({days:countedDays});
}

function state_(me, today) {
  const admin = me.role === "admin";
  const users = read_(sheet_("Users", H.Users));
  const pl = read_(sheet_(PL, H[PL]));
  const subtasks = pl.filter(function (r) { return r.Type === "Subtask"; })
    .map(function (r) { return { SubtaskID: r.ID, Project: r.Project, Name: r.Subtask, Parent: r.Parent || "", Phase: phase_(r.Phase), Est: r.Est }; })
    .sort(function (a, b) { return Number(a.SubtaskID) - Number(b.SubtaskID); });
  // Parents only group their children; employees work on (and are assigned) the leaf subtasks.
  const hasKids = {}, byId = {};
  subtasks.forEach(function (s) { byId[s.SubtaskID] = s; if (s.Parent) hasKids[s.Parent] = true; });
  const pathOf = function (s) { const names = [s.Name]; for (let p = byId[s.Parent], n = 0; p && n < 20; p = byId[p.Parent], n++) names.unshift(p.Name); return names.join(" › "); };
  const leaves = subtasks.filter(function (s) { return !hasKids[s.SubtaskID]; });
  const mentees = admin ? [] : users.filter(function (u) { return u.Role === "employee" && mentorList_(u.Mentor).indexOf(me.id) >= 0 && level_(u.Level) === "Intern" && Number(u.Active) >= 0; });   // interns this employee trains
  const targets = admin ? users.filter(function (u) { return u.Role === "employee"; }) : users.filter(function (u) { return u.UserID === me.id; }).concat(mentees);
  const tasks = [], progress = [], assignmentTasks = [], daily = [], ss = ss_();
  const dailyFrom = Utilities.formatDate(new Date(Date.now() - 45 * 86400000), TZ, "yyyy-MM-dd");   // keep the reply small: last 45 days + anything unfinished
  const known = {}, leftovers = [];
  pl.forEach(function (r) { if (r.Type === "Project") known[lc_(r.Project)] = true; });
  targets.forEach(function (u) {
    const sh = ss.getSheetByName(u.SheetName);
    if (!sh) return;
    const rows = read_(sh), saved = {}, counts = {};
    rows.forEach(function (r) { if (r.Type === "Subtask") saved[subKey_(rows, r)] = r; });
    rows.forEach(function (r) {
      if (r.Type !== "Daily" || r.Removed === "1" || (r.Assigned < dailyFrom && r.Status === "Done")) return;
      daily.push({ id: Number(r.ID), user_id: u.UserID, employee: u.Name, title: r.Subtask, assigned: r.Assigned, status: STATUSES.indexOf(r.Status) >= 0 ? r.Status : "Pending",
        started: r.Started, completed: r.Completed, seen: r.Seen === "1", note: r.Notes, days: dayLog_(r), delay_reason: r.DelayReason, delay_note: r.DelayNote, reopen_note: r.ReopenNote || "" });
    });
    if (admin) rows.forEach(function (r) {   // projects deleted earlier whose rows are still on employee tabs
      if (r.Type !== "Task") return;
      const k = lc_(r.Project);
      if (k && k !== "others" && !known[k]) { known[k] = true; leftovers.push(r.Project); }
    });
    if (!admin && u.UserID !== me.id) return;   // a mentor sees only the daily tasks and logs of their interns, nothing else
    rows.filter(function (r) { return r.Type === "Task" && lc_(r.Project) !== "others"; })   // "Others" is not a project: extra work is logged separately
      .sort(function (a, b) { return Number(a.ID) - Number(b.ID); })
      .forEach(function (r) {
      const id = Number(r.ID), k = lc_(r.Project);
      counts[k] = (counts[k] || 0) + 1;
      if (admin) assignmentTasks.push({id:id,user_id:u.UserID,project:r.Project,round:counts[k],removed:r.Removed === "1",status:r.Status,
        subtasks:leaves.filter(function (s) { return lc_(s.Project) === k && assignedSubtask_(r,s.SubtaskID); }).map(function (s) { return String(s.SubtaskID); })});
      if (r.Removed === "1") return;
      const holds = holds_(r.Holds).map(function (h) { return [h.from, h.to]; }), held = onHold_(r);
      tasks.push({ id: id, name: r.Project, user_id: u.UserID, holds: holds, on_hold: held, due: dueWithHolds_(r.Due, r, today), status: STATUSES.indexOf(r.Status) >= 0 ? r.Status : "Pending", note: r.Notes,
        project: r.Project, started: r.Started, completed: r.Completed, updated: r.Updated, assigned: r.Assigned, employee: u.Name, round: counts[k] });
      leaves.forEach(function (s) {
        if (lc_(s.Project) !== lc_(r.Project) || !assignedSubtask_(r, s.SubtaskID)) return;
        const p = saved[s.SubtaskID + "|" + id];
        const due = hasEst_(s.Est) && r.Assigned ? dueWithHolds_(addWorkdays_(r.Assigned, s.Est), r, (p && p.Completed) || today) : "";
        progress.push({ holds: holds, on_hold: held && !(p && p.Status === "Done"), id: Number(s.SubtaskID), name: pathOf(s), task_id: id, status: p && p.Status ? p.Status : "Pending", note: p ? p.Notes : "", updated: p ? p.Updated : "",
          user_id: u.UserID, employee: u.Name, project: r.Project, round: counts[k], phase: s.Phase, est: hasEst_(s.Est) ? Number(s.Est) : null, assigned: r.Assigned || "", due: due,
          started: p ? p.Started : "", completed: p ? p.Completed : "", delay_reason: p ? p.DelayReason : "", delay_note: p ? p.DelayNote : "" });
      });
    });
  });
  tasks.sort(function (a, b) { return (a.due || "").localeCompare(b.due || "") || b.id - a.id; });
  const byName = function (k) { return function (a, b) { return lc_(a[k]).localeCompare(lc_(b[k])); }; };
  const out = {
    assignmentVersion: 2, assignmentTasks: assignmentTasks, user: { id: me.id, name: me.name, role: me.role, level: me.level || "" }, today: today, daily: daily, tasks: tasks, progress: progress,
    users: [], interns: [], leftovers: leftovers, subtasks: [], commonSubtasks: [], projects: [], updates: [], extras: [], history: [], teams: [],
  };
  const log = read_(sheet_("UpdateLog", H.UpdateLog));
  out.history = log.filter(function (r) { return r.Status === "Note" && r.SubtaskID && (admin || r.UserID === me.id); })
    .map(function (r) { return { user_id: r.UserID, task_id: Number(r.TaskID), subtask_id: Number(r.SubtaskID), date: r.Date, kind: r.Kind || "Progress", text: r.CurrentWork }; });
  out.extras = log.filter(function (r) { return r.Status === "Extra" && (admin || r.UserID === me.id); }).reverse()
    .map(function (r) { return { user_id: r.UserID, date: r.Date, note: r.CurrentWork }; })
    .sort(function (a, b) { return b.date.localeCompare(a.date); });
  if (admin) {
    out.users = users.filter(function (u) { return u.Role === "employee" && Number(u.Active) >= 0; })
      .map(function (u) { return { id: u.UserID, name: u.Name, active: Number(u.Active), team: team_(u.Team), level: level_(u.Level), mentors: level_(u.Level) === "Intern" ? mentorList_(u.Mentor) : [] }; }).sort(byName("name"));
    out.subtasks = subtasks.map(function (s) { return { id: Number(s.SubtaskID), project: s.Project, name: s.Name, parent: s.Parent ? Number(s.Parent) : 0, phase: s.Phase, est: hasEst_(s.Est) ? Number(s.Est) : null }; });
    out.commonSubtasks = pl.filter(function (r) { return r.Type === "Common"; }).map(function (r) { return { name: r.Subtask, phase: phase_(r.Phase) }; }).sort(byName("name"));
    out.projects = pl.filter(function (r) { return r.Type === "Project" && lc_(r.Project) !== "others"; }).map(function (r) { return { name: r.Project }; }).sort(byName("name"));
  } else {
    out.interns = mentees.map(function (u) { return { id: u.UserID, name: u.Name, active: Number(u.Active) }; }).sort(byName("name"));
    out.updates = log.filter(function (r) { return r.UserID === me.id && r.Status !== "Extra" && r.Status !== "Note" && tasks.some(function (t) { return String(t.id) === String(r.TaskID); }); }).reverse()
      .map(function (r) { return { task_id: Number(r.TaskID), date: r.Date, status: r.Status, pending: r.Pending, current_work: r.CurrentWork }; });
  }
  return out;
}
