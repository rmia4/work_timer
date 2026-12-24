import type { database } from "@/server/db/raw";
type Row = Record<string, unknown>;
type SnapshotDb = Pick<ReturnType<typeof database>, "snapshot">;
// 백업할 테이블. 복원할 때 외래키가 먼저 있어야 하므로 참조되는 테이블을 앞에 둔다.
// drizzle-neon에 테이블을 추가하면 여기에도 넣는다(tests/admin.test.mjs가 빠진 테이블을 잡는다).
export const BACKUP_TABLES = [
  "users",
  "tasks",
  "task_sessions",
  "memos",
  "daily_memos",
  "code_sessions",
  "code_limits",
  "signup_limits",
  "oauth_clients",
  "oauth_grants",
  "oauth_codes",
  "oauth_tokens",
];
const ROWS_PER_INSERT = 200;
const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function sqlLiteral(value: unknown) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Unsupported backup value: ${typeof value}`);
}

function insertSql(table: string, rows: Row[]) {
  const columns = Object.keys(rows[0]);
  const values = rows.map((row) => `(${columns.map((c) => sqlLiteral(row[c])).join(",")})`);
  // 스키마를 적용하면 초기 계정(personal-workspace)이 이미 들어 있으므로 users만 같은 id를 덮어쓴다.
  const conflict =
    table === "users"
      ? `\nON CONFLICT ("id") DO UPDATE SET ${columns
          .filter((c) => c !== "id")
          .map((c) => `${ident(c)}=EXCLUDED.${ident(c)}`)
          .join(",")}`
      : "";
  return `INSERT INTO ${ident(table)} (${columns.map(ident).join(",")}) VALUES\n${values.join(",\n")}${conflict};\n`;
}

function* dump(tables: Row[][], now: number) {
  yield `-- Work Timer DB 백업 (${new Date(now).toISOString()})
-- 복원: 새 DB에 pnpm db:neon:apply로 스키마를 적용한 뒤 이 파일을 실행한다.
-- 비밀번호 해시와 모든 사용자의 기록이 들어 있으므로 안전한 곳에 보관한다.
SET standard_conforming_strings = on;
BEGIN;
`;
  for (const [index, table] of BACKUP_TABLES.entries()) {
    const rows = tables[index];
    yield `\n-- ${table}: ${rows.length}행\n`;
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT)
      yield insertSql(table, rows.slice(i, i + ROWS_PER_INSERT));
  }
  // 파일이 중간에 잘리면 COMMIT이 없어 일부만 복원되지 않는다.
  yield "\nCOMMIT;\n";
}

// 전체 테이블을 같은 시점으로 읽어 복원용 SQL을 스트림으로 만든다. 읽기에 실패하면 스트림을 만들기 전에 던진다.
export async function backupStream(db: SnapshotDb, now: number) {
  const tables = await db.snapshot(BACKUP_TABLES.map((table) => `SELECT * FROM ${ident(table)}`));
  const chunks = dump(tables, now),
    encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const { done, value } = chunks.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
  });
}
