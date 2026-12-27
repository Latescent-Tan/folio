// A capsule's signed distance field gives a flat centre with a curved rim.
// R/G encode the horizontal/vertical sampling offsets for feDisplacementMap.
// Only small, reusable maps are generated. No page pixels or documents are read.
export function lensOffset(x: number, y: number, width: number, height: number) {
  const radius = height / 2;
  const centre = Math.max(radius, Math.min(width - radius, x));
  const nx = x - centre;
  const ny = y - radius;
  const length = Math.hypot(nx, ny);
  const inside = radius - length;
  if (inside < 0) return null;
  const bevel = Math.min(1, inside / (radius * 0.48));
  // Refract toward the normal near the edge, becoming flat at the centre.
  const bend = Math.pow(1 - bevel, 2) * (0.55 + 1.7 * bevel);
  const magnify = 0.14 * (1 - Math.min(1, length / radius) ** 4);
  return {
    dx: -(nx / radius * bend + (x / width - 0.5) * magnify),
    dy: -(ny / radius * bend + (y / height - 0.5) * magnify),
  };
}

export function makeLensMap(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return;
  const pixels = context.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = lensOffset(x + 0.5, y + 0.5, width, height);
      if (!offset) continue;
      const i = (width * y + x) * 4;
      pixels.data[i] = 128 + 220 * offset.dx;
      // Labels are near the bottom bevel. Limit vertical bending there.
      const vertical = width / height < 1.8 ? 0.33 + 0.67 * Math.abs(x / width - 0.5) * 2 : 1;
      pixels.data[i + 1] = 128 + 220 * offset.dy * vertical;
      pixels.data[i + 3] = 255;
    }
  }
  context.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

// A damped spring in tab widths. Substeps keep the motion stable on a slow
// display and after Safari resumes from the background.
export interface SpringState { position: number; velocity: number }

export function pressDepth(seconds: number, distance: number, pressure: number) {
  // Most touchscreens and mice report a constant 0.5 while down. Dwell and
  // travel remain meaningful on these devices, as well as on a trackpad.
  const dwell = Math.max(0, Math.min(1, (seconds - 0.065) / 0.15));
  const drag = Math.min(1, Math.abs(distance) / 41);
  const force = Math.max(0, Math.min(1, (pressure - 0.51) / 0.38));
  return Math.max(dwell * dwell * (3 - 2 * dwell), drag, force);
}

export function stepLens(state: SpringState, target: number, elapsed: number, held: boolean) {
  return stepSpring(state, target, elapsed, held ? 68 : 26, held ? 0.9 : 0.76);
}

export function stepSpring(state: SpringState, target: number, elapsed: number, frequency: number, damping: number) {
  let time = Math.min(elapsed, 1 / 15);
  while (time > 0) {
    const dt = Math.min(time, 1 / 240);
    const acceleration = (target - state.position) * frequency ** 2 -
      2 * damping * frequency * state.velocity;
    state.velocity += acceleration * dt;
    state.position += state.velocity * dt;
    time -= dt;
  }
  if (Math.abs(state.position - target) < 0.002 && Math.abs(state.velocity) < 0.04) {
    state.position = target;
    state.velocity = 0;
    return true;
  }
  return false;
}

function spring(position = 0): SpringState {
  return { position, velocity: 0 };
}

export function createDockMotion(selected: number) {
  return {
    ...spring(selected), target: selected, previous: selected, depth: 0, dy: 0, pull: 0, dragging: false,
    lift: spring(), tail: spring(selected), strain: spring(), edge: spring(), y: spring(), plate: spring(),
  };
}

// Follow the finger with a relatively stiff spring. A softer spring remembers
// the velocity of the pull. It can cross zero when the finger stops, squeezing
// the lens briefly before it recovers, even with the pointer still down.
export function advanceDock(m: ReturnType<typeof createDockMotion>, held: boolean, dt: number) {
  const load = Math.min(1, Math.abs(m.velocity) / 12);
  const following = held && m.dragging;
  const heavy = Math.max(m.depth, load);
  const settled = following
    ? stepSpring(m, m.target, dt, 48, 0.66 - 0.29 * load)
    : held || !m.dragging
      ? stepLens(m, m.target, dt, held)
      : stepSpring(m, m.target, dt, 25, 0.75 - heavy * 0.15);
  const trailing = stepSpring(m.tail, m.target, dt, following ? 27 : 24, following ? 0.55 : 0.72);
  const edge = stepSpring(m.edge, m.pull, dt, 28, held ? 0.72 : 0.49);
  const speed = Math.abs(m.target - m.previous) / Math.max(dt, 1 / 240);
  m.previous = m.target;
  const force = following ? Math.tanh(speed / 11) * 0.66 + Math.tanh(Math.abs(m.velocity) / 10) * 0.34 : 0;
  const strain = stepSpring(m.strain, force, dt, 32, following ? 0.32 : 0.58);
  const up = stepSpring(m.lift, held ? 0.46 + 0.54 * m.depth : 0, dt,
    held ? 41 : 32 - m.depth * 11, held ? 0.66 : 0.82 - m.depth * 0.24);
  const aligned = stepSpring(m.y, m.dy, dt, 29, 0.88);
  // Only the outer rim responds to contact. Never feed drag or pressure into
  // the rail, the hit targets or the unfiltered icons.
  const plate = stepSpring(m.plate, held ? 1 : 0, dt, 37, 1);
  return settled && trailing && edge && strain && up && aligned && plate && (!held || m.depth === 1);
}

export function loupeGeometry(pitch: number, head: number, tail: number, lift: number, count: number,
  strain = 0, edgePull = 0) {
  const lag = Math.tanh((head - tail) * 1.8);
  const raised = Math.max(0, Math.min(1.12, lift));
  const stretch = Math.max(-0.35, Math.min(1.13, strain));
  const rest = pitch + 6;
  // Near 1.48 : 1 at full lift. The lens retains its volume as it stretches.
  const full = Math.max(pitch + 22, Math.min(94.3, pitch * 1.67));
  const edge = Math.min(1, Math.max(0, 1 - Math.min(head, count - 1 - head) * 3));
  const pull = Math.min(1, Math.abs(edgePull));
  const width = rest + (full - rest - 6 * edge + 15 * stretch + 9 * pull + 3 * Math.abs(lag)) * raised;
  const height = 50 + (13.6 - 6.1 * stretch + 2.6 * pull) * raised;
  const inset = pitch > 0 ? Math.max(0, (width - pitch) * 0.5 - 13) / pitch : 0;
  const centre = Math.max(inset, Math.min(count - 1 - inset, head - lag * 0.115));
  return { centre, width, height, raised, lag };
}
