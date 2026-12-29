import { ShapeUtils, Vector2 } from 'three';
import type { Vec3 } from './types';

/** Small helper that builds exact, watertight sample parts from faces, walls and floors. Used by samples and tests only. */
export type P2 = [number, number];
/** Right-handed frame on a face: n = u x v points out of the material. */
export interface Frame { o: Vec3; u: Vec3; v: Vec3; n: Vec3 }
const N = 96;

export const circle = (x: number, y: number, r: number, n = N): P2[] => Array.from({ length: n }, (_, i) => { const a = i / n * 2 * Math.PI; return [x + r * Math.cos(a), y + r * Math.sin(a)]; });
const arc = (x: number, y: number, r: number, a0: number, n: number): P2[] => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + i / n * Math.PI / 2; return [x + r * Math.cos(a), y + r * Math.sin(a)]; });
export function roundedRect(w: number, h: number, r: number): P2[] {
  const x = w / 2 - r, y = h / 2 - r, k = N / 4;
  return [...arc(x, y, r, 0, k), ...arc(-x, y, r, Math.PI / 2, k), ...arc(-x, -y, r, Math.PI, k), ...arc(x, -y, r, 1.5 * Math.PI, k)];
}
/** Slot outline along X from x0 to x1 at y. */
export function slot(x0: number, x1: number, y: number, r: number): P2[] {
  const k = N / 4;
  return [...arc(x1, y, r, -Math.PI / 2, k), ...arc(x1, y, r, 0, k), ...arc(x0, y, r, Math.PI / 2, k), ...arc(x0, y, r, Math.PI, k)];
}

export class PartBuilder {
  private t: number[] = [];
  private pt(f: Frame, p: P2, w: number): Vec3 {
    return [0, 1, 2].map(k => f.o[k] + p[0] * f.u[k] + p[1] * f.v[k] + w * f.n[k]) as Vec3;
  }
  /** Flat face at height w with holes cut out, facing along +n. */
  face(f: Frame, outer: P2[], holes: P2[][] = [], w = 0): this {
    const V = (l: P2[]) => l.map(p => new Vector2(p[0], p[1])), all = [outer, ...holes].flat();
    for (const [a, b, c] of ShapeUtils.triangulateShape(V(outer), holes.map(V))) {
      const [A, B, C] = [all[a], all[b], all[c]], ccw = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) > 0;
      this.t.push(...this.pt(f, A, w), ...this.pt(f, ccw ? B : C, w), ...this.pt(f, ccw ? C : B, w));
    }
    return this;
  }
  /** Wall of a cavity from ring a at height wa down to ring b at height wb. Rings run counter-clockwise with equal point counts. */
  wall(f: Frame, a: P2[], wa: number, b: P2[], wb: number): this {
    for (let i = 0; i < a.length; i++) {
      const j = (i + 1) % a.length, A = this.pt(f, a[i], wa), B = this.pt(f, a[j], wa), C = this.pt(f, b[j], wb), D = this.pt(f, b[i], wb);
      this.t.push(...A, ...B, ...C, ...A, ...C, ...D);
    }
    return this;
  }
  tris() { return new Float32Array(this.t); }
}
