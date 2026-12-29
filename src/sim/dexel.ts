import { heightAt, outline, radiusAt, type Body } from '../core/toolBody';
import { meshVolume, triNormal, type Tris } from '../core/mesh';
import type { Vec3 } from '../core/types';

/** Tool position in the table frame. The tool axis is (s, 0, c): it only ever turns about Y. */
export interface Pose {
  x: number; y: number; z: number; s: number; c: number;
  /** Unit direction of travel, and how far a normal may lean along it and still belong to the swept wall. */
  v?: Vec3; lean?: number;
}
export const CHUNK = 32;
const EPS = 1e-4;

/** One bundle of parallel rays. Every ray keeps a sorted list of solid [start, end] intervals. */
interface Fam {
  d: number; a: number; b: number; na: number; nb: number;
  start: Uint32Array; cnt: Uint16Array; cap: Uint16Array;
  /** Two values per interval. attr = tag in the low byte, then the outward normal as three signed bytes. */
  pos: Float32Array; attr: Uint32Array; used: number;
}
export interface Snapshot { fams: Pick<Fam, 'start' | 'cnt' | 'cap' | 'pos' | 'attr' | 'used'>[] }

export const packAttr = (tag: number, x: number, y: number, z: number) =>
  ((tag & 255) | ((Math.round(x * 127) & 255) << 8) | ((Math.round(y * 127) & 255) << 16) | ((Math.round(z * 127) & 255) << 24)) >>> 0;
export const attrTag = (a: number) => a & 255;
export const attrN = (a: number, k: number) => ((a << (16 - 8 * k)) >> 24) / 127;

export class Dexel {
  readonly org: Vec3; readonly h: Vec3; readonly n: Vec3; readonly max: Vec3;
  readonly fams: Fam[];
  readonly chunksPer: Vec3;
  readonly dirty: Uint8Array;
  private tmpP = new Float32Array(256); private tmpA = new Uint32Array(256);

  /** Rays sit at cell centres; the step is adjusted per axis so that a whole number of cells spans the box. */
  constructor(min: Vec3, max: Vec3, res: number, n?: Vec3) {
    this.org = min; this.max = max;
    this.n = n ?? [0, 1, 2].map(k => Math.max(1, Math.round((max[k] - min[k]) / res))) as Vec3;
    this.h = [0, 1, 2].map(k => (max[k] - min[k]) / this.n[k]) as Vec3;
    this.fams = [[0, 1, 2], [1, 0, 2], [2, 0, 1]].map(([d, a, b]) => {
      const na = this.n[a], nb = this.n[b], r = na * nb;
      return { d, a, b, na, nb, start: new Uint32Array(r), cnt: new Uint16Array(r), cap: new Uint16Array(r), pos: new Float32Array(0), attr: new Uint32Array(0), used: 0 };
    });
    // Mesh nodes run from -1 to n, so surfaces on the box itself are closed.
    this.chunksPer = this.n.map(v => Math.ceil((v + 1) / CHUNK)) as Vec3;
    this.dirty = new Uint8Array(this.chunksPer[0] * this.chunksPer[1] * this.chunksPer[2]);
  }
  static rayCount(min: Vec3, max: Vec3, res: number) {
    const n = [0, 1, 2].map(k => (max[k] - min[k]) / res);
    return n[0] * n[1] + n[1] * n[2] + n[0] * n[2];
  }

  /** Fills the grid with a closed mesh. Returns the share of rays on which the mesh was not closed. */
  fill(t: Tris, tag: number): number {
    let badRays = 0, hitRays = 0;
    const sign = meshVolume(t) < 0 ? -1 : 1;
    for (const f of this.fams) {
      const { d, a, b, na, nb } = f, ha = this.h[a], hb = this.h[b], oa = this.org[a], ob = this.org[b], R = na * nb;
      // A tiny fixed shift keeps rays off triangle edges and vertices.
      const ja = 1.3e-5, jb = 2.1e-5, count = new Uint32Array(R + 1);
      const scan = (cb: (ray: number, w: number, tri: number) => void) => {
        for (let o = 0; o < t.length; o += 9) {
          const a0 = t[o + a], b0 = t[o + b], a1 = t[o + 3 + a], b1 = t[o + 3 + b], a2 = t[o + 6 + a], b2 = t[o + 6 + b];
          const area = (a1 - a0) * (b2 - b0) - (a2 - a0) * (b1 - b0);
          if (area === 0) continue;
          const i0 = Math.max(0, Math.ceil((Math.min(a0, a1, a2) - oa - ja) / ha - 0.5)), i1 = Math.min(na - 1, Math.floor((Math.max(a0, a1, a2) - oa - ja) / ha - 0.5));
          const k0 = Math.max(0, Math.ceil((Math.min(b0, b1, b2) - ob - jb) / hb - 0.5)), k1 = Math.min(nb - 1, Math.floor((Math.max(b0, b1, b2) - ob - jb) / hb - 0.5));
          for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) {
            const pa = oa + (i + 0.5) * ha + ja, pb = ob + (k + 0.5) * hb + jb;
            const w0 = ((a1 - pa) * (b2 - pb) - (a2 - pa) * (b1 - pb)) / area, w1 = ((a2 - pa) * (b0 - pb) - (a0 - pa) * (b2 - pb)) / area, w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            cb(i + k * na, w0 * t[o + d] + w1 * t[o + 3 + d] + w2 * t[o + 6 + d], o);
          }
        }
      };
      scan(r => { count[r + 1]++; });
      for (let r = 0; r < R; r++) count[r + 1] += count[r];
      const total = count[R], hp = new Float64Array(total), ht = new Uint32Array(total), at = count.slice(0, R);
      scan((r, w, o) => { hp[at[r]] = w; ht[at[r]++] = o; });
      f.pos = new Float32Array(Math.max(total, R * 4)); f.attr = new Uint32Array(f.pos.length);
      f.used = 0;
      const list: { p: number; o: number; dir: number }[] = [];
      for (let r = 0; r < R; r++) {
        list.length = 0;
        for (let i = count[r]; i < count[r + 1]; i++) { const N = triNormal(t, ht[i]); list.push({ p: hp[i], o: ht[i], dir: N[d] * sign < 0 ? 1 : -1 }); }
        list.sort((x, y) => Math.abs(x.p - y.p) > 1e-6 ? x.p - y.p : y.dir - x.dir);
        const out: { p: number; o: number }[] = [];
        let depth = 0;
        for (const x of list) { const was = depth; depth += x.dir; if ((was === 0 && depth === 1) || (was === 1 && depth === 0)) out.push(x); }
        let ok = depth === 0 && out.length % 2 === 0;
        if (!ok && list.length % 2 === 0) { out.length = 0; out.push(...list); }
        if (list.length) { hitRays++; if (!ok) badRays++; }
        ok = out.length % 2 === 0;
        const cap = Math.max(2, ok ? out.length / 2 : 0);
        this.reserve(f, cap);
        f.start[r] = f.used; f.cap[r] = cap;
        let c = 0;
        if (ok) for (let i = 0; i < out.length; i += 2) {
          const lo = Math.max(out[i].p, this.org[d]), hi = Math.min(out[i + 1].p, this.max[d]);
          if (hi - lo < EPS) continue;
          const at2 = f.used + c * 2;
          for (const [q, e] of [[0, out[i]], [1, out[i + 1]]] as const) { const N = triNormal(t, e.o); f.attr[at2 + q] = packAttr(tag, N[0] * sign, N[1] * sign, N[2] * sign); }
          f.pos[at2] = lo; f.pos[at2 + 1] = hi; c++;
        }
        f.cnt[r] = c; f.used += cap * 2;
      }
    }
    this.dirty.fill(1);
    return hitRays ? badRays / hitRays : 0;
  }
  private reserve(f: Fam, intervals: number) {
    if (f.used + intervals * 2 <= f.pos.length) return;
    const n = Math.max(f.used + intervals * 2, Math.ceil(f.pos.length * 1.5));
    const p = new Float32Array(n), a = new Uint32Array(n); p.set(f.pos); a.set(f.attr); f.pos = p; f.attr = a;
  }
  /** Material present in both, on the same grid. */
  intersection(o: Dexel): Dexel {
    const D = new Dexel(this.org, this.max, 1, this.n);
    this.fams.forEach((f, k) => {
      const g = o.fams[k], R = f.cnt.length, start = new Uint32Array(R), cnt = new Uint16Array(R), P: number[] = [], A: number[] = [];
      for (let r = 0; r < R; r++) {
        let i = f.start[r], j = g.start[r];
        const ie = i + f.cnt[r] * 2, je = j + g.cnt[r] * 2;
        start[r] = P.length;
        while (i < ie && j < je) {
          const fa = f.pos[i] >= g.pos[j], fb = f.pos[i + 1] <= g.pos[j + 1], a = fa ? f.pos[i] : g.pos[j], b = fb ? f.pos[i + 1] : g.pos[j + 1];
          if (b - a > EPS) { P.push(a, b); A.push(fa ? f.attr[i] : g.attr[j], fb ? f.attr[i + 1] : g.attr[j + 1]); cnt[r]++; }
          if (fb) i += 2; else j += 2;
        }
      }
      D.fams[k] = { ...f, start, cnt, cap: cnt.slice(), pos: new Float32Array(P), attr: new Uint32Array(A), used: P.length };
    });
    return D;
  }
  get bytes() { return this.fams.reduce((s, f) => s + f.used * 8 + f.cnt.length * 8, 0); }
  snapshot(): Snapshot {
    return { fams: this.fams.map(f => ({ start: f.start.slice(), cnt: f.cnt.slice(), cap: f.cap.slice(), pos: f.pos.slice(0, f.used), attr: f.attr.slice(0, f.used), used: f.used })) };
  }
  restore(s: Snapshot) {
    this.fams.forEach((f, k) => {
      const g = s.fams[k];
      f.start.set(g.start); f.cnt.set(g.cnt); f.cap.set(g.cap); f.used = g.used;
      if (f.pos.length < g.used) { f.pos = g.pos.slice(); f.attr = g.attr.slice(); } else { f.pos.set(g.pos); f.attr.set(g.attr); }
    });
    this.dirty.fill(1);
  }

  /** Removes the body. Returns true when any material went. */
  cut(b: Body, p: Pose, tag: number): boolean { return this.visit(b, p, tag, 0) }
  /** True when the body overlaps material by more than eps along a ray. Nothing is changed. */
  hits(b: Body, p: Pose, eps = 0.01): boolean { return this.visit(b, p, -1, eps); }

  private lo: Vec3 = [0, 0, 0]; private hi: Vec3 = [0, 0, 0];
  private t0 = 0; private t1 = 0;

  private visit(B: Body, p: Pose, tag: number, eps: number): boolean {
    const { s, c } = p, bx = p.x + s * B.z0, by = p.y, bz = p.z + c * B.z0, { R, H } = B, lo = this.lo, hi = this.hi;
    const wx = R * Math.abs(c), wz = R * Math.abs(s), tx = bx + s * H, tz = bz + c * H;
    lo[0] = Math.min(bx, tx) - wx; hi[0] = Math.max(bx, tx) + wx; lo[1] = by - R; hi[1] = by + R; lo[2] = Math.min(bz, tz) - wz; hi[2] = Math.max(bz, tz) + wz;
    for (let k = 0; k < 3; k++) if (hi[k] <= this.org[k] || lo[k] >= this.max[k]) return false;
    const test = tag < 0, square = Math.abs(s) < 1e-9 || Math.abs(c) < 1e-9;
    let any = false;
    for (const f of this.fams) {
      const { d, a, b, na, nb } = f;
      // Along-axis component of this ray direction.
      const da = d === 0 ? s : d === 2 ? c : 0, dx = d === 0 ? c : d === 2 ? -s : 0;
      // For a test the rays along the tool axis are enough; a tilted tool needs all three.
      if (test && square && Math.abs(da) < 0.5) continue;
      const ha = this.h[a], hb = this.h[b], oa = this.org[a] + ha / 2, ob = this.org[b] + hb / 2;
      const i0 = Math.max(0, Math.ceil((lo[a] - oa) / ha)), i1 = Math.min(na - 1, Math.floor((hi[a] - oa) / ha));
      const k0 = Math.max(0, Math.ceil((lo[b] - ob) / hb)), k1 = Math.min(nb - 1, Math.floor((hi[b] - ob) / hb));
      const bd = d === 0 ? bx : d === 1 ? by : bz, L = lo[d], G = hi[d];
      for (let k = k0; k <= k1; k++) {
        const vb = ob + k * hb;
        for (let i = i0; i <= i1; i++) {
          const r = i + k * na, cnt = f.cnt[r];
          if (!cnt) continue;
          const st = f.start[r];
          if (f.pos[st] >= G || f.pos[st + cnt * 2 - 1] <= L) continue;
          const va = oa + i * ha;
          // Offset from the body base with the along-ray coordinate taken at the base (t = 0 there).
          const X = d === 0 ? 0 : va - bx, Y = d === 0 ? va - by : d === 1 ? 0 : vb - by, Z = d === 2 ? 0 : vb - bz;
          const lx = c * X - s * Z, lz = s * X + c * Z;
          let e0: number, e1: number;
          if (square) {
            if (Math.abs(da) > 0.5) {
              const q = Math.sqrt(lx * lx + Y * Y);
              if (q >= R) continue;
              const z = heightAt(B, q);
              if (z >= H) continue;
              if (da > 0) { e0 = z; e1 = H; } else { e0 = -H; e1 = -z; }
            } else {
              if (lz <= 0 || lz >= H) continue;
              const q = radiusAt(B, lz), o = d === 1 ? lx : Y, w = q * q - o * o;
              if (w <= 0) continue;
              e1 = Math.sqrt(w); e0 = -e1;
            }
          } else if (d === 1) {
            if (lz <= 0 || lz >= H) continue;
            const q = radiusAt(B, lz), w = q * q - lx * lx;
            if (w <= 0) continue;
            e1 = Math.sqrt(w); e0 = -e1;
          } else {
            if (Math.abs(Y) >= R || !this.tilted(B, lx, Y, lz, dx, da)) continue;
            e0 = this.t0; e1 = this.t1;
          }
          e0 += bd; e1 += bd;
          if (test) {
            for (let q = st; q < st + cnt * 2; q += 2) if (Math.min(e1, f.pos[q + 1]) - Math.max(e0, f.pos[q]) > eps) return true;
          } else if (this.subtract(f, r, e0, e1, B, tag, lx, Y, lz, dx, da, bd, p)) any = true;
        }
      }
    }
    if (any) this.touch(lo, hi);
    return any;
  }

  private slabs = new WeakMap<Body, Float64Array>();
  /** Entry and exit of a ray that is neither along nor across the axis: union over the body's cone frustums. */
  private tilted(B: Body, x0: number, y: number, z0: number, dx: number, dz: number): boolean {
    let S = this.slabs.get(B);
    if (!S) {
      const o = outline(B, 12).slice(0, -1), v: number[] = [];
      for (let i = 0; i + 1 < o.length; i++) if (o[i + 1][1] - o[i][1] > 1e-9) v.push(o[i][1], o[i + 1][1], o[i][0], (o[i + 1][0] - o[i][0]) / (o[i + 1][1] - o[i][1]));
      this.slabs.set(B, S = new Float64Array(v));
    }
    let lo = Infinity, hi = -Infinity;
    const add = (a: number, b: number) => { if (b > a) { if (a < lo) lo = a; if (b > hi) hi = b; } };
    for (let i = 0; i < S.length; i += 4) {
      let ta = (S[i] - z0) / dz, tb = (S[i + 1] - z0) / dz;
      if (ta > tb) { const q = ta; ta = tb; tb = q; }
      const m = S[i + 3], q = S[i + 2] + m * (z0 - S[i]);
      const a = dx * dx - m * m * dz * dz, b = x0 * dx - m * dz * q, c = x0 * x0 + y * y - q * q;
      if (Math.abs(a) < 1e-12) { if (Math.abs(b) < 1e-12) { if (c <= 0) add(ta, tb); } else if (b > 0) add(ta, Math.min(tb, -c / (2 * b))); else add(Math.max(ta, -c / (2 * b)), tb); continue; }
      const D = b * b - a * c;
      if (D <= 0) { if (a < 0) add(ta, tb); continue; }
      const w = Math.sqrt(D), r1 = Math.min((-b - w) / a, (-b + w) / a), r2 = Math.max((-b - w) / a, (-b + w) / a);
      if (a > 0) add(Math.max(ta, r1), Math.min(tb, r2)); else { add(ta, Math.min(tb, r1)); add(Math.max(ta, r2), tb); }
    }
    this.t0 = lo; this.t1 = hi;
    return hi > lo;
  }

  private subtract(f: Fam, r: number, e0: number, e1: number, B: Body, tag: number, lx: number, ly: number, lz: number, dx: number, da: number, bd: number, p: Pose): boolean {
    const st = f.start[r], n = f.cnt[r] * 2, P = f.pos, A = f.attr;
    let hit = false;
    for (let q = st; q < st + n; q += 2) if (P[q + 1] > e0 + EPS && P[q] < e1 - EPS) { hit = true; break; }
    if (!hit) return false;
    if (this.tmpP.length < n + 4) { this.tmpP = new Float32Array(n * 2 + 4); this.tmpA = new Uint32Array(n * 2 + 4); }
    const T = this.tmpP, U = this.tmpA;
    let m = 0;
    for (let q = st; q < st + n; q += 2) {
      const a = P[q], b = P[q + 1];
      if (b <= e0 + EPS || a >= e1 - EPS) { T[m] = a; U[m++] = A[q]; T[m] = b; U[m++] = A[q + 1]; continue; }
      if (e0 - a > EPS) { T[m] = a; U[m++] = A[q]; T[m] = e0; U[m++] = this.normal(f, B, tag, lx + dx * (e0 - bd), ly, lz + da * (e0 - bd), e0 - bd, p); }
      if (b - e1 > EPS) { T[m] = e1; U[m++] = this.normal(f, B, tag, lx + dx * (e1 - bd), ly, lz + da * (e1 - bd), e1 - bd, p); T[m] = b; U[m++] = A[q + 1]; }
    }
    let at = st;
    if (m / 2 > f.cap[r]) {
      const cap = Math.max(m / 2, f.cap[r] * 2);
      this.reserve(f, cap);
      at = f.start[r] = f.used; f.cap[r] = cap; f.used += cap * 2;
    }
    const P2 = f.pos, A2 = f.attr;
    for (let q = 0; q < m; q++) { P2[at + q] = T[q]; A2[at + q] = U[q]; }
    f.cnt[r] = m / 2;
    return true;
  }
  /** Tag plus the normal of the new surface: the reverse of the tool's own outward normal at that point. */
  private normal(f: Fam, B: Body, tag: number, x: number, y: number, z: number, t: number, p: Pose): number {
    if (f.d === 1) y = t;
    const r = Math.sqrt(x * x + y * y), e = 1e-5;
    let nr = 1, nz = 0;
    if (z >= B.H - e && Math.abs(f.d === 0 ? p.s : f.d === 2 ? p.c : 0) > e) { nr = 0; nz = 1; }
    else if (B.c > 0 && z < B.c) { if (r <= B.rf) { nr = 0; nz = -1; } else { nr = r - B.rf; nz = z - B.c; } }
    else if (z <= e && r < B.R - e) { nr = 0; nz = -1; }
    else if (B.k > 0 && r < B.R - e) { nr = B.k; nz = -1; }
    const l = Math.sqrt(nr * nr + nz * nz) || 1, u = r > 1e-9 ? nr / l / r : 0, X = x * u, Y = y * u, Z = nz / l;
    let wx = -(p.c * X + p.s * Z), wy = -Y, wz = p.s * X - p.c * Z;
    if (p.v) {
      // A swept surface is square to the travel. Dropping the small lean left by stepping makes walls shade smoothly.
      const q = wx * p.v[0] + wy * p.v[1] + wz * p.v[2];
      if (Math.abs(q) < p.lean!) { wx -= q * p.v[0]; wy -= q * p.v[1]; wz -= q * p.v[2]; const m = Math.sqrt(wx * wx + wy * wy + wz * wz); wx /= m; wy /= m; wz /= m; }
    }
    return packAttr(tag, wx, wy, wz);
  }

  private touch(lo: Vec3, hi: Vec3) {
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      // A vertex depends on nodes one cell away, so widen by two nodes.
      a[k] = Math.max(0, Math.floor(((lo[k] - this.org[k]) / this.h[k] - 1.5) / CHUNK));
      b[k] = Math.min(this.chunksPer[k] - 1, Math.floor(((hi[k] - this.org[k]) / this.h[k] + 2.5) / CHUNK));
    }
    for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) this.dirty[x + this.chunksPer[0] * (y + this.chunksPer[1] * z)] = 1;
  }
  /** Is the point inside, judged on the nearest Z ray? */
  inside(x: number, y: number, z: number): boolean {
    const f = this.fams[2], i = Math.floor((x - this.org[0]) / this.h[0]), k = Math.floor((y - this.org[1]) / this.h[1]);
    if (i < 0 || k < 0 || i >= f.na || k >= f.nb) return false;
    const r = i + k * f.na;
    for (let q = f.start[r], e = q + f.cnt[r] * 2; q < e; q += 2) if (z >= f.pos[q] && z <= f.pos[q + 1]) return true;
    return false;
  }
}
