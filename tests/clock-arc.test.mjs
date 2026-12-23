import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../shared/clock-arc.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
const { clockArcPath } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);

const CENTER = 120;
const THICKNESS = 12;
const DAY = 24 * 60;
// 자정(12시 방향)부터 시계 방향으로 잰 분
const minuteAt = (x, y) =>
  (((Math.atan2(y - CENTER, x - CENTER) + Math.PI / 2) / (Math.PI * 2)) * DAY + DAY) % DAY;
const distance = (a, b) => Math.min(Math.abs(a - b), DAY - Math.abs(a - b));

function drawn(startMinute, minutes, radius) {
  const d = clockArcPath(startMinute / DAY, minutes / DAY, radius, THICKNESS, CENTER);
  const n = d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g).map(Number);
  // M(2) 바깥 호(7) 끝쪽 둥근 끝(7) 안쪽 호(7) 시작쪽 둥근 끝(7)
  assert.equal(n.length, 30, d);
  const [fromX, fromY] = n;
  const outer = n.slice(2, 9);
  const endCap = n.slice(9, 16);
  const startCap = n.slice(23, 30);
  const capMinutes = (cap) => (cap[1] / (Math.PI * 2 * radius)) * DAY;
  return {
    start: minuteAt(fromX, fromY) - capMinutes(startCap),
    end: minuteAt(outer[5], outer[6]) + capMinutes(endCap),
    large: outer[3],
    cap: endCap[1],
  };
}

test("막대의 양 끝은 둥근 끝까지 포함해 실제 시작·종료 시각과 같다", () => {
  for (const radius of [98, 83])
    for (const [start, minutes] of [
      [540, 10],
      [540, 28],
      [540, 180],
      [60, 1000],
      [0, 30],
      [DAY - 30, 30],
    ]) {
      const arc = drawn(start, minutes, radius);
      const label = `${start}분부터 ${minutes}분, 반지름 ${radius}`;
      assert.ok(distance(arc.start, start) < 0.01, `${label}: 시작 ${arc.start}`);
      assert.ok(distance(arc.end, (start + minutes) % DAY) < 0.01, `${label}: 끝 ${arc.end}`);
    }
});

test("긴 막대는 두께의 절반만큼, 짧은 막대는 길이의 절반만큼만 둥글다", () => {
  assert.equal(drawn(540, 180, 98).cap, THICKNESS / 2);
  const short = (10 / DAY) * 2 * Math.PI * 98;
  assert.ok(Math.abs(drawn(540, 10, 98).cap - short / 2) < 1e-9);
});

test("아주 짧은 막대는 시작 시각부터 최소 길이로 그리고 자정을 넘지 않는다", () => {
  for (const radius of [98, 83]) {
    const min = (3 / (2 * Math.PI * radius)) * DAY;
    for (const minutes of [0.1, 1, 5]) {
      const arc = drawn(540, minutes, radius);
      assert.ok(distance(arc.start, 540) < 0.01, `시작 ${arc.start}`);
      assert.ok(distance(arc.end, 540 + min) < 0.01, `끝 ${arc.end}`);
    }
    const last = drawn(DAY - 1, 1, radius);
    assert.ok(distance(last.start, DAY - min) < 0.01, `시작 ${last.start}`);
    assert.ok(distance(last.end, 0) < 0.01, `끝 ${last.end}`);
  }
});

test("하루를 꽉 채운 막대는 자정에서 만나고 넘어가지 않는다", () => {
  const arc = drawn(0, DAY, 98);
  assert.equal(arc.large, 1);
  assert.ok(Math.abs(arc.start) < 0.01);
  assert.ok(Math.abs(arc.end - DAY) < 0.01);
});
