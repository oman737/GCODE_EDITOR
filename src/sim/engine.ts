import { tipInTable, toolAngleRad } from '../core/kinematics';
import { bounds, type Tris } from '../core/mesh';
import { cutterBody, holderBodies, shankBody, shrink, toolProblems, type Body } from '../core/toolBody';
import { gaugeLength, PT, type MachineConfig, type Move, type Tool, type Vec3 } from '../core/types';
import { TriBvh } from './bvh';
import { Dexel, type Pose, type Snapshot } from './dexel';
import { surfaceVolume, type Shader } from './surface';

export const TAG_CRASH = 255;
export const MAX_RAYS = 6_000_000;
export type SimIssueType = 'Rapid through stock' | 'Spindle stopped in cut' | 'Shank hits stock' | 'Holder hits stock' | 'Tool hits fixture' | 'Holder hits fixture' | 'Tool hits table' | 'Holder hits table';
export interface SimIssue { type: SimIssueType; move: number }
export interface SimInput { stock: Tris; fixture: Tris | null; part: Tris | null; moves: Move[]; tools: Tool[]; machine: MachineConfig; resolution: number }
interface Rig {
  tag: number; length: number; cutter: Body; step: (lat: number, ax: number, L: number) => number;
  cutterTest: Body | null; shank: Body | null; holder: Body[]; reach: number; radius: number;
}
interface Cursor { move: number; tau: number }

export class SimEngine {
  readonly stock: Dexel;
  readonly fixture: Dexel | null = null;
  readonly stockVolume: number;
  readonly warnings: string[] = [];
  readonly issues: SimIssue[] = [];
  private part: Dexel | null = null;
  private partBvh: TriBvh | null = null;
  private partTris: Tris | null;
  private flagged = new Set<string>();
  private rigs = new Map<number, Rig>();
  cur: Cursor = { move: 0, tau: 0 };
  private snaps: { cur: Cursor; at: number; s: Snapshot }[] = [];
  private every: number;
  private nextSnap: number;
  private pretested = -1;
  private skin: number;

  constructor(private inp: SimInput) {
    const { resolution: res, tools, machine } = inp, b = bounds(inp.stock);
    if (!(res > 0)) throw new Error('The grid step must be above 0');
    const rays = Dexel.rayCount(b.min, b.max, res);
    if (rays > MAX_RAYS) throw new Error(`This stock needs ${(rays / 1e6).toFixed(1)} million rays at this grid step (limit ${MAX_RAYS / 1e6} million). Use a larger step`);
    this.stock = new Dexel(b.min, b.max, res);
    const open = this.stock.fill(inp.stock, 0);
    if (open > 0.001) this.warnings.push(`The stock STL is not closed on ${(open * 100).toFixed(1)}% of the grid; the stock may have holes or missing areas`);
    this.stockVolume = surfaceVolume(this.stock);
    if (inp.fixture) {
      const f = bounds(inp.fixture); let r = res;
      while (Dexel.rayCount(f.min, f.max, r) > MAX_RAYS / 2) r *= 1.25;
      this.fixture = new Dexel(f.min, f.max, r);
      if (this.fixture.fill(inp.fixture, 0) > 0.001) this.warnings.push('The fixture STL is not closed; collisions with it may be missed');
      if (r > res) this.warnings.push(`The fixture is large, so it is checked on a ${r.toFixed(2)} mm grid`);
    }
    this.partTris = inp.part;
    // Contact this shallow is treated as touching, not hitting.
    this.skin = 0.25 * res + 0.01;
    tools.forEach((t, i) => {
      const bad = toolProblems(t);
      if (!(t.diameter > 0) || !(t.fluteLength > 0)) { this.warnings.push(`T${t.num} cannot cut: ${bad[0]}`); return; }
      const cutter = cutterBody(t), sh = shankBody(t), hs = holderBodies(t, machine), tol = 0.04 * res;
      const pointed = cutter.k > 0 && cutter.rf < res;
      const lateral = Math.max(res * 0.1, Math.min(Math.sqrt(8 * cutter.R * tol), cutter.R * 0.5, pointed ? res * 0.5 : Infinity));
      const thin = (x: Body[]) => x.map(q => shrink(q, this.skin)).filter((q): q is Body => !!q);
      const all = [cutter, ...(sh ? [sh] : []), ...hs];
      this.rigs.set(t.num, {
        tag: Math.min(i + 1, 254), length: gaugeLength(t), cutter, cutterTest: shrink(cutter, this.skin), shank: sh && shrink(sh, this.skin), holder: thin(hs),
        reach: Math.max(...all.map(q => q.z0 + q.H)), radius: Math.max(...all.map(q => q.R)),
        // Longest step along a move that keeps ripples between tool positions well under the grid step.
        step: (lat, ax, L) => {
          let s = 5;
          if (lat > 1e-6) s = Math.min(s, lateral * L / lat);
          if (ax > 1e-6) { s = Math.min(s, cutter.H * 0.5 * L / ax); if (lat > 1e-6) s = Math.min(s, 0.2 * res * L / ax); }
          return Math.max(s, res * 0.05);
        },
      });
    });
    const total = inp.moves.length ? inp.moves[inp.moves.length - 1].t0 + inp.moves[inp.moves.length - 1].dt : 0;
    this.every = Math.max(1, total / 16); this.nextSnap = this.every;
    this.snaps.push({ cur: { move: 0, tau: 0 }, at: 0, s: this.stock.snapshot() });
  }
  get done() { return this.cur.move >= this.inp.moves.length; }
  get time() { const m = this.inp.moves[this.cur.move]; return m ? m.t0 + m.dt * this.cur.tau : Infinity; }

  /** Puts the stock back to a saved state at or before the target. Returns true if it had to. */
  rewindTo(move: number, tau: number): boolean {
    // The end of one move and the start of the next are the same place.
    if (tau >= 1) { move++; tau = 0; }
    const after = (a: Cursor) => a.move > move || (a.move === move && a.tau > tau + 1e-12);
    if (!after(this.cur)) return false;
    let i = this.snaps.length - 1;
    while (i > 0 && after(this.snaps[i].cur)) i--;
    this.stock.restore(this.snaps[i].s); this.cur = { ...this.snaps[i].cur }; this.pretested = -1;
    return true;
  }
  /** Cuts forward until the target or until `stop` says so. Returns true once the target is reached. */
  advance(move: number, tau: number, stop: () => boolean): boolean {
    const { moves } = this.inp;
    while (this.cur.move < moves.length && (this.cur.move < move || (this.cur.move === move && this.cur.tau < tau))) {
      const target = this.cur.move < move ? 1 : tau;
      if (!this.runMove(this.cur.move, target, stop)) return false;
      if (this.cur.tau >= 1) { this.cur = { move: this.cur.move + 1, tau: 0 }; this.saveMaybe(); }
      if (stop()) return this.cur.move > move || (this.cur.move === move && this.cur.tau >= tau);
    }
    return true;
  }
  private saveMaybe() {
    const t = this.time;
    if (!(t >= this.nextSnap) || t === Infinity) return;
    const top = this.snaps[this.snaps.length - 1].at;
    this.nextSnap = (Math.floor(t / this.every) + 1) * this.every;
    if (t <= top) return;
    const s = this.stock.snapshot();
    if (this.snaps.length * this.stock.bytes > 350e6 && this.snaps.length > 3) this.snaps = this.snaps.filter((_, i) => i % 2 === 0);
    this.snaps.push({ cur: { ...this.cur }, at: t, s });
  }
  private flag(type: SimIssueType, move: number) {
    const k = type + move;
    if (this.flagged.has(k)) return;
    this.flagged.add(k); this.issues.push({ type, move });
  }

  /** Walks one move from the cursor to tau. fn gets each tool position and may return true to stop. */
  private walk(mv: Move, rig: Rig, from: number, to: number, fn: (p: Pose, tau: number) => boolean | void): void {
    const P = mv.pts, mc = this.inp.machine;
    for (let i = 0; i + PT < P.length; i += PT) {
      const ta = P[i + 4], tb = P[i + PT + 4];
      if (tb <= from || ta >= to) continue;
      const span = tb - ta || 1, f0 = Math.max(0, (from - ta) / span), f1 = Math.min(1, (to - ta) / span);
      const g = (f: number) => ({ x: P[i] + (P[i + PT] - P[i]) * f, y: P[i + 1] + (P[i + PT + 1] - P[i + 1]) * f, z: P[i + 2] + (P[i + PT + 2] - P[i + 2]) * f, b: P[i + 3] + (P[i + PT + 3] - P[i + 3]) * f });
      const A = g(f0), B = g(f1), dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z, L = Math.hypot(dx, dy, dz), db = Math.abs(B.b - A.b) * Math.PI / 180;
      if (db < 1e-12 && this.clear(tipInTable(A, rig.length, mc), tipInTable(B, rig.length, mc), rig)) continue;
      let n = L > 1e-9 ? Math.ceil(L / rig.step(Math.hypot(dx, dy), Math.abs(dz), L)) : 1;
      if (db > 0) {
        const p = tipInTable(A, rig.length, mc), far = Math.hypot(p[0], p[2]) + rig.reach;
        n = Math.max(n, Math.ceil(db * far / (0.5 * this.inp.resolution)));
      }
      let v: Vec3 | undefined, lean = 0;
      if (db < 1e-12 && L > 1e-9) {
        const a = tipInTable(A, rig.length, mc), b = tipInTable(B, rig.length, mc);
        v = [(b[0] - a[0]) / L, (b[1] - a[1]) / L, (b[2] - a[2]) / L]; lean = Math.min(0.35, 0.02 + 0.65 * L / n / rig.cutter.R);
      }
      for (let k = 1; k <= n; k++) {
        const f = f0 + (f1 - f0) * k / n, q = g(f), t = tipInTable(q, rig.length, mc);
        let a = toolAngleRad(q.b, mc);
        a = Math.abs(a) < 1e-12 ? 0 : a;
        // Exact right angles keep the fast path exact.
        const quarter = Math.round(a / (Math.PI / 2)), exact = Math.abs(a - quarter * Math.PI / 2) < 1e-9, m = ((quarter % 4) + 4) % 4;
        const s = exact ? [0, 1, 0, -1][m] : Math.sin(a), c = exact ? [1, 0, -1, 0][m] : Math.cos(a);
        if (fn({ x: t[0], y: t[1], z: t[2], s, c, v, lean }, ta + span * f)) return;
      }
    }
  }
  /** True when the whole tool stays away from stock, fixture and table along a straight move. */
  private clear(a: Vec3, b: Vec3, r: Rig): boolean {
    const R = Math.max(r.reach, r.radius), lo = [0, 1, 2].map(k => Math.min(a[k], b[k]) - R), hi = [0, 1, 2].map(k => Math.max(a[k], b[k]) + R);
    const off = (min: Vec3, max: Vec3) => [0, 1, 2].some(k => hi[k] < min[k] || lo[k] > max[k]);
    const { table: t, type } = this.inp.machine, w = t.width / 2, d = t.depth / 2;
    return off(this.stock.org, this.stock.max) && (!this.fixture || off(this.fixture.org, this.fixture.max)) &&
      (type === 'VMC' ? off([-w, -d, -t.thickness], [w, d, 0]) : off([-w, -t.thickness, -d], [w, 0, d]));
  }

  private runMove(i: number, to: number, stop: () => boolean): boolean {
    const mv = this.inp.moves[i], rig = this.rigs.get(mv.tool), c = this.cur;
    if (!rig || (mv.kind !== 'rapid' && mv.kind !== 'feed')) { c.tau = to; return true; }
    const S = this.stock, F = this.fixture, danger: SimIssueType | null = mv.noCut ? null : mv.kind === 'rapid' ? 'Rapid through stock' : mv.spindle === 0 ? 'Spindle stopped in cut' : null;
    // Look over the whole move before anything is removed, so that the result does not depend on playback steps.
    if (danger && this.pretested !== i && !this.flagged.has(danger + i) && rig.cutterTest) {
      this.walk(mv, rig, c.tau, 1, p => { if (S.hits(rig.cutterTest!, p)) { this.flag(danger, i); return true; } });
    }
    this.pretested = i;
    const crash = danger !== null && this.flagged.has(danger + i), tag = crash ? TAG_CRASH : rig.tag;
    let n = 0, finished = true;
    const has = (t: SimIssueType) => this.flagged.has(t + i);
    this.walk(mv, rig, c.tau, to, (p, tau) => {
      if (!mv.noCut) {
        S.cut(rig.cutter, p, tag);
        if (rig.shank && !has('Shank hits stock') && S.hits(rig.shank, p)) this.flag('Shank hits stock', i);
        if (F && !has('Tool hits fixture') && ((rig.cutterTest && F.hits(rig.cutterTest, p)) || (rig.shank && F.hits(rig.shank, p)))) this.flag('Tool hits fixture', i);
        if (!has('Tool hits table') && (this.table(rig.cutterTest, p) || this.table(rig.shank, p))) this.flag('Tool hits table', i);
      }
      if (!has('Holder hits stock') && rig.holder.some(h => S.hits(h, p))) this.flag('Holder hits stock', i);
      if (F && !has('Holder hits fixture') && rig.holder.some(h => F.hits(h, p))) this.flag('Holder hits fixture', i);
      if (!has('Holder hits table') && rig.holder.some(h => this.table(h, p))) this.flag('Holder hits table', i);
      c.tau = tau;
      if ((++n & 7) === 0 && tau < to && stop()) { finished = false; return true; }
    });
    if (finished) c.tau = to;
    return finished;
  }
  /** Round body against the table slab. */
  private table(b: Body | null, p: Pose): boolean {
    if (!b) return false;
    const { type, table: t } = this.inp.machine, x = p.x + p.s * b.z0, z = p.z + p.c * b.z0, w = t.width / 2, d = t.depth / 2, tx = x + p.s * b.H, tz = z + p.c * b.H;
    if (type === 'VMC') {
      // Vertical tool: the flat underside or corner circle must be below the top and over the table.
      return z < 0 && z + b.H > -t.thickness && Math.hypot(x - Math.min(w, Math.max(-w, x)), p.y - Math.min(d, Math.max(-d, p.y))) < (b.rf || b.R);
    }
    if (p.y - b.R >= 0 || p.y + b.R <= -t.thickness) return false;
    // Horizontal tool: plan view of the part of the cylinder below table height, against the table rectangle (separating axes).
    const r = p.y >= 0 ? Math.sqrt(b.R * b.R - p.y * p.y) : b.R, ex = Math.abs(p.c) * r, ez = Math.abs(p.s) * r;
    if (Math.min(x, tx) - ex >= w || Math.max(x, tx) + ex <= -w || Math.min(z, tz) - ez >= d || Math.max(z, tz) + ez <= -d) return false;
    const along = x * p.s + z * p.c, side = x * p.c - z * p.s, ha = Math.abs(p.s) * w + Math.abs(p.c) * d, hs = Math.abs(p.c) * w + Math.abs(p.s) * d;
    return along < ha && along + b.H > -ha && Math.abs(side) < hs + r;
  }

  // ---------------------------------------------------------------- comparison
  compare(): { leftover: number; gouge: number; partVolume: number } {
    if (!this.partTris) throw new Error('No finished part is loaded');
    if (!this.part) {
      const p = this.part = new Dexel(this.stock.org, this.stock.max, this.inp.resolution);
      if (p.fill(this.partTris, 0) > 0.001) this.warnings.push('The part STL is not closed; the comparison may be wrong in places');
      const b = bounds(this.partTris);
      if ([0, 1, 2].some(k => b.min[k] < this.stock.org[k] - 0.01 || b.max[k] > this.stock.max[k] + 0.01)) this.warnings.push('The finished part sticks out of the stock; the outside portion is not compared');
      this.partBvh = new TriBvh(this.partTris);
    }
    // Differences of whole volumes, so that a skin thinner than the grid is still measured.
    const both = surfaceVolume(this.stock.intersection(this.part)), partVolume = surfaceVolume(this.part), left = surfaceVolume(this.stock);
    return { leftover: Math.max(0, left - both), gouge: Math.max(0, partVolume - both), partVolume };
  }
  /** Colours surface points by signed distance to the part, and records the extremes seen. */
  deviationShader(tol: number, seen: { left: number; gouge: number }): Shader {
    const bvh = this.partBvh!;
    const mix = (a: number[], b: number[], t: number, out: Uint8Array, at: number) => { for (let k = 0; k < 3; k++) out[at + k] = a[k] + (b[k] - a[k]) * t; };
    // Linear-light RGB.
    const OK = [10, 95, 36], L0 = [60, 120, 205], L1 = [2, 26, 120], G0 = [225, 70, 50], G1 = [160, 2, 2];
    return (_tag, x, y, z, out, at) => {
      const d = bvh.distance(x, y, z);
      if (d > seen.left) seen.left = d; if (-d > seen.gouge) seen.gouge = -d;
      const e = Math.abs(d), t = Math.min(1, Math.max(0, (e - tol) / (9 * tol)));
      if (e <= tol) mix(OK, OK, 0, out, at); else if (d > 0) mix(L0, L1, t, out, at); else mix(G0, G1, t, out, at);
    };
  }
}
