import { authed, call, download, onUnauthorized } from "./api.js";
import { MEMOS, TASKS, clearCache, readCache, writeCache } from "./cache.js";
import { APP_ORIGIN } from "./config.js";
import { activitySegments, bindClockTooltip, drawClock } from "./activity-clock.js";
import { createCalendar, invalidateCalendarCache } from "./calendar.js";
import { summaryPrompt } from "./export-prompt.js";
import { createMemoBoard } from "./memo-board.js";
import {
  duration,
  parseTimeInput,
  shiftDay,
  statusLabel,
  timeInput,
  timeLabel,
  timestampLabel,
  today,
  weekday,
} from "./dates.js";

const $ = (id) => document.getElementById(id);
const VIEWS = ["timer", "summary", "log", "memo"];
let status = "loading"; // loading | login | ready
const VIEW = "view"; // 마지막으로 연 화면(팝업을 다시 열면 그대로 보여 주고, 로그아웃하면 지운다)
const START_VIEW = "start-view"; // 고급에서 고른 처음 화면(비어 있으면 마지막으로 연 화면, 로그아웃해도 남긴다)
const CTRL_ENTER = "ctrl-enter"; // 고급에서 Ctrl+Enter 빠른 확인을 끄면 "off"(비어 있으면 사용)
// 팝업을 닫아도 남기는 임시 저장본. 저장·측정 시작·종료에 성공하거나, 취소하거나, 로그아웃하면 지운다.
const TASK_DRAFT = "task-draft"; // 새 기록 폼 입력 { 입력 칸 id: 값 }
const FINISH_DRAFT = "finish-draft"; // 종료·저장 대화상자의 업무 결과 { id, result }
const DRAFT_FIELDS = ["f-title", "f-note", "f-result", "f-target", "f-minutes"];
let view = [localStorage.getItem(START_VIEW), localStorage.getItem(VIEW)].find((v) => VIEWS.includes(v)) || "timer";
const first = view; // 팝업을 열 때 처음 보인 화면(이 화면만 캐시를 보여 준다)
let day = today(); // 일지에서 보는 날짜
let loading = false; // 날짜를 바꾼 뒤 그 날짜 기록을 아직 못 받았는지
let stale = false; // 팝업을 열 때 보여 준 기록 캐시를 아직 서버 응답으로 바꾸지 못했는지
let memoSyncing = false; // 처음 보인 메모 화면에 캐시를 보여 주고 응답을 기다리는지
// 처음 보인 화면이 아니면 캐시 대신 로딩 표시를 보여 준다.
const stalePane = (v) => stale && v !== first;
let tasks = [];
let edit = null; // 수정 중인 기록
let formOpen = false; // 기록 중 카드 아래에 새 기록 추가 폼을 펼쳤는지
let editTimes = { first: "", last: "" }; // 수정 중인 기록의 시작·종료 시각(웹앱 first·last)
let remove = null; // 삭제 확인 중인 기록
let logMode = "records"; // 일지 화면에서 보는 것: records(업무 일지) | memos(일일 메모)
let task = null; // 큰 타이머가 보여 주는 끝나지 않은 작업
let selectedId = null; // 목록에서 고른 작업(없거나 끝났으면 맨 앞 작업을 보여 준다)
let finishTask = null; // 종료·저장 대화상자를 열 때의 진행 작업
let offset = 0;
let busy = false;
let request = 0; // 늦게 온 이전 조회 응답을 버리기 위한 번호
let mode = "login"; // login | signup
const CACHES = ["tasks-cache", "memos-cache"]; // 예전 버전이 localStorage에 남긴 캐시(지금은 chrome.storage에 둔다)

const elapsed = (t) =>
  t.elapsed + (t.started === null ? 0 : Math.max(0, Date.now() + offset - t.started));

// 웹앱 use-workspace.ts의 open과 같다. 측정 중인 작업(최대 한 개)이 맨 앞이고, 나머지는 목록 순서(최근에 만든 순)다.
const openTasks = () =>
  tasks.filter((t) => t.status !== "done").sort((a, b) => Number(b.status === "running") - Number(a.status === "running"));
function pickTask() {
  const open = openTasks();
  task = open.find((t) => t.id === selectedId) || open[0] || null;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(text, onClick) {
  const b = el("button", "outline", text);
  b.type = "button";
  b.disabled = busy;
  b.addEventListener("click", onClick);
  return b;
}

// 웹앱 RecordList(카드형)와 같은 내용이다. 소요 시간은 1초마다 data-elapsed만 갱신한다.
function record(t) {
  const card = el("article", "record");
  const head = el("div", "record-head");
  const times = el("div", "record-times");
  const time = (label, value) => {
    const s = el("span");
    const strong = el("strong", "", value);
    s.append(el("small", "", label), strong);
    times.append(s);
    return strong;
  };
  if (t.target > 0) time("목표", duration(t.target));
  time("소요", duration(elapsed(t))).dataset.elapsed = t.id;
  head.append(el("h3", "", t.title), times);
  const range = el("p", "state", `${statusLabel(t.status)} · 시작 ${timeLabel(t.started_at)} · 종료 ${
    t.status === "done" ? timeLabel(t.ended_at) : "진행 중"
  }`);
  card.append(head, range);
  for (const [label, text, kind] of [["업무 내용", t.note, "is-note"], ["업무 결과", t.result, "is-result"]])
    if (text) {
      const block = el("div", `journal-block ${kind}`);
      block.append(el("strong", "", label), el("p", "note", text));
      card.append(block);
    }
  if (t.status === "done") {
    const actions = el("div", "row record-actions");
    actions.append(button("수정", () => startEdit(t)), button("삭제", () => askRemove(t)));
    card.append(actions);
  }
  return card;
}

const daily = () => tasks.filter((t) => t.day === day);

function renderLog() {
  $("day-label").textContent = `${day} (${weekday(day)})`;
  for (const id of ["day-prev", "day-next", "day-today"]) $(id).disabled = busy;
  for (const b of document.querySelectorAll("[data-log]")) b.setAttribute("aria-selected", b.dataset.log === logMode);
  $("log-list").hidden = logMode !== "records";
  $("daily-memo-board").hidden = logMode !== "memos";
  if (loading || stalePane("log"))
    return $("log-list").replaceChildren(el("p", "hint spinner", "기록을 불러오는 중입니다."));
  const list = daily();
  if (!list.length) {
    const empty = el("div", "empty");
    empty.append(el("strong", "", "아직 기록이 없습니다."), el("p", "hint", "작업을 시작하거나 완료한 업무를 남겨보세요."));
    return $("log-list").replaceChildren(empty);
  }
  $("log-list").replaceChildren(...list.map(record));
}

function tickLog() {
  for (const s of document.querySelectorAll("[data-elapsed]")) {
    const t = tasks.find((x) => x.id === s.dataset.elapsed);
    if (t) s.textContent = duration(elapsed(t));
  }
}

// 시계 바늘과 진행 중 구간은 1분마다 다시 그린다(매초 그리면 구간 위 툴팁이 사라진다).
function renderSummary() {
  const now = Date.now() + offset;
  const segments = activitySegments(tasks, day, now);
  const list = daily();
  // 날짜를 바꾼 뒤 기록을 받기 전에는 0개·빈 시계 대신 로딩 표시를 보여 준다.
  const waiting = loading || stalePane("summary");
  $("view-summary").classList.toggle("is-loading", waiting);
  $("sum-count").classList.toggle("spinner", waiting);
  if (waiting) return ($("sum-count").textContent = "기록을 불러오는 중입니다.");
  $("sum-total").textContent = duration(segments.reduce((sum, s) => sum + s.end - s.start, 0));
  $("sum-count").textContent =
    `${day === today() ? "오늘" : day} 측정 시간 · 작업 ${list.length}개 · 완료 ${list.filter((t) => t.status === "done").length}개`;
  drawClock($("day-clock"), segments, now);
}

// 웹앱 login.tsx의 로그인·회원가입 화면과 같은 규칙이다.
function renderLogin() {
  const signup = mode === "signup";
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-selected", b.dataset.mode === mode);
  $("login-hint").textContent = signup
    ? "아이디는 영문 소문자·숫자·밑줄 4~20자, 비밀번호는 8자 이상 입력해 주세요."
    : "아이디와 비밀번호를 입력해 주세요.";
  for (const el of document.querySelectorAll(".signup-only")) el.hidden = !signup;
  $("confirmation").required = signup;
  for (const [name, value] of [["minlength", "4"], ["pattern", "[A-Za-z0-9_]{4,20}"]])
    if (signup) $("username").setAttribute(name, value);
    else $("username").removeAttribute(name);
  $("password").autocomplete = signup ? "new-password" : "current-password";
  $("login-submit").textContent = signup ? "가입하기" : "로그인";
}

function render() {
  $("loading").hidden = status !== "loading";
  $("login").hidden = status !== "login";
  document.querySelector("nav").hidden = status !== "ready";
  for (const v of VIEWS) $(`view-${v}`).hidden = status !== "ready" || v !== view;
  for (const b of document.querySelectorAll("nav button[data-view]")) b.setAttribute("aria-current", b.dataset.view === view);
  if (status === "ready") localStorage.setItem(VIEW, view);
  renderSyncing();
  if (status === "login") renderLogin();
  if (status !== "ready") return;
  if (view === "summary") renderSummary();
  if (view === "log") renderLog();
  // 메모 보드는 처음 열 때와 날짜가 바뀔 때만 불러오고, 그 밖에는 다시 그리지 않는다(입력 중 포커스 유지).
  if (view === "memo") memoBoard.show();
  if (view === "log" && logMode === "memos") dailyBoard.show(day);
  renderTimer();
}

// 처음 보인 화면이 캐시인 동안 헤더에 동기화 표시를 띄운다.
function renderSyncing() {
  $("syncing").hidden = status !== "ready" || !(first === "memo" ? memoSyncing : stale);
}

// 웹앱 TimerPanel·TaskForm과 같은 문구와 버튼 규칙이다.
function renderTimer() {
  $("state").textContent = task ? statusLabel(task.status) : "준비";
  $("title").textContent = task?.title || "지금 집중할 작업";
  $("target").textContent = task && task.target > 0 ? `목표 ${duration(task.target)}` : "";
  $("clock").textContent = duration(task ? elapsed(task) : 0);
  // 끝나지 않은 작업이 있으면 그 작업을 보여 주고, 새 기록 추가 폼은 버튼을 눌렀을 때만 그 아래에 펼친다
  // (측정을 시작하면 서버가 측정 중인 작업을 일시정지한다). 작업이 없거나 기록 수정 중이면 폼을 바로 보여 준다.
  $("timer-loading").hidden = !stalePane("timer");
  $("active").hidden = !task || !!edit || stalePane("timer");
  const showForm = !task || !!edit || formOpen;
  $("task-form").hidden = !showForm || stalePane("timer");
  $("form-open").hidden = showForm || stalePane("timer");
  // 웹앱 TimerButtons의 작업 목록(select)과 같다. 끝나지 않은 작업이 여러 개면 보여 줄 작업을 고른다.
  const open = openTasks();
  $("task-switch").hidden = open.length < 2;
  $("task-switch").replaceChildren(...open.map((t) => new Option(t.title, t.id)));
  if (task) $("task-switch").value = task.id;
  // 기록 중일 때 박스 아래 빈 공간에 그 작업의 업무 내용을 보여 준다.
  $("active-work").hidden = $("active").hidden || !task.note;
  $("active-work-text").textContent = task?.note || "";
  $("active-note").textContent = task
    ? `${timestampLabel(task.started_at)} 시작 · 브라우저를 닫아도 기록이 유지됩니다.`
    : "";
  $("toggle").textContent = task?.status === "running" ? "일시정지" : "다시 시작";
  for (const id of ["toggle", "finish", "task-switch", "f-save", "logout"]) $(id).disabled = busy;
  $("f-start").disabled = busy || !$("f-title").value.trim();
  $("form-title").textContent = edit ? "기록 수정" : "새 기록 추가";
  $("f-cancel").hidden = !edit && !(task && formOpen);
  $("f-start").textContent = edit ? "수정 후 측정 재개" : "측정 시작";
  $("f-save").textContent = edit ? "수정 저장" : "기록 저장";
  $("finish-submit").disabled = busy || !finishTask;
  $("finish-submit").textContent = busy ? "저장 중…" : "종료하고 저장";
  $("finish-cancel").disabled = busy;
}

// 로그아웃되면 이전 계정의 데이터를 비우고 로그인 화면을 보여 준다.
function showLogin() {
  clearCache();
  localStorage.removeItem(VIEW);
  localStorage.removeItem(FINISH_DRAFT); // 새 기록 폼 임시 저장본은 아래 clearForm()이 지운다.
  invalidateCalendarCache();
  status = "login";
  tasks = [];
  memoBoard.reset();
  dailyBoard.reset();
  logMode = "records";
  if ($("memo-remove-dialog").open) $("memo-remove-dialog").close();
  task = null;
  selectedId = null;
  view = "timer";
  day = today();
  loading = false;
  stale = false;
  memoSyncing = false;
  request++;
  clearForm();
  if (finishTask) closeFinish();
  if (remove) closeRemove();
  if ($("csv-dialog").open) $("csv-dialog").close();
  if ($("advanced-dialog").open) $("advanced-dialog").close();
  closeAccount();
  closeDisconnect();
  closeAi();
  $("settings-menu").hidePopover();
  toggleCalendar(false);
  render();
  $("username").focus();
}
onUnauthorized(showLogin);

async function get(path) {
  const res = await authed(path);
  if (!res) return null;
  if (!res.ok) throw Error(res.data.error);
  return res.data;
}

const showError = (e) =>
  ($("error").textContent = e instanceof Error && e.message ? e.message : "연결을 확인해 주세요.");

async function load() {
  const seq = ++request;
  try {
    const data = await get(`/api/tasks?day=${day}`);
    if (seq !== request || !data) return;
    // 이미 보여 주고 있는 기록과 같으면 다시 그리지 않는다(팝업을 열 때·10초 갱신 때 화면을 새로 만들지 않도록).
    const changed = status !== "ready" || loading || stale || JSON.stringify(data.tasks) !== JSON.stringify(tasks);
    tasks = data.tasks;
    pickTask();
    offset = data.now - Date.now();
    loading = false;
    stale = false;
    if (day === today()) writeCache(TASKS, { day, tasks, offset });
    status = "ready";
    $("error").textContent = "";
    if (changed) render();
  } catch (e) {
    if (seq === request) showError(e);
  }
}

// 웹앱 use-workspace.ts의 act와 같다. 409면 최신 상태를 다시 불러온다.
async function act(body) {
  if (busy) return false;
  busy = true;
  $("error").textContent = "";
  $("finish-error").textContent = "";
  $("message").textContent = "";
  render();
  try {
    const r = await authed("/api/tasks", { method: "POST", body });
    if (!r) return false;
    if (!r.ok) {
      if (r.status === 409) await load();
      throw Error(r.data.error);
    }
    await load();
    invalidateCalendarCache(day);
    if (typeof body.day === "string") invalidateCalendarCache(body.day);
    calendar.refresh();
    $("message").textContent = "저장되었습니다.";
    return true;
  } catch (e) {
    // 대화상자가 열려 있으면 오류를 대화상자 안에 보여 준다.
    $(finishTask ? "finish-error" : "error").textContent =
      e instanceof Error && e.message ? e.message : "저장에 실패했습니다.";
    return false;
  } finally {
    busy = false;
    render();
  }
}

function showWork(name) {
  for (const b of document.querySelectorAll("[data-work]")) b.setAttribute("aria-selected", b.dataset.work === name);
  $("f-note").hidden = name !== "note";
  $("f-result").hidden = name !== "result";
}

// 임시 저장본을 읽는다(없거나 깨졌으면 null).
function readDraft(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function clearForm() {
  $("task-form").reset();
  localStorage.removeItem(TASK_DRAFT);
  showWork("note");
  edit = null;
  editTimes = { first: "", last: "" };
  formOpen = false;
}

// 웹앱 startEdit(): 완료 기록을 타이머 화면의 폼에 채운다.
function startEdit(t) {
  edit = t;
  editTimes = { first: timeInput(t.started_at), last: timeInput(t.ended_at) };
  $("f-title").value = t.title;
  $("f-note").value = t.note;
  $("f-result").value = t.result || "";
  $("f-target").value = t.target > 0 ? String(Math.round(t.target / 600) / 100) : "";
  $("f-minutes").value = String(Math.round(t.elapsed / 600) / 100);
  showWork("note");
  $("message").textContent = "";
  view = "timer";
  render();
  $("f-title").focus();
}

// 웹앱 chooseDay(): 다른 날짜를 고르면 그 날짜 기록을 새로 불러온다.
function chooseDay(value) {
  if (value === day) return;
  request++;
  loading = true;
  tasks = [];
  task = null;
  day = value;
  if (edit) clearForm();
  $("message").textContent = "";
  render();
  load();
}

// 캘린더는 CSV처럼 대화상자로 띄운다. Esc로 닫혀도 close 이벤트로 같은 정리를 한다.
function toggleCalendar(open) {
  const dialog = $("calendar-dialog");
  $("calendar").hidden = !open;
  if (open) {
    dialog.showModal();
    calendar.open(day);
  } else if (dialog.open) dialog.close();
}

const calendar = createCalendar($("calendar"), {
  fetchMonth: (month) => get(`/api/calendar?month=${month}`),
  onChoose: (value) => {
    chooseDay(value);
    toggleCalendar(false);
  },
});

// 웹앱의 window.confirm 대신 팝업 안 대화상자로 묻는다(Esc·취소면 false).
function confirmMemoRemove() {
  const dialog = $("memo-remove-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "remove"), { once: true }),
  );
}

const memoBoard = createMemoBoard($("memo-board"), {
  endpoint: "/api/memos",
  collapsible: true,
  emptyText: "항상 표시할 메모를 남겨보세요.",
  confirmRemove: confirmMemoRemove,
  onLoad(memos) {
    if (memos) writeCache(MEMOS, memos);
    memoSyncing = false;
    renderSyncing();
  },
});
const dailyBoard = createMemoBoard($("daily-memo-board"), {
  endpoint: "/api/daily-memos",
  collapsible: false,
  emptyText: "선택한 날짜에 메모를 남겨보세요.",
  confirmRemove: confirmMemoRemove,
});
// 팝업이 닫힐 때 디바운스 중인 메모 입력을 바로 저장하고, 다음에 열 때 먼저 보여 줄 메모 목록을 남긴다.
addEventListener("pagehide", () => {
  const memos = memoBoard.current();
  if (memos) writeCache(MEMOS, memos);
  memoBoard.flush(true);
  dailyBoard.flush(true);
});

function askRemove(t) {
  remove = t;
  $("remove-desc").textContent = `“${t.title}”의 업무 내용과 측정 시간이 삭제됩니다.`;
  $("remove-dialog").showModal();
}

function closeRemove() {
  remove = null;
  $("remove-dialog").close();
}

function closeFinish() {
  finishTask = null;
  localStorage.removeItem(FINISH_DRAFT);
  $("finish-dialog").close();
}

// 웹앱 save(): 목표·소요 시간은 분 단위 입력을 밀리초로 바꾼다.
async function save(run) {
  const ok = await act({
    action: edit ? "edit" : "create",
    id: edit?.id,
    version: edit?.version,
    title: $("f-title").value,
    note: $("f-note").value,
    result: $("f-result").value,
    target: $("f-target").value === "" ? 0 : Math.round(Number($("f-target").value) * 60000),
    // 바로 측정을 시작하면 보고 있는 날짜와 상관없이 오늘에 기록한다.
    day: run && !edit ? today() : day,
    elapsed: Math.round(Number($("f-minutes").value) * 60000),
    started_at: parseTimeInput(editTimes.first),
    ended_at: parseTimeInput(editTimes.last),
    run,
  });
  if (!ok) return;
  clearForm();
  // 측정을 시작했으면 큰 타이머가 새로 측정 중인 작업을 보여 주게 한다.
  if (run) {
    selectedId = null;
    pickTask();
    render();
  }
}

for (const b of document.querySelectorAll("nav button[data-view]"))
  b.addEventListener("click", () => {
    view = b.dataset.view;
    render();
  });
for (const b of document.querySelectorAll("[data-log]"))
  b.addEventListener("click", () => {
    logMode = b.dataset.log;
    render();
  });
for (const b of document.querySelectorAll("[data-mode]"))
  b.addEventListener("click", () => {
    if (b.dataset.mode === mode) return;
    mode = b.dataset.mode;
    $("password").value = "";
    $("confirmation").value = "";
    $("error").textContent = "";
    render();
  });
$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  $("login-submit").disabled = true;
  $("error").textContent = "";
  try {
    const r = await call(mode === "login" ? "/api/auth" : "/api/auth/signup", {
      method: "POST",
      body: { username: $("username").value, password: $("password").value, confirmation: $("confirmation").value },
    });
    if (!r.ok) throw Error(r.data.error || (mode === "login" ? "로그인하지 못했습니다." : "가입하지 못했습니다."));
    $("password").value = "";
    $("confirmation").value = "";
    status = "loading";
    render();
    await load();
    // 로그인은 됐는데 바로 401이면 브라우저가 로그인 쿠키를 저장하지 않은 것이다.
    if (status === "login") $("error").textContent = "로그인 정보를 저장하지 못했습니다. 사이트에서 로그인해 주세요.";
  } catch (e) {
    showError(e);
  } finally {
    busy = false;
    $("login-submit").disabled = false;
  }
});
// 웹앱 theme-toggle.tsx와 같다. 메뉴를 열 때 지금 테마의 반대 문구를 보여 준다(OS 모드가 바뀌었을 수 있다).
const nextTheme = () => (document.documentElement.dataset.theme === "dark" ? "light" : "dark");
$("settings-menu").addEventListener("beforetoggle", (event) => {
  if (event.newState === "open")
    $("theme-toggle").textContent = `${nextTheme() === "dark" ? "다크 모드" : "라이트 모드"}로 전환`;
});
$("theme-toggle").addEventListener("click", () => {
  const next = nextTheme();
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("theme", next);
  } catch {}
  $("settings-menu").hidePopover();
});

// 확장 팝업은 페이지가 기본 동작을 막지 않은 Esc를 받으면 통째로 닫힌다.
// 대화상자·설정 메뉴가 열려 있으면 Esc를 막고 맨 위의 것만 닫는다(대화상자는 기존 cancel 처리를 그대로 탄다).
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing) return;
  if ($("settings-menu").matches(":popover-open")) {
    event.preventDefault();
    $("settings-menu").hidePopover();
    return;
  }
  // 모달 바깥은 포커스를 받을 수 없으므로 포커스가 있는 대화상자가 맨 위다. 포커스가 없으면 겹쳐 여는 대화상자가 HTML 뒤쪽에 있다.
  const dialog = document.activeElement?.closest("dialog[open]") || [...document.querySelectorAll("dialog[open]")].at(-1);
  if (!dialog) return;
  event.preventDefault();
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
});

// 원본 웹앱을 새 탭으로 연다(팝업은 탭으로 포커스가 옮겨 가며 닫힌다).
$("web-open").addEventListener("click", () => chrome.tabs.create({ url: APP_ORIGIN }));

// 계정 설정·AI 연결은 "고급" 대화상자에서 연다.
$("advanced-open").addEventListener("click", () => {
  $("settings-menu").hidePopover();
  $("start-view").value = localStorage.getItem(START_VIEW) || "";
  $("ctrl-enter").value = localStorage.getItem(CTRL_ENTER) || "";
  $("advanced-dialog").showModal();
});
$("start-view").addEventListener("change", (event) => {
  if (event.target.value) localStorage.setItem(START_VIEW, event.target.value);
  else localStorage.removeItem(START_VIEW);
});
$("ctrl-enter").addEventListener("change", (event) => {
  if (event.target.value) localStorage.setItem(CTRL_ENTER, event.target.value);
  else localStorage.removeItem(CTRL_ENTER);
});
$("advanced-dialog").querySelector(".dialog-close").addEventListener("click", () => $("advanced-dialog").close());

// 웹앱 workspace-parts.tsx의 AI 연결 메뉴(Claude·Codex 연결)와 settings-dialog.tsx의 연결된 앱 탭과 같다.
const connectionTime = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" });
let aiBusy = false;
let disconnectTarget = null; // 해제를 확인 중인 연결

const AI_DIALOGS = ["ai-dialog", "claude-dialog", "codex-dialog", "connections-dialog"];

function aiFailed(e, fallback) {
  $("connections-error").textContent = e instanceof Error && e.message ? e.message : fallback;
}
function closeAi() {
  for (const id of AI_DIALOGS) if ($(id).open) $(id).close();
}
function renderConnections(list) {
  $("connections-empty").textContent = list === null ? "불러오는 중…" : list.length ? "" : "연결된 앱이 없습니다.";
  $("connections-empty").classList.toggle("spinner", list === null);
  $("connections").replaceChildren(
    ...(list || []).map((c) => {
      const li = document.createElement("li");
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = c.name;
      info.append(name);
      const lines = [c.host, `권한: ${c.scopes.join(", ")}`, `연결 ${connectionTime.format(c.created)} · 마지막 사용 ${c.lastUsed ? connectionTime.format(c.lastUsed) : "없음"}`];
      for (const text of lines.filter(Boolean)) {
        const span = document.createElement("span");
        span.textContent = text;
        info.append(span);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "danger";
      button.textContent = "연결 해제";
      button.disabled = aiBusy;
      button.addEventListener("click", () => {
        disconnectTarget = c;
        $("disconnect-desc").textContent = `${c.name} 연결을 해제할까요? 해제하면 그 앱은 더 이상 업무 기록에 접근할 수 없으며, 다시 쓰려면 새로 연결해야 합니다.`;
        $("disconnect-dialog").showModal();
      });
      li.append(info, button);
      li.dataset.id = c.id;
      return li;
    }),
  );
}
async function loadConnections() {
  renderConnections(null);
  try {
    const r = await authed("/api/connections");
    if (!r) return;
    if (!r.ok || !r.data.connections) throw Error(r.data.error || "연결된 앱을 불러오지 못했습니다.");
    renderConnections(r.data.connections);
  } catch (e) {
    $("connections-empty").textContent = "";
    aiFailed(e, "연결된 앱을 불러오지 못했습니다.");
  }
}
function closeDisconnect() {
  disconnectTarget = null;
  if ($("disconnect-dialog").open) $("disconnect-dialog").close();
}
$("ai-open").addEventListener("click", () => {
  $("advanced-dialog").close();
  $("ai-dialog").showModal();
});
// 고른 항목의 상세 대화상자로 바꿔 연다.
for (const b of $("ai-dialog").querySelectorAll("[data-ai]"))
  b.addEventListener("click", () => {
    $("ai-dialog").close();
    $("codex-error").textContent = "";
    $("connections-error").textContent = "";
    $("connections-message").textContent = "";
    $(b.dataset.ai).showModal();
    if (b.dataset.ai === "connections-dialog") loadConnections();
  });
for (const id of AI_DIALOGS) $(id).querySelector(".dialog-close").addEventListener("click", () => $(id).close());
// claude.ai의 커스텀 커넥터 추가 대화상자를 이름·MCP 주소를 채운 채로 연다.
$("claude-connect").addEventListener("click", () => {
  const params = new URLSearchParams({
    modal: "add-custom-connector",
    connectorName: "Work Timer",
    connectorUrl: `${APP_ORIGIN}/api/mcp`,
  });
  chrome.tabs.create({ url: `https://claude.ai/customize/connectors?${params}` });
});
// Codex 앱 딥링크. 마켓플레이스를 아직 추가하지 않았으면 설치 링크도 플러그인 화면을 연다.
for (const b of document.querySelectorAll("[data-codex]"))
  b.addEventListener("click", () => (location.href = b.dataset.codex));
// Codex "마켓플레이스 추가"에 입력할 값을 복사한다.
for (const b of document.querySelectorAll("[data-copy]"))
  b.addEventListener("click", async () => {
    $("codex-error").textContent = "";
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "복사했습니다";
      setTimeout(() => (b.textContent = "복사"), 2000);
    } catch {
      $("codex-error").textContent = "복사하지 못했습니다. 값을 직접 입력해 주세요.";
    }
  });
$("disconnect-cancel").addEventListener("click", closeDisconnect);
$("disconnect-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDisconnect();
});
$("disconnect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = disconnectTarget;
  closeDisconnect();
  if (!target || aiBusy) return;
  aiBusy = true;
  for (const b of $("connections").querySelectorAll("button")) b.disabled = true;
  $("connections-error").textContent = "";
  $("connections-message").textContent = "";
  try {
    const r = await authed("/api/connections", { method: "POST", body: { action: "disconnect", id: target.id } });
    if (!r) return;
    // 이미 해제된 연결(404)도 목록에서 빼면 된다.
    if (!r.ok && r.status !== 404) throw Error(r.data.error || "처리하지 못했습니다.");
    $("connections").querySelector(`[data-id="${CSS.escape(target.id)}"]`)?.remove();
    if (!$("connections").children.length) $("connections-empty").textContent = "연결된 앱이 없습니다.";
    $("connections-message").textContent = `${target.name} 연결을 해제했습니다.`;
  } catch (e) {
    aiFailed(e, "처리하지 못했습니다.");
  } finally {
    aiBusy = false;
    for (const b of $("connections").querySelectorAll("button")) b.disabled = false;
  }
});

// 웹앱 settings-dialog.tsx의 계정 탭과 같은 요청이다. 매 요청에 확인한 현재 비밀번호를 함께 보낸다.
// 비밀번호가 틀려도 401이 오므로 authed() 대신 call()로 보내 오류 문구만 보여 준다.
const DELETE_ACCOUNT_PHRASE = "계정 삭제";
const DELETE_LABELS = {
  tasks: { title: "업무일지 전체 삭제", target: "모든 업무일지 기록과 측정 시간이" },
  memos: { title: "전체 메모 삭제", target: "모든 메모가" },
  "daily-memos": { title: "전체 일일메모 삭제", target: "모든 날짜의 일일메모가" },
};
let accountPassword = ""; // 확인을 마친 현재 비밀번호(대화상자를 닫으면 지운다)
let accountBusy = false;
let deleteKind = null; // 확인 중인 삭제: tasks | memos | daily-memos | account

function renderAccount() {
  $("verify-form").hidden = !!accountPassword;
  $("account-actions").hidden = !accountPassword;
  for (const b of $("account-dialog").querySelectorAll("button:not(.dialog-close)")) b.disabled = accountBusy;
}
function closeAccount() {
  accountPassword = "";
  $("verify-form").reset();
  $("password-form").reset();
  $("account-error").textContent = "";
  $("account-message").textContent = "";
  closeDelete();
  if ($("account-dialog").open) $("account-dialog").close();
  renderAccount();
}
async function accountRequest(body) {
  if (accountBusy) return false;
  accountBusy = true;
  $("account-error").textContent = "";
  $("account-message").textContent = "";
  renderAccount();
  try {
    const r = await call("/api/account", { method: "POST", body: { ...body, password: accountPassword } });
    if (!r.ok) throw Error(r.data.error || "처리하지 못했습니다.");
    return true;
  } catch (e) {
    $("account-error").textContent = e instanceof Error && e.message ? e.message : "연결을 확인해 주세요.";
    return false;
  } finally {
    accountBusy = false;
    renderAccount();
  }
}
$("account-open").addEventListener("click", () => {
  $("advanced-dialog").close();
  closeAccount();
  $("account-dialog").showModal();
});
$("account-close").addEventListener("click", closeAccount);
$("account-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  if (!accountBusy) closeAccount();
});
$("verify-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  accountPassword = $("pw-current").value;
  if (!(await accountRequest({ action: "verify" }))) accountPassword = "";
  $("pw-current").value = "";
  renderAccount();
});
$("password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("pw-new").value !== $("pw-confirm").value) {
    $("account-error").textContent = "새 비밀번호가 일치하지 않습니다.";
    return;
  }
  const newPassword = $("pw-new").value;
  if (await accountRequest({ action: "change-password", newPassword, confirmation: $("pw-confirm").value })) {
    accountPassword = newPassword;
    $("password-form").reset();
    $("account-message").textContent = "비밀번호가 변경되었습니다. 다른 기기는 로그아웃됩니다.";
  }
});

// 삭제는 확인 대화상자를 한 번 더 거친다. 계정 삭제는 확인 문구까지 입력해야 한다.
function closeDelete() {
  deleteKind = null;
  $("delete-form").reset();
  if ($("delete-dialog").open) $("delete-dialog").close();
}
function renderDeleteSubmit() {
  $("delete-submit").disabled = deleteKind === "account" && $("delete-phrase").value !== DELETE_ACCOUNT_PHRASE;
}
for (const b of document.querySelectorAll("[data-delete]"))
  b.addEventListener("click", () => {
    deleteKind = b.dataset.delete;
    const account = deleteKind === "account";
    $("delete-title").textContent = account ? "계정 삭제" : DELETE_LABELS[deleteKind].title;
    $("delete-desc").textContent = account
      ? `계정과 모든 업무일지·메모·일일메모가 영구 삭제되며 되돌릴 수 없습니다. 계속하려면 아래에 ‘${DELETE_ACCOUNT_PHRASE}’를 입력해 주세요.`
      : `${DELETE_LABELS[deleteKind].target} 영구 삭제되며 되돌릴 수 없습니다.`;
    for (const e of $("delete-dialog").querySelectorAll(".account-only")) e.hidden = !account;
    $("delete-submit").textContent = account ? "계정 영구 삭제" : "삭제";
    $("delete-form").reset();
    renderDeleteSubmit();
    $("delete-dialog").showModal();
  });
$("delete-phrase").addEventListener("input", renderDeleteSubmit);
$("delete-cancel").addEventListener("click", closeDelete);
$("delete-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDelete();
});
$("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const kind = deleteKind;
  const confirmation = $("delete-phrase").value;
  closeDelete();
  if (kind === "account") {
    // 세션 쿠키가 지워졌으므로 로그인 화면으로 돌아간다.
    if (await accountRequest({ action: "delete-account", confirmation })) showLogin();
    return;
  }
  if (!(await accountRequest({ action: `delete-${kind}` }))) return;
  $("account-message").textContent = `${DELETE_LABELS[kind].title}가 완료되었습니다.`;
  // 지운 데이터를 저장본과 화면에서도 비운다.
  if (kind === "tasks") {
    clearCache(TASKS);
    invalidateCalendarCache();
    calendar.refresh();
    if (edit) clearForm();
    load();
  } else {
    if (kind === "memos") clearCache(MEMOS);
    (kind === "memos" ? memoBoard : dailyBoard).reset();
    render();
  }
});

$("logout").addEventListener("click", async () => {
  $("settings-menu").hidePopover();
  $("error").textContent = "";
  try {
    const r = await call("/api/auth", { method: "DELETE" });
    if (!r.ok) throw Error("로그아웃하지 못했습니다.");
    showLogin();
  } catch (e) {
    showError(e);
  }
});
$("toggle").addEventListener("click", () => {
  // 일시정지하면 정렬 순서가 바뀌므로, 조작한 작업을 계속 보여 주도록 고정한다.
  selectedId = task.id;
  act({ action: task.status === "running" ? "pause" : "resume", id: task.id, version: task.version });
});
// 웹앱 selectActive(): 목록에서 고른 작업을 큰 타이머에 보여 준다.
$("task-switch").addEventListener("change", (event) => {
  selectedId = event.target.value;
  pickTask();
  render();
});
$("form-open").addEventListener("click", () => {
  formOpen = true;
  render();
  $("f-title").focus();
});
$("finish").addEventListener("click", () => {
  finishTask = task;
  $("finish-desc").textContent = `“${task.title}” 작업을 종료합니다. 완료한 결과를 기록해 주세요.`;
  // 같은 작업을 종료하다 팝업을 닫았으면 쓰던 업무 결과를 채운다.
  const draft = readDraft(FINISH_DRAFT);
  $("finish-result").value = draft?.id === task.id ? draft.result : task.result || "";
  countResult();
  $("finish-error").textContent = "";
  render();
  $("finish-dialog").showModal();
});
const countResult = () =>
  ($("finish-count").textContent = `${$("finish-result").value.length.toLocaleString()} / 20,000`);
$("finish-result").addEventListener("input", countResult);
$("finish-result").addEventListener("input", () => {
  if (finishTask)
    localStorage.setItem(FINISH_DRAFT, JSON.stringify({ id: finishTask.id, result: $("finish-result").value }));
});
$("finish-cancel").addEventListener("click", closeFinish);
// Esc로 닫을 때도 저장 중이면 닫지 않는다.
$("finish-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  if (!busy) closeFinish();
});
$("finish-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!finishTask) return;
  const ok = await act({
    action: "finish",
    id: finishTask.id,
    version: finishTask.version,
    result: $("finish-result").value,
  });
  if (ok) closeFinish();
});
for (const b of document.querySelectorAll("[data-work]")) b.addEventListener("click", () => showWork(b.dataset.work));
$("f-title").addEventListener("input", renderTimer);
// 새 기록 폼에 쓰던 내용을 남긴다(기록 수정 중에는 남기지 않는다). 처음 값 그대로면 지운다.
$("task-form").addEventListener("input", () => {
  if (edit) return;
  if (DRAFT_FIELDS.every((id) => $(id).value === $(id).defaultValue)) return localStorage.removeItem(TASK_DRAFT);
  localStorage.setItem(TASK_DRAFT, JSON.stringify(Object.fromEntries(DRAFT_FIELDS.map((id) => [id, $(id).value]))));
});
$("f-start").addEventListener("click", () => {
  if ($("task-form").reportValidity()) save(true);
});
// 폼에 제출 버튼을 두지 않아 입력 칸에서 엔터를 눌러도 저장되지 않는다(저장·시작은 버튼이나 Ctrl+Enter로만).
$("f-save").addEventListener("click", () => {
  if ($("task-form").reportValidity()) save(false);
});
$("task-form").addEventListener("submit", (event) => event.preventDefault());
// Ctrl+Enter로 폼의 주 버튼을 누른다. click()은 disabled 버튼을 무시하므로 기존 조건을 그대로 따른다.
function ctrlEnter(form, button) {
  $(form).addEventListener("keydown", (event) => {
    if (localStorage.getItem(CTRL_ENTER) === "off") return; // 끄면 브라우저 기본 동작대로 둔다.
    if (event.key !== "Enter" || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    if (event.isComposing || event.keyCode === 229) return; // 한글 조합 중에는 조합을 방해하지 않는다.
    event.preventDefault();
    if (!event.repeat) $(button()).click();
  });
}
// 기록 수정 중에는 측정 재개가 아니라 수정 저장을 누른다.
ctrlEnter("task-form", () => (edit ? "f-save" : "f-start"));
ctrlEnter("finish-form", () => "finish-submit");
$("f-cancel").addEventListener("click", () => {
  clearForm();
  render();
});
$("day-prev").addEventListener("click", () => chooseDay(shiftDay(day, -1)));
$("day-next").addEventListener("click", () => chooseDay(shiftDay(day, 1)));
$("day-today").addEventListener("click", () => chooseDay(today()));
$("day-calendar").addEventListener("click", () => toggleCalendar(true));
$("calendar-close").addEventListener("click", () => toggleCalendar(false));
$("calendar-dialog").addEventListener("close", () => toggleCalendar(false));
// 대화상자 바깥(배경)을 누르면 닫는다. 안쪽 여백 클릭도 target이 dialog라 좌표로 가린다.
$("calendar-dialog").addEventListener("click", (event) => {
  const r = event.currentTarget.getBoundingClientRect();
  const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
  if (event.target === event.currentTarget && !inside) toggleCalendar(false);
});
$("remove-cancel").addEventListener("click", closeRemove);
$("remove-dialog").addEventListener("cancel", (event) => {
  event.preventDefault();
  closeRemove();
});
// 웹앱처럼 확인하면 대화상자를 닫고 삭제한다. 오류는 화면 아래에 보여 준다.
$("remove-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const t = remove;
  closeRemove();
  if (t) act({ action: "delete", id: t.id, version: t.version });
});

// 웹앱 stats-dialog.tsx의 ExportView(CSV 다운로드)와 같은 규칙이다. 기본 기간은 보고 있는 날짜의 달이다.
let exporting = false;
const dayCount = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
const csvInvalid = (from, to) => !from || !to || from > to || dayCount(from, to) > 366;

function renderCsv() {
  const from = $("csv-from").value,
    to = $("csv-to").value;
  $("csv-from").max = to;
  $("csv-to").min = from;
  $("csv-submit").disabled = exporting || csvInvalid(from, to);
  $("csv-submit").textContent = exporting ? "내보내는 중…" : "CSV 다운로드";
  $("csv-range").hidden = !(from && to && csvInvalid(from, to));
  $("csv-prompt").disabled = csvInvalid(from, to);
}

// 웹앱 copyPrompt(): 고른 기간·범위에 맞는 AI 요약 프롬프트를 복사하고 2초 동안 알린다.
$("csv-prompt").addEventListener("click", async () => {
  const from = $("csv-from").value,
    to = $("csv-to").value;
  if (csvInvalid(from, to)) return;
  $("csv-error").textContent = "";
  try {
    await navigator.clipboard.writeText(summaryPrompt(from, to, new FormData($("csv-form")).get("csv-scope")));
    $("csv-prompt").textContent = "복사했습니다";
    setTimeout(() => ($("csv-prompt").textContent = "AI 요약 프롬프트 복사"), 2000);
  } catch {
    $("csv-error").textContent = "프롬프트를 복사하지 못했습니다.";
  }
});

$("csv-open").addEventListener("click", () => {
  const [year, month] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  $("csv-from").value = `${day.slice(0, 8)}01`;
  $("csv-to").value = `${day.slice(0, 8)}${String(last).padStart(2, "0")}`;
  $("csv-error").textContent = "";
  renderCsv();
  $("csv-dialog").showModal();
});
for (const id of ["csv-from", "csv-to"]) $(id).addEventListener("input", renderCsv);
$("csv-cancel").addEventListener("click", () => $("csv-dialog").close());
$("csv-close").addEventListener("click", () => $("csv-dialog").close());
bindClockTooltip($("day-clock"), $("clock-tip"));
$("csv-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const from = $("csv-from").value,
    to = $("csv-to").value,
    scope = new FormData($("csv-form")).get("csv-scope");
  if (exporting || csvInvalid(from, to)) return;
  exporting = true;
  $("csv-error").textContent = "";
  renderCsv();
  try {
    const blob = await download(`/api/export?from=${from}&to=${to}&scope=${scope}`);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `work-timer_${from}_${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    $("csv-error").textContent = e instanceof Error && e.message ? e.message : "데이터를 내보내지 못했습니다.";
  } finally {
    exporting = false;
    renderCsv();
  }
});

setInterval(() => {
  if (task) $("clock").textContent = duration(elapsed(task));
  if (status === "ready" && view === "log") tickLog();
}, 1000);
setInterval(() => {
  if (status === "ready" && view === "summary") renderSummary();
}, 60000);
// 웹앱처럼 10초마다 다시 불러와 다른 기기의 변경을 반영한다.
setInterval(() => {
  if (status === "ready" && !busy) load();
}, 10000);
for (const key of CACHES) localStorage.removeItem(key);
// 지난번에 쓰다 닫은 새 기록 폼을 되살린다. 기록 중인 작업이 있어도 폼을 펼쳐 보여 준다.
const taskDraft = readDraft(TASK_DRAFT);
if (taskDraft) {
  for (const id of DRAFT_FIELDS) if (typeof taskDraft[id] === "string") $(id).value = taskDraft[id];
  if (!taskDraft["f-note"] && taskDraft["f-result"]) showWork("result"); // 결과만 썼으면 결과 칸을 보여 준다.
  formOpen = true;
}
// 처음 보인 화면만 background.js가 갱신해 둔 캐시를 바로 보여 주고(동기화 표시와 함께),
// 다른 화면은 뒤에서 받는 최신 데이터가 올 때까지 로딩 표시를 보여 준다. 메모장도 뒤에서 미리 받는다.
const cache = await readCache().catch(() => ({}));
const cachedTasks = cache[TASKS]?.day === today() ? cache[TASKS] : null;
const cachedMemos = first === "memo" && Array.isArray(cache[MEMOS]) ? cache[MEMOS] : undefined;
if (first === "memo" ? cachedMemos : cachedTasks) {
  if (first !== "memo") {
    ({ tasks, offset } = cachedTasks);
    pickTask();
  }
  status = "ready";
  stale = true;
  memoSyncing = !!cachedMemos;
}
memoBoard.show(undefined, cachedMemos);
render();
load();
// 팝업을 열 때마다 로그인 세션을 연장한다(남은 기간이 절반 이하일 때만 서버가 늘린다). 팝업이 바로 닫혀도 끝나게 keepalive로 보낸다.
// 실패해도 넘어간다. 로그인이 끝났는지는 load가 확인한다.
call("/api/auth", { method: "PATCH", body: {}, keepalive: true }).catch(() => {});
