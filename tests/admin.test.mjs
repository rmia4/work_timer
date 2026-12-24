import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
async function load(path, imports = "") {
  const source = imports + "\n" + read(path).replace(/^import .*;\s*$/gm, "");
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
}
const createUsers =
  "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT UNIQUE, password_hash TEXT, status TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL)";
function createDb() {
  const db = new DatabaseSync(":memory:");
  for (const name of readdirSync(new URL("../drizzle", import.meta.url))
    .filter((name) => name.endsWith(".sql"))
    .sort())
    db.exec(read("drizzle/" + name));
  db.exec(createUsers);
  db.exec(read("drizzle-neon/0007_oauth.sql"));
  return db;
}
const adapterFor = (db) => ({
  prepare: (sql) => ({
    bind: (...args) => ({
      first: async () => db.prepare(sql).get(...args) || null,
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    }),
  }),
});
const NOW = Date.parse("2026-12-24T01:00:00+09:00");

test("only active accounts listed in ADMIN_USERNAMES are admins; the backup route hides itself", async () => {
  const db = createDb();
  const addUser = db.prepare("INSERT INTO users VALUES (?,?,'hash',?,1,1)");
  addUser.run("a", "boss_user", "active");
  addUser.run("b", "other_user", "active");
  addUser.run("c", "gone_admin", "disabled");
  const auth = await load("server/auth/auth.ts");
  const original = process.env.ADMIN_USERNAMES;
  globalThis.adminFixture = { ...auth, database: () => adapterFor(db) };
  try {
    const pick = (names) => `const {${names}}=globalThis.adminFixture;`;
    Object.assign(
      globalThis.adminFixture,
      await load("server/auth/code-auth.ts", pick("database,hashToken,sessionToken")),
    );
    Object.assign(
      globalThis.adminFixture,
      await load("server/admin/access.ts", pick("normalizeUsername,getCodeUser,database")),
      { backupStream: async () => "dump" },
    );
    const { isAdmin } = globalThis.adminFixture;
    const { GET } = await load(
      "app/api/admin/backup/route.ts",
      pick("isAdmin,backupStream,database"),
    );
    const request = async (owner, expires = Date.now() + 60_000) => {
      const token = (owner.charCodeAt(0) % 10).toString().repeat(64);
      db.prepare(
        "INSERT OR REPLACE INTO code_sessions (token_hash,owner,expires) VALUES (?,?,?)",
      ).run(await auth.hashToken(token), owner, expires);
      return new Request("https://diary.test/admin", {
        headers: { cookie: `${auth.COOKIE}=${token}` },
      });
    };
    process.env.ADMIN_USERNAMES = " Boss_User , gone_admin";
    assert.equal(await isAdmin(await request("a")), true);
    assert.equal(await isAdmin(await request("b")), false);
    assert.equal(await isAdmin(await request("c")), false, "비활성 계정");
    assert.equal(await isAdmin(new Request("https://diary.test/admin")), false, "로그인 없음");
    assert.equal(await isAdmin(await request("a", Date.now() - 1)), false, "만료된 세션");

    const denied = await GET(await request("b"));
    assert.equal(denied.status, 404);
    assert.equal(await denied.text(), "");
    const allowed = await GET(await request("a"));
    assert.equal(allowed.status, 200);
    assert.match(allowed.headers.get("content-disposition"), /^attachment; .*\.sql"$/);
    assert.equal(allowed.headers.get("cache-control"), "no-store");

    process.env.ADMIN_USERNAMES = "";
    assert.equal(await isAdmin(await request("a")), false, "변수가 비면 아무도 관리자가 아니다");
  } finally {
    delete globalThis.adminFixture;
    if (original === undefined) delete process.env.ADMIN_USERNAMES;
    else process.env.ADMIN_USERNAMES = original;
  }
});

test("admin stats count Korean days, fill empty days and expose only list fields per user", async () => {
  const db = createDb();
  const addUser = db.prepare("INSERT INTO users VALUES (?,?,'secret-hash','active',?,1)");
  addUser.run("personal", null, 0);
  // 한국 시간으로는 12월 24일 00:30, UTC로는 23일이다.
  addUser.run("new", "new_user", Date.parse("2026-12-24T00:30:00+09:00"));
  const addTask = db.prepare(
    "INSERT INTO tasks (id,owner,day,title,elapsed,started,status,created) VALUES (?,?,?,'t',?,?,?,0)",
  );
  addTask.run("1", "new", "2026-12-24", 1000, NOW - 500, "running");
  addTask.run("2", "personal", "2026-12-24", 2000, null, "done");
  addTask.run("3", "personal", "2026-12-01", 3000, null, "done");
  addTask.run("4", "personal", "2026-01-01", 4000, null, "done");
  globalThis.adminFixture = await load("shared/stats.ts", "const validDay=()=>true;");
  const stats = await load("server/admin/stats.ts", "const {addDays}=globalThis.adminFixture;");
  delete globalThis.adminFixture;
  const adapter = adapterFor(db);

  const totals = await stats.adminTotals(adapter, NOW);
  assert.deepEqual(totals, {
    users: 2,
    activeWeek: 2,
    activeMonth: 2,
    tasks: 4,
    elapsed: 10500,
    running: 1,
    memos: 0,
    dailyMemos: 0,
    connections: 0,
  });
  const daily = await stats.adminDaily(adapter, NOW);
  assert.equal(daily.length, stats.STATS_DAYS);
  assert.equal(daily[0].day, "2026-11-25");
  assert.deepEqual(daily.at(-1), {
    day: "2026-12-24",
    count: 2,
    active: 2,
    total: 3500,
    signups: 1,
  });
  assert.deepEqual(daily.at(-2), {
    day: "2026-12-23",
    count: 0,
    active: 0,
    total: 0,
    signups: 0,
  });
  assert.deepEqual(await stats.listUsers(adapter, 1), [
    { id: "new", username: "new_user", status: "active", joined: "2026-12-24" },
    { id: "personal", username: null, status: "active", joined: null },
  ]);
  assert.deepEqual(await stats.listUsers(adapter, 2), []);
});

test("backup covers every table and restores awkward values", async () => {
  const backup = await load("server/admin/backup.ts");
  const schema = readdirSync(new URL("../drizzle-neon", import.meta.url))
    .map((name) => read("drizzle-neon/" + name))
    .join("\n");
  const tables = [...schema.matchAll(/CREATE TABLE "(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual([...backup.BACKUP_TABLES].sort(), tables.sort());

  const user = {
    id: "u",
    username: null,
    password_hash: "h",
    status: "active",
    created: "1",
    updated: "2",
  };
  const memos = Array.from({ length: 450 }, (_, i) => ({
    id: String(i),
    body: i ? "x" : "it's; \\n -- ?\n'); DROP TABLE users; 한글",
    collapsed: i % 2 === 0,
  }));
  const rows = { users: [user], memos };
  const queries = [];
  const stream = await backup.backupStream(
    {
      snapshot: async (texts) => {
        queries.push(...texts);
        return backup.BACKUP_TABLES.map((table) => rows[table] || []);
      },
    },
    NOW,
  );
  const sql = await new Response(stream).text();
  assert.equal(queries.length, backup.BACKUP_TABLES.length);
  assert.match(sql, /COMMIT;\n$/);

  // 스키마 적용 직후처럼 같은 id의 초기 계정이 있는 DB에 복원한다.
  const target = new DatabaseSync(":memory:");
  target.exec(createUsers + ";CREATE TABLE memos (id TEXT PRIMARY KEY, body TEXT, collapsed)");
  target.exec("INSERT INTO users VALUES ('u','seed',NULL,'active',0,0)");
  target.exec(sql.replace(/^SET .*;$/m, ""));
  assert.deepEqual(
    { ...target.prepare("SELECT * FROM users").get() },
    { ...user, created: 1, updated: 2 },
  );
  assert.equal(target.prepare("SELECT COUNT(*) AS n FROM memos").get().n, memos.length);
  assert.equal(target.prepare("SELECT body FROM memos WHERE id='0'").get().body, memos[0].body);
  assert.throws(() => backup.sqlLiteral({}), /Unsupported/);
});
