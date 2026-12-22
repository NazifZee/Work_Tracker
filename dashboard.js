/* Dashboard (admin home): read-only summary drawn from the app's own `state`.
   Only the attendance panel makes one extra read (attendance/list) when the tab opens. */
(() => {
const $ = id => document.getElementById("db-" + id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const pad = n => String(n).padStart(2, "0");
const iso = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const D = s => { const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const addD = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return iso(d); };
const dayDiff = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"], DOW = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const nice = s => { if (!s) return ""; const d = D(s); return d.getDate() + " " + MON[d.getMonth()]; };
const lc = s => String(s || "").toLowerCase();
const initials = n => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
const day = v => String(v || "").slice(0, 10);
const plural = (n, a, b) => n + " " + (n === 1 ? a : b);
const monday = s => { let d = D(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };

/* Project swatches: alphabetical order -> palette slot, so every project gets its own colour. */
let swatchOrder = [];
const setOrder = () => { swatchOrder = [...new Set([...(state.projects || []).map(p => p.name), ...(state.tasks || []).map(t => t.project)].filter(Boolean).map(lc))].sort(); };
const slot = name => Math.max(0, swatchOrder.indexOf(lc(name))) % 10;
const code = name => { const w = String(name || "").replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean); return (w.length > 1 ? w.slice(0, 3).map(x => x[0]).join("") : (w[0] || "?").slice(0, 3)).toUpperCase(); };
const swatch = (name, big) => '<span class="sw p' + slot(name) + (big ? " lg" : "") + '" aria-hidden="true">' + esc(code(name)) + "</span>";
window.projectSwatch = (name) => { setOrder(); return {slot:slot(name), code:code(name)}; };

const STATUS = {Pending:["pending","Pending","--s-pending"], "In progress":["progress","In progress","--s-progress"], Done:["done","Done","--s-done"], Delayed:["delayed","Delayed","--s-delayed"]};
const chip = p => p.on_hold ? '<span class="tag pending">On hold</span>' : p.overdue ? '<span class="tag db-late">Past due</span>' : '<span class="tag ' + (STATUS[p.status]?.[0] === "progress" ? "in progress" : lc(p.status)) + '">' + esc(p.status || "Pending") + "</span>";

let attendanceToday = null, attendanceFor = "";

function model(f) {
  const st = state, today = st.today || iso(new Date());
  const users = new Map((st.users || []).filter(u => u.active !== 0 && u.active !== false).map(u => [u.id, u]));
  for (const t of st.tasks || []) if (!users.has(t.user_id)) users.set(t.user_id, {id:t.user_id, name:t.employee, team:""});
  const tasks = new Map((st.tasks || []).map(t => [t.id, t]));
  const keep = u => (f.group === "intern" ? u.level === "Intern" : u.level !== "Intern") && (!f.team || (u.team || "No team") === f.team);
  const ids = new Set([...users.values()].filter(keep).map(u => u.id));
  // Interns have no projects: each daily task becomes one item, grouped under the intern's name, due the day it was set for.
  const intern = f.group === "intern";
  const source = intern ? (st.daily || []).map(d => ({id:d.id, task_id:"d" + d.id, user_id:d.user_id, employee:d.employee, project:d.employee, name:d.title, status:d.status,
    assigned:day(d.assigned), due:day(d.assigned), started:day(d.started), completed:day(d.completed), updated:day(d.completed || d.started || d.assigned)})) : (st.progress || []);
  const items = source.map(p => {
    const t = tasks.get(p.task_id) || {};
    const o = {...p, user_id:p.user_id ?? t.user_id, employee:p.employee ?? t.employee, project:p.project ?? t.project, due:day(p.due ?? t.due), assigned:day(p.assigned ?? t.assigned)};
    o.done = o.status === "Done" || t.status === "Done";
    o.doneOn = o.done ? day(o.completed || o.updated || t.completed) : "";
    o.on_hold = !o.done && !!o.on_hold;
    o.overdue = !o.done && !o.on_hold && !!o.due && o.due < today;
    o.last = day(o.updated || o.started || o.assigned);
    return o;
  }).filter(p => ids.has(p.user_id) && (!f.project || lc(p.project) === lc(f.project)));
  const open = items.filter(p => !p.done), done = items.filter(p => p.done);
  const wk = addD(today, -6), pwk = addD(today, -13);
  const doneWeek = done.filter(p => p.doneOn >= wk).length, donePrev = done.filter(p => p.doneOn >= pwk && p.doneOn < wk).length;
  const count = s => items.filter(p => (p.status === s) || (s === "Done" && p.done)).length;
  const mix = [["Pending", items.filter(p => !p.done && p.status === "Pending").length], ["In progress", items.filter(p => !p.done && p.status === "In progress").length],
    ["Delayed", items.filter(p => !p.done && p.status === "Delayed").length], ["Done", done.length]];
  // projects
  const pm = new Map();
  for (const p of items) { const k = lc(p.project); if (!pm.has(k)) pm.set(k, {name:p.project, items:[]}); pm.get(k).items.push(p); }
  const projects = [...pm.values()].map(pr => {
    const o = pr.items.filter(p => !p.done), n = pr.items.length;
    const ends = pr.items.map(p => p.due).filter(Boolean).sort(), starts = pr.items.map(p => p.assigned).filter(Boolean).sort();
    const seg = s => pr.items.filter(p => s === "Done" ? p.done : !p.done && p.status === s).length;
    const lateN = o.filter(p => p.overdue).length;
    const state = !o.length ? "done" : lateN ? "late" : o.some(p => p.status === "Delayed") ? "risk" : "ok";
    return {...pr, open:o, n, seg:{Done:seg("Done"), "In progress":seg("In progress"), Delayed:seg("Delayed"), Pending:seg("Pending")}, pct:Math.round(100 * seg("Done") / n),
      end:ends.pop() || "", start:starts[0] || "", lateN, state, people:[...new Set(pr.items.map(p => p.user_id))].map(id => users.get(id)).filter(Boolean)};
  }).sort((a, b) => ({late:0, risk:1, ok:2, done:3})[a.state] - ({late:0, risk:1, ok:2, done:3})[b.state] || String(a.end || "9").localeCompare(String(b.end || "9")));
  // weekly throughput (8 weeks, Monday start)
  const thisMon = monday(today), weeks = [];
  for (let i = 7; i >= 0; i--) { const s = addD(thisMon, -7 * i); weeks.push({start:s, n:done.filter(p => p.doneOn >= s && p.doneOn < addD(s, 7)).length}); }
  // deadlines
  const dl = open.filter(p => p.due && dayDiff(today, p.due) <= 14).sort((a, b) => a.due.localeCompare(b.due));
  // workload
  const load = [...users.values()].filter(keep).map(u => {
    const mine = open.filter(p => p.user_id === u.id);
    return {u, n:mine.length, by:{"In progress":mine.filter(p => p.status === "In progress").length, Delayed:mine.filter(p => p.status === "Delayed").length, Pending:mine.filter(p => p.status === "Pending").length}, late:mine.filter(p => p.overdue).length};
  }).sort((a, b) => b.n - a.n || String(a.u.name).localeCompare(String(b.u.name)));
  // activity
  const act = [];
  for (const h of st.history || []) if (ids.has(h.user_id)) { const p = (st.progress || []).find(x => String(x.id) === String(h.subtask_id)); act.push({date:day(h.date), who:users.get(h.user_id)?.name || "", where:(p?.project || tasks.get(h.task_id)?.project || ""), what:p?.name || "", text:h.text}); }
  for (const e of st.extras || []) if (ids.has(e.user_id)) act.push({date:day(e.date), who:users.get(e.user_id)?.name || "", where:"Extra work", what:"", text:e.note});
  act.sort((a, b) => b.date.localeCompare(a.date));
  return {today, users, items, open, done, doneWeek, donePrev, mix, projects, weeks, dl, load, act:act.slice(0, 7),
    teams:[...new Set([...users.values()].map(u => u.team || "No team"))].sort(), intern, allProjects:[...new Set(source.map(p => p.project ?? tasks.get(p.task_id)?.project).filter(Boolean))].sort((a, b) => lc(a).localeCompare(lc(b))),
    people:ids.size, late:open.filter(p => p.overdue).length, delayed:open.filter(p => p.status === "Delayed").length, running:projects.filter(p => p.state !== "done").length};
}

const dueTxt = (due, today) => { const n = dayDiff(today, due); return n < 0 ? "overdue " + -n + "d" : n === 0 ? "today" : n === 1 ? "tomorrow" : DOW[D(due).getDay()] + " " + nice(due); };

function kpis(m) {
  const delta = m.doneWeek - m.donePrev;
  const dTxt = delta === 0 ? "same as last week" : (delta > 0 ? "+" : "−") + Math.abs(delta) + " vs last week";
  const inprog = m.open.filter(p => p.status === "In progress").length;
  const cell = (cls, label, n, sub) => '<div class="db-kpi ' + cls + (n ? "" : " zero") + '"><span class="db-k-label"><i></i>' + label + '</span><b>' + n + '</b><span class="db-k-sub">' + esc(sub) + "</span></div>";
  return cell("k-proj", m.intern ? "Interns with tasks" : "Active projects", m.running, plural(m.people, "person", "people") + (m.intern ? " in total" : " assigned")) +
    cell("k-open", m.intern ? "Open tasks" : "Open subtasks", m.open.length, inprog + " in progress") +
    cell("k-done", "Done, last 7 days", m.doneWeek, dTxt) +
    cell("k-delay", "Delayed", m.delayed, m.delayed ? "marked by the team" : "none flagged") +
    cell("k-late", "Past due", m.late, m.late ? "needs a decision" : "nothing overdue");
}

function mixPanel(m) {
  const total = m.items.length;
  if (!total) return '<p class="db-empty">' + (m.intern ? "No daily tasks yet. Add one from Team access." : "No subtasks yet. Assign a project to get started.") + "</p>";
  const bar = m.mix.filter(([, n]) => n).map(([s, n]) => '<span class="db-seg" style="flex:' + n + ';background:var(' + STATUS[s][2] + ')" title="' + s + ": " + n + '"></span>').join("");
  const rows = m.mix.map(([s, n]) => '<li><span class="db-dot" style="background:var(' + STATUS[s][2] + ')"></span><span>' + s + "</span><b>" + n + "</b><small>" + Math.round(100 * n / total) + "%</small></li>").join("");
  const pct = Math.round(100 * m.done.length / total);
  return '<div class="db-mixhead"><div><b class="db-big">' + pct + '%</b><span> of ' + plural(total, m.intern ? "task" : "subtask", m.intern ? "tasks" : "subtasks") + ' complete</span></div></div><div class="db-mixbar" role="img" aria-label="Status mix">' + bar + '</div><ul class="db-legend">' + rows + "</ul>";
}

function throughput(m) {
  const max = Math.max(3, ...m.weeks.map(w => w.n)), H = 120, W = 400, bw = 34, gap = (W - bw * 8) / 7;
  const bars = m.weeks.map((w, i) => {
    const h = Math.max(w.n ? 4 : 2, Math.round(H * w.n / max)), x = i * (bw + gap), cur = i === 7;
    return '<g><rect x="' + x.toFixed(1) + '" y="' + (H - h) + '" width="' + bw + '" height="' + h + '" rx="3" fill="' + (cur ? "var(--s-done)" : "color-mix(in srgb,var(--s-done) 42%,var(--panel))") + '"><title>Week of ' + nice(w.start) + ": " + w.n + ' done</title></rect>' +
      (w.n ? '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - h - 5) + '" text-anchor="middle" class="db-bn">' + w.n + "</text>" : "") +
      '<text x="' + (x + bw / 2).toFixed(1) + '" y="' + (H + 16) + '" text-anchor="middle" class="db-bl">' + nice(w.start) + "</text></g>";
  }).join("");
  return '<svg viewBox="0 -14 ' + W + ' ' + (H + 34) + '" role="img" aria-label="Subtasks completed per week, last 8 weeks: ' + m.weeks.map(w => nice(w.start) + " " + w.n).join(", ") + '" class="db-chart">' + bars + "</svg>";
}

/* Days when everyone still working on a project had it on hold, as [start,end) slices inside the bar. An open hold leaves the rest of the bar empty. */
function holdGaps(pr, from, to) {
  const who = new Map();
  for (const p of pr.open) { if (!who.has(p.user_id)) who.set(p.user_id, []); who.get(p.user_id).push(p.holds || []); }
  if (!who.size) return [];
  const held = d => [...who.values()].every(list => list.every(holds => holds.some(([a, b]) => d >= a && (!b || d < b))));
  const gaps = [];
  for (let d = from, start = "", i = 0; i <= 120; i++, d = addD(d, 1)) {
    const on = d < to && held(d);
    if (on && !start) start = d;
    if (!on && start) { gaps.push([start, d]); start = ""; }
    if (d >= to) break;
  }
  return gaps;
}
function planner(m) {
  if (!m.projects.length) return '<p class="db-empty">' + (m.intern ? "No daily tasks yet." : "No projects match.") + "</p>";
  const t = m.today, starts = m.projects.map(p => p.start || t).sort(), ends = m.projects.map(p => p.end || addD(t, 14)).sort();
  let ws = starts[0]; if (ws < addD(t, -42)) ws = addD(t, -42); if (ws > addD(t, -7)) ws = addD(t, -7);
  ws = monday(ws);
  let we = ends[ends.length - 1]; if (we < addD(t, 28)) we = addD(t, 28);
  const cols = Math.min(12, Math.max(6, Math.ceil((dayDiff(ws, we) + 1) / 7))), span = cols * 7, x = s => Math.max(0, Math.min(100, 100 * dayDiff(ws, s) / span));
  const head = Array.from({length:cols}, (_, i) => "<span>" + nice(addD(ws, 7 * i)) + "</span>").join("");
  const lab = {late:"past due", risk:"at risk", ok:"", done:"finished"};
  const rows = m.projects.map((pr, i) => {
    const s = pr.start || t, e = pr.end || addD(t, 14), l = x(s), w = Math.max(3, x(addD(e, 1)) - l), sl = slot(pr.name);
    const meta = plural(pr.people.length, "person", "people") + " · " + (pr.state === "done" ? "all " + pr.n + " done" : (pr.end ? "ends " + nice(pr.end) : "no due date") + (lab[pr.state] ? " · " + lab[pr.state] : ""));
    const inside = pr.open.length ? pr.open.slice().sort((a, b) => String(a.due || "9").localeCompare(String(b.due || "9"))).slice(0, 12).map(p => "<li><span>" + esc(p.name) + "</span><small>" + esc(p.employee || "") + "</small>" + chip(p) + "<em>" + (p.due ? esc(dueTxt(p.due, t)) : "no due date") + "</em></li>").join("") + (pr.open.length > 12 ? "<li><small>and " + (pr.open.length - 12) + " more</small></li>" : "") : "<li><small>All subtasks are done.</small></li>";
    return '<details data-p="' + esc(pr.name) + '" class="db-prow ' + pr.state + '"' + '><summary><span class="db-pl"><b>' + swatch(pr.name) + '<span class="db-pn" title="' + esc(pr.name) + '">' + esc(pr.name) + "</span></b><small>" + esc(meta) + '</small></span><span class="db-tr" style="--now:' + x(t) + '%;--cols:' + cols + '"><span class="db-bar" style="left:' + l + "%;width:" + w + "%;--c:var(--p" + sl + ')" title="' + esc(pr.name) + ": " + pr.pct + '% done"><i style="width:' + pr.pct + '%"></i><em>' + pr.pct + '%</em></span>' + holdGaps(pr, s < ws ? ws : s, addD(e, 1)).map(([a, b]) => '<span class="db-hold" style="left:' + x(a) + "%;width:" + (x(b) - x(a)) + '%" title="On hold from ' + nice(a) + '"></span>').join("") + '</span></summary><ul class="db-inside">' + inside + "</ul></details>";
  }).join("");
  return '<div class="db-pl-wrap"><div class="db-ph"><span>' + (m.intern ? "Intern" : "Project") + '</span><span class="db-wk" style="--cols:' + cols + '">' + head + "</span></div>" + rows + "</div>";
}

function deadlines(m) {
  const t = m.today, late = m.open.filter(p => p.overdue).sort((a, b) => a.due.localeCompare(b.due)), delayed = m.open.filter(p => !p.overdue && p.status === "Delayed");
  const soon = m.dl.filter(p => !p.overdue && p.status !== "Delayed" && dayDiff(t, p.due) <= 7);
  if (!late.length && !delayed.length && !soon.length) return '<p class="db-empty">Nothing is late and nothing is due this week.</p>';
  const row = (p, cls) => "<li>" + swatch(p.project) + '<span class="db-dn"><b>' + esc(p.name) + "</b><small>" + esc(p.project) + " · " + esc(p.employee || "") + "</small></span><em" + (cls ? ' class="' + cls + '"' : "") + ">" + (p.due ? esc(dueTxt(p.due, t)) : "delayed") + "</em></li>";
  const grp = (title, list, cls, n) => list.length ? '<h3 class="db-gh ' + cls + '">' + title + '</h3><ul class="db-dl">' + list.slice(0, n).map(p => row(p, cls)).join("") + (list.length > n ? '<li class="db-more-li"><small>and ' + (list.length - n) + " more</small></li>" : "") + "</ul>" : "";
  return grp("Past due", late, "late", 4) + grp("Delayed", delayed, "delay", 3) + grp("Due in 7 days", soon, "", 4);
}

function workload(m) {
  const list = m.load.slice(0, 9), max = Math.max(1, ...m.load.map(l => l.n));
  if (!list.length) return '<p class="db-empty">No team members.</p>';
  return '<ul class="db-load">' + list.map(l => {
    const seg = ["In progress", "Delayed", "Pending"].filter(s => l.by[s]).map(s => '<span style="flex:' + l.by[s] + ";background:var(" + STATUS[s][2] + ')" title="' + s + ": " + l.by[s] + '"></span>').join("");
    return '<li><span class="db-av">' + esc(initials(l.u.name)) + '</span><span class="db-ln">' + esc(l.u.name) + '</span><span class="db-lb"><span class="db-track" style="width:' + Math.max(6, Math.round(100 * l.n / max)) + '%">' + seg + "</span></span><b>" + l.n + "</b>" + (l.late ? '<span class="tag db-late">' + l.late + " late</span>" : l.n === 0 ? '<span class="db-free">Free</span>' : "") + "</li>";
  }).join("") + "</ul>" + (m.load.length > 9 ? '<p class="db-note">+ ' + (m.load.length - 9) + " more people</p>" : "");
}

function attendance() {
  if (attendanceToday === null) return '<p class="db-empty">Loading…</p>';
  if (attendanceToday === false) return '<p class="db-empty">Attendance unavailable.</p>';
  if (!attendanceToday.length) return '<p class="db-empty">Everyone is in today.</p>';
  return '<ul class="db-att">' + attendanceToday.map(r => '<li><span class="db-av">' + esc(initials(r.name)) + "</span><span>" + esc(r.name) + '</span><span class="tag ' + (r.status === "Work from home" ? "work from home" : r.status === "Off" ? "delayed" : "pending") + '">' + esc(r.status === "Off" ? "Off / Leave" : r.status) + "</span>" + (r.status === "Permission" && r.hours_per_day ? "<small>" + r.hours_per_day + " h</small>" : "") + "</li>").join("") + "</ul>";
}

function activity(m) {
  if (!m.act.length) return '<p class="db-empty">No notes yet.</p>';
  return '<ol class="db-act">' + m.act.map(a => "<li><time>" + esc(nice(a.date)) + "</time><span><b>" + esc(a.who) + "</b> " + (a.where ? "on " + esc(a.where) + (a.what ? " › " + esc(a.what) : "") + ": " : "") + esc(a.text) + "</span></li>").join("") + "</ol>";
}

/* Employees / Interns switch. Added here (not in index.html). Who is an intern is set on Team access > Type. */
let group = "employee";
const head = document.querySelector("#dashboard .db-head"), title = head?.querySelector("h1");
const sw = document.createElement("div");
sw.className = "tabs-inline db-switch";
sw.setAttribute("role", "group");
sw.setAttribute("aria-label", "Show employees or interns");
sw.innerHTML = '<button type="button" data-g="employee">Employees</button><button type="button" data-g="intern">Interns</button>';
if (head) head.querySelector(".db-tools")?.prepend(sw);
function drawSwitch() {
  for (const b of sw.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.g === group));
  if (title) title.textContent = group === "intern" ? "Intern dashboard" : "Dashboard";
  const projLabel = $("project")?.parentElement?.firstChild;
  if (projLabel && projLabel.nodeType === 3) projLabel.nodeValue = group === "intern" ? "Intern" : "Project";
  const projAll = $("project")?.options[0];
  if (projAll) projAll.textContent = group === "intern" ? "All interns" : "All projects";
}
sw.addEventListener("click", e => { const b = e.target.closest("button"); if (!b || b.dataset.g === group) return; group = b.dataset.g; $("team").value = ""; $("project").value = ""; attendanceFor = ""; draw(); });
const fill = (sel, vals, keep) => { sel.innerHTML = sel.options[0].outerHTML + vals.map(v => '<option value="' + esc(v) + '">' + esc(v) + "</option>").join(""); sel.value = vals.includes(keep) ? keep : ""; };
let last = null;
function draw() {
  if (typeof state === "undefined" || !state || state.user?.role !== "admin") return;
  setOrder();
  const f = {team:$("team").value, project:$("project").value, group};
  const m = last = model(f), full = model({group});
  drawSwitch();
  fill($("team"), full.teams, f.team); fill($("project"), full.allProjects, f.project);
  const t = new Date();
  $("stamp").textContent = "Updated " + pad(t.getHours()) + ":" + pad(t.getMinutes());
  const lateProj = m.projects.filter(p => p.state === "late"), riskProj = m.projects.filter(p => p.state === "risk");
  $("sub").innerHTML = lateProj.length ? "<b>" + plural(lateProj.length, "project is", "projects are") + " past due.</b> " + esc(lateProj.slice(0, 3).map(p => p.name).join(", ")) + " need" + (lateProj.length === 1 ? "s" : "") + " a decision today." : riskProj.length ? "<b>" + plural(riskProj.length, "project is", "projects are") + " at risk.</b> " + esc(riskProj.slice(0, 3).map(p => p.name).join(", ")) + " " + (riskProj.length === 1 ? "has" : "have") + " delayed work." : "<b>Everything is on track.</b> " + m.running + " " + (m.running === 1 ? "project" : "projects") + " running across " + plural(m.people, "person", "people") + ".";
  $("kpis").innerHTML = kpis(m);
  $("mix").innerHTML = mixPanel(m);
  $("trend").innerHTML = throughput(m);
  const openRows = new Set([...document.querySelectorAll("#db-progress details[open]")].map(d => d.dataset.p));
  $("progress").innerHTML = planner(m);
  for (const d of document.querySelectorAll("#db-progress details")) if (openRows.has(d.dataset.p)) d.open = true;
  $("deadlines").innerHTML = deadlines(m);
  $("load").innerHTML = workload(m);
  $("attendance").innerHTML = attendance();
  $("activity").innerHTML = activity(m);
    loadAttendance(m.today);
}
async function loadAttendance(today) {
  if (attendanceFor === today || typeof api !== "function") return;
  attendanceFor = today;
  try {
    const month = today.slice(0, 7), r = await api("attendance/list", {month, end_month:month});
    attendanceToday = (r.records || []).filter(x => x.date <= today && today <= (x.end_date || x.date)).filter(x => !last || last.users.has(x.user_id));
  } catch { attendanceToday = false; attendanceFor = ""; }
  $("attendance").innerHTML = attendance();
}
window.drawDashboard = draw;
// Carry the project chip onto the Projects screen cards
const list = document.getElementById("project-list");
const decorate = () => {
  if (typeof state === "undefined" || !state) return;
  for (const s of list.querySelectorAll(".project-title strong:not([data-sw])")) {
    s.dataset.sw = "1";
    const sw = window.projectSwatch(s.textContent.trim());
    const el = document.createElement("span"); el.className = "sw lg p" + sw.slot; el.setAttribute("aria-hidden", "true"); el.textContent = sw.code;
    s.parentElement.parentElement.insertBefore(el, s.parentElement);
  }
};
if (list) { new MutationObserver(decorate).observe(list, {childList:true, subtree:true}); decorate(); }
$("team").addEventListener("change", draw);
$("project").addEventListener("change", draw);
document.getElementById("reload")?.addEventListener("click", () => { attendanceFor = ""; });
draw();
})();
