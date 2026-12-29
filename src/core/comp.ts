import type { Pos } from './types';

export type Plane = 17 | 18 | 19;
export type LinAxis = 'x' | 'y' | 'z';
/** First, second and normal axis of each plane. G3 turns from the first towards the second. */
export const PLANE_AXES: Record<Plane, [LinAxis, LinAxis, LinAxis]> = {
  17: ['x', 'y', 'z'], 18: ['z', 'x', 'y'], 19: ['y', 'z', 'x'],
};
export interface ArcData { plane: Plane; cu: number; cv: number; dir: 1 | -1; sweep: number }
export interface Item<M> { k: 'line' | 'arc' | 'dwell' | 'toolchange'; to: Pos; rapid: boolean; arc?: ArcData; sec?: number; meta: M }
export interface CompProblem<M> { meta: M; message: string }

const GAP = 0.01;
const TAU = Math.PI * 2;
const signedAngle = (a: number) => { a %= TAU; if (a > Math.PI) a -= TAU; if (a <= -Math.PI) a += TAU; return a; };

interface El<M> { item: Item<M>; s: [number, number]; e: [number, number]; ts: [number, number]; te: [number, number]; so: [number, number]; eo: [number, number]; rNew: number }

/**
 * Fanuc-style cutter radius compensation (start-up / cancel type A) over a complete compensated run.
 * The first in-plane item is the start-up line; when `cancel` is set the last one is the G40 line.
 * side: +1 = G41 (left), -1 = G42 (right).
 */
export function compensate<M>(items: Item<M>[], start: Pos, side: 1 | -1, r: number, plane: Plane, cancel: boolean):
  { items: Item<M>[]; problems: CompProblem<M>[] } {
  if (r === 0) return { items, problems: [] };
  if (r < 0) { side = side === 1 ? -1 : 1; r = -r; }
  const [U, V] = PLANE_AXES[plane];
  const problems: CompProblem<M>[] = [];
  const els: El<M>[] = [];
  const planar = new Map<Item<M>, number>();
  let p: [number, number] = [start[U], start[V]];
  for (const it of items) {
    const e: [number, number] = [it.to[U], it.to[V]];
    if (it.k === 'line' || it.k === 'arc') {
      const dx = e[0] - p[0], dy = e[1] - p[1], L = Math.hypot(dx, dy);
      if (it.arc) {
        const d = it.arc.dir, c = it.arc;
        const tan = (q: [number, number]): [number, number] => {
          const x = q[0] - c.cu, y = q[1] - c.cv, R = Math.hypot(x, y) || 1;
          return [-y / R * d, x / R * d];
        };
        planar.set(it, els.length);
        els.push({ item: it, s: p, e, ts: tan(p), te: tan(e), so: p, eo: e, rNew: Math.hypot(p[0] - c.cu, p[1] - c.cv) - side * d * r });
      } else if (L > 1e-9) {
        const t: [number, number] = [dx / L, dy / L];
        planar.set(it, els.length);
        els.push({ item: it, s: p, e, ts: t, te: t, so: p, eo: e, rNew: 0 });
      }
    }
    p = e;
  }
  const off = (q: [number, number], t: [number, number]): [number, number] => [q[0] - side * r * t[1], q[1] + side * r * t[0]];
  const extras: [number, number][][] = els.map(() => []);
  const n = els.length;
  for (let i = 0; i < n; i++) {
    const a = els[i], b = els[i + 1];
    if (a.item.arc && a.rNew <= 1e-9) problems.push({ meta: a.item.meta, message: `Arc radius is smaller than the compensation radius ${r.toFixed(3)} mm (interference)` });
    if (i === n - 1 && cancel) { a.eo = a.e; break; }
    if (i === 0) {
      a.eo = b ? off(a.e, b.ts) : off(a.e, a.te);
      if (b) b.so = a.eo;
      continue;
    }
    const A = off(a.e, a.te);
    if (!b || (cancel && i + 1 === n - 1)) { a.eo = A; if (b) b.so = A; continue; }
    const B = off(b.s, b.ts);
    const cross = a.te[0] * b.ts[1] - a.te[1] * b.ts[0], dot = a.te[0] * b.ts[0] + a.te[1] * b.ts[1];
    if (Math.abs(cross) < 1e-6 && dot > 0) { a.eo = A; b.so = B; continue; }
    if (cross * side > 0 && Math.abs(cross) >= 1e-6) {
      const X = intersect(a, b, A, B);
      if (X) { a.eo = X; b.so = X; } else {
        problems.push({ meta: b.item.meta, message: 'No intersection between compensated paths (interference / overcut)' });
        a.eo = A; b.so = B; extras[i].push(B);
      }
    } else {
      a.eo = A; b.so = B;
      if (dot >= -1e-9) {
        const k = r * Math.abs(cross) / (1 + dot);
        const C: [number, number] = [A[0] + a.te[0] * k, A[1] + a.te[1] * k];
        if (!a.item.arc && !b.item.arc) { a.eo = C; b.so = C; } else extras[i].push(C, B);
      } else extras[i].push([A[0] + a.te[0] * r, A[1] + a.te[1] * r], [B[0] - b.ts[0] * r, B[1] - b.ts[1] * r], B);
    }
  }

  function intersect(a: El<M>, b: El<M>, A: [number, number], B: [number, number]): [number, number] | null {
    const v = a.e;
    const cand: [number, number][] = [];
    const lineCircle = (P: [number, number], t: [number, number], c: ArcData, R: number) => {
      const x = P[0] - c.cu, y = P[1] - c.cv, h = x * t[0] + y * t[1];
      let d = h * h - (x * x + y * y - R * R);
      // Rounded CAM output makes tangent joints miss by microns; close gaps up to GAP.
      if (d < 0) { if (Math.abs(x * t[1] - y * t[0]) - R > GAP) return; d = 0; }
      for (const s of [-h - Math.sqrt(d), -h + Math.sqrt(d)]) cand.push([P[0] + t[0] * s, P[1] + t[1] * s]);
    };
    if (!a.item.arc && !b.item.arc) {
      const c = a.te[0] * b.ts[1] - a.te[1] * b.ts[0];
      const s = ((B[0] - A[0]) * b.ts[1] - (B[1] - A[1]) * b.ts[0]) / c;
      cand.push([A[0] + a.te[0] * s, A[1] + a.te[1] * s]);
    } else if (!a.item.arc) lineCircle(A, a.te, b.item.arc!, b.rNew);
    else if (!b.item.arc) lineCircle(B, b.ts, a.item.arc, a.rNew);
    else {
      const c1 = a.item.arc, c2 = b.item.arc, dx = c2.cu - c1.cu, dy = c2.cv - c1.cv, d = Math.hypot(dx, dy);
      if (d > 1e-9) {
        const x = (d * d + a.rNew ** 2 - b.rNew ** 2) / (2 * d), h2 = Math.max(0, a.rNew ** 2 - x * x);
        if (d <= a.rNew + b.rNew + GAP && d >= Math.abs(a.rNew - b.rNew) - GAP) for (const h of [Math.sqrt(h2), -Math.sqrt(h2)])
          cand.push([c1.cu + (x * dx - h * dy) / d, c1.cv + (x * dy + h * dx) / d]);
      }
    }
    cand.sort((q, w) => Math.hypot(q[0] - v[0], q[1] - v[1]) - Math.hypot(w[0] - v[0], w[1] - v[1]));
    return cand[0] ?? null;
  }

  // Emit
  const out: Item<M>[] = [];
  let cur: [number, number] = [start[U], start[V]];
  const at = (q: [number, number], it: Item<M>): Pos => ({ ...it.to, [U]: q[0], [V]: q[1] });
  for (const it of items) {
    const i = planar.get(it);
    if (i === undefined) { out.push({ ...it, to: at(cur, it) }); continue; }
    const el = els[i], c = it.arc;
    if (!c || el.rNew <= 1e-9) {
      if (!c && i > 0 && !(cancel && i === n - 1)) {
        if ((el.eo[0] - el.so[0]) * el.ts[0] + (el.eo[1] - el.so[1]) * el.ts[1] < -1e-6)
          problems.push({ meta: it.meta, message: 'Move is too short for the compensation radius: the compensated path reverses (interference / overcut)' });
      }
      out.push({ ...it, k: 'line', arc: undefined, to: at(el.eo, it) });
    } else {
      const ang = (q: [number, number]) => Math.atan2(q[1] - c.cv, q[0] - c.cu);
      const trimS = signedAngle(ang(el.so) - ang(el.s)) * c.dir, trimE = signedAngle(ang(el.e) - ang(el.eo)) * c.dir;
      const sweep = c.sweep - trimS - trimE;
      if (sweep <= 0) {
        problems.push({ meta: it.meta, message: 'Arc is too short for the compensation radius: the compensated path reverses (interference / overcut)' });
        out.push({ ...it, k: 'line', arc: undefined, to: at(el.eo, it) });
      } else out.push({ ...it, to: at(el.eo, it), arc: { ...c, sweep } });
    }
    cur = el.eo;
    for (const q of extras[i]) {
      if (Math.hypot(q[0] - cur[0], q[1] - cur[1]) < 1e-9) continue;
      out.push({ k: 'line', rapid: it.rapid, meta: it.meta, to: at(q, it) });
      cur = q;
    }
  }
  return { items: out, problems };
}
