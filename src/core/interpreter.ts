import { compensate, PLANE_AXES, type ArcData, type Item, type LinAxis, type Plane } from './comp';
import { lexLine, type Block } from './lexer';
import type { AxisName, Diagnostic, MachineConfig, Move, OffsetTable, Operation, Pos, ProgramResult, Severity, SourceFile, Tool } from './types';
import { hValue, dValue } from './types';

/** One executed block, as seen by the program transformer. */
export interface TraceBlock { file: number; line: number; gs: number[]; w: Map<string, { value: number; hasDot: boolean }>; inc: boolean; inch: boolean; plane: Plane; motion: number; cycle: boolean; wcs: string }
export interface InterpreterInput {
  onBlock?: (b: TraceBlock) => void;
  files: SourceFile[];
  machine: MachineConfig;
  offsets: OffsetTable;
  tools: Tool[];
  /** View-only reading: H, D and machine positions are not needed and not drawn. */
  simple?: boolean;
  /** Safety stops so that a looping program cannot hang the app. */
  maxBlocks?: number;
}
type Meta = Pick<Move, 'file' | 'line' | 'tool' | 'wcs' | 'op' | 'feed' | 'rpm' | 'spindle' | 'noCut' | 'unverified'>;
type Words = Map<string, { value: number; hasDot: boolean }>;
const LIN: LinAxis[] = ['x', 'y', 'z'];
const AXES: AxisName[] = ['x', 'y', 'z', 'b'];
const D2R = Math.PI / 180;
/** Largest deviation of a drawn/simulated chord from the true arc. */
const CHORD_TOL = 0.004;

const MOTION = new Set([0, 1, 2, 3]);
const CYCLES = new Set([73, 74, 76, 81, 82, 83, 84, 85, 86, 87, 88, 89]);
const SUPPORTED = new Set([0, 1, 2, 3, 4, 17, 18, 19, 20, 21, 28, 30, 40, 41, 42, 43, 44, 49, 52, 53, 54, 55, 56, 57, 58, 59, 54.1,
  68, 69, 73, 74, 76, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 94, 95, 98, 99]);
/** Cancels of modes this app never enters, so they are correct as no-ops. */
const HARMLESS = new Set([15, 50, 50.1, 13.1, 113, 67, 97, 64]);
/** Recognised, positions unaffected, but the dynamic effect is not modelled. */
const ACK: Record<string, string> = {
  9: 'exact stop', 61: 'exact stop mode', 62: 'automatic corner override', 63: 'tapping mode', 5.1: 'look-ahead / smoothing', 8: 'look-ahead',
};
/** Unsupported modal codes: everything after them is untrustworthy until one of the listed codes. */
const MODAL_TAINT: Record<string, number[]> = {
  16: [15], 51: [50], 51.1: [50.1], 7.1: [], 107: [], 12.1: [13.1, 113], 112: [13.1, 113], 43.1: [49], 43.4: [49], 43.5: [49], 43.7: [49],
  45: [], 46: [], 47: [], 48: [], 54.2: [], 54.4: [], 66: [67], 66.1: [67], 68.2: [69], 68.3: [69], 68.4: [69], 93: [94, 95], 96: [97], 10: [], 92.1: [], 5: [],
};

interface Frame { file: number; line: number; prog: number; repeats: number; start: number }
interface Prog { o: number | null; file: number; start: number; end: number }
interface Cycle { g: number; z: number; r: number; q: number | null; p: number; f: number }

export function interpret(input: InterpreterInput): ProgramResult { return new Interpreter(input).run(); }

class Interpreter {
  private mc: MachineConfig;
  private tools = new Map<number, Tool>();
  private lines: string[][];
  private progs: Prog[] = [];
  private diags: Diagnostic[] = [];
  private seen = new Set<string>();
  private moves: Move[] = [];
  private ops: Operation[] = [];

  private file = 0; private line = 0; private prog = 0;
  private stack: Frame[] = [];
  private done = false;

  // modal state
  private motion = 0;
  private plane: Plane = 17;
  private inch: boolean;
  private inc = false;
  private feedPerRev = false;
  private retractR = false;
  private feedWord = 0;
  private rpm = 0;
  private unitsSet = false;
  /** Simple reading: axes that have been given a program position so far. */
  private placed = new Set<AxisName>(); private placing = new Set<AxisName>();
  private spindle: -1 | 0 | 1 = 0;
  private tool = 0; private nextTool: number | null = null;
  private wcs = 'G54';
  private lenOff = 0;
  private g52: Pos = zero(); private g92: Pos = zero();
  private rot: { cu: number; cv: number; a: number; plane: Plane } | null = null;
  private cycle: Cycle | null = null;
  private initialZ = 0;
  private noCut = false;

  /** Programmed machine position, and actual position including cutter compensation. */
  private mu: Pos; private m: Pos;
  private p: Pos = zero();
  private comp: { side: 1 | -1; r: number; items: Item<Meta>[]; start: Pos; cancelling: boolean; plane: Plane; idle: number } | null = null;

  private taints = new Map<string, number[]>();
  private unknown = new Set<AxisName>();
  private pendingComment = ''; private opDirty = true; private op = -1;
  private noDot: { n: number; file: number; line: number; text: string } | null = null;
  private time = 0;

  constructor(private input: InterpreterInput) {
    this.mc = input.machine;
    for (const t of input.tools) this.tools.set(t.num, t);
    this.lines = input.files.map(f => f.text.split(/\r\n|\n|\r/));
    this.inch = this.mc.powerOnUnits === 'inch';
    this.tool = this.mc.startTool; this.spindle = this.mc.startSpindle ? 1 : 0;
    this.mu = { ...this.mc.home }; this.m = { ...this.mc.home };
  }

  private diag(severity: Severity, code: string, message: string, at?: { file: number; line: number }) {
    const file = at?.file ?? this.file, line = at?.line ?? this.line + 1;
    const key = `${file}:${line}:${code}:${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.diags.push({ severity, code, message, file, line });
  }

  // ---------------------------------------------------------------- program index
  private index() {
    this.lines.forEach((ls, file) => {
      let cur: Prog | null = null;
      ls.forEach((raw, i) => {
        if (!/^\s*(?:\/\d?\s*)?(?:N\s*\d+\s*)?[O:]/i.test(raw)) return;
        const w = lexLine(raw).words.find(w => w.letter === 'O');
        if (!w) return;
        if (cur) cur.end = i;
        else if (ls.slice(0, i).some(l => lexLine(l).words.length)) this.progs.push({ o: null, file, start: 0, end: i });
        if (this.progs.some(p => p.o === w.value)) this.diag('error', 'O', `Program O${w.value} is defined more than once; the first one is used`, { file, line: i + 1 });
        cur = { o: w.value, file, start: i, end: ls.length };
        this.progs.push(cur);
      });
      if (!cur) {
        const m = /^O?(\d{1,8})(?:\.\w+)?$/i.exec(this.input.files[file].name);
        this.progs.push({ o: m ? +m[1] : null, file, start: 0, end: ls.length });
        if (file > 0) this.diag(m ? 'info' : 'warning', 'O', m ? `No O number in this file; it is known as O${+m[1]} from its file name` : 'No O number in this file, so M98 cannot call it', { file, line: 1 });
      }
    });
  }

  run(): ProgramResult {
    this.index();
    this.p = this.toProg(this.mu);
    if (this.progs.length) {
      this.file = this.progs[0].file; this.line = this.progs[0].start; this.prog = 0;
      let n = 0;
      const max = this.input.maxBlocks ?? 3_000_000;
      while (!this.done) {
        if (this.line >= this.progs[this.prog].end) {
          if (this.stack.length) this.diag('error', 'M99', 'Subprogram ends without M99; the simulation stops here', { file: this.file, line: this.line });
          else this.diag('warning', 'M30', 'Program ends without M30 or M02', { file: this.file, line: Math.max(1, this.line) });
          break;
        }
        if (++n > max) { this.diag('error', 'LIMIT', `Stopped after ${max} blocks (endless loop?)`); break; }
        const at = this.line;
        const jump = this.block(lexLine(this.lines[this.file][at]));
        if (!jump) this.line = at + 1;
      }
      if (this.comp) this.flushComp(false, 'Program ended');
    }
    const cuts = this.moves.filter(m => m.kind === 'feed' && !m.noCut), at = (m: Move) => ({ file: m.file, line: m.line });
    if (this.input.simple) { /* set-up is not the point here */ }
    else if (this.moves.length && !this.unitsSet) this.diag('warning', 'UNITS', `The program never sets G20 or G21. It is read in ${this.inch ? 'inches' : 'millimetres'} (Setup > Control > Units at power-on)`, at(this.moves[0]));
    const bare = cuts.find(m => m.tool === 0);
    if (bare && !this.input.simple) this.diag('warning', 'TOOL', 'Cutting with no T and M6 before it, so nothing can be cut or checked. Choose the tool in Setup > At program start', at(bare));
    const still = cuts.find(m => m.spindle === 0);
    if (still && !this.input.simple) this.diag('warning', 'SPINDLE', 'Feed move with the spindle stopped: no M3 or M4 before it. If it is already turning when this program starts, say so in Setup > At program start', at(still));
    if (this.noDot) {
      const { n, file, line, text } = this.noDot;
      this.diag('warning', 'DECIMAL', `${n} value(s) have no decimal point, first here: ${text}. Read as ${this.mc.noDecimal === 'units' ? 'whole mm / inch / degrees' : 'least increments (0.001 mm, 0.0001 in, 0.001 deg)'}; check this matches your control (Setup > Control)`, { file, line });
    }
    this.diags.sort((a, b) => a.file - b.file || a.line - b.line);
    return { moves: this.moves, diagnostics: this.diags, operations: this.ops, totalTime: this.time, units: this.inch ? 'inch' : 'mm' };
  }

  // ---------------------------------------------------------------- coordinates
  private offset(ax: AxisName): number {
    return (this.input.offsets[this.wcs]?.[ax] ?? 0) + (this.input.offsets.EXT?.[ax] ?? 0) + this.g52[ax] + this.g92[ax] + (ax === 'z' ? this.lenOff : 0);
  }
  private toMachine(p: Pos): Pos {
    const q = { ...p };
    if (this.rot) {
      const [U, V] = PLANE_AXES[this.rot.plane], { cu, cv, a } = this.rot, c = Math.cos(a), s = Math.sin(a), u = p[U] - cu, v = p[V] - cv;
      q[U] = cu + c * u - s * v; q[V] = cv + s * u + c * v;
    }
    for (const ax of AXES) q[ax] += this.offset(ax);
    return q;
  }
  private toProg(m: Pos): Pos {
    const q = { ...m };
    for (const ax of AXES) q[ax] -= this.offset(ax);
    if (this.rot) {
      const [U, V] = PLANE_AXES[this.rot.plane], { cu, cv, a } = this.rot, c = Math.cos(a), s = Math.sin(a), u = q[U] - cu, v = q[V] - cv;
      q[U] = cu + c * u + s * v; q[V] = cv - s * u + c * v;
    }
    return q;
  }
  private resync() { this.p = this.toProg(this.mu); }

  private feedMm(): number { return this.feedPerRev ? this.feedWord * this.rpm : this.feedWord; }

  private meta(): Meta {
    if (this.opDirty || this.op < 0) {
      const name = this.pendingComment || (this.tool ? `T${this.tool}` : 'Start');
      this.op = this.ops.length;
      this.ops.push({ id: this.op, name, tool: this.tool });
      this.opDirty = false; this.pendingComment = '';
    }
    return {
      file: this.file, line: this.line + 1, tool: this.tool, wcs: this.wcs, op: this.op, feed: this.feedMm(), rpm: this.rpm,
      spindle: this.spindle, noCut: this.noCut, unverified: this.taints.size > 0 || this.unknown.size > 0,
    };
  }

  // ---------------------------------------------------------------- motion output
  private send(it: Item<Meta>) {
    if (!this.comp) { this.emit(it); this.mu = { ...it.to }; return; }
    const c = this.comp, [U, V] = PLANE_AXES[c.plane];
    const planar = it.k === 'arc' || Math.hypot(it.to[U] - this.mu[U], it.to[V] - this.mu[V]) > 1e-9;
    if (it.k === 'arc' && it.arc!.plane !== c.plane) this.diag('error', 'G41', 'Arc plane differs from the cutter compensation plane');
    if (planar) c.idle = 0;
    else if (++c.idle === 2) this.diag('warning', 'G41', 'Two or more blocks in a row without movement in the compensation plane: many controls lose look-ahead here and overcut. The simulation assumes full look-ahead');
    const first = !c.items.some((_, i) => this.isPlanar(c, i));
    if (it.k === 'arc' && (first || c.cancelling)) {
      this.diag('error', 'G41', first ? 'Cutter compensation cannot start on an arc (alarm 034)' : 'Cutter compensation cannot be cancelled on an arc (alarm 034)');
    }
    c.items.push(it);
    this.mu = { ...it.to };
    if (planar && c.cancelling) { this.comp = c; this.flushComp(true); }
  }
  private isPlanar(c: NonNullable<Interpreter['comp']>, i: number): boolean {
    if (c.items[i].k === 'arc') return true;
    const a = i ? c.items[i - 1].to : c.start, b = c.items[i].to, [U, V] = PLANE_AXES[c.plane];
    return Math.hypot(b[U] - a[U], b[V] - a[V]) > 1e-9;
  }
  /** cancel=true: the last buffered in-plane line is the G40 move. Otherwise comp was still active at a barrier. */
  private flushComp(cancel: boolean, why = '') {
    const c = this.comp;
    if (!c) return;
    this.comp = null;
    if (!cancel && !c.cancelling && why) this.diag('error', 'G40', `${why} while cutter compensation is active. The simulation cancels it here; a real control may behave differently`);
    const out = compensate(c.items, c.start, c.side, c.r, c.plane, cancel);
    for (const p of out.problems) this.diag('error', 'COMP', p.message, p.meta);
    const bad = new Set(out.problems.map(p => p.meta));
    for (const it of out.items) this.emit(bad.has(it.meta) ? { ...it, meta: { ...it.meta, unverified: true } } : it);
    this.mu = { ...this.m };
    this.resync();
  }

  private emit(it: Item<Meta>) {
    const from = this.m, to = it.to;
    const pts: number[] = [from.x, from.y, from.z, from.b, 0];
    let dt = 0, length = 0;
    const db = to.b - from.b;
    if (it.k === 'dwell' || it.k === 'toolchange') dt = it.sec ?? 0;
    else if (it.k === 'arc') {
      const c = it.arc!, [U, V, W] = PLANE_AXES[c.plane];
      const a0 = Math.atan2(from[V] - c.cv, from[U] - c.cu), r0 = Math.hypot(from[V] - c.cv, from[U] - c.cu), r1 = Math.hypot(to[V] - c.cv, to[U] - c.cu);
      const R = Math.max(r0, r1), step = Math.min(Math.PI / 12, 2 * Math.acos(Math.max(0, 1 - CHORD_TOL / Math.max(R, CHORD_TOL))) || 0.3);
      const n = Math.max(1, Math.ceil(c.sweep / step));
      for (let i = 1; i <= n; i++) {
        const t = i / n, a = a0 + c.dir * c.sweep * t, r = r0 + (r1 - r0) * t;
        const q = i === n ? { ...to } : { ...to, [U]: c.cu + r * Math.cos(a), [V]: c.cv + r * Math.sin(a), [W]: from[W] + (to[W] - from[W]) * t };
        pts.push(q.x, q.y, q.z, q.b, t);
      }
      length = Math.hypot(c.sweep * (r0 + r1) / 2, to[W] - from[W]);
      dt = it.meta.feed > 0 ? length / it.meta.feed * 60 : 0;
    } else {
      const d = AXES.map(a => to[a] - from[a]);
      length = Math.hypot(d[0], d[1], d[2]);
      if (length < 1e-9 && Math.abs(db) < 1e-9) return;
      if (it.rapid) {
        const T = AXES.map((a, i) => Math.abs(d[i]) / Math.max(1e-6, this.mc.rapid[a]) * 60);
        dt = Math.max(...T);
        const stops = this.mc.rapidPath === 'linear' ? [dt] : [...new Set(T.filter(t => t > 1e-9))].sort((a, b) => a - b);
        let prev = [from.x, from.y, from.z, from.b], pt = 0;
        for (const s of stops) {
          const q = this.mc.rapidPath === 'linear' ? AXES.map(a => to[a]) : AXES.map((a, i) => s >= T[i] - 1e-12 ? to[a] : from[a] + d[i] * s / T[i]);
          addLeg(pts, prev, q, pt / dt, s / dt); prev = q; pt = s;
        }
      } else {
        // Fanuc treats degrees as length units when B moves under feed.
        const u = this.inch ? 25.4 : 1;
        const eff = Math.hypot(length / u, db) * u;
        dt = it.meta.feed > 0 ? eff / it.meta.feed * 60 : 0;
        addLeg(pts, [from.x, from.y, from.z, from.b], AXES.map(a => to[a]), 0, 1);
      }
    }
    const kind = it.k === 'dwell' || it.k === 'toolchange' ? it.k : it.rapid ? 'rapid' : 'feed';
    this.moves.push({ ...it.meta, kind, pts, t0: this.time, dt, length });
    this.time += dt;
    this.m = { ...to };
  }

  private lineTo(p: Pos, rapid: boolean) {
    this.p = { ...p };
    const wayIn = this.input.simple && rapid && !this.comp && this.placed.size < 3;
    for (const a of this.placing) this.placed.add(a);
    this.placing.clear();
    // The way in from an unknown start position is not drawn.
    if (wayIn) { this.mu = this.toMachine(p); this.m = { ...this.mu }; return; }
    this.send({ k: 'line', to: this.toMachine(p), rapid, meta: this.meta() });
  }
  private machineTo(to: Pos, rapid: boolean) {
    if (this.input.simple) to = { ...this.mu, b: to.b };
    this.send({ k: 'line', to, rapid, meta: this.meta() }); }
  private dwell(sec: number) { if (sec > 0) this.send({ k: 'dwell', to: { ...this.mu }, rapid: false, sec, meta: this.meta() }); }

  // ---------------------------------------------------------------- blocks
  /** Returns true when it changed the program position itself. */
  private block(b: Block): boolean {
    if (b.skip && this.mc.blockSkip) { this.diag('info', '/', 'Block skipped (block skip is on in Setup)'); return false; }
    if (b.words.length === 0 && b.comments.length && !b.macro) {
      const c = b.comments.find(c => c);
      if (c) { this.pendingComment = c; this.opDirty = true; }
    }
    for (const p of b.problems) this.diag('error', 'SYNTAX', p);
    if (b.macro !== null) {
      this.diag('unsupported', 'MACRO', `Custom macro statement is not supported; the block was not executed: ${b.macro}`);
      this.taints.set('macro', []);
      return false;
    }
    const w: Words = new Map();
    const gs: number[] = [], ms: number[] = [];
    for (const x of b.words) {
      if (x.letter === 'G') gs.push(Math.round(x.value * 10) / 10);
      else if (x.letter === 'M') ms.push(x.value);
      else if (x.letter !== 'N') {
        if (w.has(x.letter)) this.diag('warning', 'SYNTAX', `Address ${x.letter} appears twice; the last value is used`);
        w.set(x.letter, x);
      }
    }
    const skip = (reason: string, sev: Severity, code: string) => {
      this.diag(sev, code, `${reason}. The block was not executed`);
      for (const a of AXES) if (w.has(a.toUpperCase())) this.unknown.add(a);
      return false;
    };
    if (b.problems.length && !b.tape) return skip('Unreadable text in this block', 'error', 'SYNTAX');

    for (const [k, cancels] of this.taints) if (cancels.some(c => gs.includes(c))) this.taints.delete(k);
    const bad = gs.filter(g => !SUPPORTED.has(g) && !HARMLESS.has(g) && !(g in ACK));
    if (bad.length) {
      for (const g of bad) {
        const macro = g === 65 || g === 66 || g === 66.1;
        this.diag('unsupported', `G${g}`, `G${g} is not supported${macro ? ' (custom macro call)' : ''}; the whole block was not executed`);
        if (g in MODAL_TAINT) this.taints.set(`G${g}`, MODAL_TAINT[g]);
        if (macro) this.taints.set('macro', []);
      }
      for (const a of AXES) if (w.has(a.toUpperCase())) this.unknown.add(a);
      return false;
    }
    for (const g of gs) if (g in ACK) this.diag('warning', `G${g}`, `G${g} (${ACK[g]}) is recognised but its effect on corners and timing is not simulated`);
    for (const l of ['A', 'C', 'U', 'V', 'W', 'E']) if (w.has(l)) {
      if (l === 'U' && gs.includes(4)) continue;
      return skip(`Address ${l} is not supported`, 'unsupported', l);
    }
    if (w.has('B') && this.mc.type === 'VMC') return skip('B word, but the machine is set up as a VMC with no B axis', 'unsupported', 'B');
    if (w.has('O') && b.words.some(x => x.letter !== 'O' && x.letter !== 'N')) this.diag('info', 'O', 'Other words on the O line are executed as part of the program');

    // --- modal codes
    const has = (g: number) => gs.includes(g);
    if (has(20) && has(21)) return skip('G20 and G21 in one block', 'error', 'G20');
    if (has(20) || has(21)) this.unitsSet = true;
    if (has(20)) this.inch = true;
    if (has(21)) this.inch = false;
    if (has(90)) this.inc = false;
    if (has(91)) this.inc = true;
    if (has(94)) this.feedPerRev = false;
    if (has(95)) this.feedPerRev = true;
    if (has(98)) this.retractR = false;
    if (has(99)) this.retractR = true;
    const dim = (l: string): number | undefined => {
      const x = w.get(l);
      if (!x) return undefined;
      const rotary = l === 'B';
      let v = x.value;
      if (!x.hasDot && v !== 0) {
        if (this.noDot) this.noDot.n++; else this.noDot = { n: 1, file: this.file, line: this.line + 1, text: l + v };
        if (this.mc.noDecimal === 'increment') v *= rotary || !this.inch ? 0.001 : 0.0001;
      }
      return rotary || !this.inch ? v : v * 25.4;
    };
    if (w.has('S')) this.rpm = Math.abs(w.get('S')!.value);
    if (w.has('F')) {
      const x = w.get('F')!;
      let f = x.value;
      if (!x.hasDot && this.mc.noDecimal === 'increment') f *= this.feedPerRev ? (this.inch ? 0.0001 : 0.01) : (this.inch ? 0.01 : 1);
      this.feedWord = this.inch ? f * 25.4 : f;
    }
    if (w.has('T')) this.nextTool = w.get('T')!.value;
    for (const g of [17, 18, 19] as Plane[]) if (has(g) && g !== this.plane) {
      if (this.comp) this.flushComp(false, 'Plane changed');
      if (this.rot) this.diag('error', `G${g}`, 'Plane changed while G68 rotation is active');
      this.plane = g;
    }
    if (ms.includes(3)) this.spindle = 1;
    if (ms.includes(4)) this.spindle = -1;
    const axisWords = ['X', 'Y', 'Z', 'B'].some(l => w.has(l));
    if (ms.includes(6)) {
      if (axisWords) this.diag('warning', 'M6', 'Axis move in an M6 block: the simulation changes the tool first, then moves');
      this.toolChange();
    }

    // --- group 01 and cycles
    const g01 = gs.filter(g => MOTION.has(g) || CYCLES.has(g) || g === 80);
    if (g01.length > 1 && !(g01.length === 2 && g01.includes(80))) this.diag('warning', 'G', `Several motion codes in one block (${g01.map(g => 'G' + g).join(' ')}); the last one is used`);
    let newCycle = false;
    for (const g of g01) {
      if (MOTION.has(g)) { this.motion = g; this.cycle = null; }
      else if (g === 80) this.cycle = null;
      else newCycle = true;
    }
    const cyc = g01.filter(g => CYCLES.has(g)).pop();

    this.input.onBlock?.({ file: this.file, line: this.line, gs, w, inc: this.inc, inch: this.inch, plane: this.plane, motion: this.motion, cycle: cyc !== undefined || this.cycle !== null, wcs: this.wcs });

    // --- offsets that take effect before motion
    if (has(49)) { this.lenOff = 0; this.resync(); }
    if (has(43) || has(44)) {
      const h = w.get('H')?.value;
      if (h === undefined) return skip(`G${has(43) ? 43 : 44} without an H word`, 'error', 'G43');
      this.setLength(h, has(44) ? -1 : 1);
      if (!w.has('Z')) this.diag('info', 'G43', 'Length offset without a Z word: no Z move is simulated here, the offset applies from the next Z move');
    } else if (w.has('H') && !has(4) && !ms.includes(98)) {
      if (this.lenOff !== 0) this.setLength(w.get('H')!.value, 1);
      else this.diag('warning', 'H', 'H word without G43 is ignored');
    }
    for (const g of gs) if (g >= 54 && g <= 59 && Number.isInteger(g) || g === 54.1) {
      let key = `G${g}`;
      if (g === 54.1 || (g === 54 && w.has('P') && !cyc && !ms.includes(98))) {
        const p = w.get('P')?.value;
        if (p === undefined || p < 1 || p > 48 || !Number.isInteger(p)) return skip('G54.1 needs P1 to P48', 'error', 'G54.1');
        key = `G54.1 P${p}`;
      }
      if (key !== this.wcs && this.comp) this.flushComp(false, 'Work offset changed');
      this.wcs = key; this.resync();
    }
    if (has(69)) { if (this.rot && this.comp) this.flushComp(false, 'G69'); this.rot = null; this.resync(); }
    if (has(52) || has(92)) {
      if (has(52) && has(92)) return skip('G52 and G92 in one block', 'error', 'G52');
      if (!(has(52) ? this.setG52(dim, skip) : this.setG92(w, dim, skip))) return false;
      return this.finish(gs, ms, w, skip);
    }
    if (has(68)) {
      if (this.comp) this.flushComp(false, 'G68');
      if (w.has('I') || w.has('J') || w.has('K')) return skip('3D coordinate conversion (G68 with I J K) is not supported', 'unsupported', 'G68');
      const r = dimAngle(w.get('R'), this.mc.noDecimal === 'increment');
      if (r === undefined) return skip('G68 without R', 'error', 'G68');
      if (this.inc) this.diag('warning', 'G68', 'G68 in G91: R is read as an absolute angle (a control parameter decides this)');
      const [U, V] = PLANE_AXES[this.plane];
      const cu = dim(U.toUpperCase()), cv = dim(V.toUpperCase());
      this.rot = { cu: cu ?? this.p[U], cv: cv ?? this.p[V], a: r * D2R, plane: this.plane };
      this.resync();
      return this.finish(gs, ms, w, skip);
    }

    // --- cutter compensation
    if (has(40) && this.comp) {
      if (w.has('I') || w.has('J') || w.has('K')) this.diag('unsupported', 'G40', 'G40 with an I J K vector is not supported; the vector was ignored');
      if (this.comp.items.length) this.comp.cancelling = true; else this.comp = null;
    }
    if (has(41) || has(42)) {
      const side = has(41) ? 1 : -1;
      if (this.comp && !this.comp.cancelling && (this.comp.side !== side || w.has('D'))) {
        return skip('Changing side or D while cutter compensation is active is not supported', 'unsupported', `G${has(41) ? 41 : 42}`);
      }
      if (!this.comp || this.comp.cancelling) {
        if (this.comp) this.flushComp(false);
        const d = w.get('D')?.value ?? this.lastD;
        if (d === undefined) return skip('Cutter compensation without a D word', 'error', 'G41');
        const t = this.tools.get(d);
        if (this.input.simple) this.diag('info', 'G41', 'Cutter compensation: the programmed path is drawn, without the tool radius');
        else if (d !== 0 && !t) return skip(`D${d} is not in the tool table`, 'error', 'D');
        this.lastD = d;
        this.comp = { side, r: d === 0 || this.input.simple ? 0 : dValue(t!), items: [], start: { ...this.m }, cancelling: false, plane: this.plane, idle: 0 };
      }
    }

    // --- non-modal motion
    if (has(4)) {
      const x = w.get('X') ?? w.get('U'), p = w.get('P');
      if (x) this.dwell(x.hasDot || this.mc.noDecimal === 'units' ? x.value : x.value / 1000);
      else if (p) this.dwell(p.value / 1000);
      else this.diag('error', 'G4', 'G4 without P or X');
      return this.finish(gs, ms, w, skip);
    }
    if (has(28) || has(30)) {
      if (!this.reference(has(30), w, dim, skip)) return false;
    } else if (has(53)) {
      if (this.inc) return skip('G53 in G91 mode is ignored by the control', 'error', 'G53');
      if (this.comp) this.flushComp(false, 'G53');
      if (!axisWords) this.diag('error', 'G53', 'G53 without axis words');
      else {
        const to = { ...this.mu };
        for (const a of AXES) { const v = dim(a.toUpperCase()); if (v !== undefined) { to[a] = a === 'b' ? this.rollB(v, false) : v; this.unknown.delete(a); } }
        this.machineTo(to, true); this.resync();
      }
    } else if (cyc !== undefined || (this.cycle && (axisWords || w.has('R')))) {
      if (!this.cycleBlock(cyc, newCycle, w, dim, skip)) return false;
    } else if (axisWords || (this.motion >= 2 && ['I', 'J', 'K'].some(l => w.has(l)))) {
      if (!this.motionBlock(w, dim, skip)) return false;
    }
    return this.finish(gs, ms, w, skip);
  }
  private lastD: number | undefined;

  /** End-of-block functions, plus a report of any address nothing in the block used. */
  private finish(gs: number[], ms: number[], w: Words, skip: Skip): boolean {
    const any = (...g: number[]) => g.some(x => gs.includes(x));
    const cycle = this.cycle !== null, arc = this.motion >= 2 && !any(4, 28, 30, 53, 52, 92, 68);
    const call = ms.includes(98) || ms.includes(99);
    const used: Record<string, boolean> = {
      P: cycle || call || any(4, 30, 54, 54.1), Q: cycle, R: cycle || arc || any(68), L: cycle || ms.includes(98),
      I: arc || any(40), J: arc || any(40), K: arc || cycle || any(40), D: this.comp !== null || any(41, 42, 40),
    };
    for (const [l, ok] of Object.entries(used)) if (w.has(l) && !ok) this.diag('warning', l, `Address ${l} has no meaning in this block and was ignored`);
    if (any(41, 42) && !arc && (w.has('I') || w.has('J') || w.has('K'))) this.diag('unsupported', 'G41', 'An I J K start vector for cutter compensation is not supported; it was ignored');
    if (any(68) && w.has(PLANE_AXES[this.plane][2].toUpperCase())) this.diag('warning', 'G68', 'The axis normal to the rotation plane has no effect in G68 and was ignored');
    if (ms.includes(5) || ms.includes(19)) this.spindle = 0;
    return this.flow(ms, w, skip);
  }

  private setLength(h: number, sign: 1 | -1) {
    if (this.input.simple) return;
    if (h === 0) this.lenOff = 0;
    else {
      const t = this.tools.get(h);
      if (!t) { this.diag('error', 'H', `H${h} is not in the tool table; no length offset applied`); this.unknown.add('z'); this.lenOff = 0; }
      else {
        this.lenOff = sign * hValue(t);
        if (this.tool && h !== this.tool) this.diag('warning', 'H', `H${h} is used with tool T${this.tool}`);
      }
    }
    this.resync();
  }

  private toolChange() {
    if (this.nextTool === null) { this.diag('error', 'M6', 'M6 without a T number; the tool in the spindle is unchanged'); return; }
    if (this.comp) this.flushComp(false, 'Tool change');
    if (!this.input.simple && !this.tools.has(this.nextTool) && this.nextTool !== 0) this.diag('error', 'T', `T${this.nextTool} is not in the tool table: its moves are drawn but it cannot cut or collide`);
    this.spindle = 0; this.cycle = null;
    if (this.mc.toolChangeZ !== 'none') {
      const z = (this.mc.toolChangeZ === 'home' ? this.mc.home : this.mc.ref2).z;
      if (Math.abs(this.mu.z - z) > 1e-6) {
        if (this.moves.length) this.diag('warning', 'M6', `M6 with Z not at the tool change position: a rapid to machine Z${z} is assumed (Setup > Control)`);
        this.machineTo({ ...this.mu, z }, true);
      }
    }
    this.opDirty = true;
    this.tool = this.nextTool;
    this.send({ k: 'toolchange', to: { ...this.mu }, rapid: false, sec: this.mc.toolChangeTime, meta: this.meta() });
    this.resync();
  }

  private setG52(dim: Dim, skip: Skip): boolean {
    if (this.comp) this.flushComp(false, 'G52');
    let any = false;
    for (const a of AXES) { const v = dim(a.toUpperCase()); if (v !== undefined) { this.g52[a] = v; any = true; } }
    if (!any) return skip('G52 without axis words', 'error', 'G52');
    this.resync();
    return true;
  }
  private setG92(w: Words, dim: Dim, skip: Skip): boolean {
    if (this.rot) return skip('G92 while G68 rotation is active', 'error', 'G92');
    if (w.has('S')) this.diag('unsupported', 'G92', 'G92 S (spindle speed clamp) is not supported');
    if (this.comp) this.flushComp(false, 'G92');
    let any = false;
    for (const a of AXES) {
      const v = dim(a.toUpperCase());
      if (v === undefined) continue;
      any = true;
      this.g52[a] = 0;
      this.g92[a] = 0;
      this.g92[a] = this.mu[a] - this.offset(a) - v;
    }
    if (!any && !w.has('S')) return skip('G92 without axis words', 'error', 'G92');
    this.resync();
    return true;
  }

  /** Continuous machine B for a commanded machine angle. */
  private rollB(target: number, inc: boolean): number {
    if (inc || this.mc.bRollover === 'direct') return target;
    let d = (target - this.mu.b) % 360;
    if (d > 180 + 1e-9) d -= 360; if (d <= -180 + 1e-9) d += 360;
    return this.mu.b + d;
  }
  private target(dim: Dim): Pos {
    const t = { ...this.p };
    for (const a of LIN) if (dim(a.toUpperCase()) !== undefined) this.placing.add(a);
    for (const a of LIN) {
      const v = dim(a.toUpperCase());
      if (v === undefined) continue;
      if (this.inc) t[a] += v; else { t[a] = v; this.unknown.delete(a); }
    }
    const b = dim('B');
    if (b !== undefined) {
      if (this.inc) t.b += b;
      else { t.b = this.rollB(b + this.offset('b'), false) - this.offset('b'); this.unknown.delete('b'); }
    }
    return t;
  }

  private reference(second: boolean, w: Words, dim: Dim, skip: Skip): boolean {
    const code = second ? 'G30' : 'G28';
    if (second && w.has('P') && w.get('P')!.value !== 2) return skip('Only the 2nd reference position (G30 P2) is supported', 'unsupported', 'G30');
    const axes = AXES.filter(a => w.has(a.toUpperCase()));
    if (!axes.length) return skip(`${code} without axis words`, 'error', code);
    if (this.comp) this.flushComp(false, code);
    this.lineTo(this.target(dim), true);
    const ref = second ? this.mc.ref2 : this.mc.home, to = { ...this.mu };
    for (const a of axes) { to[a] = a === 'b' ? this.rollB(ref.b, false) : ref[a]; this.unknown.delete(a); }
    this.machineTo(to, true); this.resync();
    return true;
  }

  private motionBlock(w: Words, dim: Dim, skip: Skip): boolean {
    if (this.motion <= 1) {
      if (this.motion === 1 && !(this.feedMm() > 0)) this.diag('error', 'F', this.feedPerRev && this.feedWord > 0 ? 'G95 feed with spindle speed 0: the time of this move is not counted' : 'Feed move with no feedrate (alarm 011): the time of this move is not counted');
      if (this.comp && w.has('B')) { this.flushComp(false, 'B move'); }
      this.lineTo(this.target(dim), this.motion === 0);
      return true;
    }
    if (w.has('B')) return skip('B move in an arc block', 'unsupported', 'B');
    const [U, V, W] = PLANE_AXES[this.plane], dir: 1 | -1 = this.motion === 3 ? 1 : -1;
    if (this.rot && this.rot.plane !== this.plane) return skip('Arc outside the G68 rotation plane', 'error', 'G68');
    const s = this.p, inverseUnknown = new Set(this.unknown), t = this.target(dim);
    const IJK: Record<LinAxis, string> = { x: 'I', y: 'J', z: 'K' };
    const i = dim(IJK[U]), j = dim(IJK[V]), R = dim('R');
    const fail = (msg: string) => { this.unknown = inverseUnknown; return skip(msg, 'error', `G${this.motion}`); };
    if (w.has(IJK[W])) return fail(`${IJK[W]} is not valid for an arc in G${this.plane}`);
    if (!(this.feedMm() > 0)) this.diag('error', 'F', 'Feed move with no feedrate (alarm 011): the time of this move is not counted');
    let cu: number, cv: number;
    const du = t[U] - s[U], dv = t[V] - s[V], chord = Math.hypot(du, dv);
    if (R !== undefined) {
      if (i !== undefined || j !== undefined) this.diag('warning', 'R', 'Arc has both R and I/J/K; R is used, as on the control');
      if (chord < 1e-9) return fail('Arc with R needs an end point different from its start; use I J K for a full circle');
      let h2 = R * R - chord * chord / 4;
      if (h2 < 0) {
        if (chord / 2 - Math.abs(R) > this.mc.arcRadiusTolerance) return fail(`Arc radius ${Math.abs(R).toFixed(4)} mm is too small to reach the end point`);
        h2 = 0;
      }
      const h = Math.sqrt(h2) * dir * (R < 0 ? -1 : 1);
      cu = s[U] + du / 2 - dv / chord * h; cv = s[V] + dv / 2 + du / chord * h;
    } else if (i !== undefined || j !== undefined) { cu = s[U] + (i ?? 0); cv = s[V] + (j ?? 0); }
    else return fail('Arc without R or a centre (I J K)');
    const r0 = Math.hypot(s[U] - cu, s[V] - cv), r1 = Math.hypot(t[U] - cu, t[V] - cv);
    if (r0 < 1e-9) return fail('Arc centre is at the start point');
    if (Math.abs(r0 - r1) > this.mc.arcRadiusTolerance) return fail(`Arc end point is not on the arc: start radius ${r0.toFixed(4)}, end radius ${r1.toFixed(4)} mm (alarm 020)`);
    let sweep = (Math.atan2(t[V] - cv, t[U] - cu) - Math.atan2(s[V] - cv, s[U] - cu)) * dir;
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (chord < 1e-9 || sweep < 1e-9) sweep = 2 * Math.PI;
    const c = this.toMachine({ ...s, [U]: cu, [V]: cv });
    const arc: ArcData = { plane: this.plane, cu: c[U], cv: c[V], dir, sweep };
    this.p = t;
    this.send({ k: 'arc', to: this.toMachine(t), rapid: false, arc, meta: this.meta() });
    return true;
  }

  // ---------------------------------------------------------------- canned cycles
  private cycleBlock(g: number | undefined, fresh: boolean, w: Words, dim: Dim, skip: Skip): boolean {
    const name = `G${g ?? this.cycle!.g}`;
    if (this.plane !== 17) return skip('Canned cycle outside G17 (needs a right-angle head)', 'unsupported', name);
    if (this.comp) this.flushComp(false, 'Canned cycle');
    if (!this.cycle) this.initialZ = this.p.z;
    const old = this.cycle;
    const code = g ?? old!.g;
    const r = dim('R'), z = dim('Z'), q = dim('Q'), p = w.get('P')?.value;
    if (code === 84 || code === 74) { if (q !== undefined) return skip('Peck tapping (Q in a tapping cycle) is not supported', 'unsupported', name); }
    if (!old && (z === undefined || r === undefined)) return skip(`${name} without ${z === undefined ? 'Z' : 'R'}`, 'error', name);
    const R = r === undefined ? old!.r : this.inc ? this.initialZ + r : r;
    const c: Cycle = {
      g: code, r: R, z: z === undefined ? old!.z : this.inc ? R + z : z,
      q: q !== undefined ? Math.abs(q) : fresh && !old ? null : old?.q ?? null, p: p ?? (old?.p ?? 0), f: this.feedMm(),
    };
    if ((code === 73 || code === 83 || code === 76 || code === 87) && !c.q) return skip(`${name} without Q`, 'error', name);
    if (code !== 87 && c.z > c.r + 1e-9) return skip(`${name}: Z is above the R level`, 'error', name);
    if (code === 87 && c.z < c.r - 1e-9) return skip('G87: Z must be above R (back boring cuts upward)', 'error', name);
    this.cycle = c;
    if (!(c.f > 0)) this.diag('error', 'F', `${name} with no feedrate (alarm 011): cutting time is not counted`);
    const kw = w.get('K') ?? w.get('L');
    const K = kw ? Math.floor(kw.value) : 1;
    if (z !== undefined && !this.inc) this.unknown.delete('z');
    if (K === 0) return true;
    if (code === 88) this.diag('warning', name, 'G88: the manual retract by the operator is simulated as a rapid');
    if (code === 87 && this.retractR) this.diag('warning', name, 'G87 always returns to the initial level; G99 has no effect');
    if (code === 76 || code === 87) this.diag('info', name, `${name}: oriented shift is taken as ${this.mc.boreShift} (Setup > Control). Material is not cut during the shift and retract`);
    for (let i = 0; i < K; i++) {
      const t = this.target(l => l === 'Z' ? undefined : dim(l));
      this.lineTo(t, true);
      this.hole(c, t);
    }
    return true;
  }

  private hole(c: Cycle, at: Pos) {
    const go = (z: number, rapid: boolean) => this.lineTo({ ...this.p, z }, rapid);
    const dwell = () => this.dwell(c.p / 1000);
    const top = this.retractR ? c.r : this.initialZ;
    const sp = this.spindle;
    if (c.g !== 87) go(c.r, true);
    switch (c.g) {
      case 81: go(c.z, false); go(top, true); break;
      case 82: go(c.z, false); dwell(); go(top, true); break;
      case 73: case 83: {
        let z = c.r;
        while (z > c.z + 1e-9) {
          const next = Math.max(c.z, z - c.q!);
          if (z < c.r - 1e-9) {
            if (c.g === 73) go(Math.min(c.r, z + this.mc.g73Retract), true);
            else { go(c.r, true); go(Math.min(c.r, z + this.mc.g83Clearance), true); }
          }
          go(next, false); z = next;
        }
        go(top, true);
        break;
      }
      case 74: case 84:
        go(c.z, false); dwell();
        this.spindle = c.g === 84 ? -1 : 1; go(c.r, false); this.spindle = c.g === 84 ? 1 : -1;
        if (sp === 0) this.diag('warning', `G${c.g}`, 'Tapping cycle with the spindle stopped before the cycle');
        else if (sp !== this.spindle) this.diag('error', `G${c.g}`, c.g === 84 ? 'G84 is right-hand tapping but the spindle is running M4' : 'G74 is left-hand tapping but the spindle is running M3');
        dwell(); go(top, true);
        break;
      case 85: go(c.z, false); go(c.r, false); go(top, true); break;
      case 89: go(c.z, false); dwell(); go(c.r, false); go(top, true); break;
      case 86: go(c.z, false); dwell(); this.spindle = 0; go(top, true); this.spindle = sp; break;
      case 88: go(c.z, false); dwell(); this.spindle = 0; go(top, true); this.spindle = sp; break;
      case 76: {
        go(c.z, false); dwell();
        this.spindle = 0; this.noCut = true;
        this.lineTo(this.shifted(at, c.q!), true); go(top, true); this.lineTo({ ...at, z: top }, true);
        this.noCut = false; this.spindle = sp;
        break;
      }
      case 87: {
        this.spindle = 0; this.noCut = true;
        this.lineTo({ ...this.shifted(at, c.q!), z: this.initialZ }, true); go(c.r, true);
        this.lineTo({ ...at, z: c.r }, true);
        this.noCut = false; this.spindle = sp;
        go(c.z, false); dwell();
        this.spindle = 0; this.noCut = true;
        this.lineTo({ ...this.shifted(at, c.q!), z: c.z }, true); go(this.initialZ, true); this.lineTo({ ...at, z: this.initialZ }, true);
        this.noCut = false; this.spindle = sp;
        break;
      }
    }
  }
  private shifted(at: Pos, q: number): Pos {
    const s = this.mc.boreShift, d = s[0] === '-' ? -q : q;
    return { ...this.p, x: at.x + (s[1] === 'X' ? d : 0), y: at.y + (s[1] === 'Y' ? d : 0) };
  }

  // ---------------------------------------------------------------- M codes and program flow
  private flow(ms: number[], w: Words, skip: Skip): boolean {
    for (const m of ms) {
      switch (m) {
        case 0: case 1: case 3: case 4: case 5: case 6: case 7: case 8: case 9: case 19: case 29: case 98: case 99: break;
        case 2: case 30:
          if (this.comp) this.flushComp(false, `M${m}`);
          this.done = true;
          if (this.stack.length) this.diag('warning', `M${m}`, 'Program end inside a subprogram');
          return true;
        case 10: case 11: this.diag('info', `M${m}`, `M${m} (B-axis clamp / unclamp) has no effect in the simulation`); break;
        default: this.diag('unsupported', `M${m}`, `M${m} is not supported and was ignored. Any axis motion in the block was still simulated`);
      }
    }
    if (ms.includes(98)) {
      const p = w.get('P');
      if (!p) return skip('M98 without P', 'error', 'M98');
      let num = p.value, rep = w.get('L')?.value ?? 1;
      if (num > 9999 && !w.has('L')) {
        const exact = this.progs.some(q => q.o === num);
        if (!exact) { rep = Math.floor(num / 10000); num = num % 10000; }
      }
      const k = this.progs.findIndex(q => q.o === num);
      if (k < 0) { this.taints.set('M98', []); return skip(`Subprogram O${num} was not found in the loaded files`, 'error', 'M98'); }
      if (this.stack.length >= 10) { this.done = true; return skip('Subprograms nested deeper than 10 levels; the simulation stops here', 'error', 'M98'); }
      if (rep < 1) return false;
      this.stack.push({ file: this.file, line: this.line + 1, prog: this.prog, repeats: rep - 1, start: this.progs[k].start });
      this.prog = k; this.file = this.progs[k].file; this.line = this.progs[k].start;
      return true;
    }
    if (ms.includes(99)) {
      const f = this.stack[this.stack.length - 1];
      if (!f) {
        this.diag('warning', 'M99', 'M99 in the main program would loop for ever; the simulation stops after one pass');
        this.done = true; return true;
      }
      if (f.repeats > 0) { f.repeats--; this.line = f.start; return true; }
      this.stack.pop();
      const p = w.get('P')?.value;
      let line = f.line;
      if (p !== undefined) {
        const pr = this.progs[f.prog];
        line = -1;
        for (let i = pr.start; i < pr.end; i++) if (lexLine(this.lines[f.file][i]).words.some(x => x.letter === 'N' && x.value === p)) { line = i; break; }
        if (line < 0) { this.done = true; return skip(`M99 P${p}: N${p} was not found in the calling program; the simulation stops here`, 'error', 'M99'); }
      }
      this.prog = f.prog; this.file = f.file; this.line = line;
      return true;
    }
    return false;
  }
}

type Dim = (l: string) => number | undefined;
type Skip = (reason: string, sev: Severity, code: string) => boolean;
function zero(): Pos { return { x: 0, y: 0, z: 0, b: 0 }; }
function dimAngle(w: { value: number; hasDot: boolean } | undefined, increments: boolean) {
  return w && (w.hasDot || !increments ? w.value : w.value * 0.001);
}
/** Adds a straight leg, split so that no piece turns B by more than 2 degrees. */
function addLeg(pts: number[], a: number[], b: number[], ta: number, tb: number) {
  const n = Math.max(1, Math.ceil(Math.abs(b[3] - a[3]) / 2 - 1e-9));
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    for (let k = 0; k < 4; k++) pts.push(i === n ? b[k] : a[k] + (b[k] - a[k]) * f);
    pts.push(ta + (tb - ta) * f);
  }
}
