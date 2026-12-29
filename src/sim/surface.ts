import { attrN, CHUNK, type Dexel } from './dexel';
import type { Vec3 } from '../core/types';

export interface SurfaceChunk { id: number; pos: Float32Array; nor: Int8Array; col: Uint8Array; idx: Uint32Array; volume: number }
/**
 * Volume enclosed by the extracted surface. Every face sits on exact ray crossings, so this is far closer than
 * summing ray lengths, which can only place a face parallel to the rays to the nearest grid row.
 */
export function surfaceVolume(D: Dexel): number {
  let v = 0;
  for (let i = 0; i < D.dirty.length; i++) v += buildChunk(D, i, null).volume;
  return v;
}
/** Writes an RGB colour for a surface point. Tag is the tool that made it. */
export type Shader = (tag: number, x: number, y: number, z: number, out: Uint8Array, at: number) => void;

const C = CHUNK, M = C + 2, W = C + 1;
const occ = new Uint8Array(M * M * M), vid = new Uint8Array(W * W * W), vtx = new Float32Array(W * W * W * 3);
let P = new Float32Array(1 << 16), N = new Int8Array(1 << 16), K = new Uint8Array(1 << 16);

/**
 * Dual contouring of one chunk. The exact ray crossings and the stored tool normals keep edges sharp,
 * and every quad is flat-shaded and coloured by the cut that made it.
 */
export function buildChunk(D: Dexel, id: number, shade: Shader | null): SurfaceChunk {
  const cp = D.chunksPer, c = [id % cp[0], Math.floor(id / cp[0]) % cp[1], Math.floor(id / (cp[0] * cp[1]))];
  const lo = c.map(v => v * C - 1), { n, org, h } = D;
  const node = (k: number, i: number) => org[k] + (i + 0.5) * h[k];
  // Occupancy of nodes lo-1 .. lo+C, from the Z rays.
  occ.fill(0); vid.fill(0);
  const Z = D.fams[2];
  let some = false, all = true;
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++) {
    const x = lo[0] - 1 + i, y = lo[1] - 1 + j;
    if (x < 0 || y < 0 || x >= n[0] || y >= n[1]) { all = false; continue; }
    const r = x + y * n[0];
    let filled = 0;
    for (let q = Z.start[r], e = q + Z.cnt[r] * 2; q < e; q += 2) {
      const a = Math.max(0, Math.ceil((Z.pos[q] - org[2]) / h[2] - 0.5) - (lo[2] - 1)), b = Math.min(M - 1, Math.floor((Z.pos[q + 1] - org[2]) / h[2] - 0.5) - (lo[2] - 1));
      for (let k = a; k <= b; k++) { occ[i + M * (j + M * k)] = 1; filled++; }
    }
    if (filled) some = true; if (filled < M) all = false;
  }
  const none = (): SurfaceChunk => ({ id, pos: new Float32Array(0), nor: new Int8Array(0), col: new Uint8Array(0), idx: new Uint32Array(0), volume: 0 });
  if (!some || all) return none();

  const stride = [1, M, M * M];
  let cp0 = 0, ca = 0;
  /** Crossing on the edge from node (i,j,k) along d. Sets cp0 (coordinate) and ca (attributes, 0 = none). */
  const crossing = (d: number, g: Vec3, lowerIn: boolean) => {
    const f = D.fams[d], a = node(d, g[d]), b = a + h[d], r = g[f.a] + g[f.b] * f.na, t = 1e-3 * h[d];
    if (g[f.a] >= 0 && g[f.b] >= 0 && g[f.a] < f.na && g[f.b] < f.nb)
      for (let q = f.start[r] + (lowerIn ? 1 : 0), e = f.start[r] + f.cnt[r] * 2; q < e; q += 2) {
        const v = f.pos[q];
        if (v >= a - t && v <= b + t) { cp0 = v; ca = f.attr[q]; return true; }
      }
    cp0 = (a + b) / 2; ca = 0;
    return false;
  };
  const g: Vec3 = [0, 0, 0], q: Vec3 = [0, 0, 0];
  /** Cell with lowest node g (local index). Finds the point best matching all crossing planes. */
  const vertex = (li: number, lj: number, lk: number): number => {
    const v = li + W * (lj + W * lk);
    if (vid[v]) return v;
    vid[v] = 1;
    let mx = 0, my = 0, mz = 0, cnt = 0, a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, b0 = 0, b1 = 0, b2 = 0;
    const base = li + M * (lj + M * lk);
    for (let d = 0; d < 3; d++) {
      const a = (d + 1) % 3, b = (d + 2) % 3;
      for (let e = 0; e < 4; e++) {
        const da = e & 1, db = e >> 1, o = base + da * stride[a] + db * stride[b], s0 = occ[o], s1 = occ[o + stride[d]];
        if (s0 === s1) continue;
        g[0] = lo[0] - 1 + li; g[1] = lo[1] - 1 + lj; g[2] = lo[2] - 1 + lk; g[a] += da; g[b] += db;
        const known = crossing(d, g, s0 === 1);
        q[d] = cp0; q[a] = node(a, g[a]); q[b] = node(b, g[b]);
        mx += q[0]; my += q[1]; mz += q[2]; cnt++;
        if (known) {
          const x = attrN(ca, 0), y = attrN(ca, 1), z = attrN(ca, 2), w = x * q[0] + y * q[1] + z * q[2];
          a00 += x * x; a01 += x * y; a02 += x * z; a11 += y * y; a12 += y * z; a22 += z * z; b0 += x * w; b1 += y * w; b2 += z * w;
        }
      }
    }
    mx /= cnt; my /= cnt; mz /= cnt;
    // Minimise |n·(v-p)|² with a light pull to the mean crossing.
    const L = 0.04;
    b0 -= a00 * mx + a01 * my + a02 * mz; b1 -= a01 * mx + a11 * my + a12 * mz; b2 -= a02 * mx + a12 * my + a22 * mz;
    a00 += L; a11 += L; a22 += L;
    const c0 = a11 * a22 - a12 * a12, c1 = a02 * a12 - a01 * a22, c2 = a01 * a12 - a02 * a11, det = a00 * c0 + a01 * c1 + a02 * c2;
    const sx = (c0 * b0 + c1 * b1 + c2 * b2) / det, sy = (c1 * b0 + (a00 * a22 - a02 * a02) * b1 + (a01 * a02 - a00 * a12) * b2) / det, sz = (c2 * b0 + (a01 * a02 - a00 * a12) * b1 + (a00 * a11 - a01 * a01) * b2) / det;
    const cl = (x: number, k: number, l: number) => { const a = node(k, lo[k] - 1 + l); return Math.min(a + h[k], Math.max(a, x)); };
    vtx[v * 3] = cl(mx + sx, 0, li); vtx[v * 3 + 1] = cl(my + sy, 1, lj); vtx[v * 3 + 2] = cl(mz + sz, 2, lk);
    return v;
  };
  let m = 0;
  for (let k = 1; k <= C; k++) for (let j = 1; j <= C; j++) for (let i = 1; i <= C; i++) {
    const o = i + M * (j + M * k), s = occ[o];
    for (let d = 0; d < 3; d++) {
      if (occ[o + stride[d]] === s) continue;
      const a = (d + 1) % 3, b = (d + 2) % 3, l = [i, j, k];
      g[0] = lo[0] - 1 + i; g[1] = lo[1] - 1 + j; g[2] = lo[2] - 1 + k;
      const G: Vec3 = [g[0], g[1], g[2]], known = crossing(d, G, s === 1), attr = ca, at: Vec3 = [0, 0, 0];
      at[d] = cp0; at[a] = node(a, G[a]); at[b] = node(b, G[b]);
      const cell = (x: number, y: number) => { const e = [...l]; e[a] -= x; e[b] -= y; return vertex(e[0], e[1], e[2]); };
      const vs = [cell(1, 1), cell(0, 1), cell(0, 0), cell(1, 0)];
      if (!s) vs.reverse();
      if ((m + 1) * 12 > P.length) { const p2 = new Float32Array(P.length * 2), n2 = new Int8Array(P.length * 2), k2 = new Uint8Array(P.length * 2); p2.set(P); n2.set(N); k2.set(K); P = p2; N = n2; K = k2; }
      const w = m * 12;
      for (let e = 0; e < 4; e++) for (let x = 0; x < 3; x++) {
        P[w + e * 3 + x] = vtx[vs[e] * 3 + x];
        N[w + e * 3 + x] = known ? attrN(attr, x) * 127 : x === d ? (s ? 127 : -127) : 0;
      }
      if (shade) shade(attr & 255, at[0], at[1], at[2], K, w);
      for (let e = 3; e < 12; e++) K[w + e] = K[w + e - 3];
      m++;
    }
  }
  if (!m) return none();
  let vol = 0;
  for (let e = 0; e < m; e++) for (const t of [3, 6]) {
    const a = e * 12, b = a + t, c = b + 3, [ox, oy, oz] = org;
    const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz, bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz, cx = P[c] - ox, cy = P[c + 1] - oy, cz = P[c + 2] - oz;
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (!shade) return { ...none(), volume: vol / 6 };
  const idx = new Uint32Array(m * 6);
  for (let e = 0; e < m; e++) { const v = e * 4; idx.set([v, v + 1, v + 2, v, v + 2, v + 3], e * 6); }
  return { id, pos: P.slice(0, m * 12), nor: N.slice(0, m * 12), col: K.slice(0, m * 12), idx, volume: vol / 6 };
}
