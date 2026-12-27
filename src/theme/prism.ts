// Refract an alpha stencil of Folio's own icons and labels. No screen capture,
// document pixels, WebGL context, transferred bitmaps or external fonts needed.
// Wavelengths (nm), approximately ordered by the dispersion of crown glass.
// Only the changes in coverage between rays contribute coloured highlights.
const bands = [
  [660, 1, 0.13, 0.06], [608, 1, 0.52, 0.04], [575, 1, 0.91, 0.12],
  [537, 0.16, 1, 0.42], [499, 0.04, 0.93, 1], [461, 0.13, 0.37, 1], [422, 0.69, 0.22, 1],
];
// Cauchy's A + B / wavelength², normalized to an artist-controlled spread.
const rays = [695, 628, 590, 556, 518, 480, 441, 400].map(nm =>
  (1 / nm ** 2 - 1 / 695 ** 2) / (1 / 400 ** 2 - 1 / 695 ** 2) - 0.5);
const SS = 4;
const MID = 36;
const INSET = 24;

export function sampleStencil(alpha: Uint8Array, stride: number, x: number, y: number) {
  const col = Math.floor(x);
  const row = Math.floor(y);
  if (col < 0 || col >= stride - 1 || row < 0 || (row + 1) * stride >= alpha.length) return 0;
  const i = row * stride + col;
  const u = x - col;
  const v = y - row;
  return ((1 - v) * (alpha[i] * (1 - u) + alpha[i + 1] * u) +
    v * (alpha[i + stride] * (1 - u) + alpha[i + stride + 1] * u)) / 255;
}

function stencil(rail: HTMLElement, pitch: number) {
  const surface = document.createElement('canvas');
  surface.width = Math.ceil((rail.offsetWidth + 2 * INSET) * SS);
  surface.height = MID * 2 * SS;
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.scale(SS, SS);
  const buttons = rail.querySelectorAll('button');
  ctx.fillStyle = 'white';
  for (let i = 0; i < buttons.length; i++) {
    const item = buttons[i];
    const label = item.lastElementChild as HTMLElement;
    const svg = item.querySelector<SVGSVGElement>('.folio-symbol');
    if (!svg || !label) return;
    const caption = getComputedStyle(label);
    const x = INSET + pitch * (i + 0.5);
    const y = MID - (parseFloat(caption.lineHeight) + 1) / 2;
    ctx.save();
    ctx.translate(x - 12, y - 12);
    for (const part of Array.from(svg.children)) {
      if (part.tagName === 'path') {
        ctx.fill(new Path2D(part.getAttribute('d') || ''),
          part.getAttribute('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero');
      } else if (part instanceof SVGCircleElement) {
        ctx.beginPath();
        ctx.arc(part.cx.baseVal.value, part.cy.baseVal.value, part.r.baseVal.value, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    ctx.font = caption.fontWeight + ' ' + caption.fontSize + ' ' + caption.fontFamily;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label.textContent || '', x, MID + 13.7, pitch - 3);
  }
  const data = ctx.getImageData(0, 0, surface.width, surface.height).data;
  const alpha = new Uint8Array(data.length / 4);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[4 * i + 3];
  return { alpha, stride: surface.width };
}

export interface PrismFrame {
  width: number;
  height: number;
  centre: number;
  lift: number;
  offsetY: number;
  lag: number;
  speed: number;
}

// Keep the output buffer at a fixed resolution. CSS positions the window, so
// the drag never forces a canvas resize or a readback of the live page.
export function createPrism(bar: HTMLElement, pitch: number) {
  const lens = bar.querySelector<HTMLCanvasElement>('.dock-prism');
  const view = lens?.getContext('2d');
  if (!lens || !view || !pitch || typeof Path2D === 'undefined') return;
  const ink = stencil(bar.firstElementChild as HTMLElement, pitch);
  if (!ink) return;
  const { alpha, stride } = ink;
  const tint = parseInt(getComputedStyle(bar).getPropertyValue('--glass-ink').trim().slice(1), 16);
  const red = (tint >> 16) & 255;
  const green = (tint >> 8) & 255;
  const blue = tint & 255;
  const quality = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
  const cols = lens.width = Math.ceil(Math.max(95, pitch + 24) * quality);
  const rows = lens.height = Math.ceil(64 * quality);
  const image = view.createImageData(cols, rows);
  const out = image.data;

  return function draw({ width, height, centre, lift, offsetY, lag, speed }: PrismFrame) {
    const radius = height * 0.5;
    const flat = Math.max(0, width * 0.5 - radius);
    const zoom = 1 + lift * 0.16;
    const origin = (centre + 0.5) * pitch;
    const rush = Math.min(1, Math.abs(speed) / 13);
    const strength = lift * (1 + rush * 0.22);
    const tilt = (origin / (stride / SS - 2 * INSET) - 0.5) * 0.6 + lag * 0.42;
    const stepX = width / cols;
    const stepY = height / rows;
    for (let j = 0; j < rows; j++) {
      const y = (j + 0.5) * stepY - radius;
      const ny = y / radius;
      const v = (MID + (y + offsetY) / zoom) * SS - 0.5;
      for (let i = 0; i < cols; i++) {
        const p = (j * cols + i) * 4;
        const x = (i + 0.5) * stepX - width * 0.5;
        const nx = (x - Math.max(-flat, Math.min(flat, x))) / radius;
        const r2 = nx * nx + ny * ny;
        if (r2 > 1) { out[p + 3] = 0; continue; }
        const axis = (Math.floor((origin + x) / pitch) + 0.5) * pitch;
        const u = (axis + (origin + x - axis) / zoom + INSET + lag * 0.68) * SS - 0.5;
        // The middle is optically flat. At grazing incidence, rays sample
        // progressively further back along the local normal of the curved cap.
        const t = Math.max(0, Math.sqrt(r2) * 2 - 1);
        const slope = t * t * (3 - 2 * t);
        const dx = nx * (1 + 0.10 * nx * lag);
        const dy = ny * (0.095 + 0.88 * Math.abs(nx));
        const bend = slope * (4.85 * lift + 0.85 * Math.abs(lag)) * SS;
        const spread = slope * slope * (4.35 * strength) * SS;
        const sx = u - dx * bend;
        const sy = v - dy * bend;
        const base = sampleStencil(alpha, stride, sx, sy);
        let cr = 0, cg = 0, cb = 0, energy = 0;
        if (spread > 0.35) {
          const wx = dx * spread;
          const wy = dy * spread;
          let prev = sampleStencil(alpha, stride, sx - wx * rays[0], sy - wy * rays[0]);
          for (let k = 0; k < bands.length; k++) {
            const coverage = sampleStencil(alpha, stride, sx - wx * rays[k + 1], sy - wy * rays[k + 1]);
            const light = Math.abs(coverage - prev);
            if (light > 0) {
              cr += bands[k][1] * light;
              cg += bands[k][2] * light;
              cb += bands[k][3] * light;
              energy += light;
            }
            prev = coverage;
          }
        }
        // The two bright horizontal edges of the rail also split at the
        // shoulders of the lens. Follow the same wavelength spacing as the ink.
        if (Math.abs(ny) > 0.74 && Math.abs(nx) > 0.055 && lift > 0.15) {
          const shoulder = Math.abs(nx + ny * tilt * 0.13);
          const line = (Math.abs(ny) - 0.84) * 0.38;
          const incidence = (ny < 0 ? 0.65 : 0.29) + Math.sign(nx) * tilt * (ny < 0 ? -0.77 : 0.83);
          const envelope = Math.min(1, (Math.abs(ny) - 0.74) * 6) * strength *
            Math.max(0.03, Math.min(1, incidence + rush * 0.48));
          for (let k = 0; k < bands.length; k++) {
            const pos = 0.342 + (rays[k] + rays[k + 1]) * 0.15 + line;
            const z = Math.abs(shoulder - pos) * 11;
            if (z >= 1) continue;
            const light = (1 - z * z) * envelope * 0.48;
            cr += bands[k][1] * light;
            cg += bands[k][2] * light;
            cb += bands[k][3] * light;
            energy += light;
          }
        }
        const glint = Math.min(0.74, energy * 0.54) * Math.min(1, strength * 1.4);
        const body = base * (1 - glint);
        const opacity = glint + body;
        if (opacity < 0.002) { out[p + 3] = 0; continue; }
        const light = energy > 0 ? glint * 255 / energy : 0;
        out[p] = (red * body + cr * light) / opacity;
        out[p + 1] = (green * body + cg * light) / opacity;
        out[p + 2] = (blue * body + cb * light) / opacity;
        out[p + 3] = 255 * opacity;
      }
    }
    view.putImageData(image, 0, 0);
  };
}
