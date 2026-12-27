import { advanceDock, createDockMotion, loupeGeometry, pressDepth } from '../theme/lens';
import { createPrism } from '../theme/prism';
import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

export function dockPosition(clientX: number, left: number, width: number, count: number) {
  if (width <= 0 || count < 2) return 0;
  const index = (clientX - left) / width - 0.5;
  return Math.max(0, Math.min(count - 1, index));
}

// Taps and keyboard activation stay on the buttons. Capture the pointer only
// after horizontal movement, then animate the lens without rendering the page.
export function useDockDrag(selected: number, count: number, select: (index: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const motion = useRef({ ...createDockMotion(selected), frame: 0, last: 0, width: 0 });
  const prism = useRef<ReturnType<typeof createPrism>>();
  const press = useRef<{
    id: number; x: number; y: number; sliding: boolean; start: number; pressure: number; distance: number;
    mid: number; pitch: number;
  }>();
  const ignoreClick = useRef(false);

  function moveTo(target: number, dy = 0, pull = 0) {
    const bar = ref.current;
    if (!bar) return;
    const state = motion.current;
    state.target = target;
    state.dy = dy;
    state.pull = pull;
    if (state.frame) return;
    const rail = bar.firstElementChild as HTMLElement;
    state.width = rail.offsetWidth;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || document.documentElement.dataset.glass !== 'on' || !state.width) {
      Object.assign(state, createDockMotion(target));
      paint(bar, true);
      return;
    }
    if (!press.current && target === state.position && !state.lift.position) return;
    if (press.current && !prism.current) {
      try {
        prism.current = createPrism(bar, state.width / count);
      } catch {
        // A privacy setting can disable even local canvas readback. The SVG
        // projection then supplies refraction without reading any pixels.
      }
    }
    state.last = performance.now();
    const tick = (now: number) => {
      const dt = (now - state.last) / 1000;
      const contact = press.current;
      const held = !!contact;
      if (contact) {
        state.depth = pressDepth((now - contact.start) / 1000, contact.distance, contact.pressure);
      }
      const done = advanceDock(state, held, dt);
      state.last = now;
      paint(bar, done);
      state.frame = done ? 0 : requestAnimationFrame(tick);
    };
    state.frame = requestAnimationFrame(tick);
  }

  function paint(bar: HTMLDivElement, done: boolean) {
    const { width, position, tail, lift, y, velocity, strain, edge } = motion.current;
    const { centre, width: w, height, raised, lag } =
      loupeGeometry(width / count, position, tail.position, lift.position, count, strain.position, edge.position);
    const style = bar.style;
    const x = (centre + 0.5) / count;
    style.setProperty('--slide-position', x * 100 + '%');
    style.setProperty('--light-x', x * 100 + '%');
    style.setProperty('--lift', String(raised));
    style.setProperty('--settle', String(Math.min(0, lift.position)));
    style.setProperty('--lag', String(lag));
    style.setProperty('--plate', String(motion.current.plate.position));
    style.setProperty('--lens-y', y.position + 'px');
    if (done) delete bar.dataset.moving;
    else bar.dataset.moving = 'true';
    // Suppress motion effects when idle. Restore percentage-based sizing so
    // rotation and split view can resize the dock without a JS resize observer.
    if (raised > 0.024) {
      style.setProperty('--lens-w', w + 'px');
      style.setProperty('--lens-h', height + 'px');
      style.setProperty('--rail-w', width + 'px');
      style.setProperty('--center-px', x * width + 'px');
      if (prism.current) {
        prism.current({ width: w, height, centre, lift: raised, lag, offsetY: y.position, speed: velocity });
        bar.dataset.prism = 'true';
      }
      bar.dataset.loupe = 'true';
    } else {
      delete bar.dataset.loupe;
      delete bar.dataset.prism;
      if (!press.current && done) prism.current = undefined;
      style.removeProperty('--lens-w');
      style.removeProperty('--lens-h');
    }
    const candidate = bar.firstElementChild?.children[Math.round(centre)];
    const last = bar.querySelector('[data-lit]');
    if (last !== candidate) {
      last?.removeAttribute('data-lit');
      candidate?.setAttribute('data-lit', '');
    }
  }

  useLayoutEffect(() => {
    if (!press.current) moveTo(selected);
  }, [selected]);
  useLayoutEffect(() => () => cancelAnimationFrame(motion.current.frame), []);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    ignoreClick.current = false;
    if (!e.isPrimary || e.button !== 0 || document.documentElement.dataset.glass !== 'on') return;
    const bar = e.currentTarget;
    const rail = bar.firstElementChild as HTMLElement;
    const bounds = rail.getBoundingClientRect();
    if (!rail.offsetWidth) return;
    bar.dataset.held = 'true';
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sliding: false,
      mid: bounds.left + bounds.width / 2,
      pitch: rail.offsetWidth / count,
      start: performance.now(), pressure: e.pressure, distance: 0 };
    motion.current.depth = 0;
    motion.current.dragging = false;
    moveTo(Math.round(position(e)));
  }

  function position(e: PointerEvent<HTMLDivElement>) {
    const bar = e.currentTarget;
    const rail = bar.firstElementChild!.getBoundingClientRect();
    return dockPosition(e.clientX, rail.left, rail.width / count, count);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (e.buttons === 0) return finish(e);
    const bar = e.currentTarget;
    p.pressure = e.pressure;
    p.distance = Math.max(p.distance, Math.abs(e.clientX - p.x));
    if (!p.sliding) {
      const dx = Math.abs(e.clientX - p.x);
      if (dx < 7 || dx < Math.abs(e.clientY - p.y)) return;
      try {
        bar.setPointerCapture(e.pointerId);
      } catch {
        // Safari can give the pointer to a system gesture between events.
        return finish(e);
      }
      p.sliding = true;
    }
    motion.current.dragging = true;
    const raw = (e.clientX - p.mid) / p.pitch + (count - 1) / 2;
    const target = Math.min(count - 1, Math.max(0, raw));
    const pull = Math.tanh((raw - target) * 1.68);
    const dy = e.clientY - p.y;
    const vertical = Math.sign(dy) * Math.max(0, Math.abs(dy) - 4);
    moveTo(target, Math.tanh(vertical / 28) * 2.1, pull);
    bar.dataset.sliding = 'true';
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    if (e.type === 'lostpointercapture' && e.target !== e.currentTarget) return;
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = undefined;
    const bar = e.currentTarget;
    delete bar.dataset.sliding;
    delete bar.dataset.held;
    const bounds = bar.getBoundingClientRect();
    const release = e.type === 'pointerup' && e.clientY >= bounds.top - 24 && e.clientY <= bounds.bottom + 24;
    if (release && !p.sliding && motion.current.frame && motion.current.lift.position < 0.24) {
      motion.current.lift.velocity = Math.max(motion.current.lift.velocity, 19);
    }
    const at = p.sliding ? dockPosition(e.clientX, p.mid - p.pitch * count / 2, p.pitch, count) : position(e);
    const next = release ? Math.round(at) : selected;
    if (p.sliding) {
      const state = motion.current;
      const flick = Math.max(-11, Math.min(11, state.velocity));
      state.velocity = release ? flick - state.edge.position * 8 : 0;
    }
    moveTo(p.sliding ? next : selected);
    if (p.sliding && e.type === 'pointerup') {
      ignoreClick.current = true;
      if (release) select(next);
    }
  }

  function onClickCapture(e: MouseEvent<HTMLDivElement>) {
    if (ignoreClick.current && e.detail > 0) {
      e.preventDefault();
      e.stopPropagation();
    }
    ignoreClick.current = false;
  }

  function onPointerLeave(e: PointerEvent<HTMLDivElement>) {
    if (!press.current?.sliding && e.pointerType === 'mouse') finish(e);
  }

  return { events: { ref, onPointerDown, onPointerMove, onPointerUp: finish, onPointerLeave,
    onPointerCancel: finish, onLostPointerCapture: finish, onClickCapture } };
}
