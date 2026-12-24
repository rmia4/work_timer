import { isAdmin } from "@/server/admin/access";
import { backupStream } from "@/server/admin/backup";
import { database } from "@/server/db/raw";
const headers = { "Cache-Control": "no-store" };
export async function GET(req: Request) {
  try {
    if (!(await isAdmin(req))) return new Response(null, { status: 404, headers });
    const now = Date.now();
    const stamp = new Date(now + 9 * 3600000).toISOString().slice(0, 16).replace(/[-:]/g, "");
    return new Response(await backupStream(database(), now), {
      headers: {
        ...headers,
        "Content-Type": "application/sql; charset=utf-8",
        "Content-Disposition": `attachment; filename="work-timer-backup_${stamp}.sql"`,
      },
    });
  } catch (e) {
    console.error("Backup failed", e);
    return Response.json({ error: "백업하지 못했습니다." }, { status: 503, headers });
  }
}
