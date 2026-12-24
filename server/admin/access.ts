import { normalizeUsername } from "@/server/auth/auth";
import { getCodeUser } from "@/server/auth/code-auth";
import { database } from "@/server/db/raw";
// ADMIN_USERNAMES(쉼표로 여러 개)에 적힌 활성 계정의 로그인 세션인지 확인한다. 변수가 비어 있으면 아무도 관리자가 아니다.
// 호출하는 쪽은 false일 때 이유를 알리지 않고 404로 답한다.
export async function isAdmin(req: Request) {
  const allowed = (process.env.ADMIN_USERNAMES || "").split(",").map(normalizeUsername);
  if (!allowed.some(Boolean)) return false;
  const user = await getCodeUser(req);
  if (!user) return false;
  const row = await database()
    .prepare("SELECT username FROM users WHERE id=? AND status='active'")
    .bind(user.userId)
    .first<{ username: string | null }>();
  return !!row?.username && allowed.includes(row.username);
}
