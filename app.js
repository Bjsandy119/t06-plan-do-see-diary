async function apiRequest(path, method, payload, mode) {
  const headers = {};
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  if (mode) headers['x-result-mode'] = mode;
  try {
    const response = await fetch(path, { method: method || 'GET', credentials: 'same-origin', cache: 'no-store', headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { data: null, error: new Error(data.error || 'SERVER_REQUEST_FAILED'), status: response.status };
    return { data, error: null, status: response.status };
  } catch {
    return { data: null, error: new Error('서버에 연결할 수 없습니다.'), status: 0 };
  }
}
class ApiQuery {
  constructor(table) { this.table = table; this.method = 'GET'; this.params = new URLSearchParams(); this.body = undefined; this.mode = 'many'; this.promise = null; }
  select(columns) { this.params.set('select', columns || '*'); return this; }
  is(column, value) { this.params.set(column, 'is.' + (value === null ? 'null' : String(value))); return this; }
  eq(column, value) { this.params.set(column, 'eq.' + String(value)); return this; }
  order(column, options) { this.params.set('order', column + '.' + (options && options.ascending === false ? 'desc' : 'asc')); return this; }
  insert(body) { this.method = 'POST'; this.body = body; return this; }
  upsert(body, options) { this.method = 'POST'; this.body = body; if (options && options.onConflict) this.params.set('on_conflict', options.onConflict); return this; }
  update(body) { this.method = 'PATCH'; this.body = body; return this; }
  delete() { this.method = 'DELETE'; this.body = undefined; return this; }
  single() { this.mode = 'single'; return this.execute(); }
  maybeSingle() { this.mode = 'maybe-single'; return this.execute(); }
  execute() {
    if (!this.promise) {
      const query = this.params.toString();
      const url = '/api/t07/' + encodeURIComponent(this.table) + (query ? '?' + query : '');
      this.promise = apiRequest(url, this.method, this.body, this.mode === 'many' ? undefined : this.mode);
    }
    return this.promise;
  }
  then(resolve, reject) { return this.execute().then(resolve, reject); }
}
const db = { from: (table) => new ApiQuery(table) };
const $ = (id) => document.getElementById(id);
const state = { user: null, plans: [], plan: null, todos: [], logs: [], completions: [], reflections: [], links: [], revisions: [], selectedEvidence: "" };
let busy = false;
const rank = { high: 0, medium: 1, low: 2 };
const statusNames = { todo: "할 일", in_progress: "진행 중", completed: "완료" };
const priorityNames = { high: "높음", medium: "보통", low: "낮음" };

function seoulDate(value) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value || new Date());
  const p = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return p.year + "-" + p.month + "-" + p.day;
}
function seoulDateTimeInput(value) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(value || new Date());
  const p = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
}
function inputToISO(value) { return new Date(value + ":00+09:00").toISOString(); }
function dateFromISO(value) {
  if (!value) return "";
  const d = new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const p = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
}
function fmtTime(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}
function num(value) { const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : 0; }
function round2(value) { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function minutes(value) { return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(round2(value)) + "분"; }
function setStatus(message, isError) {
  const el = $("toast"); el.textContent = message || ""; el.classList.toggle("error", Boolean(isError));
}
function setConnection(message, isError) {
  const el = $("connection"); el.textContent = message; el.style.color = isError ? "#9b3535" : "";
}
function checkError(result) { if (result.error) { if (result.status === 401 && state.user) { setAuthView(null); showAuthMessage("세션이 끝났습니다. 다시 로그인해 주세요.", true); } throw new Error(result.error.message || "서버 요청에 실패했습니다."); } return result.data; }
function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}
function button(text, className, handler, title) {
  const el = make("button", className || "", text); el.type = "button";
  if (title) el.title = title;
  el.addEventListener("click", handler);
  return el;
}
function completionFor(todoId) { return state.completions.find((row) => row.todo_id === todoId && row.active) || null; }
function planTodos() { return state.todos.filter((todo) => todo.plan_id === (state.plan && state.plan.id)); }
function planLogs() {
  const ids = new Set(planTodos().map((todo) => todo.id));
  return state.logs.filter((log) => ids.has(log.todo_id));
}
function planReflection() {
  if (!state.plan) return null;
  const start = $("reflection-start").value || state.plan.start_date;
  const end = $("reflection-end").value || state.plan.end_date;
  return state.reflections.find((r) => r.plan_id === state.plan.id && r.period_start === start && r.period_end === end) || null;
}
function currentImprovement() {
  const ref = planReflection();
  return $("improvement").value.trim() || (ref ? ref.improvement : "");
}
function setBusy(value) { busy = value; document.querySelectorAll("button[type=submit]").forEach((b) => { b.disabled = value; }); }

async function loadAll(preferredPlanId) {
  if (!state.user) return;
  setConnection("서버에서 데이터 불러오는 중…", false);
  try {
    const results = await Promise.all([
      db.from("t07_plans").select("*").is("deleted_at", null).order("updated_at", { ascending: false }),
      db.from("t07_todos").select("*").is("deleted_at", null).order("created_at", { ascending: true }),
      db.from("t07_execution_records").select("*").order("started_at", { ascending: false }),
      db.from("t07_completion_records").select("*"),
      db.from("t07_reflections").select("*").order("updated_at", { ascending: false }),
      db.from("t07_plan_improvement_links").select("*"),
      db.from("t07_plan_revisions").select("*").order("saved_at", { ascending: false })
    ]);
    state.plans = checkError(results[0]) || [];
    state.todos = checkError(results[1]) || [];
    state.logs = checkError(results[2]) || [];
    state.completions = checkError(results[3]) || [];
    state.reflections = checkError(results[4]) || [];
    state.links = checkError(results[5]) || [];
    state.revisions = checkError(results[6]) || [];
    const wanted = preferredPlanId || $("plan-select").value;
    const remembered = state.plans.find((p) => p.id === wanted);
    const populated = state.plans.find((p) => state.todos.some((todo) => todo.plan_id === p.id));
    state.plan = remembered || populated || state.plans[0] || null;
    renderAll();
    setConnection("연결됨 · 서버 DB 저장 · " + state.plans.length + "개 계획", false);
    if (!state.plans.length) setStatus("서버 연결 완료. 첫 계획을 만들면 여기서 시작합니다.", false);
  } catch (error) {
    setConnection("서버 연결에 실패했습니다.", true);
    setStatus("데이터를 불러오지 못했습니다: " + error.message, true);
    console.error("T07 data load failed", error.message);
  }
}

function renderPlanSelect() {
  const select = $("plan-select"); const prior = state.plan ? state.plan.id : select.value;
  select.replaceChildren();
  if (!state.plans.length) {
    const option = make("option", "", "계획을 먼저 만들어 주세요"); option.value = ""; select.append(option); select.disabled = true; return;
  }
  select.disabled = false;
  state.plans.forEach((plan) => {
    const option = make("option", "", plan.title + " · " + plan.start_date + " ~ " + plan.end_date);
    option.value = plan.id; select.append(option);
  });
  select.value = state.plans.some((p) => p.id === prior) ? prior : state.plans[0].id;
}
function renderPlan() {
  renderPlanSelect();
  const p = state.plan;
  $("plan-version").textContent = p ? "v" + p.version + " · " + fmtTime(p.updated_at) : "새 계획을 만들어 시작하세요.";
  $("edit-plan").disabled = !p;
  const history = $("plan-history"); history.replaceChildren();
  if (!p) { history.append(make("div", "empty", "계획을 만들면 원본과 수정 이력이 여기에 표시됩니다.")); return; }
  const revisions = state.revisions.filter((r) => r.plan_id === p.id).sort((a,b) => Number(b.revision)-Number(a.revision));
  if (!revisions.length) history.append(make("div", "muted", "아직 수정 이력이 없습니다. 첫 수정 시 서버가 이전 계획 원본을 보존합니다."));
  revisions.forEach((rev) => {
    const item = make("div", "history-item");
    const snap = rev.snapshot || {};
    const title = make("strong", "", "v" + rev.revision + " 원본 · " + (snap.title || "계획"));
    const detail = make("div", "", (snap.start_date || "") + " ~ " + (snap.end_date || "") + " · 성공 기준: " + (snap.success_criteria || "(미입력)"));
    const when = make("div", "muted", "보존 시각 · " + fmtTime(rev.saved_at)); item.append(title, detail, when); history.append(item);
  });
  if (!revisions.length) { const detail = make("div", "history-item", "현재 원본 · v" + p.version + " · " + p.title); history.append(detail); }
  const currentRef = planReflection();
  if (currentRef) {
    $("reflection-text").value = currentRef.reflection || "";
    $("improvement").value = currentRef.improvement || "";
  }
  $("next-improvement-preview").value = currentImprovement();
  const link = state.links.find((row) => row.next_plan_id === p.id);
  const linkEl = $("next-plan-link"); linkEl.textContent = "";
  if (link) {
    const source = state.reflections.find((r) => r.id === link.source_reflection_id);
    linkEl.textContent = "이 계획은 회고 " + (source ? source.period_start + " ~ " + source.period_end : link.source_reflection_id) + "의 개선점을 반영했습니다: " + link.improvement_text;
  }
  if (p) {
    $("reflection-start").value = $("reflection-start").value || p.start_date;
    $("reflection-end").value = $("reflection-end").value || p.end_date;
    if (!$("next-start").value) {
      const d = new Date(p.end_date + "T00:00:00+09:00"); d.setDate(d.getDate() + 1); const next = seoulDate(d);
      $("next-start").value = next; $("next-end").value = next;
    }
  }
}
function filteredTodos() {
  const list = planTodos();
  const query = $("search").value.trim().toLocaleLowerCase("ko-KR");
  const status = $("filter-status").value, priority = $("filter-priority").value;
  const tag = $("filter-tag").value.trim().toLocaleLowerCase("ko-KR");
  const out = list.filter((todo) => {
    const searchable = [todo.title, (todo.tags || []).join(" "), todo.blocked_reason].join(" ").toLocaleLowerCase("ko-KR");
    return (!query || searchable.includes(query)) && (status === "all" || todo.status === status) && (priority === "all" || todo.priority === priority) && (!tag || (todo.tags || []).some((t) => t.toLocaleLowerCase("ko-KR").includes(tag)));
  });
  const sort = $("sort").value;
  out.sort((a,b) => {
    if (sort === "priority") return (rank[a.priority] - rank[b.priority]) || String(a.due_date || "9999").localeCompare(String(b.due_date || "9999")) || a.title.localeCompare(b.title, "ko");
    if (sort === "title") return a.title.localeCompare(b.title, "ko");
    if (sort === "updated") return String(b.updated_at).localeCompare(String(a.updated_at)) || a.title.localeCompare(b.title, "ko");
    return String(a.due_date || "9999").localeCompare(String(b.due_date || "9999")) || a.title.localeCompare(b.title, "ko");
  });
  return out;
}
function renderTodoList() {
  const list = $("todo-list"); list.replaceChildren();
  const all = planTodos(); const shown = filteredTodos();
  $("task-count").textContent = shown.length + " / " + all.length + "개";
  if (!all.length) { list.append(make("div", "empty", "아직 할 일이 없습니다. 위에서 실제 다음 행동을 하나 추가해 주세요.")); renderLogTaskOptions(); return; }
  if (!shown.length) { list.append(make("div", "empty", "조건에 맞는 할 일이 없습니다. 필터를 바꿔 보세요.")); renderLogTaskOptions(); return; }
  shown.forEach((todo) => {
    const row = make("article", "todo" + (todo.status === "completed" ? " done" : ""));
    const check = document.createElement("input"); check.type = "checkbox"; check.checked = todo.status === "completed"; check.setAttribute("aria-label", todo.title + " 완료 상태");
    check.addEventListener("change", () => toggleCompletion(todo));
    const content = make("div", "");
    content.append(make("div", "todo-title", todo.title));
    const pills = make("div", "todo-meta");
    pills.append(make("span", "pill " + (todo.priority || "medium"), priorityNames[todo.priority] || todo.priority));
    pills.append(make("span", "pill", statusNames[todo.status] || todo.status));
    pills.append(make("span", "pill", "예상 " + minutes(todo.estimated_minutes)));
    pills.append(make("span", "pill", "실행 " + minutes(planLogs().filter((l) => l.todo_id === todo.id).reduce((s,l) => s + num(l.actual_minutes),0))));
    if (todo.due_date) pills.append(make("span", "pill", "마감 " + todo.due_date));
    (todo.tags || []).forEach((tag) => pills.append(make("span", "pill", "#" + tag)));
    content.append(pills);
    if (todo.blocked_reason) content.append(make("div", "todo-detail", "막힘: " + todo.blocked_reason));
    const completed = completionFor(todo.id);
    if (completed) content.append(make("div", "todo-detail", "완료 근거 · " + fmtTime(completed.completed_at) + " · 중복 방지 키: todo_id"));
    const actions = make("div", "buttonrow");
    actions.append(button("수정", "small", () => editTodo(todo)));
    actions.append(button("삭제", "small danger", () => softDeleteTodo(todo), "완료·실행 근거를 남기고 목록에서 숨깁니다."));
    row.append(check, content, actions); list.append(row);
  });
  renderLogTaskOptions();
}
function renderLogTaskOptions() {
  const select = $("log-task"); const prior = select.value; select.replaceChildren();
  const options = planTodos();
  if (!options.length) { const op = make("option", "", "먼저 할 일을 추가하세요"); op.value = ""; select.append(op); select.disabled = true; return; }
  select.disabled = false;
  options.forEach((todo) => { const op = make("option", "", todo.title); op.value = todo.id; select.append(op); });
  if (options.some((t) => t.id === prior)) select.value = prior;
}
function renderLogList() {
  const target = $("log-list"); target.replaceChildren();
  const ids = new Set(planTodos().map((t) => t.id));
  const logs = state.logs.filter((log) => ids.has(log.todo_id)).sort((a,b) => String(b.started_at).localeCompare(String(a.started_at)));
  if (!logs.length) { target.append(make("div", "muted", "저장된 실행 기록이 아직 없습니다.")); return; }
  logs.forEach((log) => {
    const todo = state.todos.find((t) => t.id === log.todo_id);
    const item = make("div", "history-item");
    item.append(make("strong", "", (todo ? todo.title : "삭제된 할 일") + " · " + minutes(log.actual_minutes)));
    item.append(make("div", "", fmtTime(log.started_at) + " → " + fmtTime(log.ended_at)));
    if (log.blocker_reason) item.append(make("div", "", "막힘 근거: " + log.blocker_reason));
    item.append(make("div", "mono", "실행 기록 ID · " + log.id)); target.append(item);
  });
}
function renderMetrics() {
  const target = $("metrics"); target.replaceChildren();
  const todos = planTodos(); const logs = planLogs();
  const estimate = todos.reduce((sum,t) => sum + num(t.estimated_minutes), 0);
  const actual = logs.reduce((sum,l) => sum + num(l.actual_minutes), 0);
  const variance = round2(actual - estimate);
  const completed = todos.filter((t) => t.status === "completed").length;
  const today = seoulDate();
  const overdue = todos.filter((t) => t.status !== "completed" && t.due_date && t.due_date < today).length;
  const blocked = todos.filter((t) => Boolean((t.blocked_reason || "").trim())).length + logs.filter((l) => Boolean((l.blocker_reason || "").trim())).length;
  const metrics = [
    ["estimate", "할 일 예상 시간", minutes(estimate)], ["actual", "기록된 실제 시간", minutes(actual)], ["variance", "편차 (실제 − 예상)", (variance > 0 ? "+" : "") + minutes(variance)],
    ["completed", "완료한 할 일", completed + " / " + todos.length], ["overdue", "마감 초과 (미완료)", overdue + "개"], ["blocked", "막힘 근거", blocked + "건"]
  ];
  metrics.forEach(([key,label,value]) => {
    const el = make("button", "metric", ""); el.type = "button"; el.dataset.metric = key; el.setAttribute("aria-label", label + " 근거 보기");
    el.append(make("span", "name", label), make("strong", "", value)); el.addEventListener("click", () => showEvidence(key)); target.append(el);
  });
  if (state.selectedEvidence) showEvidence(state.selectedEvidence);
}
function showEvidence(key) {
  state.selectedEvidence = key;
  const box = $("evidence"); box.replaceChildren();
  const todos = planTodos(), logs = planLogs();
  const logsByTodo = new Map();
  logs.forEach((log) => { if (!logsByTodo.has(log.todo_id)) logsByTodo.set(log.todo_id, []); logsByTodo.get(log.todo_id).push(log); });
  let title = "", lines = [];
  if (key === "estimate") { title = "예상 시간의 근거"; lines = todos.map((t) => ({title:t.title, detail:"예상 " + minutes(t.estimated_minutes) + " · ID " + t.id})); }
  if (key === "actual") { title = "실제 시간의 근거"; lines = logs.map((l) => { const t = state.todos.find((x) => x.id === l.todo_id); return {title:(t ? t.title : "삭제된 할 일"), detail:minutes(l.actual_minutes) + " · " + fmtTime(l.started_at) + " → " + fmtTime(l.ended_at) + " · 실행 ID " + l.id}; }); }
  if (key === "variance") { title = "예상 대비 실제 편차의 근거"; lines = todos.map((t) => { const actual = (logsByTodo.get(t.id) || []).reduce((s,l) => s + num(l.actual_minutes),0); return {title:t.title, detail:"예상 " + minutes(t.estimated_minutes) + " · 실제 " + minutes(actual) + " · 편차 " + (actual-num(t.estimated_minutes)>0?"+":"") + minutes(actual-num(t.estimated_minutes)) + " · 할 일 ID " + t.id}; }); }
  if (key === "completed") { title = "완료 집계의 근거"; lines = todos.filter((t) => t.status === "completed").map((t) => { const c=completionFor(t.id); return {title:t.title, detail:"완료 시각 " + (c ? fmtTime(c.completed_at) : "기록 없음") + " · 할 일 ID " + t.id}; }); }
  if (key === "overdue") { title = "마감 초과 집계의 근거"; const today=seoulDate(); lines=todos.filter((t)=>t.status!=="completed"&&t.due_date&&t.due_date<today).map((t)=>({title:t.title,detail:"마감 " + t.due_date + " · 현재 " + statusNames[t.status] + " · 할 일 ID " + t.id})); }
  if (key === "blocked") { title = "막힘 집계의 근거"; lines=todos.filter((t)=>(t.blocked_reason||"").trim()).map((t)=>({title:t.title,detail:"할 일 막힘: " + t.blocked_reason + " · 할 일 ID " + t.id})); logs.filter((l)=>(l.blocker_reason||"").trim()).forEach((l)=>{const t=state.todos.find((x)=>x.id===l.todo_id);lines.push({title:(t?t.title:"삭제된 할 일"),detail:"실행 막힘: " + l.blocker_reason + " · 실행 ID " + l.id});}); }
  box.append(make("strong", "", title));
  if (!lines.length) { box.append(make("div", "muted", "현재 선택한 계획에 해당하는 근거가 없습니다.")); return; }
  const list = make("div", "evidence-list");
  lines.forEach((line) => { const item=make("div","evidence-item"); item.append(make("span","",line.title),make("span","muted",line.detail)); list.append(item); });
  box.append(list);
}
function renderAll() { renderPlan(); renderTodoList(); renderLogList(); renderMetrics(); }

function openPlanForm(plan) {
  const form = $("plan-form"); form.classList.remove("hidden");
  $("plan-title").value = plan ? plan.title : "";
  $("plan-start").value = plan ? plan.start_date : seoulDate();
  $("plan-end").value = plan ? plan.end_date : seoulDate();
  $("plan-priority").value = plan ? plan.priority : "medium";
  $("plan-estimate").value = plan ? plan.estimated_minutes : 0;
  $("plan-goal").value = plan ? plan.success_criteria : "";
  form.dataset.id = plan ? plan.id : "";
  $("plan-title").focus();
}
function closePlanForm() { $("plan-form").classList.add("hidden"); $("plan-form").reset(); $("plan-form").dataset.id = ""; }
async function savePlan(event) {
  event.preventDefault(); if (busy) return;
  const start = $("plan-start").value, end = $("plan-end").value;
  if (end < start) { setStatus("종료일은 시작일보다 빠를 수 없습니다.", true); return; }
  const id = $("plan-form").dataset.id;
  const payload = { title:$("plan-title").value.trim(), start_date:start, end_date:end, priority:$("plan-priority").value, estimated_minutes:Math.floor(num($("plan-estimate").value)), success_criteria:$("plan-goal").value.trim() };
  if (!payload.title) { setStatus("계획 이름을 입력해 주세요.", true); return; }
  setBusy(true);
  try {
    const result = id ? await db.from("t07_plans").update(payload).eq("id",id).select("*").single() : await db.from("t07_plans").insert(payload).select("*").single();
    const saved = checkError(result);
    closePlanForm(); await loadAll(saved.id); if (!id) { $("reflection-start").value=saved.start_date; $("reflection-end").value=saved.end_date; $("reflection-text").value=""; $("improvement").value=""; $("next-start").value=""; $("next-end").value=""; renderAll(); } setStatus(id ? "계획을 수정했습니다. 이전 원본은 수정 이력에 보존됩니다." : "새 계획을 서버에 저장했습니다.", false);
  } catch (error) { setStatus("계획 저장 실패: " + error.message, true); }
  finally { setBusy(false); }
}
function editTodo(todo) {
  $("todo-id").value=todo.id; $("todo-title").value=todo.title; $("todo-due").value=todo.due_date||""; $("todo-priority").value=todo.priority; $("todo-tags").value=(todo.tags||[]).join(", "); $("todo-estimate").value=todo.estimated_minutes; $("todo-status").value=todo.status; $("todo-blocked").value=todo.blocked_reason||""; $("cancel-todo").classList.remove("hidden"); $("todo-title").focus();
}
function resetTodoForm() { $("todo-form").reset(); $("todo-id").value=""; $("todo-estimate").value="0"; $("todo-priority").value="medium"; $("todo-status").value="todo"; $("cancel-todo").classList.add("hidden"); }
async function saveTodo(event) {
  event.preventDefault(); if (busy) return;
  if (!state.plan) { setStatus("먼저 계획을 만들어 주세요.", true); return; }
  const id=$("todo-id").value;
  const tags=$("todo-tags").value.split(",").map((t)=>t.trim()).filter(Boolean).slice(0,20);
  const payload={plan_id:state.plan.id,title:$("todo-title").value.trim(),due_date:$("todo-due").value||null,priority:$("todo-priority").value,tags,estimated_minutes:Math.floor(num($("todo-estimate").value)),status:$("todo-status").value,blocked_reason:$("todo-blocked").value.trim()};
  if (!payload.title) { setStatus("할 일 제목을 입력해 주세요.", true); return; }
  if (!id) payload.sort_order=planTodos().length;
  setBusy(true);
  try {
    const result=id?await db.from("t07_todos").update(payload).eq("id",id).select("*").single():await db.from("t07_todos").insert(payload).select("*").single();
    const saved=checkError(result);
    if (saved.status === "completed") checkError(await db.from("t07_completion_records").upsert({todo_id:saved.id,active:true,completed_at:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:"todo_id"}));
    else if (id && completionFor(id)) checkError(await db.from("t07_completion_records").upsert({todo_id:id,active:false,updated_at:new Date().toISOString()},{onConflict:"todo_id"}));
    resetTodoForm(); await loadAll(state.plan.id); setStatus(id?"할 일을 수정했습니다.":"할 일을 서버에 저장했습니다.",false);
  } catch(error) { setStatus("할 일 저장 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function toggleCompletion(todo) {
  if (busy) return;
  setBusy(true);
  try {
    const next=todo.status==="completed"?"todo":"completed";
    checkError(await db.from("t07_todos").update({status:next}).eq("id",todo.id).select("id").single());
    checkError(await db.from("t07_completion_records").upsert({todo_id:todo.id,active:next==="completed",completed_at:new Date().toISOString(),updated_at:new Date().toISOString()},{onConflict:"todo_id"}));
    await loadAll(state.plan.id); setStatus(next==="completed"?"완료로 저장했습니다. todo_id 기본키로 중복 완료 기록을 막았습니다.":"완료를 취소했습니다. 기존 실행 근거는 보존됩니다.",false);
  } catch(error) { await loadAll(state.plan && state.plan.id); setStatus("완료 상태 저장 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function softDeleteTodo(todo) {
  if (busy || !window.confirm("이 할 일을 목록에서 숨길까요? 실행·완료 기록은 유지됩니다.")) return;
  setBusy(true);
  try { checkError(await db.from("t07_todos").update({deleted_at:new Date().toISOString()}).eq("id",todo.id).select("id").single()); await loadAll(state.plan.id); setStatus("할 일을 숨겼습니다. 기존 근거는 서버에 보존됩니다.",false); }
  catch(error) { setStatus("할 일 삭제 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function softDeletePlan() {
  if (busy || !state.plan || !window.confirm("현재 계획을 목록에서 숨길까요? 관련 실행·회고 데이터는 삭제하지 않습니다.")) return;
  setBusy(true);
  try { checkError(await db.from("t07_plans").update({deleted_at:new Date().toISOString(),status:"paused"}).eq("id",state.plan.id).select("id").single()); await loadAll(); setStatus("계획을 숨겼습니다. 관련 기록은 보존됩니다.",false); }
  catch(error) { setStatus("계획 삭제 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function saveLog(event) {
  event.preventDefault(); if (busy) return;
  const todoId=$("log-task").value, start=$("log-start").value, end=$("log-end").value;
  if (!todoId || !start || !end) { setStatus("할 일과 시작·종료 시각을 입력해 주세요.",true); return; }
  const startMs=new Date(start+":00+09:00").getTime(), endMs=new Date(end+":00+09:00").getTime();
  if (!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs) { setStatus("종료 시각은 시작 시각보다 늦어야 합니다. 실제 소요가 0분인 기록은 저장하지 않습니다.",true); return; }
  if (endMs>Date.now()+60000) { setStatus("실행 기록의 종료 시각은 미래일 수 없습니다.",true); return; }
  const actual=round2((endMs-startMs)/60000);
  const payload={todo_id:todoId,started_at:new Date(startMs).toISOString(),ended_at:new Date(endMs).toISOString(),actual_minutes:actual,blocker_reason:$("log-blocker").value.trim()};
  setBusy(true);
  try { const data=checkError(await db.from("t07_execution_records").insert(payload).select("*").single()); await loadAll(state.plan.id); $("log-blocker").value=""; $("log-start").value=dateFromISO(new Date().toISOString()); $("log-end").value=dateFromISO(new Date(Date.now()+30*60000).toISOString()); updateLogDuration(); setStatus("실행 기록 저장 완료 · 실제 " + minutes(data.actual_minutes) + " · 실행 ID " + data.id,false); }
  catch(error) { setStatus("실행 기록 저장 실패: "+error.message,true); }
  finally { setBusy(false); }
}
function updateLogDuration() {
  const start=$("log-start").value, end=$("log-end").value;
  if (!start||!end) { $("log-duration").textContent="소요 시간: 입력 대기"; return; }
  const n=(new Date(end+":00+09:00")-new Date(start+":00+09:00"))/60000;
  $("log-duration").textContent=n>0?"소요 시간: "+minutes(n):"종료 시각을 시작보다 늦게 입력하세요";
}
async function persistReflection() {
  if (!state.plan) throw new Error("회고를 저장할 계획이 없습니다.");
  const start=$("reflection-start").value || state.plan.start_date, end=$("reflection-end").value || state.plan.end_date;
  if (end<start) throw new Error("회고 종료일은 시작일보다 빠를 수 없습니다.");
  const payload={plan_id:state.plan.id,period_start:start,period_end:end,reflection:$("reflection-text").value.trim(),improvement:$("improvement").value.trim()};
  const result=await db.from("t07_reflections").upsert(payload,{onConflict:"plan_id,period_start,period_end"}).select("*").single();
  return checkError(result);
}
async function saveReflection(event) {
  event.preventDefault(); if (busy) return;
  setBusy(true);
  try { const saved=await persistReflection(); await loadAll(state.plan.id); $("next-improvement-preview").value=saved.improvement; setStatus("회고 저장 완료 · 회고 ID "+saved.id,false); }
  catch(error) { setStatus("회고 저장 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function createNextPlan(event) {
  event.preventDefault(); if (busy) return;
  if (!state.plan) { setStatus("먼저 회고할 계획을 선택하세요.",true); return; }
  const title=$("next-title").value.trim(), start=$("next-start").value, end=$("next-end").value, improvement=$("improvement").value.trim();
  if (!title || !start || !end) { setStatus("다음 계획 이름과 시작·종료일을 입력해 주세요.",true); return; }
  if (end<start) { setStatus("다음 계획 종료일은 시작일보다 빠를 수 없습니다.",true); return; }
  if (!improvement) { setStatus("회고의 개선점을 한 가지 입력해야 다음 계획에 연결할 수 있습니다.",true); return; }
  setBusy(true);
  try {
    const reflection=await persistReflection();
    const plan=checkError(await db.from("t07_plans").insert({title,start_date:start,end_date:end,priority:$("next-priority").value,estimated_minutes:Math.floor(num($("next-estimate").value)),success_criteria:$("next-goal").value.trim()}).select("*").single());
    try { checkError(await db.from("t07_plan_improvement_links").insert({next_plan_id:plan.id,source_reflection_id:reflection.id,improvement_text:improvement}).select("*").single()); }
    catch(linkError) { await db.from("t07_plans").update({deleted_at:new Date().toISOString(),status:"paused"}).eq("id",plan.id); throw new Error("다음 계획은 생성됐지만 개선점 연결에 실패했습니다. 숨김 처리 후 오류를 표시합니다: "+linkError.message); }
    await loadAll(plan.id); $("reflection-start").value=start; $("reflection-end").value=end; $("reflection-text").value=""; $("improvement").value=""; $("next-start").value=""; $("next-end").value=""; renderAll(); $("next-title").value=""; $("next-goal").value=""; $("next-estimate").value="0"; setStatus("회고 " + reflection.id + "의 개선점을 다음 계획 " + plan.id + "에 연결했습니다.",false);
  } catch(error) { setStatus("다음 계획 연결 실패: "+error.message,true); }
  finally { setBusy(false); }
}
async function exportJson() {
  if (busy) return; setBusy(true);
  try {
    const names=["t07_plans","t07_plan_revisions","t07_todos","t07_execution_records","t07_completion_records","t07_reflections","t07_plan_improvement_links"];
    const pairs=await Promise.all(names.map(async (name)=>[name,checkError(await db.from(name).select("*"))||[]]));
    const bundle={schema_version:"pds-schema-v2",exported_at:new Date().toISOString(),timezone:"Asia/Seoul",source:"Supabase server database",tables:Object.fromEntries(pairs)};
    const blob=new Blob([JSON.stringify(bundle,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="t07-plan-do-see-"+seoulDate()+".json"; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    setStatus("서버 DB의 7개 T07 테이블을 JSON으로 내보냈습니다.",false);
  } catch(error) { setStatus("내보내기 실패: "+error.message,true); }
  finally { setBusy(false); }
}

function showAuthMessage(text, isError) {
  const el = $('auth-message');
  el.textContent = text || '';
  el.classList.toggle('error', !!isError);
}
function setAuthView(user) {
  state.user = user || null;
  const signedIn = !!state.user;
  $('auth-panel').classList.toggle('hidden', signedIn);
  $('app-content').classList.toggle('hidden', !signedIn);
  $('signedin-actions').classList.toggle('hidden', !signedIn);
  $('account-tools').classList.toggle('hidden', !signedIn);
  $('migration-panel').classList.add('hidden');
  if ($('whoami')) $('whoami').textContent = signedIn ? (state.user.email || '로그인됨') : '';
  if (signedIn) $('security-message').textContent = '';
  if (!signedIn) {
    state.plans = []; state.plan = null; state.todos = []; state.logs = [];
    state.completions = []; state.reflections = []; state.links = []; state.revisions = [];
    state.selectedEvidence = '';
    renderAll();
  }
}
async function refreshMigrationStatus() {
  const panel = $('migration-panel');
  const sessionInfo = await apiRequest('/api/auth/session');
  if (!sessionInfo.error && sessionInfo.data && sessionInfo.data.expiresAt) $('security-message').textContent = '세션 만료 예정: ' + new Date(sessionInfo.data.expiresAt * 1000).toLocaleString('ko-KR') + '. 로그아웃·비밀번호 변경·계정 삭제는 서버에서 기존 세션을 무효화합니다.';
  const result = await apiRequest('/api/auth/migration-status');
  if (result.error) { panel.classList.add('hidden'); return; }
  const data = result.data || {};
  if (data.imported) {
    panel.classList.add('hidden');
    $('security-message').textContent = 'T06 자료 이관 완료. 이 계정에 복사된 기록은 T07에서만 관리됩니다.';
  } else if (data.available) {
    panel.classList.remove('hidden');
    $('migration-message').textContent = '이 계정은 원본 T06 기록의 이관 대상으로 지정되어 있습니다. 이관은 한 번만 실행할 수 있습니다.';
  } else {
    panel.classList.add('hidden');
    if (data.claimed) $('security-message').textContent = 'T06 이관 권한이 다른 계정에 이미 연결되어 있습니다.';
  }
}
async function bootAuth() {
  const result = await apiRequest('/api/auth/session');
  if (!result.error && result.data && result.data.user) {
    setAuthView(result.data.user);
    if (result.data.expiresAt) $('security-message').textContent = '세션 만료 예정: ' + new Date(result.data.expiresAt * 1000).toLocaleString('ko-KR') + '. 로그아웃·비밀번호 변경·계정 삭제는 서버에서 기존 세션을 무효화합니다.';
    await loadAll();
    await refreshMigrationStatus();
  } else {
    setAuthView(null);
    showAuthMessage('이 다이어리는 로그인 후에만 사용할 수 있습니다.', false);
  }
}
$('auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const result = await apiRequest('/api/auth/login', 'POST', { email, password });
  $('auth-password').value = '';
  $('auth-password').setAttribute('autocomplete', 'current-password');
  if (result.error) { showAuthMessage(result.error.message, true); return; }
  setAuthView(result.data.user);
  showAuthMessage('', false);
  await loadAll();
  await refreshMigrationStatus();
});
$('auth-signup').addEventListener('click', async () => {
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  $('auth-password').setAttribute('autocomplete', 'new-password');
  if (!email || !password) { showAuthMessage('이메일과 비밀번호를 입력해 주세요.', true); return; }
  const result = await apiRequest('/api/auth/signup', 'POST', { email, password });
  $('auth-password').value = '';
  $('auth-password').setAttribute('autocomplete', 'current-password');
  if (result.error) { showAuthMessage(result.error.message, true); return; }
  if (result.data && result.data.confirmed && result.data.user) {
    setAuthView(result.data.user);
    showAuthMessage('', false);
    await loadAll();
    await refreshMigrationStatus();
  } else {
    showAuthMessage('가입 요청을 받았습니다. 이메일 확인을 완료한 뒤 로그인해 주세요.', false);
  }
});
$('logout').addEventListener('click', async () => {
  const result = await apiRequest('/api/auth/logout', 'POST', {});
  if (result.error) { $('security-message').textContent = result.error.message; return; }
  setAuthView(null);
  showAuthMessage('로그아웃했습니다. 서버 세션을 무효화했습니다.', false);
});
$('change-password-open').addEventListener('click', () => {
  $('password-form').classList.remove('hidden');
  $('new-password').focus();
});
$('cancel-password').addEventListener('click', () => {
  $('password-form').classList.add('hidden');
  $('password-form').reset();
});
$('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const newPassword = $('new-password').value;
  const result = await apiRequest('/api/auth/password', 'POST', { newPassword });
  $('password-form').reset();
  $('password-form').classList.add('hidden');
  if (result.error) { $('security-message').textContent = result.error.message; return; }
  setAuthView(null);
  showAuthMessage('비밀번호를 변경했습니다. 기존 세션은 모두 무효화됐습니다. 새 비밀번호로 다시 로그인해 주세요.', false);
});
$('delete-account').addEventListener('click', async () => {
  if (!window.confirm('계정을 삭제하면 이 계정의 T07 자료와 세션이 삭제됩니다. 계속할까요?')) return;
  const result = await apiRequest('/api/auth/delete-account', 'POST', {});
  if (result.error) { $('security-message').textContent = result.error.message; return; }
  setAuthView(null);
  showAuthMessage('계정을 삭제했습니다. 세션을 종료했습니다.', false);
});
$('import-t06').addEventListener('click', async () => {
  const button = $('import-t06');
  button.disabled = true;
  $('migration-message').textContent = '기록을 안전하게 복사하는 중…';
  const result = await apiRequest('/api/auth/migrate-t06', 'POST', {});
  button.disabled = false;
  if (result.error) { $('migration-message').textContent = result.error.message; return; }
  await loadAll();
  await refreshMigrationStatus();
  setStatus('T06 기록을 이 계정으로 복사했습니다. 원본은 변경하지 않았습니다.', false);
});

$("refresh").addEventListener("click",()=>loadAll(state.plan&&state.plan.id));
$("export").addEventListener("click",exportJson);
$("new-plan").addEventListener("click",()=>openPlanForm(null));
$("edit-plan").addEventListener("click",()=>{ if(state.plan) openPlanForm(state.plan); });
$("delete-plan").addEventListener("click",softDeletePlan);
$("cancel-plan").addEventListener("click",closePlanForm);
$("plan-form").addEventListener("submit",savePlan);
$("plan-select").addEventListener("change",(event)=>{state.plan=state.plans.find((p)=>p.id===event.target.value)||null;state.selectedEvidence="";if(state.plan){$("reflection-start").value=state.plan.start_date;$("reflection-end").value=state.plan.end_date;$("reflection-text").value="";$("improvement").value="";$("next-start").value="";$("next-end").value="";}renderAll();const r=planReflection();if(r){$("reflection-text").value=r.reflection||"";$("improvement").value=r.improvement||"";}$("next-improvement-preview").value=currentImprovement();});
$("todo-form").addEventListener("submit",saveTodo);
$("cancel-todo").addEventListener("click",resetTodoForm);
$("log-form").addEventListener("submit",saveLog);
$("log-start").addEventListener("input",updateLogDuration); $("log-end").addEventListener("input",updateLogDuration);
$("reflection-form").addEventListener("submit",saveReflection);
$("next-plan-form").addEventListener("submit",createNextPlan);
["search","filter-status","filter-priority","filter-tag","sort"].forEach((id)=>$(id).addEventListener("input",renderTodoList));
$("reflection-start").addEventListener("change",()=>{const r=planReflection();$("reflection-text").value=r?r.reflection||"":"";$("improvement").value=r?r.improvement||"":"";$("next-improvement-preview").value=currentImprovement();});
$("reflection-end").addEventListener("change",()=>{const r=planReflection();$("reflection-text").value=r?r.reflection||"":"";$("improvement").value=r?r.improvement||"":"";$("next-improvement-preview").value=currentImprovement();});
$("improvement").addEventListener("input",()=>{$("next-improvement-preview").value=$("improvement").value;});
$("log-start").value=dateFromISO(new Date(Date.now()-30*60000).toISOString());
$("log-end").value=dateFromISO(new Date().toISOString());
updateLogDuration();
bootAuth();

