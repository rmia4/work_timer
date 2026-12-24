import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { isAdmin } from "@/server/admin/access";
import { adminDaily, adminTotals, listUsers, STATS_DAYS, USERS_PAGE } from "@/server/admin/stats";
import { database } from "@/server/db/raw";
import { appOrigin } from "@/server/oauth/common";
import { hoursLabel } from "@/shared/stats";
import "../_styles/admin.css";

const number = (value: number) => value.toLocaleString("ko-KR");
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

// 렌더 밖에서 현재 시각을 읽도록 컴포넌트와 분리한다.
async function loadAdmin(page: number) {
  const db = database(),
    now = Date.now();
  const [totals, daily, users] = await Promise.all([
    adminTotals(db, now),
    adminDaily(db, now),
    listUsers(db, page),
  ]);
  return { totals, daily, users };
}

// 앱 어디에서도 링크하지 않는 관리자 화면(조회 전용). 관리자가 아니면 없는 주소처럼 404를 보인다.
export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await isAdmin(new Request(appOrigin() + "/admin", { headers: await headers() }))))
    notFound();
  const { page: rawPage } = await searchParams;
  const page = typeof rawPage === "string" && /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1;
  const { totals, daily, users } = await loadAdmin(page);
  const pages = Math.max(1, Math.ceil(totals.users / USERS_PAGE));
  const max = Math.max(...daily.map((d) => d.count));
  const tiles = [
    {
      label: "전체 사용자",
      value: number(totals.users),
      note: `최근 ${STATS_DAYS}일 가입 ${number(daily.reduce((sum, d) => sum + d.signups, 0))}명`,
    },
    {
      label: `최근 ${STATS_DAYS}일 활동 사용자`,
      value: number(totals.activeMonth),
      note: `최근 7일 ${number(totals.activeWeek)}명`,
    },
    {
      label: "업무 기록",
      value: number(totals.tasks),
      note: `총 ${hoursLabel(totals.elapsed)}`,
    },
    {
      label: "메모",
      value: number(totals.memos + totals.dailyMemos),
      note: `메모장 ${number(totals.memos)} · 일일 ${number(totals.dailyMemos)}`,
    },
    { label: "측정 중인 작업", value: number(totals.running), note: "지금" },
    { label: "AI 앱 연결", value: number(totals.connections), note: "해제되지 않은 연결" },
  ];
  return (
    <main className="admin">
      <h1>관리자</h1>

      <section>
        <h2>통계</h2>
        <dl className="admin-tiles">
          {tiles.map((tile) => (
            <div key={tile.label}>
              <dt>{tile.label}</dt>
              <dd>{tile.value}</dd>
              <dd className="admin-note">{tile.note}</dd>
            </div>
          ))}
        </dl>
        <h3>최근 {STATS_DAYS}일 일별 업무 기록 수</h3>
        <div className="admin-chart" aria-hidden="true">
          <span className="admin-chart-max">{number(max)}개</span>
          <div className="admin-bars">
            {daily.map((d, i) => (
              <div key={d.day} className="admin-bar">
                <div className="admin-bar-track">
                  <span style={{ height: max ? `${(d.count / max) * 100}%` : 0 }} />
                </div>
                <small>{(daily.length - 1 - i) % 7 === 0 ? shortDay(d.day) : ""}</small>
                <p className="admin-tip">
                  <strong>기록 {number(d.count)}개</strong>
                  {d.day}
                </p>
              </div>
            ))}
          </div>
        </div>
        <details>
          <summary>일별 수치 보기</summary>
          <div className="admin-scroll">
            <table>
              <thead>
                <tr>
                  <th>날짜</th>
                  <th className="admin-num">기록</th>
                  <th className="admin-num">작업 시간</th>
                  <th className="admin-num">활동 사용자</th>
                  <th className="admin-num">가입</th>
                </tr>
              </thead>
              <tbody>
                {[...daily].reverse().map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td className="admin-num">{number(d.count)}</td>
                    <td className="admin-num">{hoursLabel(d.total)}</td>
                    <td className="admin-num">{number(d.active)}</td>
                    <td className="admin-num">{number(d.signups)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <section>
        <h2>사용자</h2>
        <div className="admin-scroll">
          <table>
            <thead>
              <tr>
                <th>아이디</th>
                <th>상태</th>
                <th>가입일</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>{user.username || "(아이디 없음)"}</td>
                  <td>{user.status === "active" ? "사용 중" : user.status}</td>
                  <td>{user.joined || "미기록"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <nav className="admin-pages" aria-label="사용자 목록 페이지">
            {page > 1 && <Link href={`/admin?page=${page - 1}`}>이전</Link>}
            <span>
              {page} / {pages}
            </span>
            {page < pages && <Link href={`/admin?page=${page + 1}`}>다음</Link>}
          </nav>
        )}
      </section>

      <section>
        <h2>DB 백업</h2>
        <p>
          전체 테이블을 복원용 SQL 파일로 내려받습니다. 비밀번호 해시와 모든 사용자의 기록이 들어
          있으므로 안전한 곳에 보관하세요.
        </p>
        <Button asChild>
          <a href="/api/admin/backup">백업 내려받기</a>
        </Button>
      </section>
    </main>
  );
}
