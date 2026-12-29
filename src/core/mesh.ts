import type { MachineConfig, Vec3 } from './types';

/** Triangle soup: 9 floats per triangle. */
export type Tris = Float32Array;
export interface Placement { x: number; y: number; z: number; rx: number; ry: number; rz: number }
export interface StlAsset { name: string; scale: number; tris: Tris }
export type StockDef =
  { kind: 'block' | 'cylinder' | 'stl'; x: number; y: number; z: number; diameter: number; length: number; axis: 'X' | 'Y' | 'Z'; stl: StlAsset | null };
export const place = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): Placement => ({ x, y, z, rx, ry, rz });

export function parseStl(buf: ArrayBuffer): Tris {
  const dv = new DataView(buf);
  if (buf.byteLength >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === buf.byteLength || (84 + n * 50 < buf.byteLength && !/^\s*solid/i.test(ascii(buf, 80)))) {
      const out = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
      return check(out);
    }
  }
  const text = new TextDecoder().decode(buf), v: number[] = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  for (let m; (m = re.exec(text));) v.push(+m[1], +m[2], +m[3]);
  if (!v.length || v.length % 9) throw new Error('This is not a readable STL file');
  return check(new Float32Array(v));
}
const ascii = (b: ArrayBuffer, n: number) => String.fromCharCode(...new Uint8Array(b, 0, n));
function check(t: Tris): Tris {
  if (!t.length) throw new Error('The STL file has no triangles');
  if (!t.every(Number.isFinite)) throw new Error('The STL file contains invalid numbers');
  return t;
}
export function writeStl(t: Tris): ArrayBuffer {
  const n = t.length / 9, buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) {
    const N = triNormal(t, i * 9);
    for (let k = 0; k < 3; k++) dv.setFloat32(84 + i * 50 + k * 4, N[k], true);
    for (let k = 0; k < 9; k++) dv.setFloat32(96 + i * 50 + k * 4, t[i * 9 + k], true);
  }
  return buf;
}
export function triNormal(t: Tris, o: number): Vec3 {
  const ax = t[o + 3] - t[o], ay = t[o + 4] - t[o + 1], az = t[o + 5] - t[o + 2], bx = t[o + 6] - t[o], by = t[o + 7] - t[o + 1], bz = t[o + 8] - t[o + 2];
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
export function meshVolume(t: Tris): number {
  let v = 0;
  for (let o = 0; o < t.length; o += 9)
    v += t[o] * (t[o + 4] * t[o + 8] - t[o + 5] * t[o + 7]) + t[o + 1] * (t[o + 5] * t[o + 6] - t[o + 3] * t[o + 8]) + t[o + 2] * (t[o + 3] * t[o + 7] - t[o + 4] * t[o + 6]);
  return v / 6;
}
export function bounds(t: Tris): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < t.length; i++) { const k = i % 3; if (t[i] < min[k]) min[k] = t[i]; if (t[i] > max[k]) max[k] = t[i]; }
  return { min, max };
}
/** Rotates about X, then Y, then Z, then moves. */
export function transform(t: Tris, p: Placement, scale = 1): Tris {
  const cs = (d: number) => {
    const r = ((d % 360) + 360) % 360;
    return r === 0 ? [1, 0] : r === 90 ? [0, 1] : r === 180 ? [-1, 0] : r === 270 ? [0, -1] : [Math.cos(r * Math.PI / 180), Math.sin(r * Math.PI / 180)];
  };
  const [cx, sx] = cs(p.rx), [cy, sy] = cs(p.ry), [cz, sz] = cs(p.rz);
  const out = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) {
    const x = t[i] * scale; let y = t[i + 1] * scale, z = t[i + 2] * scale;
    [y, z] = [cx * y - sx * z, sx * y + cx * z];
    const x2 = cy * x + sy * z, z2 = -sy * x + cy * z;
    out[i] = cz * x2 - sz * y + p.x; out[i + 1] = sz * x2 + cz * y + p.y; out[i + 2] = z2 + p.z;
  }
  return out;
}
export function boxTris(a: Vec3, b: Vec3): Tris {
  const c = (i: number): Vec3 => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
  const q = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return new Float32Array(q.flatMap(([i, j, k, l]) => [i, j, k, i, k, l].flatMap(n => c(n))));
}
export function cylinderTris(d: number, len: number, seg = 180): Tris {
  const r = d / 2, o: number[] = [];
  const P = (i: number, z: number): Vec3 => { const a = (i % seg) / seg * Math.PI * 2; return [r * Math.cos(a), r * Math.sin(a), z]; };
  for (let i = 0; i < seg; i++) {
    const a = P(i, 0), b = P(i + 1, 0), c = P(i + 1, len), e = P(i, len);
    o.push(...a, ...b, ...c, ...a, ...c, ...e, 0, 0, 0, ...b, ...a, 0, 0, len, ...e, ...c);
  }
  return new Float32Array(o);
}
export const concat = (...ts: Tris[]): Tris => {
  const out = new Float32Array(ts.reduce((s, t) => s + t.length, 0));
  let o = 0; for (const t of ts) { out.set(t, o); o += t.length; }
  return out;
};
/** Stock in its own frame: block and cylinder stand centred on the origin with their underside at height 0. */
export function stockTris(s: StockDef, type: MachineConfig['type']): Tris | null {
  if (s.kind === 'stl') return s.stl ? transform(s.stl.tris, place(), s.stl.scale) : null;
  if (s.kind === 'block') {
    if (!(s.x > 0 && s.y > 0 && s.z > 0)) return null;
    return type === 'VMC' ? boxTris([-s.x / 2, -s.y / 2, 0], [s.x / 2, s.y / 2, s.z]) : boxTris([-s.x / 2, 0, -s.z / 2], [s.x / 2, s.y, s.z / 2]);
  }
  if (!(s.diameter > 0 && s.length > 0)) return null;
  const c = cylinderTris(s.diameter, s.length), up = type === 'VMC' ? 'Z' : 'Y', L = s.length / 2, r = s.diameter / 2;
  // Built along Z from 0 to length.
  let p = s.axis === 'Z' ? place(0, 0, -L) : s.axis === 'X' ? place(-L, 0, 0, 0, 90, 0) : place(0, L, 0, 90, 0, 0);
  const lift = s.axis === up ? L : r;
  p = up === 'Z' ? { ...p, z: p.z + lift } : { ...p, y: p.y + lift };
  return transform(c, p);
}
