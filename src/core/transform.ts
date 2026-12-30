import { lexLine } from './lexer';
import { PathGeometry } from './path';
import { readSimple } from './simple';
import type { MachineConfig, SourceFile } from './types';

/** Turn by `angle` degrees counter-clockwise (seen from +Z) about (cx, cy), then move by dx dy dz. Program units. */
export interface Transform { angle: number; cx: number; cy: number; dx: number; dy: number; dz: number }
export interface TransformResult { files: SourceFile[]; changed: number; decimals: number; deviation: number; warnings: string[] }
export class TransformError extends Error { constructor(message: string, readonly file = 0, readonly line = 0) { super(message); } }

interface Tok { letter: string; at: number; end: number; num: string }
/** Address words with their place in the raw line. Comments and anything after ; are left alone. */
function tokens(raw: string): Tok[] {
  const out: Tok[] = [], code = raw.replace(/\([^)]*\)?/g, m => ' '.repeat(m.length)).replace(/;.*/, m => ' '.repeat(m.length));
  const re = /([A-Za-z])(\s*)([+-]?(?:\d+\.?\d*|\.\d+))/g;
  for (let m; (m = re.exec(code));) out.push({ letter: m[1].toUpperCase(), at: m.index, end: m.index + m[0].length, num: m[3] });
  return out;
}
export function programDecimals(files: SourceFile[], inch: boolean | null): number {
  let d = inch ? 4 : 3;
  for (const f of files) for (const l of f.text.split(/\r\n|\n|\r/)) for (const t of tokens(l)) if ('XYZIJKR'.includes(t.letter)) d = Math.max(d, (t.num.split('.')[1] ?? '').length);
  return Math.min(6, d);
}
export const cosSin = (deg: number): [number, number] => {
  const a = ((deg % 360) + 360) % 360;
  return a === 0 ? [1, 0] : a === 90 ? [0, 1] : a === 180 ? [-1, 0] : a === 270 ? [0, -1] : [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)];
};

export function transformProgram(files: SourceFile[], base: MachineConfig, T: Transform): TransformResult {
  if (!Object.values(T).every(Number.isFinite)) throw new TransformError('Every value must be a number');
  const [c, s] = cosSin(T.angle), turn = !(c === 1 && s === 0), warnings: string[] = [];
  const lines = files.map(f => f.text.split(/\r\n|\n|\r/)), eol = files.map(f => (/\r\n|\n|\r/.exec(f.text) ?? ['\n'])[0]);
  const machine = { ...base, blockSkip: false }, out = new Map<string, string>(), reached = new Set<string>();
  let fail: TransformError | null = null, usesB = false, slash = false, bore = false;
  const pos: Record<'X' | 'Y', number | null> = { X: null, Y: null };
  let zKnown = false, wcs = '';

  const stop = (msg: string, b: { file: number; line: number }) => { fail ??= new TransformError(msg, b.file, b.line + 1); };
  const g20 = files.some(f => /(^|[^\d])G0*20(?!\d|\.)/im.test(f.text.replace(/\([^)]*\)?/g, ''))), g21 = files.some(f => /(^|[^\d])G0*21(?!\d|\.)/im.test(f.text.replace(/\([^)]*\)?/g, '')));
  if (g20 && g21) throw new TransformError('The program uses both G20 and G21, so one set of centre and shift values cannot fit both');
  const unitsG20 = g20 ? true : g21 ? false : null;
  const dec = programDecimals(files, unitsG20);

  const before = readSimple(files, machine, b => {
    if (fail) return;
    const key = `${b.file}:${b.line}`, raw = lines[b.file][b.line], has = (g: number) => b.gs.includes(g), toks = tokens(raw);
    reached.add(key);
    const words = ['X', 'Y', 'Z', 'I', 'J', 'R'].filter(l => b.w.has(l));
    if (b.w.has('B')) usesB = true;
    if (/^\s*\//.test(raw) && words.length) slash = true;
    if (has(52) || has(92) || has(68)) return stop(`G${has(52) ? 52 : has(92) ? 92 : 68} shifts or turns the coordinates inside the program, so its positions cannot be converted safely`, b);
    const g = b.gs.find(x => (x >= 54 && x <= 59)), offs = g === undefined ? wcs : g + (b.w.has('P') && (g === 54.1 || g === 54) ? `P${b.w.get('P')!.value}` : '');
    if (offs !== wcs) { if (wcs) { pos.X = pos.Y = null; zKnown = false; } wcs = offs; }
    if (has(4)) return;
    const val = (l: string) => { const x = b.w.get(l)!; return x.hasDot || machine.noDecimal === 'units' ? x.value : x.value * (b.inch ? 0.0001 : 0.001); };
    if (has(53)) { for (const a of ['X', 'Y'] as const) if (b.w.has(a)) pos[a] = null; if (b.w.has('Z')) zKnown = false; return; }
    if (has(28) || has(30)) {
      for (const a of ['X', 'Y', 'Z'] as const) if (b.w.has(a)) {
        if (!(b.inc && val(a) === 0)) return stop('G28/G30 goes through a programmed point here. Use the G91 G28 X0 Y0 Z0 form and it can stay as it is', b);
        if (a === 'Z') zKnown = false; else pos[a] = null;
      }
      return;
    }
    if (words.length === 0) return;
    if (['X', 'Y', 'Z', 'I', 'J', 'R'].some(l => toks.filter(t => t.letter === l).length > 1)) return stop('An address appears twice in this block', b);
    const arc = !b.cycle && b.motion >= 2, set = new Map<string, number>();
    if (b.cycle && (has(76) || has(87))) bore = true;
    if (turn && arc && b.plane !== 17) return stop(`An arc in G${b.plane} cannot be turned about Z with G2/G3`, b);
    const hx = b.w.has('X'), hy = b.w.has('Y');
    if (hx || hy) {
      if (b.inc) {
        const x = hx ? val('X') : 0, y = hy ? val('Y') : 0;
        if ((pos.X === null || pos.Y === null) && (turn || T.dx || T.dy)) return stop('An incremental (G91) move starts from a position this program has not given', b);
        if (turn) { if (x || y) { set.set('X', c * x - s * y); set.set('Y', s * x + c * y); } }
        const k = b.w.get('K')?.value ?? b.w.get('L')?.value, n = b.cycle && k !== undefined ? k : 1;
        if (pos.X !== null) pos.X += x * n; if (pos.Y !== null) pos.Y += y * n;
      } else {
        if (hx) pos.X = val('X'); if (hy) pos.Y = val('Y');
        if (turn) {
          if (pos.X === null || pos.Y === null) return stop(`This block gives ${hx ? 'X' : 'Y'} only, and the program has not given ${hx ? 'Y' : 'X'} before it. Add the missing ${hx ? 'Y' : 'X'} to this line`, b);
          const x = pos.X - T.cx, y = pos.Y - T.cy;
          set.set('X', T.cx + c * x - s * y + T.dx); set.set('Y', T.cy + s * x + c * y + T.dy);
        } else { if (hx) set.set('X', pos.X! + T.dx); if (hy) set.set('Y', pos.Y! + T.dy); }
      }
    }
    if (turn && arc && (b.w.has('I') || b.w.has('J'))) {
      const i = b.w.has('I') ? val('I') : 0, j = b.w.has('J') ? val('J') : 0;
      set.set('I', c * i - s * j); set.set('J', s * i + c * j);
    }
    if (b.w.has('Z') && !b.inc) { zKnown = true; if (T.dz) set.set('Z', val('Z') + T.dz); }
    if (b.w.has('Z') && b.inc && T.dz && !zKnown) return stop('An incremental (G91) Z move starts from a height this program has not given', b);
    if (b.cycle && b.w.has('R') && !b.inc && T.dz) set.set('R', val('R') + T.dz);
    const text = set.size ? rewrite(raw, toks, set, dec) : raw, old = out.get(key);
    if (old !== undefined && old !== text) return stop('This line runs more than once (in a subprogram) from different positions, and would need different numbers each time', b);
    out.set(key, text);
  });
  if (fail) throw fail;
  const bad = before.res.diagnostics.find(d => (d.severity === 'unsupported' && !/^M\d/.test(d.code)) || (d.severity === 'error' && d.code !== 'F'));
  if (bad) throw new TransformError(`Cannot convert past this: ${bad.message}`, bad.file, bad.line);
  lines.forEach((ls, file) => ls.forEach((raw, line) => {
    if (!reached.has(`${file}:${line}`) && lexLine(raw).words.some(w => 'XYZIJ'.includes(w.letter))) throw new TransformError('This line is never run by the main program, so it cannot be converted along with the rest', file, line + 1);
  }));
  if (!out.size) throw new TransformError('There are no positions in this program to convert');
  let changed = 0;
  const made = files.map((f, file) => ({ name: f.name, text: lines[file].map((raw, line) => { const t = out.get(`${file}:${line}`) ?? raw; if (t !== raw) changed++; return t; }).join(eol[file]) }));

  // Prove it: read the new program and compare it, move by move, with the old path carried through the same transform.
  const after = readSimple(made, machine), unit = before.res.units === 'inch' ? 25.4 : 1, deviation = compare(before.geo, after.geo, T, c, s, unit), limit = 30 * 10 ** -dec;
  if (deviation.worst > limit) throw new TransformError(`The new program was checked and is off by ${deviation.worst.toFixed(dec)} here, more than rounding explains, so it was not used`, deviation.file, deviation.line);
  if (usesB && turn) warnings.push('The program moves the B axis. The turn is about the spindle direction at every B angle, which is not the same as turning the part on the table');
  if (slash) warnings.push('Some moves are on block-skip (/) lines. Check the result both with and without block skip');
  if (bore && turn) warnings.push('G76/G87 shift the tool sideways in a fixed machine direction. That direction does not turn with the part');
  return { files: made, changed, decimals: dec, deviation: deviation.worst, warnings };
}

function rewrite(raw: string, toks: Tok[], set: Map<string, number>, dec: number): string {
  const num = (v: number, like: string) => {
    let t = v.toFixed(dec).replace(/0+$/, '');
    if (/^-0\.$/.test(t)) t = '0.';
    return /^[+-]?\./.test(like) && !/^-?0\.$/.test(t) ? t.replace(/^(-?)0\./, '$1.') : t;
  };
  const edits: { at: number; end: number; text: string }[] = [];
  const spaced = toks.some((t, i) => i > 0 && raw.slice(toks[i - 1].end, t.at) === ' ');
  const gap = spaced || toks.length === 1 ? ' ' : '';
  for (const [a, b] of [['X', 'Y'], ['I', 'J'], ['Z', ''], ['R', '']]) {
    const ta = toks.find(t => t.letter === a), tb = b ? toks.find(t => t.letter === b) : undefined, va = set.get(a), vb = b ? set.get(b) : undefined;
    const put = (t: Tok, text: string) => edits.push({ at: t.at, end: t.end, text });
    if (ta && va !== undefined) put(ta, a + num(va, ta.num) + (!tb && vb !== undefined ? gap + b + num(vb, ta.num) : ''));
    if (tb && vb !== undefined) put(tb, (!ta && va !== undefined ? a + num(va, tb.num) + gap : '') + b + num(vb, tb.num));
  }
  edits.sort((x, y) => y.at - x.at);
  for (const e of edits) raw = raw.slice(0, e.at) + e.text + raw.slice(e.end);
  return raw;
}

function compare(a: PathGeometry, b: PathGeometry, T: Transform, c: number, s: number, unit: number) {
  const r = { worst: 0, file: 0, line: 0 }, tiny = 1e-2 * unit;
  const far = (d: number, m: { file: number; line: number }) => { if (d > r.worst) { r.worst = d; r.file = m.file; r.line = m.line; } };
  // Only real moves: a tool change or dwell may come before the program has given any position.
  const travel = (g: PathGeometry) => g.moves.flatMap((m, i) => m.kind === 'feed' || m.kind === 'rapid' ? [i] : []), A = travel(a), B = travel(b);
  let j = 0;
  for (const i of A) {
    const m = a.moves[i];
    let n = b.moves[B[j]];
    // Moves shorter than the rounding can appear or vanish.
    if (n && (n.line !== m.line || n.file !== m.file || n.kind !== m.kind)) { if (m.length < tiny) continue; if (n.length < tiny) n = b.moves[B[++j]]; }
    if (!n || n.line !== m.line || n.file !== m.file || n.kind !== m.kind) { far(Infinity, m); return r; }
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      // Program coordinates, not the table frame: B moves would otherwise turn the comparison too.
      const p = a.atTau(i, t).gauge, q = b.atTau(B[j], t).gauge, x = p.x / unit - T.cx, y = p.y / unit - T.cy;
      far(Math.hypot(T.cx + c * x - s * y + T.dx - q.x / unit, T.cy + s * x + c * y + T.dy - q.y / unit, p.z / unit + T.dz - q.z / unit), m);
      if (Math.abs(p.b - q.b) > 1e-6) far(Infinity, m);
    }
    j++;
  }
  const extra = B.slice(j).find(k => b.moves[k].length >= tiny);
  if (extra !== undefined) far(Infinity, b.moves[extra]);
  return r;
}
/** Puts a one-line note after the program number (or at the top). */
export function addNote(text: string, note: string): string {
  const e = (/\r\n|\n|\r/.exec(text) ?? ['\n'])[0], l = text.split(/\r\n|\n|\r/);
  let i = l.findIndex(x => /^\s*[O:]\s*\d/i.test(x));
  if (i < 0) i = l[0]?.trim().startsWith('%') ? 0 : -1;
  l.splice(i + 1, 0, `(${note})`);
  return l.join(e);
}
