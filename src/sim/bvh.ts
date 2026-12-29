import { triNormal, type Tris } from '../core/mesh';

/** Closest-point queries on a triangle mesh, for the finished-part comparison. */
export class TriBvh {
  private order: Uint32Array;
  /** Per node: min xyz, max xyz. */
  private box: Float32Array;
  /** Per node: first child or first triangle, and triangle count (0 = inner). */
  private link: Uint32Array; private cnt: Uint32Array;
  private n = 1;
  private nor: Float32Array;
  constructor(private t: Tris) {
    // Zero-area triangles have no usable normal and lie on their neighbours anyway.
    const good: number[] = [];
    for (let o = 0; o < t.length; o += 9) { const n = triNormal(t, o); if (n[0] || n[1] || n[2]) for (let k = 0; k < 9; k++) good.push(t[o + k]); }
    this.t = t = new Float32Array(good);
    const m = t.length / 9, cen = new Float32Array(m * 3);
    this.nor = new Float32Array(m * 3);
    for (let i = 0; i < m; i++) { for (let k = 0; k < 3; k++) cen[i * 3 + k] = (t[i * 9 + k] + t[i * 9 + 3 + k] + t[i * 9 + 6 + k]) / 3; this.nor.set(triNormal(t, i * 9), i * 3); }
    this.order = Uint32Array.from({ length: m }, (_, i) => i);
    this.box = new Float32Array(m * 12 + 12); this.link = new Uint32Array(m * 2 + 2); this.cnt = new Uint32Array(m * 2 + 2);
    const stack: [number, number, number][] = [[0, 0, m]];
    while (stack.length) {
      const [node, a, b] = stack.pop()!, B = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], c = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = a; i < b; i++) for (let k = 0; k < 3; k++) {
        const T = this.order[i], q = cen[T * 3 + k];
        c[k] = Math.min(c[k], q); c[k + 3] = Math.max(c[k + 3], q);
        for (let v = 0; v < 9; v += 3) { const w = t[T * 9 + v + k]; B[k] = Math.min(B[k], w); B[k + 3] = Math.max(B[k + 3], w); }
      }
      this.box.set(B, node * 6);
      const e = [c[3] - c[0], c[4] - c[1], c[5] - c[2]], ax = e[0] > e[1] ? (e[0] > e[2] ? 0 : 2) : e[1] > e[2] ? 1 : 2;
      if (b - a <= 4 || !(e[ax] > 0)) { this.link[node] = a; this.cnt[node] = b - a; continue; }
      this.order.subarray(a, b).sort((x, y) => cen[x * 3 + ax] - cen[y * 3 + ax]);
      const mid = (a + b) >> 1, l = this.n; this.n += 2;
      this.link[node] = l; this.cnt[node] = 0;
      stack.push([l, a, mid], [l + 1, mid, b]);
    }
  }
  private near = [0, 0, 0];
  /** Signed distance to the mesh: positive outside. */
  distance(x: number, y: number, z: number): number {
    const { box, t } = this;
    const bd = (n: number) => { let d = 0; const p = [x, y, z]; for (let k = 0; k < 3; k++) { const v = Math.max(box[n * 6 + k] - p[k], 0, p[k] - box[n * 6 + 3 + k]); d += v * v; } return d; };
    let best = Infinity, face = -1, sign = 1;
    const stack = [0];
    while (stack.length) {
      const n = stack.pop()!;
      if (bd(n) > best + 1e-9) continue;
      if (this.cnt[n]) {
        for (let i = this.link[n]; i < this.link[n] + this.cnt[n]; i++) {
          const T = this.order[i], d = this.closest(t, T * 9, x, y, z), dx = x - this.near[0], dy = y - this.near[1], dz = z - this.near[2];
          if (d > best + 1e-9) continue;
          const l = Math.sqrt(d) || 1, f = (dx * this.nor[T * 3] + dy * this.nor[T * 3 + 1] + dz * this.nor[T * 3 + 2]) / l;
          // On a shared edge the triangle faced most squarely decides the side.
          if (d < best - 1e-9 || Math.abs(f) > face) { face = Math.abs(f); sign = f >= 0 ? 1 : -1; }
          best = Math.min(best, d);
        }
      } else { const l = this.link[n], a = bd(l), b = bd(l + 1); if (a < b) stack.push(l + 1, l); else stack.push(l, l + 1); }
    }
    return sign * Math.sqrt(best);
  }
  /** Squared distance; leaves the closest point in `near` (Ericson, Real-Time Collision Detection 5.1.5). */
  private closest(t: Tris, o: number, x: number, y: number, z: number): number {
    const ax = t[o], ay = t[o + 1], az = t[o + 2], abx = t[o + 3] - ax, aby = t[o + 4] - ay, abz = t[o + 5] - az, acx = t[o + 6] - ax, acy = t[o + 7] - ay, acz = t[o + 8] - az;
    const px = x - ax, py = y - ay, pz = z - az;
    const d1 = abx * px + aby * py + abz * pz, d2 = acx * px + acy * py + acz * pz;
    const bb = abx * abx + aby * aby + abz * abz, bc = abx * acx + aby * acy + abz * acz, cc = acx * acx + acy * acy + acz * acz;
    const d3 = d1 - bb, d4 = d2 - bc, d5 = d1 - bc, d6 = d2 - cc;
    let v = 0, w = 0;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d1 <= 0 && d2 <= 0) { /* corner a */ }
    else if (d3 >= 0 && d4 <= d3) v = 1;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
    else if (d6 >= 0 && d5 <= d6) w = 1;
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6);
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); v = 1 - w; }
    else { const s = 1 / (va + vb + vc); v = vb * s; w = vc * s; }
    const nx = this.near[0] = ax + abx * v + acx * w, ny = this.near[1] = ay + aby * v + acy * w, nz = this.near[2] = az + abz * v + acz * w;
    return (x - nx) ** 2 + (y - ny) ** 2 + (z - nz) ** 2;
  }
}
