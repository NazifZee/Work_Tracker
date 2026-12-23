const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let state;
let current = "login";
const selected = new Map();
let attendanceRequest = 0;
let attendanceRows = [];


const TOKEN_KEY = "tracker_token";
async function api(action, data) {
  const config = window.TRACKER_CONFIG || {};
  if (!config.scriptUrl || config.scriptUrl.includes("YOUR-SCRIPT")) {
    throw new Error("Not connected yet: open config.js and paste your Google Apps Script web app URL (see README).");
  }
  let result;
  try {
    // No custom headers on purpose: a plain text/plain POST avoids a CORS preflight, which Apps Script cannot answer.
    const response = await fetch(config.scriptUrl, {
      method: "POST",
      body: JSON.stringify({action, token: localStorage.getItem(TOKEN_KEY) || "", data: data ?? {}}),
    });
    result = await response.json();
  } catch {
    throw new Error("Cannot reach the sheet. Check your internet, and that the web app is deployed with access set to Anyone.");
  }
  if (result.error) {
    if (result.status === 401 && action !== "login") {
      localStorage.removeItem(TOKEN_KEY);
      state = undefined;
      selected.clear();
      $$("dialog[open]").forEach(dialog => dialog.close());
      show("login");
    }
    throw new Error(result.error);
  }
  if (action === "login") localStorage.setItem(TOKEN_KEY, result.data.token);
  if (action === "logout") localStorage.removeItem(TOKEN_KEY);
  return result.data ?? {};
}
function show(view) {
  if (view === "attendance" && state?.user.role !== "admin") return;
  if (view !== "attendance") attendanceRequest++;
  current = view;
  for (const pane of ["login","tasks","dashboard","overview","projects","people","interns","reports","attendance"]) $("#" + pane).hidden = view !== pane;
  $("#nav").hidden = $("#profile").hidden = $("#reload").hidden = view === "login";
  $("#today").textContent = state?.today ?? "";
  $("#location").textContent = {login:"Sign in",tasks:"Tasks",dashboard:"Dashboard",projects:"Projects",people:"Team access",interns:"Interns",reports:"Reports",attendance:"Attendance",overview:"Overview"}[view];
  for (const button of $$("[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current","page");
    else button.removeAttribute("aria-current");
  }
}
const openSubtasks = new Set();
const reportClosed = new Set();
function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}
function table(container, headers, rows, empty) {
  container.replaceChildren();
  if (!rows.length) return container.append(element("p",empty,"empty"));
  const scroll = element("div",undefined,"scroll");
  const grid = element("table");
  const header = grid.createTHead().insertRow();
  for (const name of headers) {
    const cell = element("th",name);
    cell.scope = "col";
    header.append(cell);
  }
  const body = grid.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    let subtaskDetails;
    for (const item of row) {
      const cell = line.insertCell();
      if (item instanceof Node) {
        if (item instanceof Element && item.classList.contains("project-with-subtasks")) {
          subtaskDetails = item.querySelector("details");
          subtaskDetails?.remove();
          grid.classList.add("project-task-table");
        }
        cell.append(item);
      }
      else cell.textContent = item;
    }
    if (subtaskDetails) {
      const detailRow = body.insertRow();
      detailRow.className = "project-subtask-row";
      const cell = detailRow.insertCell();
      cell.colSpan = headers.length;
      cell.append(subtaskDetails);
    }
  }
  scroll.append(grid);
  container.append(scroll);
}
function status(task) {
  if (task.on_hold) return "On hold";
  return task.status === "Pending" && task.due && task.due < state.today ? "Delayed" : task.status;
}
function tag(label) {
  return element("span",label,"tag " + label.toLowerCase());
}
function button(label, action) {
  const control = element("button",label);
  control.type = "button";
  control.addEventListener("click",action);
  return control;
}
const taskHeaders = ["Task","Project","Assigned to","Assigned","Due date","Status","Started","Completed","Last update","Notes"];
function taskValues(task) {
  return [task.name,(task.project || "No project")+(task.round>1?" · Round "+task.round:""),task.employee+" ("+task.user_id.split("~")[0]+(task.user_id.includes("~")?", archived":"")+")",task.assigned || "—",task.due || "—",status(task),
    task.started || "—",task.completed || "—",task.updated || "—",task.note || "—"];
}
function taskRows(tasks, hideName = false, editable = false, report = false) {
  return tasks.map(task => {
    const row = taskValues(task);
    row[1] = (task.project || task.name)+(task.round>1?" · Round "+task.round:"");
    row[5] = tag(row[5]);
    if (editable) {
      const label = element("label",undefined,"task-choice");
      const input = element("input");
      input.type = "checkbox";
      input.checked = selected.has(task.id);
      input.addEventListener("change",()=>{
        if (input.checked) {
          const previous = state.updates?.find(entry=>entry.task_id===task.id);
          selected.set(task.id,{id:task.id,status:task.status,pending:task.status === "Done" ? "" : previous?.pending || "",note:"",activities:{[task.status]:""}});
        } else selected.delete(task.id);
        $$('input[data-task-id="'+task.id+'"]').forEach(box=>{box.checked=input.checked;});
        drawBatch();
      });
      input.dataset.taskId = task.id;
      label.append(input,element("span",row[1]));
      row[1] = label;
    }
    const steps = state.progress.filter(step=>step.task_id===task.id && (report || state.user.role !== "admin" || !$("#subtask-filter").value || String(step.id)===$("#subtask-filter").value));
    if (steps.length && !editable) {
      const group = element("div",undefined,"stack project-with-subtasks");
      group.append(row[1] instanceof Node ? row[1] : element("span",row[1]));
      const details = element("details");
      const openKey = (report ? "r" : "t") + task.id;
      details.open = openSubtasks.has(openKey);
      details.addEventListener("toggle",()=>{ if (details.open) openSubtasks.add(openKey); else openSubtasks.delete(openKey); });
      const finished = steps.filter(step=>step.status === "Done").length;
      details.append(element("summary","Subtasks · "+finished+"/"+steps.length+" done"));
      const subtaskTable = element("div",undefined,"subtask-table");
      const noteHeaders = ["Pending work","Current work","Finished work","Earlier delayed notes"];
      const noteRows = steps.map(subtaskNoteCells);
      const keep = noteHeaders.map((_,index)=>noteRows.some(cells=>cells[index] && cells[index] !== "—"));
      table(subtaskTable,["Subtask","Status","Last update",...noteHeaders.filter((_,index)=>keep[index])],steps.map((step,rowIndex)=>[
        step.name,tag(step.status),step.updated || "No update yet",...noteRows[rowIndex].filter((_,index)=>keep[index]),
      ]),"No subtasks.");
      details.append(subtaskTable);
      group.append(details);
      row[1] = group;
    }
    return hideName ? row.slice(1) : row;
  });
}
function matchesFilters(task) {
  return state.user.role !== "admin" || (
    (!$("#project-filter").value || (task.project || "(No project)") === $("#project-filter").value) &&
    (!$("#subtask-filter").value || state.progress.some(step=>step.task_id===task.id && String(step.id)===$("#subtask-filter").value)) &&
    (!$("#employee-filter").value || task.user_id === $("#employee-filter").value)
  );
}
function workDate(task) {
  return task.updated || task.started || task.assigned || task.due;
}
const adminOpen = new Set();
function userColor(id) {
  let hash = 0;
  for (const ch of String(id).split("~")[0]) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return "hsl(" + ((Math.abs(hash) * 137.508) % 360).toFixed(0) + " 60% 42%)";
}
function personName(id) {
  const user = state.users.find(entry => entry.id === id);
  if (user) return user.name;
  const task = state.tasks.find(entry => entry.user_id === id);
  return task ? task.employee + " (archived)" : String(id).split("~")[0];
}
function isLatestRound(task) {
  return !state.tasks.some(other => other.user_id === task.user_id && (other.project || "").toLowerCase() === (task.project || "").toLowerCase() && other.round > task.round);
}
function extraItems(entries) {
  const list = element("div",undefined,"extra-items");
  for (const entry of entries) {
    const item = element("div",undefined,"extra-item");
    item.append(element("b",entry.date),element("span",entry.note));
    list.append(item);
  }
  return list;
}
function adminCard(group) {
  const card = element("details",undefined,"user-card");
  card.style.setProperty("--user",userColor(group.id));
  card.open = adminOpen.has(group.id);
  card.addEventListener("toggle",()=>{ if (card.open) adminOpen.add(group.id); else adminOpen.delete(group.id); });
  const name = personName(group.id);
  const title = element("span",undefined,"user-name");
  title.append(name,element("small",group.id.split("~")[0]));
  const chips = element("span",undefined,"chips");
  for (const label of ["Pending","In progress","Done","Delayed"]) {
    const count = group.tasks.filter(task=>status(task)===label).length;
    if (count) chips.append(element("span",label+" "+count,"chip "+label.toLowerCase().replace(" ","-")));
  }
  if (group.extras.length) chips.append(element("span","Extra work "+group.extras.length,"chip extra"));
  const person = state.users.find(user=>user.id===group.id);
  if (person && !person.active) chips.append(element("span","Disabled","chip"));
  const initials = name.replace(/\(.*\)/,"").trim().split(/\s+/).map(part=>part[0]).join("").slice(0,2).toUpperCase();
  const summary = element("summary");
  summary.append(element("span",initials,"avatar"),title,chips);
  const body = element("div",undefined,"user-body");
  const rows = taskRows(group.tasks,true).map((row,index)=>{
    const task = group.tasks[index];
    const rework = task.status === "Done" && isLatestRound(task) && !task.user_id.includes("~")
      ? button("Rework",async()=>{
          if (!window.confirm("Start a new round of "+task.project+" for "+task.employee+"? The finished round stays in the history.")) return;
          try { await api("task/rework",{id:task.id,user_id:task.user_id}); await refresh(); $("#notice").textContent = "Rework started."; }
          catch (error) { $("#notice").textContent = error.message; }
        })
      : "";
    return [row[0],row[2],row[3],row[4],row[5],row[6],row[7],row[8],rework];
  });
  const holder = element("div");
  table(holder,["Project","Assigned","Due date","Status","Started","Completed","Last update","Notes",""],rows,"No project tasks in this view.");
  body.append(holder);
  if (group.extras.length) {
    const details = element("details");
    details.open = true;
    details.append(element("summary","Extra work ("+group.extras.length+")"),extraItems(group.extras));
    body.append(details);
  }
  card.append(summary,body);
  return card;
}
function drawAdminGroups(displayed, period, date) {
  const holder = $("#task-list");
  const showExtras = $("#filter").value === "All statuses" && !$("#project-filter").value && !$("#subtask-filter").value;
  const employee = $("#employee-filter").value;
  const extras = showExtras ? state.extras.filter(entry => (period === "all" || entry.date === date) && (!employee || entry.user_id === employee)) : [];
  const groups = new Map();
  const group = id => { if (!groups.has(id)) groups.set(id,{id,tasks:[],extras:[]}); return groups.get(id); };
  for (const task of displayed) group(task.user_id).tasks.push(task);
  for (const entry of extras) group(entry.user_id).extras.push(entry);
  const ordered = [...groups.values()].sort((a,b)=>personName(a.id).localeCompare(personName(b.id)));
  if (!ordered.length) return holder.replaceChildren(element("p","No tasks match this view.","empty"));
  const cards = ordered.map(adminCard);
  const setAll = open => cards.forEach((card,index)=>{ card.open = open; if (open) adminOpen.add(ordered[index].id); else adminOpen.delete(ordered[index].id); });
  const bar = element("div",undefined,"toolbar group-bar");
  bar.append(element("span",ordered.length+" employee"+(ordered.length===1?"":"s")),
    button("Expand all",()=>setAll(true)),button("Collapse all",()=>setAll(false)));
  holder.replaceChildren(bar,...cards);
}
function drawExtras() {
  const holder = $("#extra-list");
  holder.replaceChildren();
  const date = $("#extra-date").value || state.today;
  const entries = (state.extras || []).filter(entry => entry.date === date);
  if (!entries.length) return holder.append(element("p","No extra work for this date.","empty"));
  holder.append(element("h3","Your extra work ("+entries.length+")"),extraItems(entries.slice(0,100)));
}
function reportExtras() {
  const date = $("#report-date").value;
  if (!date || !$("#report-date").checkValidity() || $("#report-project").value) return [];
  const employee = state.user.role === "admin" ? $("#report-employee").value : state.user.id;
  return (state.extras || []).filter(entry => entry.date.startsWith(date) && (!employee || entry.user_id === employee));
}
function drawTasks() {
  const filter = $("#filter").value;
  const period = $("#task-period").value;
  const admin = state.user.role === "admin";
  const date = period === "today" ? state.today : $("#task-date").value;
  const dayMatches = task => [task.assigned,task.due,task.started,task.completed,task.updated].includes(date) || state.progress.some(step=>step.task_id===task.id && step.updated===date);
  const visible = state.tasks.filter(task => matchesFilters(task) &&
    (admin || (task.assigned || task.due) <= state.today || [task.started,task.completed,task.updated].some(Boolean)));
  const timed = visible.filter(task => period === "all" || (date && dayMatches(task)));
  const displayed = timed.filter(task => filter === "All statuses" || status(task) === filter);
  $("#stats").replaceChildren(...["All tasks","In progress","Done","Delayed"].map(label => {
    const card = element("div",undefined,"stat");
    card.append(element("span",label),element("strong",label==="All tasks"?timed.length:timed.filter(task=>status(task)===label).length));
    return card;
  }));
  const headers = taskHeaders.slice(1);
  $("#task-suggestions").hidden = admin;
  if (admin) return drawAdminGroups(displayed,period,date);
  table($("#task-list"),headers,taskRows(displayed,true,!admin),"No tasks match this view.");
  const backlog = visible.filter(task => task.status !== "Done" && workDate(task) && workDate(task) < state.today);
  table($("#suggestion-list"),headers,taskRows(backlog,true,!admin),"No unfinished work from earlier dates.");
}
function subtaskNotes(step) {
  const prefix = "Work notes: ";
  if ((step.note || "").startsWith(prefix)) {
    try {
      const parsed = JSON.parse(step.note.slice(prefix.length));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.fromEntries(Object.entries(parsed).filter(([key,value])=>
          ["Pending","In progress","Finish task","Delayed"].includes(key) && typeof value === "string"));
      }
    } catch {}
  }
  return {[step.status === "Done" ? "Finish task" : step.status]:step.note || ""};
}
function subtaskNoteCells(step) {
  const notes = subtaskNotes(step);
  return [notes.Pending || "—",notes["In progress"] || "—",notes["Finish task"] || "—",
    notes.Delayed || "—"];
}
const DELAY_REASONS = ["Waiting on feedback or approval","Waiting on assets or files","Scope or concept change","Technical issue","Not enough people or time","Underestimated the work","Other"];
function subtaskUpdate(taskId, id, changes, complete = false, delay) {
  const saved = state.progress.find(step=>step.task_id===taskId && String(step.id)===String(id));
  const status = complete ? "Done" : saved?.status === "Done" ? "Done" :
    Object.hasOwn(changes,"In progress") || Object.hasOwn(changes,"Finish task") ? "In progress" :
    Object.hasOwn(changes,"Pending") ? "Pending" : saved?.status || "Pending";
  const note = "Work notes: " + JSON.stringify(changes);
  if (note.length > 3000) throw new Error("Shorten the subtask notes to save them.");
  const update = {id,task_id:taskId,status,note};
  if (delay) { update.delay_reason = delay.reason; update.delay_note = delay.note; }
  return update;
}
function subtaskEditor(task, draft, steps) {
  const group = element("div",undefined,"stack");
  group.append(element("strong","Subtasks"));
  const row = element("div",undefined,"work-status-options");
  const editor = element("div",undefined,"stack");
  draft.openSteps ??= new Set();
  draft.steps ??= {};
  for (const step of steps) {
    const control = button(step.name+" · "+step.status+(step.status !== "Done" && stepTiming(step)?.late ? " · late" : ""),()=>{
      if (draft.openSteps.has(step.id)) draft.openSteps.delete(step.id);
      else draft.openSteps.add(step.id);
      drawBatch();
      $("#step-"+task.id+"-"+step.id)?.focus();
    });
    control.id = "step-"+task.id+"-"+step.id;
    control.setAttribute("aria-expanded",String(draft.openSteps.has(step.id)));
    row.append(control);
    if (!draft.openSteps.has(step.id)) continue;

    const change = draft.steps[step.id] ??= subtaskNotes(step);
    const markEdited = ()=> (draft.editedSteps ??= new Set()).add(step.id);
    const card = element("fieldset",undefined,"task-editor stack");
    card.append(element("legend",step.name));
    const choices = element("div",undefined,"work-status-options");
    const inputs = element("div",undefined,"work-note-grid");
    const labels = {Pending:"Pending work","In progress":"Current work","Finish task":"Finish task notes"};
    if (step.status === "Delayed") labels.Delayed = "Saved delayed notes";
    for (const [status,noteLabel] of Object.entries(labels)) {
      const label = element("label",undefined,"task-choice");
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.checked = Object.hasOwn(change,status);
      checkbox.id = control.id+"-"+status.replaceAll(" ","-");
      checkbox.addEventListener("change",()=>{
        markEdited();
        if (!checkbox.checked) delete change[status];
        else {
          change[status] = "";
        }
        drawBatch();
        document.getElementById(checkbox.id)?.focus();
      });
      label.append(checkbox,element("span",status));
      choices.append(label);
      if (!checkbox.checked || !noteLabel) continue;
      const notes = element("textarea");
      notes.rows = 2;
      notes.maxLength = 900;
      notes.value = change[status];
      notes.addEventListener("input",()=>{change[status]=notes.value; markEdited();});
      const field = element("label",noteLabel);
      field.append(notes);
      inputs.append(field);
    }
    card.append(choices,inputs);
    const delay = (draft.delay ??= {})[step.id] ??= {reason:step.delay_reason || "",note:step.delay_note || ""};
    if (step.due) {
      card.append(element("p","Due "+fmtDay(step.due)+(step.est != null ? " · estimate "+step.est+" working day"+(step.est===1 ? "" : "s") : "")));
      if (step.completed ? step.completed > step.due : state.today > step.due) {
        const why = element("div",undefined,"work-note-grid");
        const reasonField = element("label","Why is this late? (required)");
        const select = element("select");
        select.append(new Option("Pick a reason",""),...DELAY_REASONS.map(reason=>new Option(reason,reason)));
        select.value = delay.reason;
        select.addEventListener("change",()=>{ delay.reason = select.value; markEdited(); });
        reasonField.append(select);
        const detailField = element("label","Details");
        const detail = element("input");
        detail.maxLength = 300;
        detail.placeholder = "What happened, in a line";
        detail.value = delay.note;
        detail.addEventListener("input",()=>{ delay.note = detail.value; markEdited(); });
        detailField.append(detail);
        why.append(reasonField,detailField);
        card.append(why);
      }
    }
    const saveStep = async (control, complete = false)=>{
      control.disabled = true;
      try {
        await api("subtask/progress",subtaskUpdate(task.id,step.id,change,complete,delay));
        draft.openSteps.delete(step.id);
        draft.editedSteps?.delete(step.id);
        delete draft.steps[step.id];
        await refresh();
        $("#notice").textContent = complete ? "Subtask marked done." : "Subtask progress saved.";
      } catch (error) {
        $("#notice").textContent = error.message;
      } finally {
        control.disabled = false;
      }
    };
    const save = button("Save subtask progress",()=>saveStep(save));
    const actions = element("div",undefined,"editor-actions");
    actions.append(save);
    if (step.status !== "Done") {
      const complete = button("Mark subtask done",()=>saveStep(complete,true));
      actions.append(complete);
    }
    card.append(actions);
    editor.append(card);
  }
  group.append(row,editor);
  return group;
}
function drawBatch() {
  if (state.user.role === "admin") selected.clear();
  const fields = $("#batch-fields");
  fields.replaceChildren();
  for (const draft of selected.values()) {
    const task = state.tasks.find(task=>task.id===draft.id);
    if (!task) continue;
    const panel = element("fieldset",undefined,"task-editor stack");
    panel.id = "task-editor-"+task.id;
    panel.append(element("legend",(task.project || task.name)+" · "+task.employee),element("p","Saved status: "+status(task)));
    const steps = state.progress.filter(step=>step.task_id===task.id && (state.user.role !== "admin" || !$("#subtask-filter").value || String(step.id)===$("#subtask-filter").value));
    if (task.on_hold) {
      panel.append(element("p","This project is on hold. Press Resume under Hold and resume to update it."),button("Remove selection",()=>{
        selected.delete(task.id);
        drawTasks();
        drawBatch();
      }));
      fields.append(panel);
      continue;
    }
    if (steps.length) {
      if (!Object.hasOwn(draft.activities,"Done")) panel.append(subtaskEditor(task,draft,steps));
      const choices = element("div",undefined,"editor-actions project-status");
      choices.setAttribute("role","group");
      choices.setAttribute("aria-label","Project status");
      const activeStatus = Object.keys(draft.activities)[0] || status(task);
      for (const value of ["Pending","In progress","Done"]) {
        const choice = button(value === "Done" ? "Mark project done" : value,()=>{
          draft.activities = {[value]:""};
          draft.projectStatusOnly = true;
          drawBatch();
          document.getElementById(choice.id)?.focus();
        });
        choice.id = "project-status-"+task.id+"-"+value.replaceAll(" ","-");
        choice.setAttribute("aria-pressed",String(activeStatus === value));
        choices.append(choice);
      }
      panel.append(element("strong","Project status"),choices,button("Remove selection",()=>{
        selected.delete(task.id);
        drawTasks();
        drawBatch();
      }));
      fields.append(panel);
      continue;
    }
    const statuses = ["Pending","In progress","Done","Delayed"];
    const choices = element("div",undefined,"work-status-options");
    choices.append(element("strong","Work statuses"));
    for (const status of statuses) {
      const label = element("label",undefined,"task-choice");
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.checked = Object.hasOwn(draft.activities,status);
      checkbox.addEventListener("change",()=>{
        if (checkbox.checked) {
          if (status === "Done") draft.activities = {};
          else delete draft.activities.Done;
          draft.activities[status] = "";
        }
        else delete draft.activities[status];
        drawBatch();
      });
      label.append(checkbox,element("span",status));
      choices.append(label);
    }
    function noteField(labelText,value,save) {
      const label = element("label",labelText);
      const field = element("textarea");
      field.rows = 2;
      field.maxLength = 450;
      field.value = value;
      field.addEventListener("input",()=>save(field.value));
      label.append(field);
      return label;
    }
    panel.append(choices);
    const notes = element("div",undefined,"work-note-grid");
    const labels = {Pending:"Pending work","In progress":"Current work",Delayed:"Delayed work"};
    for (const status of statuses) {
      if (labels[status] && Object.hasOwn(draft.activities,status)) {
        notes.append(noteField(labels[status],draft.activities[status],value=>{draft.activities[status]=value;}));
      }
    }
    if (notes.childElementCount) panel.append(notes);
    const previous = state.updates?.find(entry=>entry.task_id===task.id);
    if (!Object.hasOwn(draft.activities,"Done") && task.status !== "Done" && previous && previous.status !== "Done") {
      const details = element("details");
      details.append(element("summary","Previous unfinished work"));
      const grid = element("div",undefined,"work-note-grid previous-work-grid");
      grid.append(element("p",previous.date+" · "+previous.status));
      const lines = previous.current_work.split("\n");
      const unfinished = lines.map((line,index)=>({line,index})).filter(({line})=>/^(Pending|In progress|Delayed)(:|$)/.test(line));
      if (previous.pending && !unfinished.some(({line})=>/^Pending:/.test(line))) {
        grid.append(element("p","Pending: "+previous.pending));
      }
      for (const {line,index} of unfinished) {
        let end = index + 1;
        while (end < lines.length && !/^(Pending|In progress|Delayed|Done)(:|$)|^Tomorrow/.test(lines[end])) end++;
        grid.append(element("p",[line,...lines.slice(index+1,end)].join("\n")));
      }
      if (!unfinished.length && previous.current_work && !/^(Done|Tomorrow)/.test(previous.current_work)) {
        grid.append(element("p",previous.current_work));
      }
      details.append(grid);
      panel.append(details);
    }
    panel.append(button("Remove selection",()=>{
      selected.delete(task.id);
      drawTasks();
      drawBatch();
    }));
    fields.append(panel);
  }
  $("#batch-form").hidden = !selected.size;
}
function reportEmployeeTasks() {
  const employee = state.user.role === "admin" ? $("#report-employee").value : state.user.id;
  return state.tasks.filter(task=>!employee || task.user_id===employee);
}
function reportProjectName(task) {
  return task.project || task.name;
}
function syncReportProjects() {
  const projects = [...new Set(reportEmployeeTasks().map(reportProjectName))].sort();
  setOptions("#report-project",projects.map(name=>[name,name]));
}
function reportTasks() {
  const date = $("#report-date").value;
  const project = $("#report-project").value;
  if (!date || !$("#report-date").checkValidity()) return [];
  return reportEmployeeTasks().filter(task=>
    (!project || reportProjectName(task)===project) &&
    ([task.assigned,task.due,task.started,task.completed,task.updated].some(value=>value?.startsWith(date)) ||
      state.progress.some(step=>step.task_id===task.id && step.updated?.startsWith(date))));
}
function reportUserCard(id, tasks, extras) {
  const card = element("details",undefined,"user-card");
  card.style.setProperty("--user",userColor(id));
  card.open = !reportClosed.has(id);
  card.addEventListener("toggle",()=>{ if (card.open) reportClosed.delete(id); else reportClosed.add(id); });
  const name = personName(id);
  const title = element("span",undefined,"user-name");
  title.append(name,element("small",id.split("~")[0]));
  const chips = element("span",undefined,"chips");
  for (const label of ["Pending","In progress","Done","Delayed"]) {
    const count = tasks.filter(task=>status(task)===label).length;
    if (count) chips.append(element("span",label+" "+count,"chip "+label.toLowerCase().replace(" ","-")));
  }
  if (extras.length) chips.append(element("span","Extra work "+extras.length,"chip extra"));
  const initials = name.replace(/\(.*\)/,"").trim().split(/\s+/).map(part=>part[0]).join("").slice(0,2).toUpperCase();
  const summary = element("summary");
  summary.append(element("span",initials,"avatar"),title,chips);
  const body = element("div",undefined,"user-body");
  if (tasks.length) {
    const rows = taskRows(tasks,true,false,true).map(row=>{ row.splice(1,1); return row; });
    const holder = element("div");
    table(holder,["Project","Assigned","Due date","Status","Started","Completed","Last update","Notes"],rows,"");
    body.append(holder);
  }
  if (extras.length) {
    const details = element("details");
    details.open = true;
    details.append(element("summary","Extra work ("+extras.length+")"),extraItems(extras));
    body.append(details);
  }
  card.append(summary,body);
  return card;
}
function drawAdminReport(tasks, extras) {
  const holder = $("#report-list");
  const groups = new Map();
  const group = id => { if (!groups.has(id)) groups.set(id,{id,tasks:[],extras:[]}); return groups.get(id); };
  for (const task of tasks) group(task.user_id).tasks.push(task);
  for (const entry of extras) group(entry.user_id).extras.push(entry);
  const ordered = [...groups.values()].sort((a,b)=>personName(a.id).localeCompare(personName(b.id)));
  if (!ordered.length) return holder.replaceChildren(element("p","No tasks match these report filters.","empty"));
  const cards = ordered.map(entry=>reportUserCard(entry.id,entry.tasks,entry.extras));
  const bar = element("div",undefined,"toolbar group-bar");
  bar.append(element("span",ordered.length+" employee"+(ordered.length===1?"":"s")),
    button("Expand all",()=>cards.forEach(card=>{ card.open = true; })),button("Collapse all",()=>cards.forEach(card=>{ card.open = false; })));
  holder.replaceChildren(bar,...cards);
}
/* ---------- Project progress report ----------
   Admin: project > phase > employee > subtask. Employee: their own projects > phase > subtask.
   Each subtask shows assigned / started / done / due dates, days estimated and an on-time or late tag;
   click it for every saved note (pending, progress, finish, delayed) and extra work done while it was open. */
const reportClosed2 = new Set();   // project / phase / employee sections the user folded (all start open)
const reportOpenSteps = new Set(); // subtask rows whose notes are showing
let progressView = "project";
const KIND_CHIP = {Pending:"pending",Progress:"in-progress",Finished:"done",Delayed:"delayed","Extra work":"extra"};
function fmtDay(value) {
  if (!value) return "–";
  const date = new Date(value+"T00:00:00");
  return isNaN(date) ? value : date.toLocaleDateString("en-GB",{day:"2-digit",month:"short"});
}
function dayDiff(from, to) { return Math.round((Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z"))/864e5); }
/* Subtasks saved before dates were tracked have no Started/Done of their own: use the task's dates, then the last update. */
function fillStepDates(step) {
  const task = state.tasks.find(item=>item.id===step.task_id) || {};
  const day = value=>value ? String(value).slice(0,10) : "";
  const updated = day(step.updated);
  if (!step.started && step.status !== "Pending") step.started = day(task.started) || updated || step.assigned;
  if (!step.completed && step.status === "Done") step.completed = day(task.completed) || updated;
  if (step.completed && !step.started) step.started = step.completed;
  return step;
}
function stepTiming(step) {
  if (step.on_hold && !step.completed) return {cls:"pending",text:"On hold"};
  if (!step.due) return null;
  if (step.completed) {
    const late = dayDiff(step.due,step.completed);
    return late > 0 ? {cls:"late",text:"Late "+late+"d",late:true} : {cls:"done",text:"On time"};
  }
  const over = dayDiff(step.due,state.today);
  if (over > 0) return {cls:"late",text:"Overdue "+over+"d",late:true,overdue:true};
  return over === 0 ? {cls:"in-progress",text:"Due today"} : {cls:"pending",text:"Due in "+(-over)+"d"};
}
function stepEntries(step) {
  const own = state.history.filter(item=>item.user_id===step.user_id && item.task_id===step.task_id && item.subtask_id===step.id)
    .map(item=>({date:item.date,kind:item.kind,text:item.text}));
  const extras = step.started ? state.extras.filter(item=>item.user_id===step.user_id && item.date>=step.started && item.date<=(step.completed || state.today))
    .map(item=>({date:item.date,kind:"Extra work",text:item.note})) : [];
  return own.concat(extras).sort((a,b)=>a.date.localeCompare(b.date));
}
function noteLine(date, kind, text, label) {
  const line = element("div",undefined,"rp-note");
  line.append(element("b",fmtDay(date)),element("span",kind,"chip "+(KIND_CHIP[kind] || "pending")));
  // keep the note's lines as they were typed; a multi-line note starts under its project name
  const points = String(text || "").split(/\r?\n/).map(part=>part.trim()).filter(Boolean);
  line.append(element("span",(label ? label+(points.length > 1 ? ":\n" : ": ") : "")+points.join("\n"),"rp-text"));
  return line;
}
function reportStepRow(step, admin) {
  const key = step.user_id+"|"+step.task_id+"|"+step.id;
  const isOpen = reportOpenSteps.has(key);
  const timing = stepTiming(step);
  const holder = element("div",undefined,"rp-step");
  const row = element("div",undefined,"rp-grid rp-row"+(isOpen ? " open" : ""));
  const name = element("span",undefined,"rp-name");
  name.append(element("span",isOpen ? "▾" : "▸","rp-caret"),step.name);
  row.append(name,element("span",fmtDay(step.assigned)),element("span",fmtDay(step.started)),element("span",fmtDay(step.completed)),
    element("span",fmtDay(step.due)),element("span",step.est == null ? "–" : step.est+"d"));
  const tag = element("span");
  tag.append(timing ? element("span",timing.text,"chip "+timing.cls) : element("span",step.status,"chip "+step.status.toLowerCase().replace(" ","-")));
  row.append(tag);
  accordion(row,()=>{ if (isOpen) reportOpenSteps.delete(key); else reportOpenSteps.add(key); drawProgressReport(); });
  holder.append(row);
  if (isOpen) {
    const panel = element("div",undefined,"rp-notes");
    const entries = stepEntries(step);
    if (!entries.length) panel.append(element("p","No notes saved for this subtask yet.","empty"));
    for (const entry of entries) panel.append(noteLine(entry.date,entry.kind,entry.text));
    if (step.holds?.length) panel.append(element("p","On hold: "+step.holds.map(([from,to])=>fmtDay(from)+" → "+(to ? fmtDay(to) : "not resumed yet")).join(", ")));
    if (timing?.late) {
      const why = element("div",undefined,"rp-why"+(step.delay_reason ? "" : " missing"));
      why.append(element("strong",step.delay_reason ? "Reason for delay: " : "No reason for the delay added yet."));
      if (step.delay_reason) why.append(document.createTextNode(step.delay_reason+(step.delay_note ? " – "+step.delay_note : "")));
      else if (!admin) why.append(document.createTextNode(" Open Tasks, edit this subtask and pick a reason."));
      panel.append(why);
    }
    holder.append(panel);
  }
  return holder;
}
function reportSection(key, bar, content) {
  const closed = reportClosed2.has(key);
  const section = element("div",undefined,"rp-section");
  bar.classList.add("rp-bar");
  bar.setAttribute("aria-expanded",String(!closed));
  bar.append(element("span",closed ? "▸" : "▾","chev"));
  accordion(bar,()=>{ if (closed) reportClosed2.delete(key); else reportClosed2.add(key); drawProgressReport(); });
  section.append(bar);
  if (!closed) section.append(content());
  return section;
}
function projectState(steps) {
  if (steps.every(step=>step.status==="Done")) return {cls:"done",text:"Completed"};
  if (steps.some(step=>stepTiming(step)?.overdue)) return {cls:"late",text:"Delayed"};
  return steps.some(step=>step.status!=="Pending") ? {cls:"in-progress",text:"In progress"} : {cls:"pending",text:"Pending"};
}
function progressDayView(body) {
  const days = new Map();
  const add = (date,line)=>{ if (!days.has(date)) days.set(date,[]); days.get(date).push(line); };
  for (const item of state.history) {
    const step = state.progress.find(other=>other.task_id===item.task_id && other.id===item.subtask_id);
    add(item.date,{label:(step ? step.project+" · "+step.name : "Subtask"),kind:item.kind,text:item.text});
  }
  for (const item of state.extras) add(item.date,{label:"Extra work",kind:"Extra work",text:item.note});
  if (!days.size) return body.replaceChildren(element("p","No notes saved yet.","empty"));
  body.replaceChildren(...[...days.keys()].sort().reverse().map(date=>{
    const card = element("div",undefined,"rp-day");
    card.append(element("h3",fmtDay(date)+" · "+days.get(date).length+" note"+(days.get(date).length===1 ? "" : "s")));
    for (const line of days.get(date)) card.append(noteLine(date,line.kind,line.text,line.kind==="Extra work" ? "" : line.label));
    return card;
  }));
}
function drawProgressReport() {
  if (!state) return;
  const admin = state.user.role === "admin";
  const body = $("#progress-body");
  setOptions("#pg-project",[...new Set(state.progress.map(step=>step.project))].sort().map(name=>[name,name]));
  if (admin) {
    const people = new Map(state.progress.map(step=>[step.user_id,step.employee+" ("+step.user_id+")"]));
    setOptions("#pg-employee",[...people].sort((a,b)=>a[1].localeCompare(b[1])));
  }
  $("#pg-view-project").setAttribute("aria-pressed",String(progressView==="project"));
  $("#pg-view-day").setAttribute("aria-pressed",String(progressView==="day"));
  if (!admin && progressView === "day") return progressDayView(body);
  const project = $("#pg-project").value, person = admin ? $("#pg-employee").value : "", show = $("#pg-status").value;
  state.progress.forEach(fillStepDates);
  const mine = state.progress.filter(step=>(!project || step.project===project) && (!person || step.user_id===person));
  const byProject = new Map();
  for (const step of mine) { if (!byProject.has(step.project)) byProject.set(step.project,[]); byProject.get(step.project).push(step); }
  const cards = [];
  for (const [name,steps] of [...byProject].sort((a,b)=>a[0].localeCompare(b[0]))) {
    const info = projectState(steps);
    if (show === "open" && info.text === "Completed") continue;
    if (show === "done" && info.text !== "Completed") continue;
    if (show === "late" && !steps.some(step=>stepTiming(step)?.late)) continue;
    const done = steps.filter(step=>step.status==="Done").length;
    const overdue = steps.filter(step=>stepTiming(step)?.overdue).length;
    const lateDone = steps.filter(step=>step.completed && stepTiming(step)?.late).length;
    const people = new Set(steps.map(step=>step.user_id)).size;
    const since = steps.map(step=>step.assigned).filter(Boolean).sort()[0];
    const head = element("div");
    const began = steps.map(step=>step.started).filter(Boolean).sort()[0];
    const finished = info.text === "Completed" ? steps.map(step=>step.completed).filter(Boolean).sort().pop() : "";
    head.append(element("strong",name),element("span",info.text,"chip "+info.cls),element("span","Assigned "+fmtDay(since),"rp-meta"));
    if (began) head.append(element("span","Started "+fmtDay(began),"rp-meta"));
    if (finished) head.append(element("span","Done "+fmtDay(finished),"rp-meta"));
    cards.push(reportSection("p|"+name,head,()=>{
      const inner = element("div",undefined,"stack");
      const tiles = element("div",undefined,"stats rp-tiles");
      for (const [label,value] of [[admin ? "Employees" : "Rounds",admin ? people : new Set(steps.map(step=>step.task_id)).size],["Subtasks done",done+" / "+steps.length],["Overdue",overdue],["Finished late",lateDone]]) {
        const tile = element("div",undefined,"stat");
        tile.append(element("span",label),element("strong",String(value)));
        tiles.append(tile);
      }
      inner.append(tiles);
      PHASES.forEach((phase,index)=>{
        const inPhase = steps.filter(step=>step.phase===phase.key);
        if (!inPhase.length) return;
        const phaseDone = inPhase.filter(step=>step.status==="Done").length;
        const phaseHead = element("div");
        phaseHead.append(element("span",String(index+1).padStart(2,"0"),"phase-no"),element("strong",phase.label),element("span",phase.team,"pill"),element("span",phaseDone+"/"+inPhase.length+" done","pill"));
        inner.append(reportSection("f|"+name+"|"+phase.key,phaseHead,()=>{
          const content = element("div",undefined,"rp-phase-body");
          const header = element("div",undefined,"rp-grid rp-head");
          for (const label of ["Subtask","Assigned","Started","Done","Due","Est","Timing"]) header.append(element("span",label));
          const groups = new Map();
          for (const step of inPhase) { const id = step.user_id+"|"+step.task_id; if (!groups.has(id)) groups.set(id,[]); groups.get(id).push(step); }
          const block = steps=>{
            const table = element("div",undefined,"rp-table");
            table.append(header.cloneNode(true),...steps.map(step=>reportStepRow(step,admin)));
            return table;
          };
          if (!admin) { content.append(block(inPhase)); return content; }
          for (const [id,list] of [...groups].sort((a,b)=>a[1][0].employee.localeCompare(b[1][0].employee))) {
            const first = list[0], count = list.filter(step=>step.status==="Done").length;
            const userHead = element("div");
            userHead.append(element("span",first.employee.slice(0,1).toUpperCase(),"avatar"),element("strong",first.employee),
              element("span",first.user_id+(first.round>1 ? " · Round "+first.round : ""),"rp-meta"),element("span",count+"/"+list.length+" done","pill"));
            content.append(reportSection("u|"+name+"|"+phase.key+"|"+id,userHead,()=>block(list)));
          }
          return content;
        }));
      });
      return inner;
    }));
  }
  if (!cards.length) return body.replaceChildren(element("p",mine.length ? "No projects match these filters." : "No assigned subtasks yet.","empty"));
  body.replaceChildren(...cards);
}
function drawReports() {
  drawProgressReport();
  const date = $("#report-date").value;
  const admin = state.user.role === "admin";
  const employee = $("#report-employee");
  const scope = [date,$("#report-project").value,admin && employee.value ? employee.selectedOptions[0].text : ""];
  $("#report-range").textContent = date ? scope.filter(Boolean).join(" · ") : "Choose a reporting date.";
  const extras = reportExtras();
  const box = $("#report-extras");
  box.replaceChildren();
  if (admin) {
    drawAdminReport(reportTasks(),extras);
    return;
  }
  table($("#report-list"),taskHeaders,taskRows(reportTasks(),false,false,true),extras.length ? "No project tasks in this period." : "No tasks match these report filters.");
  if (extras.length) {
    const holder = element("div");
    table(holder,admin ? ["Employee","Date","Extra work"] : ["Date","Extra work"],extras.map(entry=>admin ? [personName(entry.user_id),entry.date,entry.note] : [entry.date,entry.note]),"");
    box.append(element("h3","Extra work"),holder);
  }
}
function syncSubtaskFilter() {
  const project = $("#project-filter").value;
  setOptions("#subtask-filter",state.subtasks.filter(step=>!project || step.project===project)
    .map(step=>[String(step.id),project ? step.name : step.project+" · "+step.name]));
}
function setOptions(selector, options) {
  const control = $(selector);
  const previous = control.value;
  control.replaceChildren(new Option("All",""),...options.map(([id,label])=>new Option(label,id)));
  if (options.some(([id])=>id===previous)) control.value = previous;
}
function collapsibleList(list, count, label, open = false) {
  if (count <= 10) return list;
  const details = element("details");
  details.open = open;
  details.append(element("summary",label+" ("+count+")"),list);
  return details;
}
/* The three separate phases every project is split into. `key` is what the sheet stores. */
const PHASES = [
  {key:"R&D",label:"R&D",team:"Whole team"},
  {key:"Art",label:"Art team",team:"Artists"},
  {key:"Development",label:"Development team",team:"Developers"}
];
const phaseOf = step => PHASES.find(phase=>phase.key===step.phase) || PHASES[2];
const openPhases = new Set();   // "project|phase" keys of phase sections that are open
const openSteps = new Set();    // ids of subtasks whose nested subtasks are showing
let libraryPhase = "Art";
function leafCount(steps) { return steps.filter(step=>!steps.some(other=>other.parent===step.id)).length; }
function accordion(bar, toggle) {
  bar.setAttribute("role","button");
  bar.tabIndex = 0;
  bar.addEventListener("click",event=>{ if (!event.target.closest("button")) toggle(); });
  bar.addEventListener("keydown",event=>{ if ((event.key==="Enter" || event.key===" ") && event.target===bar) { event.preventDefault(); toggle(); } });
}
function manageSubtasks(project) {
  const group = element("div",undefined,"phase-list");
  const steps = state.subtasks.filter(step=>step.project===project);
  function edit(step, parent, phase) {
    const dialog = $("#subtask-name");
    const form = $("form",dialog);
    form.dataset.action = step ? "subtask/rename" : "subtask";
    form.elements.namedItem("project").value = project;
    form.elements.namedItem("id").value = step?.id ?? "";
    form.elements.namedItem("parent").value = parent?.id ?? "";
    form.elements.namedItem("phase").value = step?.phase ?? parent?.phase ?? phase ?? "Development";
    form.elements.namedItem("name").value = step?.name ?? "";
    form.elements.namedItem("est").value = step?.est ?? "";
    $("h2",dialog).textContent = step ? "Edit subtask" : parent ? "Add subtask inside "+parent.name : "Add subtask";
    dialog.showModal();
  }
  const redraw = ()=>drawProjectList();
  function stepRow(step, mine, depth) {
    const kids = mine.filter(other=>other.parent===step.id);
    const holder = element("div");
    const actions = [button("+ Sub",()=>{ openSteps.add(step.id); edit(undefined,step); }),button("Edit",()=>edit(step)),button("Delete",async()=>{
      if (!confirm("Delete "+step.name+(kids.length ? ", every subtask inside it," : "")+" and its progress for every assigned employee?")) return;
      try {
        await api("subtask/delete",{id:step.id});
        await refresh();
      } catch (error) { $("#notice").textContent = error.message; }
    })];
    const estimate = step.est == null ? null : element("span",step.est+"d","pill");
    if (!kids.length) {
      const line = element("div",undefined,"subtask-line step-leaf");
      line.append(element("span",step.name,"step-name"),...(estimate ? [estimate] : []),...actions);
      holder.append(line);
      return holder;
    }
    const isOpen = openSteps.has(step.id);
    const bar = element("div",undefined,"step-bar"+(isOpen ? " open" : ""));
    bar.setAttribute("aria-expanded",String(isOpen));
    bar.append(element("strong",step.name,"step-name"),element("span",leafCount(descendants(mine,step))+" subtasks","pill"),...actions,element("span",isOpen ? "▾" : "▸","chev"));
    accordion(bar,()=>{ if (isOpen) openSteps.delete(step.id); else openSteps.add(step.id); redraw(); });
    holder.append(bar);
    if (isOpen) {
      const inner = element("div",undefined,"step-kids");
      for (const kid of kids) inner.append(stepRow(kid,mine,depth+1));
      holder.append(inner);
    }
    return holder;
  }
  function descendants(mine, step) {
    const out = [];
    const walk = parent=>{ for (const kid of mine.filter(other=>other.parent===parent.id)) { out.push(kid); walk(kid); } };
    walk(step);
    return out;
  }
  PHASES.forEach((phase,index)=>{
    const mine = steps.filter(step=>phaseOf(step)===phase);
    const key = project+"|"+phase.key;
    const isOpen = openPhases.has(key);
    const section = element("div",undefined,"phase-section");
    const bar = element("div",undefined,"phase-bar"+(isOpen ? " open" : ""));
    bar.setAttribute("aria-expanded",String(isOpen));
    bar.append(element("span",String(index+1).padStart(2,"0"),"phase-no"),element("strong",phase.label),element("span",phase.team,"pill"),
      element("span",leafCount(mine)+" subtasks","pill"),element("span",isOpen ? "▾" : "▸","chev"));
    accordion(bar,()=>{ if (isOpen) openPhases.delete(key); else openPhases.add(key); redraw(); });
    section.append(bar);
    if (isOpen) {
      const body = element("div",undefined,"phase-body");
      const parents = mine.filter(step=>mine.some(other=>other.parent===step.id));
      const tops = mine.filter(step=>!mine.some(other=>other.id===step.parent));
      if (!tops.length) body.append(element("p","No subtasks yet.","empty"));
      for (const step of tops) body.append(stepRow(step,mine,0));
      const actions = element("div",undefined,"phase-actions");
      const add = button("+ Add subtask",()=>edit(undefined,undefined,phase.key));
      add.classList.add("add-subtask");
      actions.append(add);
      if (parents.length) {
        const all = parents.every(step=>openSteps.has(step.id));
        actions.append(button(all ? "Collapse all" : "Expand all",()=>{ for (const step of parents) all ? openSteps.delete(step.id) : openSteps.add(step.id); redraw(); }));
      }
      body.append(actions);
      section.append(body);
    }
    group.append(section);
  });
  return group;
}
function renderCommonSubtasks() {
  const form = $('form[data-action="common-subtask/apply"]');
  const phase = PHASES.find(item=>item.key===libraryPhase) || PHASES[1];
  form.elements.namedItem("phase").value = phase.key;
  $('form[data-action="common-subtask"]').elements.namedItem("phase").value = phase.key;
  $("#library-target").textContent = "adds to "+phase.label;
  $("#apply-phase").textContent = phase.label;
  $("#phase-tabs").replaceChildren(...PHASES.map(item=>{
    const tab = button(item.label,()=>{ libraryPhase = item.key; renderCommonSubtasks(); });
    tab.setAttribute("role","tab");
    tab.setAttribute("aria-selected",String(item===phase));
    return tab;
  }));
  const entriesFor = {
    subtasks:state.commonSubtasks.filter(entry=>entry.phase===phase.key),
    projects:state.projects
  };
  for (const [selector, field] of [["#common-subtask-options","subtasks"],["#common-project-options","projects"]]) {
    const entries = entriesFor[field];
    const container = $(selector);
    const list = element("div",undefined,"horizontal-project-list");
    const previous = new Set(new FormData(form).getAll(field));
    for (const {name} of entries) {
      const wrap = element("div",undefined,"chip-wrap"+(field==="subtasks" ? " has-remove" : ""));
      const label = element("label",undefined,"task-choice");
      const input = element("input");
      input.type = "checkbox";
      input.name = field;
      input.value = name;
      input.checked = previous.has(name);
      label.append(input,element("span",name));
      wrap.append(label);
      if (field==="subtasks") {
        const remove = button("×",async()=>{
          if (!confirm("Remove "+name+" from the "+phase.label+" library? Projects that already have it keep it.")) return;
          try {
            await api("common-subtask/delete",{name,phase:phase.key});
            await refresh();
          } catch (error) { $("#notice").textContent = error.message; }
        });
        remove.className = "chip-remove";
        remove.setAttribute("aria-label","Remove "+name+" from the library");
        wrap.append(remove);
      }
      list.append(wrap);
    }
    if (!entries.length) list.append(element("p",field==="projects"?"Create a project first.":"No common subtasks in this phase yet. Add one above.","empty"));
    container.replaceChildren(list);
  }
  $("button.primary",form).disabled = !state.projects.length || !entriesFor.subtasks.length;
}
function drawProjectList() {
  const projectList = $("#project-list");
  projectList.replaceChildren();
  if (!state.projects.length) projectList.append(element("p","No projects yet.","empty"));
  if (state.leftovers.length) {
    // projects deleted before, whose tasks are still on employee sheets
    const box = element("div",undefined,"card daily-card");
    box.append(element("h3","Deleted projects still on employee sheets"));
    for (const name of state.leftovers) {
      const row = element("div",undefined,"daily-row");
      const erase = button("Erase",async()=>{
        if (!window.confirm("Erase "+name+" from every employee? Their tasks, progress and notes for it are removed. This cannot be undone here.")) return;
        try { await api("project/delete",{name}); await refresh(); $("#notice").textContent = name+" erased."; }
        catch(error) { $("#notice").textContent = error.message; }
      });
      erase.classList.add("danger");
      row.append(element("strong",name),erase);
      box.append(row);
    }
    projectList.append(box);
  }
  for (const project of state.projects) {
    const card = element("div",undefined,"project-card");
    const count = leafCount(state.subtasks.filter(step=>step.project===project.name));
    const title = element("div",undefined,"project-title");
    title.append(element("strong",project.name),element("small",count+" subtask"+(count===1?"":"s")+" in 3 phases"));
    const head = element("div",undefined,"project-head");
    head.append(title,button("Delete project",async()=>{
      if (!window.confirm("Delete "+project.name+"? It is also removed from every employee: their tasks, progress and notes for it. This cannot be undone here.")) return;
      try {
        await api("project/delete",{name:project.name});
        await refresh();
        $("#notice").textContent = "Project deleted.";
      } catch(error) {
        $("#notice").textContent = error.message;
      }
    }));
    head.lastChild.classList.add("danger");
    card.append(head,manageSubtasks(project.name));
    projectList.append(card);
  }
}
async function refresh() {
  const next = await api("state");
  if (!next.user || !Array.isArray(next.tasks)) throw new Error("Invalid server response. Deploy the updated Code.gs web app and refresh.");
  for (const key of ["progress","users","subtasks","commonSubtasks","projects","updates","extras","history","daily","interns","leftovers"]) {
    if (!Array.isArray(next[key])) next[key] = [];
  }
  state = next;
  const admin = state.user.role === "admin";
  $$("[data-admin]").forEach(node => { node.hidden = !admin; });
  $("#identity").textContent = state.user.name;
  $("#password-button").hidden = !admin;
  // the Interns tab: the admin always sees it; an employee sees it only when interns have been given to them to train
  const mentor = !admin && state.interns.length > 0;
  $('[data-view="interns"]').hidden = !(admin || mentor);
  $("#new-intern").hidden = !admin;
  $("#interns h1").textContent = admin ? "Interns" : "My interns";
  $("#interns .intro p").textContent = admin ? "Add interns, give them daily tasks and follow their progress. An intern signs in with their login ID only." : "Interns you are training. Give them daily tasks and read their start and finish times, notes and late reasons.";
  $("#role").textContent = (admin?"Admin":"Employee") + " · " + state.user.id;
  $("#tasks-title").textContent = admin?"Team tasks":"My tasks";
  $$("[data-employee]").forEach(node => { node.hidden = admin; });
  const extraDate = $("#extra-date");
  extraDate.max = state.today;
  extraDate.defaultValue = state.today;
  if (!extraDate.value) extraDate.value = state.today;
  $("#task-date").value ||= state.today;
  $("#task-date").max = admin ? "" : state.today;
  $("#report-date").max = admin ? "" : state.today.slice(0,$("#period").value==="month"?7:10);
  $("#report-date").value ||= state.today;
  setOptions("#project-filter",[...new Set([...state.projects.map(project=>project.name),...state.tasks.map(task=>task.project || "(No project)")])].sort().map(name=>[name,name]));
  syncSubtaskFilter();
  const reportEmployees = new Map(state.users.map(user=>[user.id,user.name+" ("+user.id+")"]));
  if (admin) for (const task of state.tasks) if (!reportEmployees.has(task.user_id)) reportEmployees.set(task.user_id,taskValues(task)[2]);
  setOptions("#report-employee",[...reportEmployees]);
  syncReportProjects();
  setOptions("#employee-filter",state.users.map(user=>[user.id,user.name+" ("+user.id+")"]));
  for (const id of selected.keys()) if (!state.tasks.some(task=>task.id===id)) selected.delete(id);
  drawBatch();
  show(current === "login" ? (admin ? "dashboard" : "tasks") : (!admin && (mentor ? ["people","projects","attendance","overview","dashboard"] : ["people","interns","projects","attendance","overview","dashboard"]).includes(current)) ? "tasks" : current);
  drawTasks();
  drawReports();
  window.drawOverview?.();
  window.drawDashboard?.();
  if (!admin) drawExtras();
  drawDaily();
  drawHolds();
  renderCommonSubtasks();
  drawProjectList();
  drawMembers();
  drawInterns();
}
/* Employee teams are saved in the Users sheet. Art, Development and R&D always exist; more can be added (Config > Teams). */
const BUILTIN_TEAMS = [["Art","Art team","Artists"],["Development","Development team","Developers"],["R&D","R&D team","Researchers"]];
function allTeams() { return BUILTIN_TEAMS.concat((state.teams || []).map(name=>[name,name,"Custom team"])); }
function teamLabel(key) { return allTeams().find(team=>team[0]===key)?.[1] || key; }
function fillTeamSelect(select, value) {
  select.replaceChildren(new Option(select.name==="team" ? "Choose later" : "Choose team",""),...allTeams().map(team=>new Option(team[1],team[0])));
  select.value = value || "";
}
function manageTeams() {
  const box = element("div",undefined,"stack");
  const form = element("div",undefined,"apply-row");
  const input = element("input");
  input.maxLength = 40; input.placeholder = "New team name, e.g. QA, Sound, Design";
  const add = button("Add team",async()=>{
    if (!input.value.trim()) return;
    try { await api("team/add",{name:input.value}); await refresh(); }
    catch(error) { $("#notice").textContent=error.message; }
  });
  input.addEventListener("keydown",event=>{ if (event.key==="Enter") add.click(); });
  form.append(input,add);
  box.append(element("strong","Teams"),form);
  const chips = element("div",undefined,"chips");
  chips.style.marginLeft = "0";
  for (const [key,label] of allTeams()) {
    const custom = (state.teams || []).includes(key);
    const chip = element("span",undefined,"chip");
    chip.append(label);
    if (custom) {
      const remove = element("button","Remove","remove-team");
      remove.type = "button"; remove.title = "Remove team "+label;
      remove.addEventListener("click",async()=>{
        if (!window.confirm("Remove team "+label+"? Its employees move to No team yet.")) return;
        try { await api("team/delete",{name:key}); await refresh(); }
        catch(error) { $("#notice").textContent=error.message; }
      });
      chip.append(remove);
    }
    chips.append(chip);
  }
  box.append(chips,element("p","Teams you add can be removed with Remove. Art, Development and R&D are built in and stay.","hint"));
  return box;
}
function teamOf(userId) { return state.users.find(user=>user.id===userId)?.team || ""; }
/* Change a person's login ID (Team access and Interns tab). Their tasks and history move with them. */
function openIdDialog(user) {
  let dialog = $("#id-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "id-dialog";
    dialog.innerHTML = '<form class="stack"><h2></h2><p>This is what they type to sign in. Their tasks, notes and attendance stay with them. They will need the new ID next time they sign in.</p><label>New login ID<input name="id" maxlength="40" autocomplete="off"></label><div class="form-error" role="alert"></div><footer><button type="button" data-x>Cancel</button><button class="primary">Change ID</button></footer></form>';
    document.body.append(dialog);
    const form = $("form",dialog);
    $("[data-x]",dialog).addEventListener("click",()=>dialog.close());
    form.addEventListener("input",()=>{ $(".form-error",dialog).textContent = ""; });
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      const error = $(".form-error",dialog), id = form.elements.id.value.trim();
      const person = state.users.find(item=>item.id===dialog.dataset.user);
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(id)) { error.textContent = "3 to 40 letters, numbers, dot, dash or underscore, no spaces."; return; }
      if (id.toLowerCase() === dialog.dataset.user.toLowerCase()) { error.textContent = "That is already the login ID."; return; }
      try {
        await api("member/id",{id:dialog.dataset.user,new_id:id});
        dialog.close();
        await refresh();
        $("#notice").textContent = (person?.name || "The person")+" now signs in with "+id.toLowerCase()+".";
      } catch(problem) { error.textContent = problem.message; }
    });
  }
  dialog.dataset.user = user.id;
  $("h2",dialog).textContent = "Change login ID for "+user.name;
  $('input[name="id"]',dialog).value = user.id;
  $(".form-error",dialog).textContent = "";
  dialog.showModal();
  $('input[name="id"]',dialog).select();
}
/* ---------- Intern daily tasks ----------
   Not projects: the admin adds a task for ONE intern (Team access > Add daily task); the intern sees it in a card at the top
   of their Tasks screen, taps Start and Finish (the time is saved), and is told when a new task arrives. */
const newDaily = new Set();   // task ids that were new when this page loaded, so their "New" tag stays visible
function fmtStamp(value) {
  if (!value) return "";
  const [day,time] = String(value).split(" ");
  return day === state.today ? time : fmtDay(day)+" "+time;
}
/* A daily task is late when it is not finished by the day it was set for (or was finished after that day). */
function dailyLate(task) {
  return task.status === "Done" ? String(task.completed).slice(0,10) > task.assigned : state.today > task.assigned;
}
/* Days a daily task took: from the day it was set for to the day it was finished (or today), counting both days. */
function dailyDays(task) {
  const end = task.status === "Done" ? String(task.completed).slice(0,10) || task.assigned : state.today;
  return Math.max(0,dayDiff(task.assigned,end)+1);   // 0 = set for a future date
}
const dailyDaysText = days => days+" day"+(days===1 ? "" : "s");
const dailyDraft = new Map();   // typed-but-unsaved note and late reason per task, so a refresh does not wipe them
const taskFold = new Map();     // task id -> opened or closed by the user
const openDays = new Set();     // "task id|date" of the days that are open
const linesOf = text => String(text || "").split(/\r?\n/).map(part=>part.trim()).filter(Boolean).join("\n");
/* A task shown closed; click it to open. Returns the box and the part inside it. */
function taskFolder(task, openFirst, chips) {
  const holder = element("details",undefined,"task-fold");
  holder.open = taskFold.has(task.id) ? taskFold.get(task.id) : openFirst;
  holder.addEventListener("toggle",()=>taskFold.set(task.id,holder.open));
  const head = element("span",undefined,"task-head");
  const title = element("strong",task.title);
  const side = element("span",undefined,"daily-actions");
  side.append(...chips);
  head.append(title,side);
  const summary = element("summary");
  summary.append(head);
  const body = element("div",undefined,"task-in");
  holder.append(summary,body);
  return {holder,body,title};
}
const statusChip = task => element("span",task.status,"chip "+task.status.toLowerCase().replace(" ","-"));
/* The intern's updates, one drop-down per day. Working days with nothing written show "No update".
   skipToday: the intern's own screen, where today's update is in the box below. */
function dayByDay(task, skipToday) {
  const log = task.days || {};
  const dates = new Set(Object.keys(log));
  const end = task.status === "Done" ? String(task.completed).slice(0,10) : state.today;
  const day = new Date(task.assigned+"T00:00:00Z");
  for (let i = 0; i < 366 && !isNaN(day); i++, day.setUTCDate(day.getUTCDate()+1)) {
    const value = day.toISOString().slice(0,10);
    if (value > end) break;
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) dates.add(value);
  }
  if (skipToday) dates.delete(state.today);
  if (!dates.size) return null;
  const box = element("div",undefined,"day-log");
  for (const date of [...dates].sort()) {
    const number = dayDiff(task.assigned,date)+1;
    const label = (number > 0 ? "Day "+number+" · " : "")+fmtDay(date);
    if (!log[date]) { box.append(element("div",label+" · No update","day-item day-none")); continue; }
    const item = element("details",undefined,"day-item");
    const key = task.id+"|"+date;
    item.open = openDays.has(key);
    item.addEventListener("toggle",()=>{ if (item.open) openDays.add(key); else openDays.delete(key); });
    item.append(element("summary",label),element("div",linesOf(log[date]),"day-text"));
    box.append(item);
  }
  return box;
}
function dailyRow(task, canWork) {
  // open by itself: the task being worked on now, or today's task that is not finished
  const openFirst = canWork && task.status !== "Done" && (task.status === "In progress" || task.assigned === state.today);
  const {holder,body,title} = taskFolder(task,openFirst,[statusChip(task)]);
  if (newDaily.has(task.id)) title.after(element("span","New","chip extra daily-new"));
  const meta = [fmtDay(task.assigned)];
  if (task.started) meta.push("Started "+fmtStamp(task.started));
  if (task.completed) meta.push("Finished "+fmtStamp(task.completed));
  body.append(element("small",meta.join(" · ")));
  if (task.reopen_note && task.status !== "Done") body.append(element("div","Reopened, please check again: "+task.reopen_note,"daily-banner"));
  const history = task.days ? dayByDay(task,canWork) : null;
  if (history) body.append(history);
  if (!canWork) return holder;
  let draft = dailyDraft.get(task.id);
  // the box holds today's update only, so it starts empty each new day
  if (!draft || draft.day !== state.today) draft = {day:state.today,note:(task.days ? task.days[state.today] : task.note) || "",reason:task.delay_reason || "",detail:task.delay_note || ""};
  dailyDraft.set(task.id,draft);
  const late = dailyLate(task);
  const area = element("div",undefined,"daily-notes");
  const noteField = element("label","Today's update · "+fmtDay(state.today));
  const note = element("textarea");
  note.rows = 2; note.maxLength = 1000; note.value = draft.note;
  note.placeholder = "What did you do today? Press Enter after each point.";
  note.addEventListener("input",()=>{ draft.note = note.value; message.textContent = ""; });
  noteField.append(note);
  area.append(noteField);
  let reason, detail;
  if (late || draft.reason) {
    const whyField = element("label",late && task.status !== "Done" ? "Why is it late? (needed to finish)" : "Why was it late?");
    reason = element("select");
    reason.append(new Option("Pick a reason",""),...DELAY_REASONS.map(item=>new Option(item,item)));
    reason.value = draft.reason;
    reason.addEventListener("change",()=>{ draft.reason = reason.value; message.textContent = ""; });
    whyField.append(reason);
    const detailField = element("label","Details");
    detail = element("input");
    detail.maxLength = 300; detail.placeholder = "What happened, in a line"; detail.value = draft.detail;
    detail.addEventListener("input",()=>{ draft.detail = detail.value; });
    detailField.append(detail);
    area.append(whyField,detailField);
  }
  const message = element("div",undefined,"form-error");
  const save = async (next,control)=>{
    if (next === "Done" && late && !draft.reason) { message.textContent = "Pick why it is late first."; return; }
    control.disabled = true;
    try {
      await api("daily/progress",{id:task.id,status:next,note:draft.note,delay_reason:draft.reason,delay_note:draft.detail});
      dailyDraft.delete(task.id);
      await refresh();
    } catch(error) { message.textContent = error.message; control.disabled = false; }
  };
  const buttons = element("div",undefined,"daily-actions");
  const make = (label,next,primary)=>{ const control = button(label,()=>save(next,control)); if (primary) control.classList.add("primary"); buttons.append(control); };
  if (task.status === "Pending") make("Start","In progress");
  if (task.status === "In progress") make("Finish","Done");
  make("Save note","",false);
  area.append(buttons,message);
  body.append(area);
  return holder;
}
/* Employee: put a project on hold when other work comes in, and resume it later. */
function drawHolds() {
  let card = $("#hold-card");
  if (!card) {
    card = element("div",undefined,"card daily-card");
    card.id = "hold-card";
    $("#tasks").insertBefore(card,$("#stats"));
  }
  const open = state.user.role === "admin" ? [] : state.tasks.filter(task=>task.status !== "Done" && task.user_id === state.user.id);
  card.hidden = !open.length;
  card.replaceChildren(element("h2","Hold and resume"),element("p","Other work came in? Put a project on hold. Hold days are not counted as late."));
  for (const task of open) {
    const row = element("div",undefined,"daily-row");
    const info = element("div");
    const since = task.on_hold ? task.holds[task.holds.length-1][0] : "";
    info.append(element("strong",(task.project || task.name)+(task.round>1 ? " · Round "+task.round : "")),element("small",task.on_hold ? "On hold since "+fmtDay(since) : task.status));
    const control = button(task.on_hold ? "Resume" : "Hold",async()=>{
      control.disabled = true;
      try {
        await api("task/hold",{id:task.id,hold:!task.on_hold});
        await refresh();
        $("#notice").textContent = task.on_hold ? "Resumed." : "Put on hold.";
      } catch(error) { $("#notice").textContent = error.message; control.disabled = false; }
    });
    row.append(info,control);
    card.append(row);
  }
}
function drawDaily() {
  let card = $("#daily-card");
  if (!card) {
    card = element("div",undefined,"card daily-card");
    card.id = "daily-card";
    $("#tasks").insertBefore(card,$("#stats"));
  }
  const own = state.daily.filter(task=>task.user_id===state.user.id);   // a mentor's list also holds their interns' tasks: those are not theirs
  const mine = state.user.role !== "admin" && (state.user.level === "Intern" || own.length > 0);
  card.hidden = !mine;
  if (!mine) return;
  const unseen = own.filter(task=>!task.seen);
  unseen.forEach(task=>newDaily.add(task.id));
  const order = (a,b)=>a.assigned.localeCompare(b.assigned) || a.id-b.id;
  const now = own.filter(task=>task.assigned <= state.today && (task.status !== "Done" || String(task.completed).slice(0,10) === state.today)).sort(order);
  const later = own.filter(task=>task.assigned > state.today).sort(order);
  const fresh = own.filter(task=>newDaily.has(task.id)).length;
  card.replaceChildren(element("h2","My daily tasks"),element("p","Tap Start when you begin a task and Finish when you are done. The time is saved."));
  if (fresh) card.append(element("div","Your admin added "+fresh+" new task"+(fresh===1 ? "" : "s")+" for you.","daily-banner"));
  if (!now.length) card.append(element("p","No tasks for today. Your admin will add them here.","empty"));
  for (const task of now) card.append(dailyRow(task,true));
  if (later.length) {
    card.append(element("h3","Coming up"));
    for (const task of later) card.append(dailyRow(task,false));
  }
  if (unseen.length) {
    unseen.forEach(task=>{ task.seen = true; });
    api("daily/seen").catch(()=>{});
    $("#notice").textContent = "Your admin added "+unseen.length+" new daily task"+(unseen.length===1 ? "" : "s")+" for you.";
  }
}
function openDaily(user) {
  let dialog = $("#daily-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "daily-dialog";
    dialog.innerHTML = '<form class="stack"><h2></h2><p>This task goes to this intern only. It is not a project.</p><label>Task<input name="title" maxlength="200" autocomplete="off"></label><label>Date<input type="date" name="date"></label><div class="form-error" role="alert"></div><div id="daily-recent" class="stack"></div><footer><button type="button" data-x>Close</button><button class="primary">Add task</button></footer></form>';
    document.body.append(dialog);
    $("[data-x]",dialog).addEventListener("click",()=>dialog.close());
    const form = $("form",dialog);
    form.addEventListener("input",()=>{ $(".form-error",dialog).textContent = ""; });
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      const error = $(".form-error",dialog), title = form.elements.title.value.trim();
      const person = state.users.find(item=>item.id===dialog.dataset.user);
      if (!title) { error.textContent = "Enter the task."; return; }
      try {
        await api("daily/add",{user_id:dialog.dataset.user,title,date:form.elements.date.value || state.today});
        form.elements.title.value = "";
        await refresh();
        drawDailyRecent(dialog);
        $("#notice").textContent = "Daily task added for "+(person?.name || "the intern")+". They will see it as new.";
      } catch(problem) { error.textContent = problem.message; }
    });
  }
  dialog.dataset.user = user.id;
  $("h2",dialog).textContent = "Daily task for "+user.name;
  $('input[name="title"]',dialog).value = "";
  $('input[name="date"]',dialog).value = state.today;
  $(".form-error",dialog).textContent = "";
  drawDailyRecent(dialog);
  dialog.showModal();
}
function drawDailyRecent(dialog) {
  const holder = $("#daily-recent",dialog);
  holder.replaceChildren();
  const list = state.daily.filter(task=>task.user_id===dialog.dataset.user).sort((a,b)=>b.assigned.localeCompare(a.assigned) || b.id-a.id).slice(0,8);
  if (!list.length) return;
  holder.append(element("h3","Recent tasks"));
  for (const task of list) {
    const row = element("div",undefined,"daily-row");
    const info = element("div");
    info.append(element("strong",task.title),element("small",fmtDay(task.assigned)+(task.started ? " · Started "+fmtStamp(task.started) : "")+(task.completed ? " · Finished "+fmtStamp(task.completed) : "")));
    const side = element("div",undefined,"daily-actions");
    side.append(element("span",task.status,"chip "+task.status.toLowerCase().replace(" ","-")),button("Delete",async()=>{
      if (!window.confirm("Delete this task for this intern?")) return;
      try { await api("daily/delete",{user_id:task.user_id,id:task.id}); await refresh(); drawDailyRecent(dialog); }
      catch(problem) { $(".form-error",dialog).textContent = problem.message; }
    }));
    row.append(info,side);
    holder.append(row);
  }
}
const teamClosed = new Set();   // team groups the admin has folded
function drawMembers() {
  const holder = $("#member-list");
  holder.replaceChildren();
  if (!state.users.length) return holder.append(element("p","Add an employee to start assigning tasks.","empty"));
  holder.append(manageTeams());
  const groups = allTeams().map(team=>({key:team[0],title:team[1],tag:team[2]})).concat({key:"",title:"No team yet",tag:"Choose a team"});
  for (const group of groups) {
    const members = state.users.filter(user=>teamOf(user.id)===group.key);
    if (!members.length) continue;
    const bar = element("div",undefined,"phase-bar");
    bar.append(element("strong",group.title),element("span",group.tag,"pill"),element("span",members.length+" employee"+(members.length===1 ? "" : "s"),"pill"));
    const closed = teamClosed.has(group.key);
    bar.setAttribute("aria-expanded",String(!closed));
    bar.append(element("span",closed ? "▸" : "▾","chev"));
    accordion(bar,()=>{ if (closed) teamClosed.delete(group.key); else teamClosed.add(group.key); drawMembers(); });
    const box = element("div",undefined,"stack");
    box.append(bar);
    if (closed) { holder.append(box); continue; }
    const rows = members.map(user=>{
    const teamSelect = element("select");
    teamSelect.setAttribute("aria-label","Team for "+user.name);
    fillTeamSelect(teamSelect,teamOf(user.id));
    teamSelect.addEventListener("change",async()=>{
      try { await api("member/team",{id:user.id,team:teamSelect.value}); await refresh(); }
      catch(error) { $("#notice").textContent=error.message; teamSelect.value = teamOf(user.id); }
    });
    const levelSelect = element("select");
    levelSelect.setAttribute("aria-label","Type for "+user.name);
    levelSelect.append(new Option("Employee",""),new Option("Intern","Intern"));
    levelSelect.value = user.level || "";
    levelSelect.addEventListener("change",async()=>{
      try { await api("member/level",{id:user.id,level:levelSelect.value}); await refresh(); }
      catch(error) { $("#notice").textContent=error.message; levelSelect.value = user.level || ""; }
    });
    const actions = element("div",undefined,"member-actions");
    if (user.level === "Intern" && user.active) actions.append(button("Add daily task",()=>openDaily(user)));
    actions.append(button("Change ID",()=>openIdDialog(user)));
    actions.append(button("Edit assignments",()=>openAssignments(user)),button(user.active?"Disable":"Enable",async()=>{
      try { await api("access",{id:user.id,active:!user.active}); await refresh(); }
      catch(error) { $("#notice").textContent=error.message; }
    }),button("Close open tasks",async()=>{
      if (!window.confirm("Mark ALL open tasks and subtasks of "+user.name+" as Done? This cannot be bulk-undone.")) return;
      try {
        const r = await api("member/close",{id:user.id});
        await refresh();
        $("#notice").textContent = "Closed "+(r?.closed ?? 0)+" subtask"+(r?.closed===1?"":"s")+" for "+user.name+".";
      } catch(error) { $("#notice").textContent=error.message; }
    }),button("Delete",async()=>{
      if (!window.confirm("Delete access for "+user.name+" ("+user.id+")? Their task history will be kept.")) return;
      try {
        await api("member/delete",{id:user.id});
        await refresh();
        $("#notice").textContent = "Employee deleted.";
      } catch(error) { $("#notice").textContent=error.message; }
    }));
    return [user.name,user.id,teamSelect,levelSelect,user.active?"Active":"Disabled",actions];
    });
    const holderTable = element("div");
    table(holderTable,["Employee","User ID","Team","Type","Access","Manage"],rows,"");
    box.append(holderTable);
    holder.append(box);
  }
}
/* ---------- Interns tab (admin) ----------
   A menu tab and screen added here (not in index.html): add interns, give each a daily task, see their tasks with start/finish times. */
const openInterns = new Set();   // interns whose card is unfolded
let openMentorPick = "";         // intern whose mentor list is open (stays open while ticking)
(() => {
  const tab = element("button");
  tab.type = "button";
  tab.dataset.view = "interns";
  tab.hidden = true;   // shown by refresh(): admin, or an employee who has interns
  tab.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>Interns';
  $('[data-view="people"]').after(tab);
  const section = element("section");
  section.id = "interns";
  section.hidden = true;
  section.innerHTML = '<div class="intro heading"><div><h1>Interns</h1><p>Add interns, give them daily tasks and follow their progress. An intern signs in with their login ID only.</p></div><button class="primary" id="new-intern">+ Add intern</button></div><div id="intern-list" class="stack"></div>';
  $("#people").after(section);
  $("#new-intern").addEventListener("click",()=>openInternDialog());
})();
function internTaskRow(task) {
  const chips = [statusChip(task)];
  const days = dailyDays(task);
  if (days) chips.push(element("span",task.status === "Done" ? "Took "+dailyDaysText(days) : "Day "+days,"chip"));
  const {holder,body} = taskFolder(task,false,chips);
  body.append(element("small",fmtDay(task.assigned)+(task.started ? " · Started "+fmtStamp(task.started) : "")+(task.completed ? " · Finished "+fmtStamp(task.completed) : "")));
  if (!task.days && task.note) body.append(element("small","Note: "+linesOf(task.note)));   // until the new Code.gs is deployed
  if (task.delay_reason) body.append(element("small","Reason: "+task.delay_reason+(task.delay_note ? " – "+task.delay_note : "")));
  if (task.reopen_note && task.status !== "Done") body.append(element("small","Reopened: "+task.reopen_note));
  const history = task.days ? dayByDay(task,false) : null;
  body.append(history || element("small","No updates yet."));
  const side = element("div",undefined,"daily-actions");
  if (task.status === "Done") side.append(button("Undo finish",async()=>{
    const note = window.prompt("Reopen this task. What should the intern fix or check? (optional)","");
    if (note === null) return;
    try { await api("daily/reopen",{user_id:task.user_id,id:task.id,note}); await refresh(); $("#notice").textContent = "Task reopened."; }
    catch(error) { $("#notice").textContent = error.message; }
  }));
  side.append(button("Rename",async()=>{
    const title = window.prompt("New name for this task",task.title);
    if (title === null || !title.trim() || title.trim() === task.title) return;
    try { await api("daily/rename",{user_id:task.user_id,id:task.id,title:title.trim()}); await refresh(); $("#notice").textContent = "Task renamed."; }
    catch(error) { $("#notice").textContent = error.message; }
  }),button("Delete",async()=>{
    if (!window.confirm("Delete this task for this intern?")) return;
    try { await api("daily/delete",{user_id:task.user_id,id:task.id}); await refresh(); }
    catch(error) { $("#notice").textContent = error.message; }
  }));
  body.append(side);
  return holder;
}
function drawInterns() {
  const holder = $("#intern-list");
  holder.replaceChildren();
  const admin = state.user.role === "admin";
  const interns = admin ? state.users.filter(user=>user.level==="Intern") : state.interns;
  const mentors = state.users.filter(user=>user.level!=="Intern" && user.active);   // who can train an intern
  if (!interns.length) return holder.append(element("p",admin ? "No interns yet. Press + Add intern. You can also set Type to Intern on Team access." : "No interns have been given to you yet.","empty"));
  for (const user of interns) {
    const tasks = state.daily.filter(task=>task.user_id===user.id).sort((a,b)=>b.assigned.localeCompare(a.assigned) || b.id-a.id);
    const card = element("details",undefined,"user-card");
    card.style.setProperty("--user",userColor(user.id));
    card.open = openInterns.has(user.id);
    card.addEventListener("toggle",()=>{ if (card.open) openInterns.add(user.id); else openInterns.delete(user.id); });
    const title = element("span",undefined,"user-name");
    title.append(user.name,element("small",user.id+(user.active ? "" : " · disabled")));
    const chips = element("span",undefined,"chips");
    for (const label of ["Pending","In progress","Done"]) {
      const count = tasks.filter(task=>task.status===label).length;
      if (count) chips.append(element("span",label+" "+count,"chip "+label.toLowerCase().replace(" ","-")));
    }
    const initials = user.name.trim().split(/\s+/).map(part=>part[0]).join("").slice(0,2).toUpperCase();
    const summary = element("summary");
    summary.append(element("span",initials,"avatar"),title,chips);
    const body = element("div",undefined,"user-body");
    const actions = element("div",undefined,"member-actions");
    if (user.active) actions.append(button("Add daily task",()=>openDaily(user)));
    if (admin) {
      // the employee who trains this intern; they get this intern in their own Interns tab
      // one or more mentors: tick the employees; each tick is saved at once
      const chosen = (user.mentors || []).filter(id=>mentors.some(m=>m.id===id));
      const mentorBox = element("details",undefined,"mentor-pick");
      mentorBox.append(element("summary",chosen.length ? "Mentors: "+chosen.map(id=>mentors.find(m=>m.id===id).name).join(", ") : "Mentors: none"));
      const mentorList = element("div",undefined,"mentor-list");
      for (const m of mentors) {
        const label = element("label");
        const box = element("input");
        box.type = "checkbox";
        box.checked = chosen.includes(m.id);
        box.addEventListener("change",async()=>{
          const next = mentors.filter(x=>x.id===m.id ? box.checked : chosen.includes(x.id)).map(x=>x.id);
          try { openMentorPick = user.id; await api("member/mentor",{id:user.id,mentor:next}); await refresh(); }
          catch(error) { box.checked = !box.checked; $("#notice").textContent = error.message; }
        });
        label.append(box," "+m.name+" ("+m.id+")");
        mentorList.append(label);
      }
      if (!mentors.length) mentorList.append(element("p","No employees yet.","empty"));
      mentorBox.append(mentorList);
      mentorBox.open = openMentorPick === user.id;
      mentorBox.addEventListener("toggle",()=>{ if (mentorBox.open) openMentorPick = user.id; else if (openMentorPick === user.id) openMentorPick = ""; });
      actions.append(mentorBox,button("Change ID",()=>openIdDialog(user)),button(user.active ? "Disable" : "Enable",async()=>{
        try { await api("access",{id:user.id,active:!user.active}); await refresh(); }
        catch(error) { $("#notice").textContent = error.message; }
      }),button("Delete",async()=>{
        if (!window.confirm("Delete access for "+user.name+" ("+user.id+")? Their task history will be kept.")) return;
        try { await api("member/delete",{id:user.id}); await refresh(); $("#notice").textContent = "Intern deleted."; }
        catch(error) { $("#notice").textContent = error.message; }
      }));
    }
    body.append(actions);
    if (!tasks.length) body.append(element("p","No daily tasks yet.","empty"));
    for (const task of tasks.slice(0,30)) body.append(internTaskRow(task));
    card.append(summary,body);
    holder.append(card);
  }
}
function openInternDialog() {
  let dialog = $("#intern-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "intern-dialog";
    dialog.innerHTML = '<form class="stack"><h2>Add intern</h2><p>A sheet tab is created for them. They sign in with the login ID only, no password.</p><label>Name<input name="name" maxlength="100" autocomplete="off"></label><label>Login ID <small>(what they type to sign in, for example their name)</small><input name="id" maxlength="40" autocomplete="off"></label><div class="form-error" role="alert"></div><footer><button type="button" data-x>Cancel</button><button class="primary">Add intern</button></footer></form>';
    document.body.append(dialog);
    const form = $("form",dialog);
    let touched = false;
    $("[data-x]",dialog).addEventListener("click",()=>dialog.close());
    form.elements.id.addEventListener("input",()=>{ touched = true; });
    form.elements.name.addEventListener("input",()=>{ if (!touched) form.elements.id.value = form.elements.name.value.toLowerCase().replace(/[^a-z0-9._-]/g,"").slice(0,40); });
    form.addEventListener("input",()=>{ $(".form-error",dialog).textContent = ""; });
    form.addEventListener("reset",()=>{ touched = false; });
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      const error = $(".form-error",dialog), name = form.elements.name.value.trim(), id = form.elements.id.value.trim();
      if (!name) { error.textContent = "Enter the intern's name."; return; }
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(id)) { error.textContent = "Login ID: 3 to 40 letters, numbers, dot, dash or underscore, no spaces."; return; }
      try {
        await api("member",{name,id,level:"Intern"});
        dialog.close();
        form.reset();
        await refresh();
        $("#notice").textContent = name+" was added. They can sign in with the login ID "+id.toLowerCase()+".";
      } catch(problem) { error.textContent = problem.message; }
    });
  }
  $("form",dialog).reset();
  $(".form-error",dialog).textContent = "";
  dialog.showModal();
}
for (const control of $$("[data-view]")) control.addEventListener("click",()=>{
  show(control.dataset.view);
  if (current === "attendance") {
    const employees = state.users.filter(user=>user.active).map(user=>[user.id,user.name+" ("+user.id+")"]);
    setOptions("#attendance-person",employees);
    $("#attendance-person").options[0].textContent = "Choose employee";
    setOptions("#attendance-filter",employees);
    $('#attendance-form input[name="date"]').value ||= state.today;
    $("#attendance-month").value ||= state.today.slice(0,7);
    syncAttendanceRange();
    loadAttendance();
  }
});
const attendanceLabels = {
  Off:"Off / Leave", "Half day":"Half day", Permission:"Permissions", "Work from home":"Work from home"
};
function editAttendance(row) {
  const form = $("#attendance-form");
  form.elements.id.value = row?.id || "";
  if (row) {
    form.elements.user_id.value = row.user_id;
    form.elements.date.value = row.date;
    form.elements.end_date.value = row.end_date;
    form.elements.status.value = row.status;
    form.elements.notes.value = row.notes;
    form.elements.hours.value = row.hours_per_day ?? "";
  }
  $("#attendance-form-title").textContent = row ? "Edit attendance" : "Record attendance";
  $("#attendance-save").textContent = row ? "Save changes" : "Save attendance";
  $("#attendance-cancel").hidden = !row;
  syncAttendanceRange();
  if (row) {
    $("#attendance-feedback").textContent = "";
    form.scrollIntoView({block:"start"});
    form.elements.notes.focus({preventScroll:true});
  }
}
function attendanceDuration(count, status) {
  const weekLength = status === "Off" ? 6 : 7;
  const weeks = Math.floor(count / weekLength);
  const days = count % weekLength;
  if (!weeks) return days + (days === 1 ? " day" : " days");
  return weeks + (weeks === 1 ? " week" : " weeks") +
    (days ? " " + days + (days === 1 ? " day" : " days") : "");
}
function drawAttendance() {
  const employee = $("#attendance-filter").value;
  const rows = attendanceRows.filter(row=>!employee || row.user_id === employee)
    .sort((a,b)=>b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  const counts = {Off:0,"Half day":0,Permission:0,"Work from home":0};
  for (const row of rows) if (Object.hasOwn(counts,row.status)) counts[row.status] += row.count;
  $("#attendance-counts").replaceChildren(...Object.entries(counts).map(([status,count])=>{
    const card = element("div",undefined,"stat");
    card.append(element("span",attendanceLabels[status]),element("strong",count));
    if (status === "Permission") {
      const totalHours = rows.reduce((sum,row)=>sum + (row.status === "Permission" ? row.hours || 0 : 0),0);
      const missing = rows.reduce((sum,row)=>sum + (row.missing_hours || 0),0);
      card.append(element("span",Number(totalHours.toFixed(2))+" hrs total"));
      if (missing) card.append(element("small",missing+" days without recorded hours"));
    }
    return card;
  }));
  table($("#attendance-records"),["From date","To date","Days in period","Weekdays","Employee","Status","Permission hours","Notes","Manage"],rows.map(row=>{
    const actions = element("div",undefined,"editor-actions");
    actions.append(button("Edit",()=>editAttendance(row)));
    const remove = button("Delete",async()=>{
      if (!confirm("Delete attendance for "+row.name+" from "+row.date+" to "+row.end_date+"?")) return;
      remove.disabled = true;
      try {
        await api("attendance/delete",{id:row.id});
        if (current !== "attendance") return;
        if ($("#attendance-form").elements.id.value === row.id) editAttendance();
        $("#attendance-feedback").textContent = "Attendance deleted.";
        await loadAttendance();
      } catch (error) {
        $("#attendance-feedback").textContent = error.message;
      } finally {
        remove.disabled = false;
      }
    });
    actions.append(remove);
    const weekdays = row.weekdays || [];
    const weekLength = row.status === "Off" ? 6 : 7;
    const dayNames = row.count < weekLength ? weekdays.join(", ") : "";
    return [row.date,row.end_date,attendanceDuration(row.count,row.status),dayNames || "—",row.name,tag(row.status==="Off" ? attendanceLabels.Off : row.status),row.status === "Permission" ? (row.missing_hours ? "Not recorded" : Number((row.hours || 0).toFixed(2))+" hrs") : "—",row.notes || "—",actions];
  }),"No attendance records for this selection.");
}
function attendanceMonths() {
  const period = $("#attendance-period").value;
  const preset = period === "3" || period === "6";
  $("#attendance-month-label").hidden = preset;
  $("#attendance-end-month-label").hidden = period !== "range";
  $("#attendance-month-caption").textContent = period === "range" ? "From month" : "Month";
  if (preset) {
    const to = state.today.slice(0,7);
    const [year,month] = to.split("-").map(Number);
    const start = new Date(Date.UTC(year,month-Number(period),1));
    return [start.toISOString().slice(0,7),to];
  }
  const from = $("#attendance-month").value;
  if (period !== "range") return [from,from];
  $("#attendance-end-month").min = from;
  return [from,$("#attendance-end-month").value];
}
async function loadAttendance() {
  const request = ++attendanceRequest;
  const [month,end_month] = attendanceMonths();
  attendanceRows = [];
  $("#attendance-counts").replaceChildren();
  $("#attendance-period-caption").textContent = "";
  if (!month || !end_month || end_month < month) {
    $("#attendance-records").textContent = "Choose a valid month range.";
    return;
  }
  $("#attendance-records").textContent = "Loading attendance…";
  try {
    const result = await api("attendance/list",{month,end_month});
    if (request !== attendanceRequest || current !== "attendance") return;
    attendanceRows = result.records;
    $("#attendance-period-caption").textContent = (month === end_month ? month : month+" to "+end_month)+" · Leave excludes Sundays. One leave week is six counted days.";
    drawAttendance();
  } catch (error) {
    if (request === attendanceRequest) $("#attendance-records").textContent = error.message;
  }
}
$("#attendance-period").addEventListener("change",()=>{
  $("#attendance-end-month").value ||= $("#attendance-month").value;
  loadAttendance();
});
$("#attendance-month").addEventListener("change",loadAttendance);
$("#attendance-end-month").addEventListener("change",loadAttendance);
$("#attendance-filter").addEventListener("change",()=>{
  if ($("#attendance-counts").childElementCount) drawAttendance();
});
function syncAttendanceRange() {
  const form = $("#attendance-form");
  form.elements.end_date.min = form.elements.date.value;
  const permission = form.elements.status.value === "Permission";
  $("#attendance-hours-field").hidden = !permission;
  form.elements.hours.disabled = !permission;
  form.elements.hours.required = permission;
}
$("#attendance-cancel").addEventListener("click",()=>{
  $("#attendance-form").reset();
  $("#attendance-form").elements.date.value = state.today;
  editAttendance();
  $("#attendance-feedback").textContent = "";
});
$("#attendance-form").addEventListener("change",syncAttendanceRange);
$("#attendance-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const submit = event.submitter;
  const feedback = $("#attendance-feedback");
  const record = Object.fromEntries(new FormData(event.currentTarget));
  submit.disabled = true;
  feedback.textContent = "";
  try {
    const result = await api("attendance/save",record);
    if (current !== "attendance") return;
    feedback.textContent = "Attendance saved for "+attendanceDuration(result.days,record.status)+".";
    editAttendance();
    await loadAttendance();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
for (const control of $$("[data-close]")) control.addEventListener("click",()=>control.closest("dialog").close());
$("#password-button").addEventListener("click",()=>$("#password-dialog").showModal());
$("#extra-date").addEventListener("change",()=>{ if (state?.user.role !== "admin") drawExtras(); });
$("#task-period").addEventListener("change",()=>{
  $("#task-date-label").hidden = $("#task-period").value !== "date";
  drawTasks();
});
$("#task-date").addEventListener("change",()=>{
  if (!$("#task-date").checkValidity()) $("#task-date").value = state.today;
  drawTasks();
});
for (const selector of ["#project-filter","#subtask-filter","#employee-filter"]) {
  $(selector).addEventListener("input",()=>{if (selector==="#project-filter") syncSubtaskFilter();drawTasks();drawReports();});
}
$("#batch-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const submit = event.submitter;
  const feedback = $("#batch-feedback");
  feedback.textContent = "";
  submit.disabled = true;
  try {
    const drafts = [...selected.values()];
    const subtaskUpdates = drafts.flatMap(draft=>[...(draft.editedSteps || [])]
      .map(id=>({draft,id,data:subtaskUpdate(draft.id,id,draft.steps[id],false,draft.delay?.[id])})));
    const updates = drafts.filter(draft=>Object.keys(draft.activities).length).map(draft=>{
      const statuses = Object.keys(draft.activities);
      if (draft.projectStatusOnly) {
        const task = state.tasks.find(task=>task.id===draft.id);
        return {id:draft.id,status:statuses[0],note:task.note || ""};
      }
      const status = ["In progress","Delayed","Pending","Done"].find(value=>statuses.includes(value));
      const note = statuses.map(value=>value+(draft.activities[value].trim() ? ": "+draft.activities[value].trim() : ""));
      return {id:draft.id,status,note:note.join("\n"),pending:draft.activities.Pending ?? ""};
    });
    if (!updates.length && !subtaskUpdates.length) throw new Error("Change a subtask status or note, or select a project status before saving.");
    for (const {draft,id,data} of subtaskUpdates) {
      await api("subtask/progress",data);
      draft.editedSteps.delete(id);
    }
    if (updates.length) await api("batch",{updates});
    selected.clear();
    await refresh();
    $("#notice").textContent = "Task updates saved.";
  } catch(error) {
    feedback.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("#csv").addEventListener("click",()=>{
  if (!$("#report-date").reportValidity()) return;
  const escape = value => {
    const safe = /^[\s]*[=+\-@]|^[\t\r\n]/.test(value) ? "'"+value : value;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  const admin = state.user.role === "admin";
  const rows = [taskHeaders,...reportTasks().map(taskValues)].map(row=>admin ? row.slice(1) : row);
  const extras = reportExtras();
  if (extras.length) rows.push([],["Extra work"],admin ? ["Employee","Date","Work"] : ["Date","Work"],...extras.map(entry=>admin ? [personName(entry.user_id),entry.date,entry.note] : [entry.date,entry.note]));
  const csv = rows.map(row=>row.map(escape).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv;charset=utf-8"}));
  const link = element("a");
  link.href = url;
  link.download = "teamwork-"+$("#report-date").value+".csv";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$("#filter").addEventListener("change",drawTasks);
$("#report-employee").addEventListener("change",()=>{syncReportProjects();drawReports();});
$("#report-project").addEventListener("change",drawReports);
$("#report-date").addEventListener("change",drawReports);
$("#period").addEventListener("change",event=>{
  const input = $("#report-date");
  input.type = event.target.value;
  input.max = state.user.role === "admin" ? "" : state.today.slice(0,input.type==="month"?7:10);
  input.value = input.type === "month" ? state.today.slice(0,7) : state.today;
  drawReports();
});
$("#print").addEventListener("click",()=>{ if ($("#report-date").reportValidity()) window.print(); });
function showReportTab(tab) {
  const progress = tab === "progress";
  $("#progress-card").hidden = !progress;
  $("#period-card").hidden = progress;
  $("#rt-progress").setAttribute("aria-selected",String(progress));
  $("#rt-period").setAttribute("aria-selected",String(!progress));
  $("#csv").hidden = progress;
  $("#print").hidden = progress;
}
$("#rt-progress").addEventListener("click",()=>showReportTab("progress"));
$("#rt-period").addEventListener("click",()=>showReportTab("period"));
for (const selector of ["#pg-project","#pg-employee","#pg-status"]) $(selector).addEventListener("change",drawProgressReport);
$("#pg-view-project").addEventListener("click",()=>{ progressView = "project"; drawProgressReport(); });
$("#pg-view-day").addEventListener("click",()=>{ progressView = "day"; drawProgressReport(); });
showReportTab("progress");
$("#new-member").addEventListener("click",()=>{ fillTeamSelect($("#member select[name=team]"),""); $("#member").showModal(); });
function openAssignments(user) {
  if (state.assignmentVersion !== 2) { $("#notice").textContent = "Deploy the latest Code.gs, then refresh to manage assignments."; return; }
  const dialog = $("#manage-assignments");
  $(".form-error",dialog)?.remove();
  $('input[name="user_id"]',dialog).value = user.id;
  $("#manage-assignments-title").textContent = "Assignments — "+user.name+" ("+user.id+")"+(teamOf(user.id) ? " · "+teamLabel(teamOf(user.id)) : "");
  const entries = state.assignmentTasks.filter(task=>task.user_id===user.id);
  const projects = new Set(entries.map(task=>task.project));
  const options = entries.concat(state.projects.filter(project=>!projects.has(project.name)).map(project=>({project:project.name,removed:true,subtasks:[]})));
  const container = $("#manage-assignment-options");
  container.replaceChildren();
  for (const entry of options) {
    const group = element("fieldset",undefined,"task-editor managed-assignment");
    group.dataset.id = entry.id || "";
    group.dataset.project = entry.project;
    const legend = element("legend");
    const label = element("label",undefined,"task-choice");
    const enabled = element("input");
    enabled.type = "checkbox";
    enabled.className = "project-enabled";
    enabled.checked = !entry.removed;
    label.append(enabled,element("span",entry.project+(entry.round ? " · Round "+entry.round+" · "+entry.status : " · New assignment")));
    legend.append(label); group.append(legend);
    const team = teamOf(user.id);
    const steps = state.subtasks.filter(step=>step.project===entry.project &&
      (!["Art","Development","R&D"].includes(team) || step.phase===team || entry.subtasks.includes(String(step.id))));
    const body = element("div",undefined,"subtask-body stack");
    const leafCount = appendSubtaskChecks(body,steps,"managed-subtask",step=>entry.subtasks.includes(String(step.id)),!enabled.checked);
    if (!steps.length) body.append(element("p","No subtasks defined for this project."));
    const bar = subtaskToolbar(group,body,".managed-subtask",leafCount);
    group.append(bar,body);
    enabled.addEventListener("change",()=>{ $$('.managed-subtask',group).forEach(input=>input.disabled=!enabled.checked); body.dispatchEvent(new Event("change")); });
    group.dataset.original = JSON.stringify(readManagedAssignment(group));
    container.append(group);
  }
  if (!options.length) container.append(element("p","Create a project first in Projects."));
  dialog.showModal();
}
/** Orders a project's flat subtask list as a tree: [{step,depth,leaf}] depth-first. */
function subtaskTree(steps) {
  const ids = new Set(steps.map(step=>step.id));
  const kids = new Map();
  for (const step of steps) {
    const key = ids.has(step.parent) ? step.parent : 0;
    if (!kids.has(key)) kids.set(key,[]);
    kids.get(key).push(step);
  }
  const rows = [];
  (function walk(key,depth) {
    for (const step of kids.get(key) || []) { rows.push({step,depth,leaf:!kids.has(step.id)}); walk(step.id,depth+1); }
  })(0,0);
  return rows;
}
/** Fills `body` with an indented checkbox tree. Leaves get class `leaf`; parents tick/untick their descendants. */
function appendSubtaskChecks(body, steps, leafClass, isChecked, disabled, onLeaf) {
  const rows = PHASES.flatMap(phase=>{
    const part = subtaskTree(steps.filter(step=>phaseOf(step)===phase));
    return part.length ? [{heading:phase.label},...part] : [];
  }), nodes = [];
  for (const row of rows) {
    if (row.heading) { body.append(element("div",row.heading,"phase-heading")); continue; }
    const label = element("label",undefined,"task-choice");
    label.style.marginLeft = (row.depth*22)+"px";
    const input = element("input");
    input.type = "checkbox";
    if (row.leaf) {
      input.value = String(row.step.id); input.className = leafClass;
      input.checked = isChecked(row.step); input.disabled = disabled;
      if (onLeaf) input.addEventListener("change",()=>onLeaf(input));
    } else input.className = "subtask-parent";
    label.append(input,element("span",row.step.name));
    body.append(label);
    nodes.push({row,input});
  }
  const sync = ()=>nodes.forEach((node,index)=>{
    if (node.row.leaf) return;
    const leaves = [];
    for (let i = index+1; i < nodes.length && nodes[i].row.depth > node.row.depth; i++) if (nodes[i].row.leaf) leaves.push(nodes[i].input);
    const on = leaves.filter(input=>input.checked).length;
    node.input.checked = !!leaves.length && on === leaves.length;
    node.input.indeterminate = on > 0 && on < leaves.length;
    node.input.disabled = leaves.every(input=>input.disabled);
  });
  nodes.forEach((node,index)=>{
    if (node.row.leaf) return;
    node.input.addEventListener("change",()=>{
      for (let i = index+1; i < nodes.length && nodes[i].row.depth > node.row.depth; i++) {
        const leaf = nodes[i];
        if (!leaf.row.leaf || leaf.input.disabled || leaf.input.checked === node.input.checked) continue;
        leaf.input.checked = node.input.checked;
        leaf.input.dispatchEvent(new Event("change"));
      }
      sync();
    });
  });
  body.addEventListener("change",sync);
  sync();
  return rows.filter(row=>row.leaf).length;
}
function subtaskToolbar(group, body, selector, total) {
  const bar = element("div",undefined,"subtask-toolbar");
  const toggle = element("button","",undefined);
  toggle.type = "button";
  const all = element("button","Select all"), none = element("button","Clear all");
  all.type = none.type = "button";
  const setAll = value=>$$(selector,body).forEach(input=>{
    if (input.disabled || input.checked === value) return;
    input.checked = value;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  });
  all.addEventListener("click",()=>setAll(true));
  none.addEventListener("click",()=>setAll(false));
  let open = false;
  const render = ()=>{
    body.hidden = !open;
    toggle.setAttribute("aria-expanded",String(open));
    const done = $$(selector+":checked",body).length;
    toggle.textContent = (open ? "▾ " : "▸ ")+"Subtasks · "+done+"/"+total+" selected";
    all.hidden = none.hidden = !open || !total;
  };
  toggle.addEventListener("click",()=>{ open = !open; render(); });
  body.addEventListener("change",render);
  bar.update = render;
  bar.append(toggle,all,none);
  render();
  return bar;
}
function readManagedAssignment(group) {
  const enabled = $(".project-enabled",group).checked;
  return {
    id:group.dataset.id || undefined,
    project:group.dataset.project,
    enabled,
    subtasks:enabled ? $$(".managed-subtask:checked",group).map(input=>input.value) : []
  };
}
function managedAssignmentData(fields) {
  const assignments = [];
  for (const group of $$("#manage-assignment-options fieldset")) {
    const entry = readManagedAssignment(group);
    if (JSON.stringify(entry) !== group.dataset.original) assignments.push(entry);
  }
  return {user_id:fields.get("user_id"),assignments};
}
const assignmentDrafts = new Map();
function drawAssignmentSubtasks() {
  const container = $("#assign-subtasks");
  container.replaceChildren();
  const projects = $$('#assign-projects input:checked').map(input=>input.value);
  const employees = $$('#assign-employees input:checked').map(input=>input.value);
  if (!projects.length || !employees.length) {
    container.append(element("p","Select projects and employees to choose their subtasks."));
    return;
  }
  for (const userId of employees) for (const project of projects) {
    const key = JSON.stringify([userId,project]);
    if (!assignmentDrafts.has(key)) assignmentDrafts.set(key,new Set());
    const chosen = assignmentDrafts.get(key);
    const group = element("fieldset",undefined,"task-editor assignment-subtasks");
    group.dataset.userId = userId;
    group.dataset.project = project;
    group.append(element("legend",state.users.find(user=>user.id===userId).name+" — "+project));
    const steps = state.subtasks.filter(step=>step.project===project);
    const body = element("div",undefined,"subtask-body stack");
    if (!steps.length) body.append(element("p","No subtasks defined. This will assign the project itself."));
    const leafCount = appendSubtaskChecks(body,steps,"leaf-subtask",step=>chosen.has(String(step.id)),false,input=>input.checked ? chosen.add(input.value) : chosen.delete(input.value));
    if (steps.length) group.append(subtaskToolbar(group,body,".leaf-subtask",leafCount),body);
    else group.append(body);
    container.append(group);
  }
}
for (const selector of ["#assign-projects","#assign-employees"]) $(selector).addEventListener("change",drawAssignmentSubtasks);
function assignmentData(fields) {
  if (state.assignmentVersion < 1) throw new Error("Deploy the updated Code.gs as a new web app version, then refresh before assigning subtasks.");
  const projects = fields.getAll("projects"), employees = fields.getAll("employees");
  if (!projects.length || !employees.length) throw new Error("Select at least one project and one employee.");
  const assignments = $$("#assign-subtasks fieldset").map(group=>{
    const subtasks = $$("input.leaf-subtask:checked",group).map(input=>input.value);
    if ($$("input.leaf-subtask",group).length && !subtasks.length) throw new Error("Choose at least one subtask for "+$("legend",group).textContent+".");
    return {user_id:group.dataset.userId,project:group.dataset.project,subtasks};
  });
  return {projects,employees,assignments};
}
$("#new-task").addEventListener("click",()=>{
  if (!state.projects.length) return show("projects");
  const employees = state.users.filter(user=>user.active);
  if (!employees.length) return show("people");
  function choices(selector, field, entries) {
    $(selector).replaceChildren(...entries.map(([value,name])=>{
      const label = element("label",undefined,"task-choice");
      const input = element("input");
      input.type = "checkbox";
      input.name = field;
      input.value = value;
      label.append(input,element("span",name));
      return label;
    }));
  }
  choices("#assign-projects","projects",state.projects.map(project=>[project.name,project.name]));
  choices("#assign-employees","employees",employees.map(user=>[user.id,user.name+" ("+user.id+")"]));
  assignmentDrafts.clear();
  $("#assign .form-error")?.remove();
  drawAssignmentSubtasks();
  $("#assign").showModal();
});
$("#logout").addEventListener("click",async()=>{
  try { await api("logout",{}); }
  catch (error) { if (state) return $("#notice").textContent=error.message; }
  state = undefined;
  attendanceRows = [];
  editAttendance();
  for (const id of ["attendance-person","attendance-filter","attendance-counts","attendance-records","attendance-feedback"]) $("#"+id).replaceChildren();
  selected.clear();
  $("#batch-fields").replaceChildren();
  $("#suggestion-list").replaceChildren();
  $("#task-period").selectedIndex = 0;
  $("#task-date-label").hidden = true;
  $("#task-date").value = "";
  $("#project-filter").replaceChildren();
  $("#subtask-filter").replaceChildren();
  $("#employee-filter").replaceChildren();
  $("#filter").selectedIndex = 0;
  $("#period").selectedIndex = 0;
  $("#report-employee").replaceChildren();
  $("#report-project").replaceChildren();
  $("#report-date").type = "date";
  $("#report-date").value = "";
  $("#notice").textContent = "";
  for (const selector of ["#identity","#role","#stats","#task-list","#report-list","#member-list","#project-list","#assign-projects","#assign-employees","#common-subtask-options","#common-project-options","#extra-list","#report-extras"]) $(selector).replaceChildren();
  $$("form").forEach(form => form.reset());
  show("login");
});
for (const form of $$("form[data-action]")) {
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const submit = event.submitter;
    const errorBox = $(".form-error",form) ?? element("div",undefined,"form-error");
    errorBox.setAttribute("role","alert");
    errorBox.remove();
    submit.disabled = true;
    try {
      const fields = new FormData(form);
      const data = form.dataset.action === "task"
        ? assignmentData(fields)
        : form.dataset.action === "assignments/update"
          ? managedAssignmentData(fields)
        : form.dataset.action === "common-subtask/apply"
          ? {projects:fields.getAll("projects"),subtasks:fields.getAll("subtasks"),phase:fields.get("phase")}
          : Object.fromEntries(fields);
      const result = await api(form.dataset.action,data);
      if (form.dataset.action === "task") $("#notice").textContent = (result.added || result.updated) ? "New assignments: "+(result.added || 0)+". Open assignments given additional subtasks: "+(result.updated || 0)+"." : "No changes: the selected work is already assigned.";
      if (form.dataset.action === "assignments/update") $("#notice").textContent = "Assignments updated. This employee will see only their selected projects and subtasks after refreshing.";
      if (form.dataset.action === "extra/add") $("#notice").textContent = "Extra work added.";
      if (form.dataset.action === "common-subtask") $("#notice").textContent = "Added "+result.added+" to the library"+(result.skipped ? " ("+result.skipped+" already there)" : "")+".";
      if (form.dataset.action === "common-subtask/apply") $("#notice").textContent = result.added ? "Subtasks added: "+result.added : "The selected projects already have these subtasks.";
      form.closest("dialog")?.close();
      form.reset();
      await refresh();
      if (form.dataset.action === "password") $("#notice").textContent = "Password changed.";
    } catch(error) {
      errorBox.textContent = error.message;
      form.append(errorBox);
    } finally { submit.disabled = false; }
  });
}
$("#reload").addEventListener("click",async()=>{
  try { await refresh(); $("#notice").textContent = "Updated."; }
  catch (error) { $("#notice").textContent = error.message; }
});
// The admin screen refreshes by itself every minute (employees use the Refresh button).
setInterval(()=>{
  if (!state || state.user.role !== "admin" || document.hidden || selected.size || $$("dialog[open]").length) return;
  if (document.activeElement && ["INPUT","TEXTAREA","SELECT"].includes(document.activeElement.tagName)) return;
  refresh().catch(()=>{});
}, 60000);
if (localStorage.getItem(TOKEN_KEY) || !window.TRACKER_CONFIG?.scriptUrl || window.TRACKER_CONFIG.scriptUrl.includes("YOUR-SCRIPT")) {
  refresh().catch(error=>{if (error.message!=="Sign in to continue.") $("#notice").textContent=error.message;});
}
window.addEventListener("beforeprint",()=>{ for (const node of $$("#reports details")) { node.dataset.wasOpen = node.open ? "1" : "0"; node.open = true; } });
window.addEventListener("afterprint",()=>{ for (const node of $$("#reports details")) node.open = node.dataset.wasOpen === "1"; });
