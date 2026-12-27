import { describe, expect, it } from 'vitest';
import { advanceDock, createDockMotion, lensOffset, loupeGeometry, pressDepth, stepLens, stepSpring } from '../lens';
import { sampleStencil } from '../prism';

describe('Capsule optics and motion', () => {
  it('has no displacement at the centre and no lens outside its curved ends', () => {
    const centre = lensOffset(72, 30, 144, 60)!;
    expect(Math.abs(centre.dx) + Math.abs(centre.dy)).toBe(0);
    expect(lensOffset(1, 1, 144, 60)).toBeNull();
  });

  it('bends opposite edges symmetrically into the capsule', () => {
    const left = lensOffset(2, 30, 144, 60)!;
    const right = lensOffset(142, 30, 144, 60)!;
    expect(left.dx).toBeGreaterThan(0.4);
    expect(right.dx).toBeCloseTo(-left.dx);
    expect(lensOffset(72, 59, 144, 60)!.dy).toBeLessThan(-0.4);
  });

  it.each([30, 60, 120])('settles after a drag at %i fps', fps => {
    const state = { position: 0, velocity: 0 };
    for (let i = 0; i < fps / 3; i++) stepLens(state, 3.8, 1 / fps, true);
    expect(state.position).toBeCloseTo(3.8, 2);
    for (let i = 0; i < fps; i++) stepLens(state, 4, 1 / fps, false);
    expect(state).toEqual({ position: 4, velocity: 0 });
  });

  it('bounds the first step when a suspended tab resumes', () => {
    const state = { position: 0, velocity: 0 };
    stepLens(state, 5, 400, false);
    expect(state.position).toBeGreaterThan(0);
    expect(state.position).toBeLessThan(5);
  });

  it('lets both a light tap and a sustained press work with fixed touch pressure', () => {
    expect(pressDepth(0.045, 1, 0.5)).toBeLessThan(0.06);
    expect(pressDepth(0.145, 0, 0.5)).toBeCloseTo(0.55, 2);
    expect(pressDepth(0.225, 0, 0.5)).toBe(1);
    expect(pressDepth(0.015, -48, 0.5)).toBe(1);
    expect(pressDepth(0.015, 0, 0.91)).toBe(1);
  });

  it('raises a rounded lens just beyond the rail and contracts when released', () => {
    const raised = loupeGeometry(340 / 6, 2, 2, 1, 6);
    expect(raised.width / raised.height).toBeCloseTo(1.48, 2);
    expect(raised.height).toBeGreaterThan(56);
    expect(loupeGeometry(340 / 6, 2, 2, 0, 6).height).toBe(50);
    const x = { position: 1, velocity: 0 };
    let min = 1;
    for (let frame = 0; frame < 60; frame++) {
      stepSpring(x, 0, 1 / 60, 26, 0.56);
      min = Math.min(min, x.position);
    }
    expect(min).toBeLessThan(0);
    expect(min).toBeGreaterThan(-0.15);
    expect(x).toEqual({ position: 0, velocity: 0 });
  });

  it.each([46, 340 / 6, 63, 92])('keeps a moving lens inside the phone at pitch %f', pitch => {
    for (const pos of [-0.2, 0, 0.5, 2, 3.2, 4.8, 5.1]) {
      const a = loupeGeometry(pitch, pos, pos - 0.38, 1.06, 6);
      const b = loupeGeometry(pitch, 5 - pos, 5 - pos + 0.38, 1.06, 6);
      expect(a.width).toBeCloseTo(b.width);
      expect(a.centre + b.centre).toBeCloseTo(5);
      expect(a.lag).toBeCloseTo(-b.lag);
      expect((a.centre + 0.5) * pitch - a.width / 2).toBeGreaterThanOrEqual(-13.001);
      expect((b.centre + 0.5) * pitch + b.width / 2).toBeLessThanOrEqual(6 * pitch + 13.001);
    }
  });

  it('interpolates the subpixel coverage of a narrow stroke without wrapping rows', () => {
    const ink = new Uint8Array([0, 255, 0, 0]);
    expect(sampleStencil(ink, 2, 0.5, 0.5)).toBeCloseTo(0.25);
    expect(sampleStencil(ink, 2, 0.75, 0)).toBeCloseTo(0.75);
    expect(sampleStencil(ink, 2, 1.2, 0)).toBe(0);
    expect(sampleStencil(ink, 2, 0, -1)).toBe(0);
  });

  it.each([30, 60, 120])('stretches and recoils before release at %i fps', fps => {
    function sweep(seconds: number) {
      const motion = createDockMotion(1);
      motion.lift.position = 1;
      motion.dragging = true;
      motion.depth = 1;
      let widest = 0, narrowest = 200, farthest = 0;
      const frames = Math.round(fps * seconds);
      for (let i = 1; i <= frames + fps; i++) {
        motion.target = 1 + 2 * Math.min(1, i / frames);
        advanceDock(motion, true, 1 / fps);
        const shape = loupeGeometry(56, motion.position, motion.tail.position,
          motion.lift.position, 6, motion.strain.position);
        widest = Math.max(shape.width, widest);
        if (i > frames) {
          narrowest = Math.min(shape.width, narrowest);
          farthest = Math.max(shape.centre, farthest);
        }
      }
      expect(motion.position).toBe(3);
      expect(motion.strain.position).toBe(0);
      for (let i = 0; i < fps; i++) advanceDock(motion, false, 1 / fps);
      expect(motion.lift.position).toBe(0);
      return { widest, narrowest, farthest };
    }
    const slow = sweep(1);
    const fast = sweep(0.14);
    expect(fast.widest).toBeGreaterThan(slow.widest + 7);
    expect(fast.narrowest).toBeLessThan(slow.narrowest - 1);
    expect(fast.farthest).toBeGreaterThan(slow.farthest);
  });
});
