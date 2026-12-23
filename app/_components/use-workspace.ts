"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateCalendarCache } from "./work-calendar";
import { timeInput, parseTimeInput } from "@/shared/work-dates";
import type { DeleteKind } from "./settings-dialog";

export type Task = {
  id: string;
  day: string;
  title: string;
  note: string;
  result: string;
  target: number;
  elapsed: number;
  started: number | null;
  status: string;
  version: number;
  started_at: number | null;
  ended_at: number | null;
  sessions?: { start_at: number; end_at: number | null }[];
};

export const today = (offset = 0) => {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + offset * 86400000));
};
export const shiftDay = (value: string, offset: number) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
const weekdayFormatter = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  weekday: "short",
});
export const weekday = (value: string) =>
  weekdayFormatter.format(new Date(`${value}T00:00:00+09:00`));

export const duration = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
};

export const statusLabel = (status: string) =>
  status === "done" ? "완료" : status === "running" ? "측정 중" : "일시정지";

// 작업공간의 상태와 동작. 모든 레이아웃이 같은 값을 공유한다.
export function useWorkspace(signedOut: boolean) {
  const [day, setDay] = useState(today),
    [tasks, setTasks] = useState<Task[]>([]),
    [now, setNow] = useState(() => Date.now()),
    [offset, setOffset] = useState(0),
    [error, setError] = useState(""),
    [auth, setAuth] = useState(true),
    // 세션 쿠키가 있으면 첫 로그인 확인이 끝나기 전에는 로그인 화면을 보여 주지 않는다.
    [checking, setChecking] = useState(!signedOut),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(""),
    [note, setNote] = useState(""),
    [result, setResult] = useState(""),
    [targetMinutes, setTargetMinutes] = useState(""),
    [minutes, setMinutes] = useState("0"),
    [edit, setEdit] = useState<Task | null>(null),
    [remove, setRemove] = useState<Task | null>(null),
    [message, setMessage] = useState("");
  const [first, setFirst] = useState(""),
    [last, setLast] = useState(""),
    [calendarRefresh, setCalendarRefresh] = useState(0),
    [memoReset, setMemoReset] = useState(0),
    [dailyMemoReset, setDailyMemoReset] = useState(0);
  const [finishTask, setFinishTask] = useState<Task | null>(null),
    [finishResult, setFinishResult] = useState(""),
    [selectedId, setSelectedId] = useState<string | null>(null);
  const request = useRef(0),
    lock = useRef(false);
  const clearForm = useCallback(() => {
    setTitle("");
    setNote("");
    setResult("");
    setTargetMinutes("");
    setMinutes("0");
    setFirst("");
    setLast("");
    setEdit(null);
  }, []);
  // memo된 캘린더에 넘기므로 참조를 고정한다.
  const chooseDay = useCallback(
    (value: string) => {
      if (value === day) return;
      request.current++;
      setLoading(true);
      setTasks([]);
      setDay(value);
      if (edit) clearForm();
      setMessage("");
    },
    [day, edit, clearForm],
  );
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const r = await fetch("/api/tasks?day=" + day);
      const data = (await r.json()) as {
        tasks: Task[];
        now: number;
        error: string;
      };
      if (seq !== request.current) return;
      if (r.status === 401) {
        setAuth(true);
        setTasks([]);
        return;
      }
      if (!r.ok) throw Error(data.error);
      setAuth(false);
      setTasks(data.tasks);
      setOffset(data.now - Date.now());
      setError("");
    } catch (e) {
      if (seq === request.current)
        setError(e instanceof Error ? e.message : "연결을 확인해 주세요.");
    } finally {
      if (seq === request.current) {
        setLoading(false);
        setChecking(false);
      }
    }
  }, [day]);
  // ctrl s 기능 방지
  useEffect(() => {
    const preventSave = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
        event.preventDefault();
      }
    };

    window.addEventListener("keydown", preventSave, true);
    return () => window.removeEventListener("keydown", preventSave, true);
  }, []);

  // 탭이 숨겨진 동안은 조회하지 않는다(DB가 자동으로 잠들 수 있게). 다시 보이면 바로 조회하되,
  // visibilitychange와 focus가 함께 오면 한 번만 부른다.
  useEffect(() => {
    let last = Date.now();
    // load는 비동기라 setState가 모두 await fetch 뒤에 일어난다(규칙의 오탐).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const refresh = () => {
      if (document.hidden || Date.now() - last < 1000) return;
      last = Date.now();
      void load();
    };
    const id = setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      request.current++;
    };
  }, [load]);
  // 화면을 열 때, 그리고 계속 열어 두면 화면이 보이는 동안 하루에 한 번 로그인 세션을 연장한다.
  // 실패해도 넘어간다. 로그인이 끝났는지는 load가 확인한다.
  useEffect(() => {
    let last = 0;
    const renew = () => {
      if (document.hidden || Date.now() - last < 24 * 60 * 60 * 1000) return;
      last = Date.now();
      fetch("/api/auth", { method: "PATCH" }).catch(() => {
        last = 0;
      });
    };
    renew();
    const id = setInterval(renew, 60 * 60 * 1000);
    document.addEventListener("visibilitychange", renew);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", renew);
    };
  }, []);
  // 화면 시계는 탭이 보일 때만 돈다. 탭 제목은 아래 별도 타이머가 갱신한다.
  useEffect(() => {
    const tick = () => setNow(Date.now());
    let id = document.hidden ? undefined : setInterval(tick, 1000);
    const sync = () => {
      clearInterval(id);
      id = undefined;
      if (document.hidden) return;
      tick();
      id = setInterval(tick, 1000);
    };
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  async function act(body: object) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await r.json()) as {
        tasks: Task[];
        now: number;
        error: string;
      };
      if (!r.ok) {
        if (r.status === 409) await load();
        throw Error(data.error);
      }
      await load();
      invalidateCalendarCache(day);
      const saved = (body as { day?: unknown }).day;
      if (typeof saved === "string") invalidateCalendarCache(saved);
      setCalendarRefresh((n) => n + 1);
      setMessage("저장되었습니다.");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장에 실패했습니다.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  // 끝나지 않은 작업. 측정 중인 작업(최대 한 개)이 맨 앞이고, 나머지는 목록 순서(최근에 만든 순)다.
  const open = tasks
    .filter((t) => t.status !== "done")
    .sort((a, b) => Number(b.status === "running") - Number(a.status === "running"));
  const running = open.find((t) => t.status === "running");
  // 큰 타이머가 보여 주는 작업. 넘겨서 고른 작업이 없거나 끝났으면 맨 앞 작업이다.
  const active = open.find((t) => t.id === selectedId) ?? open[0];
  const elapsed = (t: Task) =>
    t.elapsed + (t.started === null ? 0 : Math.max(0, now + offset - t.started));
  const daily = tasks.filter((t) => t.day === day);
  const total = daily.filter((t) => t.status === "done").reduce((s, t) => s + t.elapsed, 0);
  // 탭 제목에 타이머 상태와 기록 시간을 분 단위로 표시한다. 매초 렌더와 분리해 30초마다만 갱신한다.
  // 큰 타이머에서 다른 작업을 보고 있어도 측정 중인 작업을 표시한다.
  const titled = running ?? active;
  const activeStatus = titled?.status,
    activeElapsed = titled?.elapsed ?? 0,
    activeStarted = titled?.started ?? null;
  const offsetRef = useRef(offset);
  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);
  useEffect(() => {
    const base = "업무 기록 · Work Timer";
    if (auth || !activeStatus) {
      document.title = base;
      return;
    }
    const update = () => {
      const ms =
        activeElapsed +
        (activeStarted === null ? 0 : Math.max(0, Date.now() + offsetRef.current - activeStarted));
      const icon = activeStatus === "running" ? "▶" : "❚❚";
      document.title = `${icon} ${duration(ms).slice(0, 5)} · 업무 기록`;
    };
    update();
    if (activeStarted === null) return () => void (document.title = base);
    const id = setInterval(update, 30000);
    return () => {
      clearInterval(id);
      document.title = base;
    };
  }, [auth, activeStatus, activeElapsed, activeStarted]);
  async function save(run: boolean) {
    const ok = await act({
      action: edit ? "edit" : "create",
      id: edit?.id,
      version: edit?.version,
      title,
      note,
      result,
      target: targetMinutes === "" ? 0 : Math.round(Number(targetMinutes) * 60000),
      // 바로 측정을 시작하면 보고 있는 날짜와 상관없이 오늘에 기록한다.
      day: run && !edit ? today() : day,
      elapsed: Math.round(Number(minutes) * 60000),
      started_at: parseTimeInput(first),
      ended_at: parseTimeInput(last),
      run,
    });
    if (ok) {
      clearForm();
      // 측정을 시작했으면 큰 타이머가 새로 측정 중인 작업을 보여 주게 한다.
      if (run) setSelectedId(null);
    }
    return ok;
  }
  function startEdit(t: Task) {
    setEdit(t);
    setFirst(timeInput(t.started_at));
    setLast(timeInput(t.ended_at));
    setTitle(t.title);
    setNote(t.note);
    setResult(t.result || "");
    setTargetMinutes(t.target > 0 ? String(Math.round(t.target / 600) / 100) : "");
    setMinutes(String(Math.round(t.elapsed / 600) / 100));
  }
  // 큰 타이머의 목록에서 끝나지 않은 작업 하나를 골라 보여 준다.
  const selectActive = (id: string) => setSelectedId(id);
  function toggleActive() {
    if (!active) return;
    // 일시정지하면 정렬 순서가 바뀌므로, 조작한 작업을 계속 보여 주도록 고정한다.
    setSelectedId(active.id);
    void act({
      action: active.status === "running" ? "pause" : "resume",
      id: active.id,
      version: active.version,
    });
  }
  function askFinish() {
    if (!active) return;
    setFinishTask(active);
    setFinishResult(active.result || "");
  }
  async function logout() {
    try {
      const r = await fetch("/api/auth", { method: "DELETE" });
      if (!r.ok) throw Error("로그아웃하지 못했습니다.");
      request.current++;
      setTasks([]);
      setTitle("");
      setNote("");
      setResult("");
      setTargetMinutes("");
      setEdit(null);
      setRemove(null);
      setAuth(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "로그아웃하지 못했습니다.");
    }
  }
  function resetDeleted(kind: DeleteKind) {
    if (kind === "memos") return setMemoReset((n) => n + 1);
    if (kind === "daily-memos") return setDailyMemoReset((n) => n + 1);
    setFinishTask(null);
    setRemove(null);
    setEdit(null);
    invalidateCalendarCache();
    setCalendarRefresh((n) => n + 1);
    void load();
  }
  return {
    day,
    now,
    offset,
    error,
    auth,
    checking,
    loading,
    busy,
    message,
    tasks,
    daily,
    open,
    running,
    active,
    selectActive,
    total,
    elapsed,
    title,
    setTitle,
    note,
    setNote,
    result,
    setResult,
    targetMinutes,
    setTargetMinutes,
    minutes,
    setMinutes,
    edit,
    clearForm,
    startEdit,
    save,
    remove,
    setRemove,
    finishTask,
    setFinishTask,
    finishResult,
    setFinishResult,
    calendarRefresh,
    memoReset,
    dailyMemoReset,
    load,
    act,
    chooseDay,
    toggleActive,
    askFinish,
    logout,
    resetDeleted,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
