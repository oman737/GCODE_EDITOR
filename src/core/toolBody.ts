import type { MachineConfig, Tool } from './types';

/**
 * Convex solid of revolution about the tool axis, standing `z0` above the tip.
 * Its underside is flat to radius rf, then a corner radius c or a cone of slope k (rise per unit radius), out to R.
 */
export interface Body { z0: number; R: number; rf: number; c: number; k: number; H: number }

export function cutterBody(t: Tool): Body {
  const R = t.diameter / 2, H = t.fluteLength;
  if (t.type === 'ball') return { z0: 0, R, rf: 0, c: R, k: 0, H };
  if (t.type === 'drill') return { z0: 0, R, rf: 0, c: 0, k: 1 / Math.tan(t.angle * Math.PI / 360), H };
  if (t.type === 'chamfer') return { z0: 0, R, rf: Math.min(R, t.tipDiameter / 2), c: 0, k: 1 / Math.tan(t.angle * Math.PI / 360), H };
  const c = t.type === 'bull' || t.type === 'face' ? Math.min(t.cornerRadius, R) : 0;
  return { z0: 0, R, rf: R - c, c, k: 0, H };
}
/** Height of the underside at radius r (r <= R). */
export function heightAt(b: Body, r: number): number {
  const e = r - b.rf;
  if (e <= 0) return 0;
  if (b.c > 0) return e >= b.c ? b.c : b.c - Math.sqrt(b.c * b.c - e * e);
  return e * b.k;
}
/** Radius at height z above the body's own base (0 <= z <= H). */
export function radiusAt(b: Body, z: number): number {
  if (b.c > 0) return z >= b.c ? b.R : b.rf + Math.sqrt(Math.max(0, b.c * b.c - (b.c - z) * (b.c - z)));
  if (b.k > 0) return Math.min(b.R, b.rf + z / b.k);
  return b.R;
}
/** Body with every surface moved inward by d, used so that touching is not reported as hitting. */
export function shrink(b: Body, d: number): Body | null {
  const R = b.R - d, H = b.H - 2 * d;
  if (R <= 0 || H <= 0) return null;
  if (b.c > 0) { const c = Math.max(0, b.c - d); return { z0: b.z0 + d, R, rf: Math.max(0, R - c), c, k: 0, H }; }
  if (b.k > 0) {
    // Parallel offset of the cone; the tip radius shrinks by what the slope takes away.
    const rf = b.rf + d / b.k - d * Math.sqrt(1 + 1 / (b.k * b.k));
    if (rf >= 0) return { z0: b.z0 + d, R, rf: Math.min(R, rf), c: 0, k: b.k, H };
    return { z0: b.z0 + d - rf * b.k, R, rf: 0, c: 0, k: b.k, H: H + rf * b.k > 0 ? H + rf * b.k : 1e-3 };
  }
  return { z0: b.z0 + d, R, rf: R, c: 0, k: 0, H };
}
export function shankBody(t: Tool): Body | null {
  const L = t.stickout - t.fluteLength, R = t.shankDiameter / 2;
  return L > 1e-6 && R > 0 ? { z0: t.fluteLength, R, rf: R, c: 0, k: 0, H: L } : null;
}
/** Holder sections plus the spindle nose. A section that narrows upward is treated as a straight cylinder of its larger diameter. */
export function holderBodies(t: Tool, m: MachineConfig): Body[] {
  const out: Body[] = [];
  let z0 = t.stickout;
  for (const s of t.holder) {
    if (s.length > 0) {
      const r1 = s.d1 / 2, r2 = s.d2 / 2, R = Math.max(r1, r2);
      if (R > 0) out.push(r2 > r1 ? { z0, R, rf: r1, c: 0, k: s.length / (r2 - r1), H: s.length } : { z0, R, rf: R, c: 0, k: 0, H: s.length });
    }
    z0 += s.length;
  }
  const n = m.spindleNose;
  if (n.diameter > 0 && n.length > 0) out.push({ z0, R: n.diameter / 2, rf: n.diameter / 2, c: 0, k: 0, H: n.length });
  return out;
}
/** (r, z) outline from the axis at the tip to the axis at the top, for drawing and for tilted-axis cutting. */
export function outline(b: Body, arcSteps = 10): [number, number][] {
  const p: [number, number][] = [[0, 0]];
  if (b.rf > 0) p.push([b.rf, 0]);
  if (b.c > 0) for (let i = 1; i <= arcSteps; i++) {
    const a = i / arcSteps * Math.PI / 2, z = b.c * (1 - Math.cos(a));
    if (z > b.H) break;
    p.push([b.rf + b.c * Math.sin(a), z]);
  } else if (b.k > 0) p.push([radiusAt(b, Math.min(b.H, (b.R - b.rf) * b.k)), Math.min(b.H, (b.R - b.rf) * b.k)]);
  const top = radiusAt(b, b.H);
  p.push([top, b.H], [0, b.H]);
  return p;
}
export function toolProblems(t: Tool): string[] {
  const e: string[] = [];
  if (!(t.diameter > 0)) e.push('Diameter must be above 0');
  if (!(t.fluteLength > 0)) e.push('Flute length must be above 0');
  if (t.stickout < t.fluteLength) e.push('Stickout is shorter than the flute length');
  if (t.type === 'bull' && !(t.cornerRadius > 0 && t.cornerRadius <= t.diameter / 2)) e.push('Corner radius must be between 0 and half the diameter');
  if ((t.type === 'drill' || t.type === 'chamfer') && !(t.angle > 0 && t.angle < 180)) e.push('Angle must be between 0 and 180');
  if (t.type === 'chamfer' && t.tipDiameter >= t.diameter) e.push('Tip diameter must be smaller than the diameter');
  return e;
}
