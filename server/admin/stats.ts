import type { database } from "@/server/db/raw";
import { addDays } from "@/shared/stats";
type Db = Pick<ReturnType<typeof database>, "prepare">;
export const STATS_DAYS = 30;
export const USERS_PAGE = 50;
const kstDay = (t: number) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);

// 관리자 화면의 전체 집계. 개인별 값은 내보내지 않는다. 측정 중인 작업은 now까지 센다.
export async function adminTotals(db: Db, now: number) {
  const today = kstDay(now);
  const row = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(DISTINCT owner) FROM tasks WHERE day>=? AND day<=?) AS active_week,
        (SELECT COUNT(DISTINCT owner) FROM tasks WHERE day>=? AND day<=?) AS active_month,
        (SELECT COUNT(*) FROM tasks) AS tasks,
        (SELECT SUM(elapsed+CASE WHEN started IS NULL THEN 0 ELSE MAX(0,?-started) END) FROM tasks) AS elapsed,
        (SELECT COUNT(*) FROM tasks WHERE status='running') AS running,
        (SELECT COUNT(*) FROM memos) AS memos,
        (SELECT COUNT(*) FROM daily_memos) AS daily_memos,
        (SELECT COUNT(*) FROM oauth_grants WHERE revoked IS NULL) AS connections`,
    )
    .bind(addDays(today, -6), today, addDays(today, 1 - STATS_DAYS), today, now)
    .first<Record<string, unknown>>();
  const value = (key: string) => Number(row?.[key] || 0);
  return {
    users: value("users"),
    activeWeek: value("active_week"),
    activeMonth: value("active_month"),
    tasks: value("tasks"),
    elapsed: value("elapsed"),
    running: value("running"),
    memos: value("memos"),
    dailyMemos: value("daily_memos"),
    connections: value("connections"),
  };
}

// 오늘(한국 시간)까지 STATS_DAYS일의 일별 집계. 기록이 없는 날도 0으로 채운다.
export async function adminDaily(db: Db, now: number) {
  const today = kstDay(now),
    from = addDays(today, 1 - STATS_DAYS);
  const [tasks, signups] = await Promise.all([
    db
      .prepare(
        "SELECT day,COUNT(*) AS count,COUNT(DISTINCT owner) AS active,SUM(elapsed+CASE WHEN started IS NULL THEN 0 ELSE MAX(0,?-started) END) AS total FROM tasks WHERE day>=? AND day<=? GROUP BY day",
      )
      .bind(now, from, today)
      .all<{ day: string; count: number; active: number; total: number }>(),
    db
      .prepare("SELECT created FROM users WHERE created>=?")
      .bind(Date.parse(from + "T00:00:00+09:00"))
      .all<{ created: number }>(),
  ]);
  const byDay = new Map(tasks.results.map((row) => [row.day, row]));
  const joined = new Map<string, number>();
  for (const { created } of signups.results) {
    const day = kstDay(Number(created));
    joined.set(day, (joined.get(day) || 0) + 1);
  }
  return Array.from({ length: STATS_DAYS }, (_, i) => {
    const day = addDays(from, i),
      row = byDay.get(day);
    return {
      day,
      count: Number(row?.count || 0),
      active: Number(row?.active || 0),
      total: Number(row?.total || 0),
      signups: joined.get(day) || 0,
    };
  });
}

// 사용자 목록은 아이디·상태·가입일만 최근 가입 순으로 돌려준다. created가 0인 초기 계정은 가입일이 null이다.
export async function listUsers(db: Db, page: number) {
  const { results } = await db
    .prepare(
      "SELECT id,username,status,created FROM users ORDER BY created DESC,id LIMIT ? OFFSET ?",
    )
    .bind(USERS_PAGE, (page - 1) * USERS_PAGE)
    .all<{ id: string; username: string | null; status: string; created: number }>();
  return results.map((row) => ({
    id: row.id,
    username: row.username,
    status: row.status,
    joined: Number(row.created) ? kstDay(Number(row.created)) : null,
  }));
}
