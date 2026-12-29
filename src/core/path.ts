import { tipInTable } from './kinematics';
import { gaugeLength, norm360, PT, type MachineConfig, type Move, type Pos, type Tool, type Vec3 } from './types';

export interface PathPoint { move: number; gauge: Pos; tip: Vec3; tau: number }

/** Toolpath of the real tool tip in the table frame, with lookups by time and line. */
export class PathGeometry {
  /** xyz per vertex, and index of the first vertex of each move (length moves+1). */
  readonly xyz: Float32Array;
  readonly first: Uint32Array;
  private lens = new Map<number, number>();

  constructor(readonly moves: Move[], tools: Tool[], readonly machine: MachineConfig) {
    for (const t of tools) this.lens.set(t.num, gaugeLength(t));
    this.first = new Uint32Array(moves.length + 1);
    let n = 0;
    moves.forEach((m, i) => { this.first[i] = n; n += m.pts.length / PT; });
    this.first[moves.length] = n;
    this.xyz = new Float32Array(n * 3);
    let o = 0;
    for (const m of moves) {
      const L = this.toolLength(m.tool);
      for (let i = 0; i < m.pts.length; i += PT) {
        const p = tipInTable({ x: m.pts[i], y: m.pts[i + 1], z: m.pts[i + 2], b: m.pts[i + 3] }, L, machine);
        this.xyz[o++] = p[0]; this.xyz[o++] = p[1]; this.xyz[o++] = p[2];
      }
    }
  }
  toolLength(num: number): number { return this.lens.get(num) ?? 0; }

  moveAt(t: number): number {
    let lo = 0, hi = this.moves.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.moves[mid].t0 <= t) lo = mid; else hi = mid - 1; }
    return lo;
  }
  at(t: number): PathPoint | null {
    if (!this.moves.length) return null;
    const i = this.moveAt(t), m = this.moves[i];
    return this.atTau(i, m.dt > 0 ? Math.min(1, Math.max(0, (t - m.t0) / m.dt)) : 1);
  }
  atTau(move: number, tau: number): PathPoint {
    const m = this.moves[move], p = m.pts;
    let i = 0;
    while (i + 2 * PT < p.length && p[i + PT + 4] < tau) i += PT;
    let gauge: Pos;
    if (p.length === PT) gauge = { x: p[0], y: p[1], z: p[2], b: p[3] };
    else {
      const a = p[i + 4], b = p[i + PT + 4], f = b > a ? Math.min(1, Math.max(0, (tau - a) / (b - a))) : 1;
      const l = (k: number) => p[i + k] + (p[i + PT + k] - p[i + k]) * f;
      gauge = { x: l(0), y: l(1), z: l(2), b: l(3) };
    }
    return { move, gauge, tau, tip: tipInTable(gauge, this.toolLength(m.tool), this.machine) };
  }
}

export interface Filter { tools: Set<number>; ops: Set<number>; wcs: Set<string>; bs: Set<number>; rapids: boolean; feeds: boolean }
/** B angle a move is filed under: where it ends, rounded to a thousandth of a degree. */
export const moveB = (m: Move) => norm360(Math.round(m.pts[m.pts.length - 2] * 1000) / 1000);
/** Sets hold what is hidden. */
export const visible = (m: Move, f: Filter) =>
  (m.kind === 'rapid' ? f.rapids : f.feeds) && !f.tools.has(m.tool) && !f.ops.has(m.op) && !f.wcs.has(m.wcs) && !f.bs.has(moveB(m));
