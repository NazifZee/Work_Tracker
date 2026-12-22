/* Overview (manager view): read-only. Draws from the app's own `state`, never saves. Ported from PXE Manager.html. */
{
const $ = id => document.getElementById("ov-" + id);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const pad = n => String(n).padStart(2, "0");
const iso = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const D = s => { const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const addD = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return iso(d); };
const work = d => d.getDay() !== 0 && d.getDay() !== 6;
const addWd = (s, n) => { const d = D(s); let left = Math.abs(n); const st = n < 0 ? -1 : 1; while (left > 0) { d.setDate(d.getDate() + st); if (work(d)) left--; } return iso(d); };
const dayDiff = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const wdDiff = (a, b) => { let d = D(a), e = D(b), s = 1; if (e < d) { [d, e] = [e, d]; s = -1; } let n = 0; while (d < e) { d.setDate(d.getDate() + 1); if (work(d)) n++; } return n * s; };
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const nice = s => { if (!s) return ""; const d = D(s); return d.getDate() + " " + MON[d.getMonth()]; };
const ago = (s, today) => { const n = dayDiff(s, today); return n <= 0 ? "today" : n === 1 ? "yesterday" : n + " days ago"; };
const dueTxt = (due, today) => { if (!due) return ""; const n = dayDiff(today, due); return n < 0 ? "overdue " + -n + "d" : n === 0 ? "due today" : n === 1 ? "due tomorrow" : "due " + nice(due); };
const COLORS = ["#0969da","#8250df","#bf3989","#1a7f37","#9a6700","#cf222e","#0a7d8c","#6e5494","#953800"];
const colorOf = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const initials = n => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
const lc = s => String(s || "").toLowerCase();

let raw = null;

/* ---------- turn the reply into what the page shows ---------- */
function build(st, f) {
  const today = st.today || iso(new Date());
  const users = new Map((st.users || []).filter(u => Number(u.active) === 1 || u.active === undefined).map(u => [u.id, u]));
  for (const t of st.tasks || []) if (!users.has(t.user_id)) users.set(t.user_id, {id:t.user_id, name:t.employee, team:""});
  const tasks = new Map((st.tasks || []).map(t => [t.id, t]));
  let items = (st.progress || []).map(p => ({...p}));
  // a project with no subtasks counts as one step
  for (const t of st.tasks || []) if (!items.some(p => p.task_id === t.id))
    items.push({id:"t" + t.id, name:"Whole project", task_id:t.id, status:t.status, note:t.note, updated:t.updated, user_id:t.user_id, employee:t.employee,
      project:t.project, assigned:t.assigned, due:t.due, started:t.started, completed:t.completed, delay_reason:""});
  items = items.filter(p => users.has(p.user_id)).map(p => {
    const last = String(p.updated || p.started || p.assigned || "").slice(0, 10);
    const done = p.status === "Done" || tasks.get(p.task_id)?.status === "Done";
    return {...p, last, done, overdue:!done && !!p.due && p.due < today, delayed:!done && p.status === "Delayed",
      stalled:!done && !p.on_hold && p.status === "In progress" && !!last && wdDiff(last, today) >= 3};
  });
  const team = u => u.team || "No team";
  const keepUser = u => (!f.team || team(u) === f.team) && (!f.q || lc(u.name).includes(lc(f.q)) || lc(u.id).includes(lc(f.q)));
  const people = [...users.values()].filter(keepUser);
  const ids = new Set(people.map(u => u.id));
  const its = items.filter(p => ids.has(p.user_id) && (!f.project || lc(p.project) === lc(f.project)));
  const open = its.filter(p => !p.done);
  const weekAgo = addD(today, -7);

  const pm = new Map();
  for (const p of its) {
    const k = lc(p.project);
    if (!pm.has(k)) pm.set(k, {name:p.project, items:[]});
    pm.get(k).items.push(p);
  }
  const projects = [...pm.values()].map(pr => {
    const o = pr.items.filter(p => !p.done), d = pr.items.filter(p => p.done);
    const starts = pr.items.map(p => p.assigned).filter(Boolean).sort();
    const ends = pr.items.map(p => p.due || p.completed).filter(Boolean).sort();
    const finished = !o.length ? pr.items.map(p => p.completed || p.last).filter(Boolean).sort().pop() || "" : "";
    const state = !o.length ? "done" : o.some(p => p.overdue) ? "late" : o.some(p => p.delayed || p.stalled) ? "risk" : "ok";
    return {...pr, open:o, start:starts[0] || today, end:ends.pop() || today, pct:Math.round(100 * d.length / pr.items.length),
      people:[...new Set(pr.items.map(p => p.user_id))].map(id => users.get(id)), finished, state};
  }).filter(pr => pr.open.length || (pr.finished && pr.finished >= weekAgo))
    .sort((a, b) => (a.state === "done") - (b.state === "done") || a.end.localeCompare(b.end));

  const order = {"In progress":0, Delayed:1, Pending:2};
  const cards = people.map(u => {
    const mine = open.filter(p => p.user_id === u.id).sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || String(a.due || "9").localeCompare(String(b.due || "9")));
    const dates = its.filter(p => p.user_id === u.id).map(p => p.last).concat((st.extras || []).filter(e => e.user_id === u.id).map(e => e.date)).filter(Boolean).sort();
    return {u, team:team(u), mine, projects:new Set(mine.map(p => lc(p.project))).size, last:dates.pop() || "",
      flags:{late:mine.filter(p => p.overdue).length, delay:mine.filter(p => p.delayed).length, stall:mine.filter(p => p.stalled).length}};
  }).sort((a, b) => (!a.mine.length) - (!b.mine.length) || lc(a.u.name).localeCompare(lc(b.u.name)));

  const issues = [];
  for (const p of open) {
    if (p.overdue) issues.push({kind:"late", label:"Past due", p, detail:"Was due " + nice(p.due) + " (" + ago(p.due, today) + ")", w:0});
    if (p.delayed) issues.push({kind:"delay", label:"Delayed", p, detail:p.delay_reason || "No reason given", w:1});
    if (p.stalled) issues.push({kind:"stall", label:"No update", p, detail:"Last update " + nice(p.last) + ", " + wdDiff(p.last, today) + " working days ago", w:2});
  }
  issues.sort((a, b) => a.w - b.w || String(a.p.due).localeCompare(String(b.p.due)));

  const finished = its.filter(p => p.done && (p.completed || p.last) >= weekAgo).sort((a, b) => String(b.completed || b.last).localeCompare(String(a.completed || a.last)));
  const log = (st.history || []).filter(h => ids.has(h.user_id) && h.date >= weekAgo && (!f.project || its.some(p => p.task_id === h.task_id)))
    .map(h => ({date:h.date, who:users.get(h.user_id)?.name, what:(items.find(p => p.task_id === h.task_id)?.project || "") + ((x => x ? " › " + x.name : "")(items.find(p => p.task_id === h.task_id && String(p.id) === String(h.subtask_id)))), text:h.text, kind:h.kind}))
    .concat(f.project ? [] : (st.extras || []).filter(e => ids.has(e.user_id) && e.date >= weekAgo).map(e => ({date:e.date, who:users.get(e.user_id)?.name, what:"Extra work", text:e.note})))
    .sort((a, b) => b.date.localeCompare(a.date));

  const running = projects.filter(p => p.state !== "done");
  return {today, people, cards, projects, running, open, issues, finished, log,
    busy:cards.filter(c => c.mine.length).length, idle:cards.filter(c => !c.mine.length),
    teams:[...new Set([...users.values()].map(team))].sort(), allProjects:[...new Set(items.map(p => p.project))].sort((a, b) => lc(a).localeCompare(lc(b)))};
}

/* ---------- drawing ---------- */
const chip = p => p.overdue ? '<span class="chip late">Past due</span>' : p.delayed ? '<span class="chip delay">Delayed</span>' : p.stalled ? '<span class="chip stall">No update</span>' : p.status === "In progress" ? '<span class="chip prog">In progress</span>' : p.status === "Done" ? '<span class="chip done">Done</span>' : '<span class="chip">Pending</span>';
const avatar = u => '<span class="av" style="--c:' + colorOf(u.id) + '" aria-hidden="true">' + esc(initials(u.name)) + "</span>";

function timeline(m) {
  if (!m.projects.length) return '<div class="ovempty">No projects match these filters.</div>';
  let ws = m.projects.map(p => p.start).sort()[0], we = m.projects.map(p => p.end).sort().pop();
  ws = ws < addD(m.today, -56) ? addD(m.today, -56) : ws > addD(m.today, -7) ? addD(m.today, -7) : ws;
  if (we < addD(m.today, 14)) we = addD(m.today, 14);
  while (D(ws).getDay() !== 1) ws = addD(ws, -1);
  const span = Math.max(1, dayDiff(ws, we) + 1), x = s => Math.max(0, Math.min(100, 100 * dayDiff(ws, s) / span));
  const ticks = []; for (let d = ws; d <= we; d = addD(d, 7)) ticks.push(d);
  const grid = ticks.map(d => '<span class="tick" style="left:' + x(d) + '%"></span>').join("") + '<span class="now" style="left:' + x(m.today) + '%"></span>';
  const scale = '<div class="row scale"><div class="lab"></div><div class="track">' + ticks.map(d => '<span class="tick" style="left:' + x(d) + '%"><span>' + nice(d) + "</span></span>").join("") + '<span class="now" style="left:' + x(m.today) + '%"><span>Today</span></span></div></div>';
  const rows = m.projects.map(pr => {
    const l = x(pr.start), w = Math.max(2, x(addD(pr.end, 1)) - l);
    const sub = pr.state === "done" ? "Finished " + nice(pr.finished) : pr.open.length + " open · " + pr.people.length + (pr.people.length === 1 ? " person" : " people") + " · ends " + nice(pr.end);
    const byP = pr.people.map(u => '<div><h3>' + esc(u.name) + '</h3><ul class="steps">' + pr.items.filter(p => p.user_id === u.id)
      .map(p => "<li><span>" + esc(p.name) + "</span>" + chip(p) + (p.done ? "" : '<span class="due' + (p.overdue ? " late" : "") + '">' + esc(dueTxt(p.due, m.today)) + "</span>") + "</li>").join("") + "</ul></div>").join("");
    return '<details class="row"><summary><div class="lab"><b>' + esc(pr.name) + "</b><small>" + esc(sub) + '</small></div><div class="track">' + grid +
      '<div class="gantt ' + pr.state + '" style="' + (pr.state === "ok" && window.projectSwatch ? "--c:var(--p" + window.projectSwatch(pr.name).slot + ");" : "") + 'left:' + l + "%;width:" + w + '%"><i style="width:' + pr.pct + '%"></i><em>' + pr.pct + "% · " + pr.people.map(u => esc(initials(u.name))).join(" ") + "</em></div></div></summary>" +
      '<div class="inside">' + byP + "</div></details>";
  }).join("");
  return '<div class="tl">' + scale + rows + "</div>";
}

function cards(m) {
  if (!m.cards.length) return '<div class="ovempty">No one matches these filters.</div>';
  return m.cards.map(c => {
    const fl = [c.flags.late && '<span class="chip late">' + c.flags.late + " past due</span>", c.flags.delay && '<span class="chip delay">' + c.flags.delay + " delayed</span>", c.flags.stall && '<span class="chip stall">' + c.flags.stall + " no update</span>"].filter(Boolean).join("");
    const list = c.mine.slice(0, 6).map(p => '<li><span class="pj">' + esc(p.project) + "</span><span>" + esc(p.name) + "</span>" + chip(p) +
      (p.note && p.status !== "Pending" ? '<span class="nt">' + esc(p.note) + "</span>" : "") + '<span class="due' + (p.overdue ? " late" : "") + '">' + esc(dueTxt(p.due, m.today)) + "</span></li>").join("");
    const more = c.mine.length > 6 ? '<p class="load">and ' + (c.mine.length - 6) + " more</p>" : "";
    return '<article class="ovcard' + (c.mine.length ? "" : " idle") + '"><div class="who">' + avatar(c.u) + "<div><b>" + esc(c.u.name) + "</b><small>" + esc(c.team) + "</small></div></div>" +
      (c.mine.length ? '<p class="load">' + c.mine.length + " open " + (c.mine.length === 1 ? "subtask" : "subtasks") + " in " + c.projects + (c.projects === 1 ? " project" : " projects") + "</p>" + (fl ? '<div class="flags">' + fl + "</div>" : "") + '<ul class="steps">' + list + "</ul>" + more
        : '<p class="load">Nothing assigned right now. Free to pick up work.</p>') +
      '<p class="foot">' + (c.last ? "Last update " + esc(ago(c.last, m.today)) : "No updates yet") + "</p></article>";
  }).join("");
}

function issues(m) {
  if (!m.issues.length) return '<div class="ovempty">Nothing is past due, delayed or waiting on an update.</div>';
  return '<div class="ovscroll"><table class="ovstack"><thead><tr><th>What</th><th>Who</th><th>Subtask</th><th>Details</th></tr></thead><tbody>' +
    m.issues.map(i => '<tr><td><span class="chip ' + i.kind + '">' + i.label + "</span></td><td>" + esc(i.p.employee) + "</td><td>" + esc(i.p.name) + "<small>" + esc(i.p.project) + "</small></td><td>" + esc(i.detail) + "</td></tr>").join("") + "</tbody></table></div>";
}

function week(m) {
  $("finished").innerHTML = m.finished.length ? '<ol class="log">' + m.finished.map(p => "<li><time>" + nice(p.completed || p.last) + "</time><b>" + esc(p.employee) + "</b> finished " + esc(p.name) + ' <span class="note">· ' + esc(p.project) + "</span></li>").join("") + "</ol>" : '<div class="ovempty">Nothing finished in the last 7 days.</div>';
  $("updates").innerHTML = m.log.length ? '<ol class="log">' + m.log.map(l => "<li><time>" + nice(l.date) + "</time><b>" + esc(l.who) + "</b> on " + esc(l.what) + ": " + esc(l.text) + "</li>").join("") + "</ol>" : '<div class="ovempty">No updates in the last 7 days.</div>';
}

function summary(m) {
  const L = ["Team overview, " + nice(m.today), m.running.length + " projects running, " + m.busy + " of " + m.cards.length + " people busy.", ""];
  L.push("Projects:"); for (const p of m.running) L.push("- " + p.name + ": " + p.pct + "% done, ends " + nice(p.end) + ", " + p.people.map(u => u.name).join(", "));
  L.push("", "Needs a look:"); if (!m.issues.length) L.push("- Nothing"); for (const i of m.issues) L.push("- " + i.label + ": " + i.p.employee + ", " + i.p.project + " › " + i.p.name + " (" + i.detail + ")");
  L.push("", "Finished in the last 7 days:"); if (!m.finished.length) L.push("- Nothing"); for (const p of m.finished) L.push("- " + p.employee + ": " + p.project + " › " + p.name);
  if (m.idle.length) L.push("", "Free to pick up work: " + m.idle.map(c => c.u.name).join(", "));
  return L.join("\n");
}

let model = null;
const fill = (sel, vals, keep) => { sel.innerHTML = sel.options[0].outerHTML + vals.map(v => '<option value="' + esc(v) + '">' + esc(v) + "</option>").join(""); sel.value = vals.includes(keep) ? keep : ""; };
function draw() {
  if (!raw) return;
  const f = {team:$("team").value, project:$("project").value, q:$("search").value.trim()};
  model = build(raw, f);
  const full = build(raw, {});
  fill($("team"), full.teams, f.team); fill($("project"), full.allProjects, f.project);
  const n = model.issues.length;
  $("finding").textContent = model.running.length + " projects are running in parallel across " + model.busy + " of " + model.cards.length + " people. " +
    (n ? n + (n === 1 ? " subtask needs" : " subtasks need") + " a look." : "Nothing needs a look right now.");
  $("figs").innerHTML = [[model.running.length, "Projects running", ""], [model.busy + " / " + model.cards.length, "People busy", ""], [model.open.length, "Open subtasks", ""],
    [model.issues.filter(i => i.kind === "late").length, "Past due", "bad"], [model.issues.filter(i => i.kind === "delay").length, "Delayed", "warn"], [model.issues.filter(i => i.kind === "stall").length, "No update in 3+ days", "warn"]]
    .map(([v, l, c]) => '<div class="fig ' + (v && v !== "0" ? c : "") + '"><b>' + esc(v) + "</b><span>" + l + "</span></div>").join("");
  $("timeline").innerHTML = timeline(model);
  $("cards").innerHTML = cards(model);
  $("issues").innerHTML = issues(model);
  week(model);
}
// The tracker's admin state has subtasks without owner, project or dates, and no update log.
// Fill those from the parent task, and build the update list from subtask notes.
function adapt(st) {
  const tasks = new Map((st.tasks || []).map(t => [t.id, t]));
  const day = v => String(v || "").slice(0, 10);
  const progress = (st.progress || []).map(p => {
    const t = tasks.get(p.task_id) || {};
    return {...p, user_id:p.user_id ?? t.user_id, employee:p.employee ?? t.employee, project:p.project ?? t.project, assigned:day(p.assigned ?? t.assigned),
      due:day(p.due ?? t.due), started:day(p.started ?? t.started), updated:day(p.updated), completed:day(p.completed ?? (p.status === "Done" ? p.updated : "")),
      delay_reason:p.delay_reason || ""};
  });
  const history = (st.history || (progress.filter(p => p.note && p.updated).map(p => ({user_id:p.user_id, task_id:p.task_id, subtask_id:p.id, date:p.updated, kind:p.status, text:p.note}))));
  const tasks2 = (st.tasks || []).map(t => ({...t, assigned:day(t.assigned), due:day(t.due), started:day(t.started), completed:day(t.completed), updated:day(t.updated)}));
  return {...st, tasks:tasks2, progress, history, extras:st.extras || []};
}
function drawOverview() {
  if (typeof state === "undefined" || !state || state.user?.role !== "admin") return;
  raw = adapt(state);
  $("stamp").textContent = "Updated " + pad(new Date().getHours()) + ":" + pad(new Date().getMinutes());
  draw();
}
window.drawOverview = drawOverview;
drawOverview(); // state may already be loaded if tracker.js finished first
for (const id of ["team", "project"]) $(id).addEventListener("change", draw);
$("search").addEventListener("input", draw);
$("refresh").addEventListener("click", async () => {
  $("refresh").disabled = true;
  try { await window.refresh(); } catch (e) { $("msg").textContent = e.message; $("msg").style.display = "block"; }
  finally { $("refresh").disabled = false; }
});
$("copy").addEventListener("click", async () => {
  if (!model) return;
  try { await navigator.clipboard.writeText(summary(model)); $("copy").textContent = "Copied"; }
  catch { $("copy").textContent = "Copy blocked here"; }
  setTimeout(() => { $("copy").textContent = "Copy weekly summary"; }, 2000);
});
}
new MutationObserver(() => { for (const c of document.querySelectorAll("#overview .ovstack td:not([data-l])")) { let i = 0, p = c; while (p = p.previousElementSibling) i += p.colSpan; c.dataset.l = c.closest("table").rows[0].cells[i]?.textContent || ""; } }).observe(document.getElementById("overview"), {childList:true, subtree:true});
