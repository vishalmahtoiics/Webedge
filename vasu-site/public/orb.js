// The orb, resting. Same shape and colours as in the Android app.
const element = document.querySelector('.v-orb');
const context = element.getContext('2d');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const light = [130, 215, 255];
const deep = [52, 104, 152];
const css = ([r, g, b], alpha) => `rgba(${r},${g},${b},${alpha})`;
const WOBBLE = 0.09;
let time = 4;
let last = performance.now();

function blob(cx, cy, radius, wobble, phase) {
  context.beginPath();
  for (let i = 0; i <= 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    const r = radius * (1 + wobble * (0.5 * Math.sin(2 * a + phase) + 0.32 * Math.sin(3 * a - phase * 1.3) + 0.2 * Math.sin(5 * a + phase * 0.7)));
    context.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  context.closePath();
}

function draw(now) {
  if (!still.matches) time += Math.min(0.05, (now - last) / 1000) * 0.65;
  last = now;
  const scale = Math.min(2, devicePixelRatio || 1);
  const size = element.clientWidth;
  const pixels = Math.round(size * scale);
  // Both, because a new canvas is 300 by 150: one of them can be right already.
  if (element.width !== pixels || element.height !== pixels) element.width = element.height = pixels;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, size, size);
  const c = size / 2;
  const r = size * 0.27;

  const glow = context.createRadialGradient(c, c, r * 0.6, c, c, c);
  glow.addColorStop(0, css(light, 0.16));
  glow.addColorStop(1, css(light, 0));
  context.fillStyle = glow;
  context.fillRect(0, 0, size, size);

  context.lineWidth = 1.25;
  for (const [k, alpha] of [[1.16, 0.45], [1.32, 0.2], [1.46, 0.1]]) {
    blob(c, c, r * k, WOBBLE * 0.7, time * 0.6 + k * 3);
    context.strokeStyle = css(light, alpha);
    context.stroke();
  }
  // Back to front, each lit from the upper left.
  for (const [dx, dy, k, phase, top, bottom] of [[0.09, 0.06, 1.05, 0.4, 0.38, 0.34], [-0.05, 0.02, 1, 2.1, 0.92, 0.5], [0, -0.06, 0.88, 4, 0.9, 0.42]]) {
    const x = c + dx * r;
    const y = c + dy * r;
    blob(x, y, r * k, WOBBLE, time + phase);
    const fill = context.createRadialGradient(x - r * 0.45, y - r * 0.6, r * 0.1, x + r * 0.15, y + r * 0.2, r * 1.25);
    fill.addColorStop(0, css(light, top));
    fill.addColorStop(1, css(deep, bottom));
    context.fillStyle = fill;
    context.fill();
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
