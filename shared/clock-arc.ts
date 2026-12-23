const point = (center: number, radius: number, angle: number) =>
  `${center + Math.cos(angle) * radius} ${center + Math.sin(angle) * radius}`;

// 하루 활동 시계의 막대(둥근 띠) 도형. 비율은 자정(12시 방향)부터 시계 방향으로 잰 하루 중 비율이다.
// 둥근 끝을 막대 안쪽에 그려 양 끝이 실제 시작·종료 시각에 닿는다. 짧은 막대는 길이에 맞춰 덜 둥글어진다.
export function clockArcPath(
  startRatio: number,
  durationRatio: number,
  radius: number,
  thickness: number,
  center: number,
) {
  const start = startRatio * Math.PI * 2 - Math.PI / 2;
  const sweep = durationRatio * Math.PI * 2;
  const half = thickness / 2;
  const cap = Math.min(half, (sweep * radius) / 2);
  const from = start + cap / radius;
  const to = start + sweep - cap / radius;
  const large = to - from > Math.PI ? 1 : 0;
  const outer = radius + half;
  const inner = radius - half;
  const degrees = (angle: number) => (angle * 180) / Math.PI;
  return [
    `M${point(center, outer, from)}`,
    `A${outer} ${outer} 0 ${large} 1 ${point(center, outer, to)}`,
    `A${half} ${cap} ${degrees(to)} 0 1 ${point(center, inner, to)}`,
    `A${inner} ${inner} 0 ${large} 0 ${point(center, inner, from)}`,
    `A${half} ${cap} ${degrees(from)} 0 1 ${point(center, outer, from)}`,
    "Z",
  ].join("");
}
