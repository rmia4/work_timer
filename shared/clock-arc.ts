// 1분 같은 짧은 기록도 보이도록 하는 막대의 최소 길이(반지름과 같은 단위). 바깥 줄에서 약 7분에 해당한다.
const MIN_LENGTH = 3;

const point = (center: number, radius: number, angle: number) =>
  `${center + Math.cos(angle) * radius} ${center + Math.sin(angle) * radius}`;

// 하루 활동 시계의 막대(둥근 띠) 도형. 비율은 자정(12시 방향)부터 시계 방향으로 잰 하루 중 비율이다.
// 둥근 끝을 막대 안쪽에 그려 양 끝이 실제 시작·종료 시각에 닿는다. 짧은 막대는 길이에 맞춰 덜 둥글어진다.
// 최소 길이보다 짧으면 시작 시각부터 최소 길이로 그리고, 자정을 넘으면 자정에서 끝나게 당긴다.
export function clockArcPath(
  startRatio: number,
  durationRatio: number,
  radius: number,
  thickness: number,
  center: number,
) {
  const day = Math.PI * 2;
  const sweep = Math.max(durationRatio * day, MIN_LENGTH / radius);
  const start = Math.min(startRatio * day, day - sweep) - Math.PI / 2;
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
