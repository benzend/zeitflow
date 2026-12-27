import type { AmbientState, AmbientTheme } from './types';

export interface OrbVisualParams {
  cyRatio: number;
  scale: number;
  energy: number;
  speed: number;
}

export const ORB_STATE_PARAMS: Record<AmbientState, OrbVisualParams> = {
  idle: { cyRatio: 0.43, scale: 1.0, energy: 0.8, speed: 0.55 },
  listening: { cyRatio: 0.39, scale: 1.05, energy: 1.15, speed: 0.85 },
  thinking: { cyRatio: 0.4, scale: 0.88, energy: 0.95, speed: 1.35 },
  speaking: { cyRatio: 0.37, scale: 1.08, energy: 1.1, speed: 0.95 },
  review: { cyRatio: 0.36, scale: 0.76, energy: 0.72, speed: 0.48 },
  active: { cyRatio: 0.22, scale: 0.76, energy: 0.5, speed: 0.45 },
};

export interface OrbDrawInput {
  width: number;
  height: number;
  time: number;
  state: AmbientState;
  theme: AmbientTheme;
  audioLevel: number;
  pulseBoost: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function polarRadius(
  angle: number,
  lobes: number,
  time: number,
  energy: number,
  speed: number
): number {
  const primary = Math.sin(lobes * angle + time * speed);
  const secondary = Math.sin((lobes + 1) * angle - time * speed * 0.72);
  return 1 + energy * 0.07 * primary + energy * 0.035 * secondary;
}

function tracePolarBlob(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  lobes: number,
  time: number,
  energy: number,
  speed: number
): void {
  ctx.beginPath();
  const steps = 96;
  for (let i = 0; i <= steps; i += 1) {
    const angle = (i / steps) * Math.PI * 2;
    const r = radius * polarRadius(angle, lobes, time, energy, speed);
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function fillRadial(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  inner: number,
  outer: number,
  stops: Array<[number, string]>
): void {
  const gradient = ctx.createRadialGradient(cx, cy, inner, cx, cy, outer);
  for (const [offset, color] of stops) {
    gradient.addColorStop(offset, color);
  }
  ctx.fillStyle = gradient;
}

export function computeBaseRadius(
  width: number,
  height: number,
  scale: number
): number {
  return clamp(Math.min(width, height) * 0.26, 112, 228) * scale;
}

function drawDarkOrb(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  time: number,
  params: OrbVisualParams,
  state: AmbientState
): void {
  ctx.globalCompositeOperation = 'screen';

  fillRadial(ctx, cx, cy, radius * 0.2, radius * 2.5, [
    [0, '#a3e635'],
    [0.42, state === 'review' ? 'rgba(217, 119, 6, 0.24)' : '#006e22'],
    [1, 'rgba(11, 12, 12, 0)'],
  ]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 2.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.filter = 'blur(24px)';
  ctx.fillStyle = '#065f1d';
  tracePolarBlob(ctx, cx, cy, radius * 1.02, 3, time, params.energy, params.speed);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.filter = 'blur(16px)';
  ctx.fillStyle = '#a3e635';
  tracePolarBlob(ctx, cx, cy, radius * 0.84, 4, time * 1.15, params.energy, params.speed);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.filter = 'blur(10px)';
  fillRadial(ctx, cx, cy, 0, radius * 0.55, [
    [0, '#f7fee7'],
    [1, '#bef264'],
  ]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 1.25;
  ctx.strokeStyle = state === 'review' ? 'rgba(251, 191, 36, 0.7)' : 'rgba(190, 242, 100, 0.55)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius * 0.94, radius * 0.9, time * 0.12, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = state === 'review' ? 'rgba(217, 119, 6, 0.55)' : 'rgba(163, 230, 53, 0.38)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius * 1.05, radius * 1.0, -time * 0.09, 0, Math.PI * 2);
  ctx.stroke();
}

function drawLightOrb(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  time: number,
  params: OrbVisualParams,
  state: AmbientState
): void {
  ctx.globalCompositeOperation = 'source-over';

  fillRadial(ctx, cx, cy, radius * 0.15, radius * 2.35, [
    [0, '#86efac'],
    [0.48, state === 'review' ? '#fde68a' : '#bbf7d0'],
    [1, 'rgba(250, 250, 250, 0)'],
  ]);
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 2.35, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.filter = 'blur(8px)';
  const body = ctx.createRadialGradient(cx, cy, radius * 0.1, cx, cy, radius * 1.05);
  body.addColorStop(0, '#bef264');
  body.addColorStop(0.45, '#84cc16');
  body.addColorStop(0.78, '#16a34a');
  body.addColorStop(1, '#22c55e');
  ctx.fillStyle = body;
  tracePolarBlob(ctx, cx, cy, radius * 1.02, 3, time, params.energy, params.speed);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.filter = 'blur(6px)';
  const mid = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 0.84);
  mid.addColorStop(0, '#f7fee7');
  mid.addColorStop(0.42, '#d9f99d');
  mid.addColorStop(1, '#4ade80');
  ctx.fillStyle = mid;
  tracePolarBlob(ctx, cx, cy, radius * 0.84, 4, time * 1.1, params.energy, params.speed);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.filter = 'blur(6px)';
  fillRadial(ctx, cx - radius * 0.22, cy - radius * 0.24, 0, radius * 0.46, [
    [0, 'rgba(255, 255, 255, 0.88)'],
    [0.55, 'rgba(236, 252, 203, 0.7)'],
    [1, 'rgba(236, 252, 203, 0)'],
  ]);
  ctx.beginPath();
  ctx.arc(cx - radius * 0.18, cy - radius * 0.2, radius * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(0, 90, 26, 0.38)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius * 0.94, radius * 0.9, time * 0.1, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(22, 163, 74, 0.24)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius * 1.05, radius * 1.0, -time * 0.08, 0, Math.PI * 2);
  ctx.stroke();
}

function drawListeningTicks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  audioLevel: number,
  theme: AmbientTheme
): void {
  const ticks = 48;
  const inner = radius * 1.13;
  ctx.lineCap = 'round';
  for (let i = 0; i < ticks; i += 1) {
    const angle = (i / ticks) * Math.PI * 2 - Math.PI / 2;
    const wobble = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.7 + audioLevel * 8));
    const length = 6 + audioLevel * 22 * wobble;
    const x1 = cx + Math.cos(angle) * inner;
    const y1 = cy + Math.sin(angle) * inner;
    const x2 = cx + Math.cos(angle) * (inner + length);
    const y2 = cy + Math.sin(angle) * (inner + length);
    ctx.strokeStyle =
      theme === 'dark'
        ? `rgba(163, 230, 53, ${0.35 + audioLevel * 0.55})`
        : `rgba(0, 90, 26, ${0.35 + audioLevel * 0.5})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
}

function drawThinkingOverlay(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  time: number
): void {
  ctx.save();
  ctx.setLineDash([6, 8]);
  ctx.strokeStyle = 'rgba(37, 99, 235, 0.75)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.16, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(163, 230, 53, 0.85)';
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.16, time * 1.8, time * 1.8 + Math.PI * 0.7);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(59, 130, 246, 0.9)';
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.16, -time * 1.5, -time * 1.5 + Math.PI * 0.55);
  ctx.stroke();
}

function drawSpeakingRings(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  time: number,
  theme: AmbientTheme
): void {
  for (let i = 0; i < 2; i += 1) {
    const phase = (time * 0.55 + i * 0.5) % 1;
    const ringR = radius * (1.06 + phase * 0.46);
    ctx.strokeStyle =
      theme === 'dark'
        ? `rgba(190, 242, 100, ${0.55 * (1 - phase)})`
        : `rgba(0, 90, 26, ${0.4 * (1 - phase)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawReviewGate(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number
): void {
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.85)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 1.18, 0, Math.PI * 2);
  ctx.stroke();

  const markers = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  for (const angle of markers) {
    const x = cx + Math.cos(angle - Math.PI / 2) * radius * 1.18;
    const y = cy + Math.sin(angle - Math.PI / 2) * radius * 1.18;
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawAmbientOrb(
  ctx: CanvasRenderingContext2D,
  input: OrbDrawInput
): void {
  const { width, height, time, state, theme, audioLevel, pulseBoost } = input;
  const params = ORB_STATE_PARAMS[state];
  const energy = params.energy + pulseBoost;
  const visual = { ...params, energy };
  const radius = computeBaseRadius(width, height, params.scale + pulseBoost * 0.08);
  const cx = width / 2;
  const cy = height * params.cyRatio;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = theme === 'dark' ? '#0b0c0c' : '#fafafa';
  ctx.fillRect(0, 0, width, height);

  if (theme === 'dark') {
    drawDarkOrb(ctx, cx, cy, radius, time, visual, state);
  } else {
    drawLightOrb(ctx, cx, cy, radius, time, visual, state);
  }

  ctx.globalCompositeOperation = 'source-over';

  if (state === 'listening') {
    drawListeningTicks(ctx, cx, cy, radius, audioLevel, theme);
  }
  if (state === 'thinking') {
    drawThinkingOverlay(ctx, cx, cy, radius, time);
  }
  if (state === 'speaking') {
    drawSpeakingRings(ctx, cx, cy, radius, time, theme);
  }
  if (state === 'review') {
    drawReviewGate(ctx, cx, cy, radius);
  }
}

export function lerp(current: number, target: number, amount: number): number {
  return current + (target - current) * amount;
}
