import { useEffect, useRef } from 'react';

export type OrbMood = 'idle' | 'listening' | 'thinking' | 'speaking';

type Rgb = [number, number, number];
/** The same colours mean the same things in the Android app. */
const MOODS: Record<OrbMood, { light: Rgb; deep: Rgb }> = {
  idle: { light: [130, 215, 255], deep: [52, 104, 152] },
  listening: { light: [98, 255, 246], deep: [24, 118, 118] },
  thinking: { light: [112, 160, 255], deep: [48, 70, 178] },
  speaking: { light: [255, 212, 164], deep: [168, 100, 48] },
};
const css = ([r, g, b]: Rgb, alpha: number) => `rgba(${r | 0},${g | 0},${b | 0},${alpha})`;

/** Moves with the voice. `level` is polled each frame, 0 to 1. */
export function Orb({ mood, level, className }: { mood: OrbMood; level?: () => number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ mood, level });
  useEffect(() => {
    live.current = { mood, level };
  }, [mood, level]);

  useEffect(() => {
    const element = canvas.current!;
    const context = element.getContext('2d')!;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const light: Rgb = [...MOODS[live.current.mood].light];
    const deep: Rgb = [...MOODS[live.current.mood].deep];
    let loud = 0;
    let time = 4;
    let last = performance.now();
    let frame = 0;

    const blob = (cx: number, cy: number, radius: number, wobble: number, phase: number) => {
      context.beginPath();
      for (let i = 0; i <= 90; i++) {
        const a = (i / 90) * Math.PI * 2;
        const r = radius * (1 + wobble * (0.5 * Math.sin(2 * a + phase) + 0.32 * Math.sin(3 * a - phase * 1.3) + 0.2 * Math.sin(5 * a + phase * 0.7)));
        context.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      context.closePath();
    };

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const target = MOODS[live.current.mood];
      const ease = still.matches ? 1 : Math.min(1, dt * 5);
      for (let i = 0; i < 3; i++) {
        light[i]! += (target.light[i]! - light[i]!) * ease;
        deep[i]! += (target.deep[i]! - deep[i]!) * ease;
      }
      loud += ((still.matches ? 0 : (live.current.level?.() ?? 0)) - loud) * Math.min(1, dt * 12);
      if (!still.matches) time += dt * (live.current.mood === 'thinking' ? 1.7 : 0.65 + loud);

      const scale = Math.min(2, window.devicePixelRatio || 1);
      const size = element.clientWidth;
      const pixels = Math.round(size * scale);
      // Both, because a new canvas is 300 by 150: one of them can be right already.
      if (element.width !== pixels || element.height !== pixels) element.width = element.height = pixels;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, size, size);
      const c = size / 2;
      const r = size * 0.27 * (1 + loud * 0.06);
      const wobble = 0.09 + loud * 0.16;

      const glow = context.createRadialGradient(c, c, r * 0.6, c, c, c);
      glow.addColorStop(0, css(light, 0.16));
      glow.addColorStop(1, css(light, 0));
      context.fillStyle = glow;
      context.fillRect(0, 0, size, size);

      context.lineWidth = 1.25;
      for (const [k, alpha] of [[1.16, 0.45], [1.32, 0.2], [1.46, 0.1]] as const) {
        blob(c, c, r * k * (1 + loud * 0.03), wobble * 0.7, time * 0.6 + k * 3);
        context.strokeStyle = css(light, alpha);
        context.stroke();
      }

      // Back to front, each lit from the upper left.
      for (const [dx, dy, k, phase, top, bottom] of [
        [0.09, 0.06, 1.05, 0.4, 0.38, 0.34],
        [-0.05, 0.02, 1, 2.1, 0.92, 0.5],
        [0.0, -0.06, 0.88, 4, 0.9, 0.42],
      ] as const) {
        const x = c + dx * r;
        const y = c + dy * r;
        blob(x, y, r * k, wobble, time + phase);
        const fill = context.createRadialGradient(x - r * 0.45, y - r * 0.6, r * 0.1, x + r * 0.15, y + r * 0.2, r * 1.25);
        fill.addColorStop(0, css(light, top));
        fill.addColorStop(1, css(deep, bottom));
        context.fillStyle = fill;
        context.fill();
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return <canvas ref={canvas} aria-hidden="true" className={className} />;
}
