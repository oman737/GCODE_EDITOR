import { h, download, pickFiles, toast } from './dom';
import { toolColor, UNVERIFIED } from './colors';
import type { Ctx, What } from './state';
import { defaultHmc, defaultVmc, makeTool, pos, wcsKeys } from '../core/defaults';
import { bounds, parseStl, transform, writeStl, type Placement } from '../core/mesh';
import { placedPart, placedStock } from '../core/project';
import { offsetForTablePoint } from '../core/kinematics';
import { moveB } from '../core/path';
import { NOT_CHECKED } from '../core/limits';
import { cutterBody, holderBodies, outline, shankBody, toolProblems } from '../core/toolBody';
import { dValue, gaugeLength, hValue, type HolderSection, type MachineConfig, type Tool, type ToolType } from '../core/types';

export type Tab = 'Checks' | 'Setup' | 'Offsets' | 'Tools' | 'Stock' | 'Show' | 'Compare' | 'Not checked' | 'Rotate / move';
export const TABS: Tab[] = ['Checks', 'Setup', 'Offsets', 'Tools', 'Stock', 'Show', 'Compare', 'Not checked'];

export const SIMPLE_TABS: Tab[] = ['Rotate / move', 'Checks', 'Show'];
export const tabLabel = (t: Tab, simple: boolean) => simple && t === 'Checks' ? 'Problems' : t;

export const fmt = (v: number, c: Ctx, d = c.inch ? 4 : 3) => ((c.inch ? v / 25.4 : v) + 0).toFixed(d).replace(/^-(0\.?0*)$/, '$1');
export const unit = (c: Ctx) => (c.inch ? 'in' : 'mm');
export const vol = (v: number, c: Ctx) => c.inch ? (v / 16387.064).toFixed(4) + ' in³' : v >= 1e5 ? (v / 1000).toFixed(2) + ' cm³' : v.toFixed(1) + ' mm³';

type NumOpt = { len?: boolean; min?: number; max?: number; empty?: string; title?: string };
/** Number box. Invalid text is marked and not applied. Lengths are shown in the display unit. */
function numBox(c: Ctx, get: () => number | null, set: (v: number | null) => void, o: NumOpt = {}): HTMLInputElement {
  const k = o.len && c.inch ? 25.4 : 1, show = () => { const v = get(); return v === null ? '' : String(+(v / k).toFixed(4)); };
  const i = h('input', { type: 'number', step: 'any', value: show(), placeholder: o.empty, title: o.title });
  i.onchange = () => {
    if (i.value === '' && o.empty !== undefined) { i.classList.remove('bad'); set(null); return; }
    const v = parseFloat(i.value) * k;
    if (!Number.isFinite(v) || (o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max)) { i.classList.add('bad'); return; }
    i.classList.remove('bad'); set(v);
  };
  return i;
}
const field = (label: string, el: HTMLElement) => h('label', {}, h('span', {}, label), el);
const grid = (n: number, ...kids: (Node | null)[]) => h('div', { class: 'grid', style: `--n:${n}` }, ...kids);
function select<T extends string>(v: T, opts: [T, string][], set: (v: T) => void) {
  const s = h('select', {}, ...opts.map(([k, l]) => h('option', { value: k, selected: k === v }, l)));
  s.onchange = () => set(s.value as T);
  return s;
}
const check = (label: string, v: boolean, set: (v: boolean) => void, color?: string) =>
  h('label', { class: 'c' }, h('input', { type: 'checkbox', checked: v, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), color ? h('span', { class: 'sw', style: `background:${color}` }) : null, h('span', {}, label));

export function panel(tab: Tab, c: Ctx): HTMLElement {
  const el = h('div', { class: 'panel', role: 'tabpanel' });
  const add = (...k: (Node | null)[]) => el.append(...k.filter((x): x is Node => !!x));
  ({ Checks: checks, Setup: setup, Offsets: offsets, Tools: tools, Stock: stock, Show: show, Compare: compare, 'Not checked': limits, 'Rotate / move': transformPanel })[tab](c, add);
  return el;
}
type Add = (...k: (Node | null)[]) => void;

// -------------------------------------------------------------------- checks
function checks(c: Ctx, add: Add) {
  const list = (items: { cls: string; tag: string; msg: string; file: number; line: number; move?: number; n?: number }[]) =>
    h('div', {}, ...items.slice(0, 400).map(x => h('button', { class: `item ${x.cls}`, onclick: () => c.goto(x.file, x.line, x.move) },
      h('b', {}, `${c.p.files.length > 1 ? c.p.files[x.file].name + ' ' : ''}Line ${x.line}`), `${x.tag ? x.tag + ': ' : ''}${x.msg}`)),
      items.length > 400 ? h('p', { class: 'hint' }, `${items.length - 400} more not listed.`) : null);
  const d = c.res.diagnostics;
  const bad = d.filter(x => x.severity === 'unsupported' || x.severity === 'error'), rest = d.filter(x => x.severity === 'warning' || x.severity === 'info');
  const byLine = (xs: Ctx['travel']) => {
    const m = new Map<string, { cls: string; tag: string; msg: string; file: number; line: number; move: number }>();
    for (const x of xs) { const k = `${x.type}|${x.file}|${x.line}|${x.type === 'Over-travel' ? x.message[0] : ''}`; if (!m.has(k)) m.set(k, { cls: 'error', tag: x.type, msg: x.message, file: x.file, line: x.line, move: x.move }); }
    return [...m.values()];
  };
  add(h('h2', {}, 'Unsupported codes and alarms'));
  add(bad.length ? list(bad.map(x => ({ cls: x.severity, tag: x.severity === 'unsupported' ? 'Unsupported' : '', msg: x.message, file: x.file, line: x.line })))
    : h('p', { class: 'hint' }, c.p.files.length ? 'None. Every code in the program was read.' : 'Open a program to check it.'));
  if (c.res.moves.some(m => m.unverified)) add(h('p', { class: 'err' }, 'Moves after an unread block are drawn in magenta: their position depends on something this app did not execute.'));
  if (c.simple) {
    if (rest.length) add(h('h2', {}, 'Warnings and notes'), list(rest.map(x => ({ cls: x.severity, tag: '', msg: x.message, file: x.file, line: x.line }))));
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let len = 0;
    c.geo.moves.forEach((m, i) => { if (m.kind !== 'feed') return; len += m.length; for (let v = c.geo.first[i] * 3; v < c.geo.first[i + 1] * 3; v++) { const k = v % 3; lo[k] = Math.min(lo[k], c.geo.xyz[v]); hi[k] = Math.max(hi[k], c.geo.xyz[v]); } });
    if (hi[0] >= lo[0]) add(h('h2', {}, 'Cutting moves reach'), h('table', { class: 't ext' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Min'), h('th', {}, 'Max')),
      ...['X', 'Y', 'Z'].map((a, k) => h('tr', {}, h('td', {}, a), h('td', {}, fmt(lo[k], c, 4)), h('td', {}, fmt(hi[k], c, 4))))),
      h('p', { class: 'hint' }, `Cutting length ${fmt(len, c, 1)}. Numbers are in the program's own units.`));
    add(h('p', { class: 'hint' }, 'This view draws the programmed path only. Work offsets all share one zero, and moves to machine positions (G28, G30, G53) are left out. Tool size, collisions and travel limits are not checked.'));
    return;
  }
  add(h('h2', {}, 'Over-travel'), c.travel.length ? list(byLine(c.travel)) : h('p', { class: 'hint' }, 'None within the limits in Setup.'));
  add(h('h2', {}, 'Collisions and rapids through stock'));
  if (!c.sim.on) add(h('p', { class: 'hint' }, 'Turn on the cutting simulation to check these.'), h('button', { onclick: () => c.setSim(true) }, 'Turn on simulation'));
  else {
    if (!c.sim.done && c.sim.ready) add(h('div', { class: 'row' }, h('button', { class: 'main', onclick: () => c.runAll() }, 'Check whole program'), h('span', { class: 'hint' }, 'Only the part already cut has been checked.')));
    add(c.simIssues.length ? list(byLine(c.simIssues)) : h('p', { class: 'hint' }, c.sim.done ? 'None found.' : 'None found so far.'));
  }
  add(h('h2', {}, 'Warnings and notes'), rest.length ? list(rest.map(x => ({ cls: x.severity, tag: '', msg: x.message, file: x.file, line: x.line }))) : h('p', { class: 'hint' }, 'None.'));
}

// -------------------------------------------------------------------- setup
/** The other machine's settings, so that switching back and forth loses nothing. */
const kept: Partial<Record<MachineConfig['type'], MachineConfig>> = {};
function setup(c: Ctx, add: Add) {
  const m = c.p.machine, ch = () => c.changed('program'), hmc = m.type === 'HMC';
  const n = <K extends string>(o: Record<K, number>, k: K, len = true, min?: number) => numBox(c, () => o[k], v => { o[k] = v!; ch(); }, { len, min });
  add(h('h2', {}, 'Machine'), h('div', { class: 'row' }, h('div', { class: 'seg' }, ...(['VMC', 'HMC'] as const).map(t =>
    h('button', { class: m.type === t ? 'on' : '', onclick: () => { if (m.type !== t) { kept[m.type] = m; c.p.machine = kept[t] ?? (t === 'VMC' ? defaultVmc() : defaultHmc()); ch(); c.changed('statics'); c.render(); } } }, t)))),
    h('p', { class: 'hint' }, hmc ? 'Horizontal spindle along Z, Y vertical, B turns the table about Y.' : 'Spindle along Z, table in XY.'));
  add(h('h2', {}, `Travel limits (machine ${unit(c)})`), h('table', { class: 't' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Min'), h('th', {}, 'Max')),
    ...(['x', 'y', 'z'] as const).map(a => h('tr', {}, h('td', {}, a.toUpperCase()), h('td', {}, n(m.limits[a], 'min')), h('td', {}, n(m.limits[a], 'max'))))));
  add(h('h2', {}, `Table (${unit(c)})`), grid(3, field('Width X', n(m.table, 'width', true, 1)), field(hmc ? 'Depth Z' : 'Depth Y', n(m.table, 'depth', true, 1)), field('Thickness', n(m.table, 'thickness', true, 1))));
  add(h('h2', {}, hmc ? 'B-axis centre of rotation' : 'Table top centre'), h('p', { class: 'hint' }, hmc
    ? 'Machine position of the spindle gauge point if it stood on the B centre line, at table-top height.' : 'Machine position of the spindle gauge point if it stood on the middle of the table top.'),
    grid(3, field(hmc ? 'X centre' : 'X', n(m.origin, 'x')), field(hmc ? 'Y table top' : 'Y', n(m.origin, 'y')), field(hmc ? 'Z centre' : 'Z', n(m.origin, 'z'))));
  if (hmc) add(grid(1, field('Table turns for +B, seen from above', select(m.bDirection, [['cw', 'Clockwise (ISO)'], ['ccw', 'Counter-clockwise']], v => { m.bDirection = v; ch(); })),
    field('Absolute B moves', select(m.bRollover, [['shortest', 'Shortest way round'], ['direct', 'Signed, no roll-over']], v => { m.bRollover = v; ch(); }))));
  add(h('h2', {}, `Reference positions (machine ${unit(c)})`), h('table', { class: 't' }, h('tr', {}, h('th', {}, ''), ...['X', 'Y', 'Z', ...(hmc ? ['B'] : [])].map(x => h('th', {}, x))),
    ...([['G28', m.home], ['G30', m.ref2]] as const).map(([l, r]) => h('tr', {}, h('td', {}, l), h('td', {}, n(r, 'x')), h('td', {}, n(r, 'y')), h('td', {}, n(r, 'z')), hmc ? h('td', {}, n(r, 'b', false)) : null))));
  add(h('h2', {}, 'Spindle nose'), h('p', { class: 'hint' }, 'A plain cylinder above the holder, used in collision checks. Set the diameter to 0 to leave it out.'),
    grid(2, field('Diameter', n(m.spindleNose, 'diameter', true, 0)), field('Length', n(m.spindleNose, 'length', true, 0))));
  add(h('h2', {}, 'Rapids and time'), grid(hmc ? 4 : 3, field(`X ${unit(c)}/min`, n(m.rapid, 'x', true, 1)), field('Y', n(m.rapid, 'y', true, 1)), field('Z', n(m.rapid, 'z', true, 1)), hmc ? field('B deg/min', n(m.rapid, 'b', false, 1)) : null),
    grid(1, field('Tool change, seconds', n(m, 'toolChangeTime', false, 0)), field('Rapid path', select(m.rapidPath, [['dogleg', 'Dogleg: each axis at full rate (Fanuc default)'], ['linear', 'Straight line']], v => { m.rapidPath = v; ch(); }))));
  add(h('h2', {}, 'At program start'), grid(1, field('Tool already in the spindle', select(String(m.startTool), [['0', 'None'], ...c.p.tools.map(t => [String(t.num), `T${t.num} ${t.name}`] as [string, string])], v => { m.startTool = +v; ch(); }))),
    check('Spindle already turning (M3)', m.startSpindle, v => { m.startSpindle = v; ch(); }));
  add(h('h2', {}, 'Control'), grid(1,
    field('M6 first sends Z to', select(m.toolChangeZ, [['home', 'G28 position'], ['ref2', 'G30 position'], ['none', 'Nowhere (stays put)']], v => { m.toolChangeZ = v; ch(); })),
    field('Numbers with no decimal point', select(m.noDecimal, [['units', 'X100 = 100 mm or inch'], ['increment', 'X100 = 0.100 mm or 0.0100 in']], v => { m.noDecimal = v; ch(); })),
    field('Units at power-on', select(m.powerOnUnits, [['mm', 'G21 millimetres'], ['inch', 'G20 inches']], v => { m.powerOnUnits = v; ch(); })),
    field('G76 / G87 shift direction', select(m.boreShift, [['+X', '+X'], ['-X', '-X'], ['+Y', '+Y'], ['-Y', '-Y']], v => { m.boreShift = v; ch(); }))),
    grid(3, field('G73 retract', n(m, 'g73Retract', true, 0)), field('G83 clearance', n(m, 'g83Clearance', true, 0)), field('Arc end error', n(m, 'arcRadiusTolerance', true, 0))),
    check('Block skip on: ignore lines starting with /', m.blockSkip, v => { m.blockSkip = v; ch(); }));
}

// -------------------------------------------------------------------- offsets
const calc = { key: 'G54', at: 'top' as 'top' | 'corner' | 'part' | 'typed', b: 0, q: [0, 0, 0] as [number, number, number] };
function offsets(c: Ctx, add: Add) {
  const hmc = c.p.machine.type === 'HMC', used = new Set(c.res.moves.map(m => m.wcs)), ax = hmc ? (['x', 'y', 'z', 'b'] as const) : (['x', 'y', 'z'] as const);
  add(h('p', { class: 'hint' }, `Machine position of program zero (${unit(c)}), without tool length. Changing an offset moves the path; the G-code is never rewritten. Offsets this program uses are bold.`));
  add(h('h2', {}, 'Work out an offset'));
  const st = placedStock(c.p), pt = placedPart(c.p);
  const cand = (): [number, number, number] | null => {
    if (calc.at === 'typed') return calc.q;
    if (calc.at === 'part') { if (!pt) return null; const o = transform(transform(new Float32Array(3), c.p.partPlace), c.p.setup); return [o[0], o[1], o[2]]; }
    if (!st) return null;
    // Bounds as the spindle sees them at this B angle.
    const m = c.p.machine, a = offsetForTablePoint([0, 0, 0], calc.b, m);
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < st.length; i += 3) {
      const o = offsetForTablePoint([st[i], st[i + 1], st[i + 2]], calc.b, m), v = [o.x - a.x, o.y - a.y, o.z - a.z];
      lo = lo.map((x, k) => Math.min(x, v[k])); hi = hi.map((x, k) => Math.max(x, v[k]));
    }
    return calc.at === 'top' ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]] : [lo[0], lo[1], hi[2]];
  };
  add(grid(hmc ? 2 : 1, field('Offset to set', select(calc.key, wcsKeys().slice(1).map(k => [k, k]), v => { calc.key = v; })),
    hmc ? field('Program B angle', numBox(c, () => calc.b, v => { calc.b = v!; })) : null),
    grid(1, field('Put program zero at', select(calc.at, [['top', 'Stock face towards the spindle, centre'], ['corner', 'Stock face towards the spindle, min X min Y corner'], ['part', 'Finished-part STL origin'], ['typed', 'A point on the table, typed below']], v => { calc.at = v; c.render(); }))),
    calc.at === 'typed' ? grid(3, ...['X', 'Y', 'Z'].map((l, i) => field(`Table ${l}`, numBox(c, () => calc.q[i], v => { calc.q[i] = v!; }, { len: true })))) : null,
    h('div', { class: 'row' }, h('button', {
      onclick: () => {
        const q = cand(), m = c.p.machine;
        if (!q) return toast(calc.at === 'part' ? 'Load a finished-part STL first' : 'Set up the stock first', true);
        const spindleSide = calc.at === 'top' || calc.at === 'corner';
        const o = spindleSide ? pos(q[0] + m.origin.x, q[1] + m.origin.y, q[2] + m.origin.z) : offsetForTablePoint(q, calc.b, m), e = c.p.offsets.EXT, old = c.p.offsets[calc.key];
        c.p.offsets[calc.key] = pos(o.x - e.x, o.y - e.y, o.z - e.z, old.b); c.changed('program'); c.render(); toast(`${calc.key} set`);
      },
    }, `Set ${calc.key}`)));
  add(h('h2', {}, 'Offset table'), h('table', { class: 't' }, h('tr', {}, h('th', {}, ''), ...ax.map(a => h('th', {}, a.toUpperCase()))),
    ...wcsKeys().map(k => h('tr', { class: used.has(k) ? 'used' : '' }, h('td', {}, k),
      ...ax.map(a => h('td', {}, numBox(c, () => c.p.offsets[k][a], v => { c.p.offsets[k][a] = v!; c.changed('program'); }, { len: a !== 'b' })))))));
}

// -------------------------------------------------------------------- tools
const TYPES: [ToolType, string][] = [['flat', 'Flat end mill'], ['ball', 'Ball end mill'], ['bull', 'Bull-nose end mill'], ['drill', 'Drill'], ['chamfer', 'Chamfer mill'], ['face', 'Face mill']];
const holderText = (hs: HolderSection[], k: number) => hs.map(x => { const f = (v: number) => String(+(v / k).toFixed(4)); return (x.d1 === x.d2 ? f(x.d1) : `${f(x.d1)}/${f(x.d2)}`) + 'x' + f(x.length); }).join(', ');
function parseHolder(s: string, k: number): HolderSection[] | null {
  if (!s.trim()) return [];
  const out: HolderSection[] = [];
  for (const part of s.split(',')) {
    const m = /^\s*(\d*\.?\d+)(?:\s*\/\s*(\d*\.?\d+))?\s*[xX×]\s*(\d*\.?\d+)\s*$/.exec(part);
    if (!m) return null;
    out.push({ d1: +m[1] * k, d2: +(m[2] ?? m[1]) * k, length: +m[3] * k });
  }
  return out;
}
function silhouette(t: Tool, c: Ctx): SVGElement {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'sil');
  const L = gaugeLength(t) + 8, R = Math.max(t.diameter, ...t.holder.map(s => Math.max(s.d1, s.d2))) / 2 + 6;
  // Drawn lying down: tip on the left.
  svg.setAttribute('viewBox', `${-6} ${-R} ${L} ${2 * R}`);
  const m = { ...c.p.machine, spindleNose: { diameter: 0, length: 0 } };
  const draw = (o: [number, number][], z0: number, fill: string) => {
    const p = document.createElementNS(NS, 'polygon');
    p.setAttribute('points', [...o.map(([r, z]) => `${z0 + z},${-r}`), ...[...o].reverse().map(([r, z]) => `${z0 + z},${r}`)].join(' '));
    p.setAttribute('fill', fill); svg.append(p);
  };
  for (const b of holderBodies(t, m)) draw(outline(b), b.z0, '#4b5258');
  const s = shankBody(t); if (s) draw(outline(s), s.z0, '#a9afb3');
  draw(outline(cutterBody(t)), 0, toolColor(t.num, c.p.tools));
  return svg;
}
function tools(c: Ctx, add: Add) {
  const ts = c.p.tools, k = c.inch ? 25.4 : 1, ch = () => { c.changed('program'); c.render(); };
  add(h('div', {}, ...ts.map(t => h('button', { class: 'tool' + (t.num === c.selTool ? ' sel' : ''), onclick: () => { c.selTool = t.num; c.render(); } },
    h('span', { class: 'sw', style: `background:${toolColor(t.num, ts)}` }), `T${t.num} ${t.name || TYPES.find(x => x[0] === t.type)![1]}`, h('span', {}, `Ø${fmt(t.diameter, c, c.inch ? 3 : 2)}`)))));
  add(h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { onclick: () => { const n = Math.max(0, ...ts.map(t => t.num)) + 1; ts.push(makeTool(n, 'flat', 10)); c.selTool = n; ch(); } }, 'Add tool'),
    ...[...new Set(c.res.moves.map(m => m.tool))].filter(n => n && !ts.some(t => t.num === n)).map(n => h('button', { onclick: () => { ts.push(makeTool(n, 'flat', 10)); ts.sort((a, b) => a.num - b.num); c.selTool = n; ch(); } }, `Add missing T${n}`))));
  const t = ts.find(x => x.num === c.selTool) ?? ts[0];
  if (!t) return;
  const n = (key: 'diameter' | 'cornerRadius' | 'tipDiameter' | 'fluteLength' | 'stickout' | 'shankDiameter' | 'angle', min = 0) => numBox(c, () => t[key], v => { t[key] = v!; if (key === 'diameter' && t.type === 'ball') t.cornerRadius = v! / 2; ch(); }, { len: key !== 'angle', min });
  add(h('h2', {}, `Tool T${t.num}`), silhouette(t, c) as unknown as HTMLElement, ...toolProblems(t).map(e => h('p', { class: 'err' }, e)));
  const num = numBox(c, () => t.num, v => { if (!Number.isInteger(v) || ts.some(x => x !== t && x.num === v)) { toast('That tool number is already used or not whole', true); c.render(); return; } t.num = v!; c.selTool = v!; ch(); }, { min: 1 });
  const nm = h('input', { type: 'text', value: t.name, onchange: () => { t.name = nm.value; c.changed('program'); c.render(); } });
  add(h('div', { class: 'grid', style: 'grid-template-columns:70px 1fr' }, field('Number', num), field('Name', nm)),
    grid(1, field('Type', select(t.type, TYPES, v => { const d = makeTool(t.num, v, t.diameter); t.type = v; t.cornerRadius = d.cornerRadius; t.angle = d.angle; t.tipDiameter = 0; ch(); }))),
    grid(3, field('Diameter', n('diameter', 0.001)), t.type === 'bull' || t.type === 'face' ? field('Corner radius', n('cornerRadius')) : null,
      t.type === 'drill' || t.type === 'chamfer' ? field(t.type === 'drill' ? 'Point angle' : 'Included angle', n('angle', 1)) : null, t.type === 'chamfer' ? field('Tip diameter', n('tipDiameter')) : null,
      field('Flute length', n('fluteLength', 0.001)), field('Stickout', n('stickout', 0.001)), field('Shank diameter', n('shankDiameter'))));
  const ht = h('input', { type: 'text', value: holderText(t.holder, k) });
  ht.onchange = () => { const p = parseHolder(ht.value, k); if (!p) { ht.classList.add('bad'); toast('Holder: write sections as diameter x length, e.g. 40x45, 63x25', true); return; } t.holder = p; ch(); };
  add(h('label', { class: 'f' }, h('span', {}, 'Holder sections from the nose up: diameter x length'), ht), h('p', { class: 'hint' }, 'Example: 40x45, 63x25. For a cone give both diameters: 20/32x60.'));
  add(h('dl', { class: 'kv' }, h('dt', {}, 'Real length, gauge line to tip'), h('dd', {}, `${fmt(gaugeLength(t), c)} ${unit(c)}`)),
    grid(2, field(`H${t.num} length offset`, numBox(c, () => t.h, v => { t.h = v; ch(); }, { len: true, empty: fmt(hValue({ ...t, h: null }), c) })),
      field(`D${t.num} radius`, numBox(c, () => t.d, v => { t.d = v; ch(); }, { len: true, empty: fmt(dValue({ ...t, d: null }), c) }))),
    h('p', { class: 'hint' }, 'Leave H and D empty to use the real length and half the diameter. A wrong H value shows the crash or air cut it would cause.'),
    h('button', { onclick: () => { ts.splice(ts.indexOf(t), 1); c.selTool = ts[0]?.num ?? 0; ch(); } }, `Delete T${t.num}`));
}

// -------------------------------------------------------------------- stock
async function loadStl(): Promise<{ name: string; scale: number; tris: Float32Array } | null> {
  const [f] = await pickFiles('.stl');
  if (!f) return null;
  try { return { name: f.name, scale: 1, tris: parseStl(await f.arrayBuffer()) }; } catch (e) { toast(`${f.name}: ${(e as Error).message}`, true); return null; }
}
function placement(c: Ctx, p: Placement): HTMLElement[] {
  const n = (k: keyof Placement, l: string) => field(l, numBox(c, () => p[k], v => { p[k] = v!; c.changed('statics'); }, { len: k.length === 1 }));
  return [grid(3, n('x', 'X'), n('y', 'Y'), n('z', 'Z')), grid(3, n('rx', 'Turn about X°'), n('ry', 'Turn about Y°'), n('rz', 'Turn about Z°'))];
}
function stock(c: Ctx, add: Add) {
  const s = c.p.stock, w: What = 'statics', n = (k: 'x' | 'y' | 'z' | 'diameter' | 'length', l: string) => field(l, numBox(c, () => s[k], v => { s[k] = v!; c.changed(w); }, { len: true, min: 0.01 }));
  const meshRow = (a: { name: string; scale: number }, clear: () => void) => h('div', { class: 'row' }, h('b', {}, a.name), select(String(a.scale) as '1' | '25.4', [['1', 'STL in mm'], ['25.4', 'STL in inches']], v => { a.scale = +v; c.changed(w); }), h('button', { onclick: clear }, 'Remove'));
  add(h('h2', {}, 'Stock'), h('div', { class: 'row' }, h('div', { class: 'seg' }, ...(['block', 'cylinder', 'stl'] as const).map(k => h('button', {
    class: s.kind === k ? 'on' : '', onclick: async () => {
      if (k === 'stl' && !s.stl) { const a = await loadStl(); if (!a) return; s.stl = a; }
      s.kind = k; c.changed(w); c.render();
    },
  }, { block: 'Block', cylinder: 'Cylinder', stl: 'STL' }[k])))));
  if (s.kind === 'block') add(grid(3, n('x', 'X'), n('y', 'Y'), n('z', 'Z')));
  if (s.kind === 'cylinder') add(grid(3, n('diameter', 'Diameter'), n('length', 'Length'), field('Axis', select(s.axis, [['X', 'X'], ['Y', 'Y'], ['Z', 'Z']], v => { s.axis = v; c.changed(w); }))));
  if (s.kind === 'stl' && s.stl) add(meshRow(s.stl, () => { s.stl = null; s.kind = 'block'; c.changed(w); c.render(); }));
  add(h('h2', {}, 'Position on the table'), h('p', { class: 'hint' }, `Moves stock and part together, measured from the ${c.p.machine.type === 'HMC' ? 'B centre at table-top height' : 'middle of the table top'}. Blocks and cylinders stand on their underside. The path stays where the work offsets put it.`), ...placement(c, c.p.setup));
  add(h('h2', {}, 'Finished part'));
  if (c.p.part) add(meshRow(c.p.part, () => { c.p.part = null; c.changed(w); c.render(); }), h('p', { class: 'hint' }, 'Position relative to the stock origin.'), ...placement(c, c.p.partPlace));
  else add(h('button', { onclick: async () => { const a = await loadStl(); if (a) { c.p.part = a; c.changed(w); c.render(); } } }, 'Load part STL'));
  add(h('h2', {}, 'Fixture'));
  if (c.p.fixture) add(meshRow(c.p.fixture, () => { c.p.fixture = null; c.changed(w); c.render(); }), ...placement(c, c.p.fixturePlace));
  else add(h('button', { onclick: async () => { const a = await loadStl(); if (a) { c.p.fixture = a; c.changed(w); c.render(); } } }, 'Load fixture STL'));
  add(h('h2', {}, 'Simulation grid'), grid(2, field(`Step size, ${unit(c)}`, numBox(c, () => c.p.resolution, v => { c.p.resolution = v!; c.changed('sim'); c.render(); }, { len: true, min: 0.02 })), field('Quick choice', select('' as string, [['', 'Pick'], ['1.5', 'Fast'], ['0.75', 'Normal'], ['0.4', 'Fine'], ['0.2', 'Very fine']], v => { if (v) { c.p.resolution = +v; c.changed('sim'); c.render(); } }))),
    h('p', { class: 'hint' }, 'Smaller steps show finer detail and take more time and memory.'));
  const b = placedStock(c.p); if (b) { const q = bounds(b); add(h('p', { class: 'hint' }, `Stock spans ${['X', 'Y', 'Z'].map((a, i) => `${a} ${fmt(q.min[i], c, 2)} to ${fmt(q.max[i], c, 2)}`).join(', ')} on the table.`)); }
}

// -------------------------------------------------------------------- show
function show(c: Ctx, add: Add) {
  const s = c.show, sc = () => c.showChanged(), f = c.filter, fc = () => c.filterChanged();
  const tg = (k: keyof Ctx['show'], l: string) => check(l, s[k], v => { s[k] = v; sc(); });
  if (c.simple) add(h('h2', {}, 'In the view'), tg('path', 'Toolpath'), tg('zeros', 'Program zero'));
  else add(h('h2', {}, 'In the view'), tg('path', 'Toolpath'), tg('onTop', 'Draw path in front of the stock'), tg('stock', 'Stock'), tg('part', 'Finished part'), tg('fixture', 'Fixture'), tg('tool', 'Tool and holder'), tg('table', 'Table'), tg('zeros', 'Program zeros'),
    c.p.machine.type === 'HMC' ? tg('machineView', 'Turn the table with B (machine view)') : null);
  add(h('h2', {}, 'Moves'), check('Feed moves (solid)', f.feeds, v => { f.feeds = v; fc(); }), check('Rapids (dashed)', f.rapids, v => { f.rapids = v; fc(); }));
  const group = <T,>(title: string, items: [T, string, string?][], hidden: Set<T>) => {
    if (!items.length) return;
    add(h('h2', {}, title), h('div', { class: 'row' }, h('button', { onclick: () => { hidden.clear(); fc(); c.render(); } }, 'All'), h('button', { onclick: () => { items.forEach(i => hidden.add(i[0])); fc(); c.render(); } }, 'None')),
      ...items.map(([k, l, col]) => check(l, !hidden.has(k), v => { if (v) hidden.delete(k); else hidden.add(k); fc(); }, col)));
  };
  const uniq = <T,>(g: (m: Ctx['res']['moves'][0]) => T) => [...new Set(c.res.moves.filter(m => m.kind === 'feed' || m.kind === 'rapid').map(g))];
  group('Tool', uniq(m => m.tool).map(t => [t, t ? c.simple ? `T${t}` : `T${t} ${c.p.tools.find(x => x.num === t)?.name ?? '(not in table)'}` : 'Before the first tool', c.color(t)]), f.tools);
  group('Operation', uniq(m => m.op).map(o => [o, c.res.operations[o]?.name ?? '']), f.ops);
  group('Work offset', uniq(m => m.wcs).map(x => [x, x]), f.wcs);
  if (c.geo.machine.type === 'HMC') group('B angle', uniq(moveB).sort((a, b) => a - b).map(b => [b, `B${b}`]), f.bs);
  if (c.res.moves.some(m => m.unverified)) add(h('p', { class: 'hint', style: `margin-top:12px;color:${UNVERIFIED}` }, 'Magenta: position not verified, see Checks.'));
}

// -------------------------------------------------------------------- compare
function compare(c: Ctx, add: Add) {
  const s = c.sim, u = unit(c);
  add(h('h2', {}, 'Material'), s.on && s.ready ? h('dl', { class: 'kv' }, h('dt', {}, 'Stock'), h('dd', {}, vol(s.stockVolume, c)), h('dt', {}, 'Removed so far'), h('dd', {}, vol(s.stockVolume - s.volume, c)), h('dt', {}, 'Remaining'), h('dd', {}, vol(s.volume, c))) : h('p', { class: 'hint' }, 'Turn on the cutting simulation first.'));
  add(h('h2', {}, 'Against the finished part'));
  if (!c.p.part) { add(h('p', { class: 'hint' }, 'Load the finished part STL in the Stock tab.')); return; }
  if (!s.on || !s.ready) return;
  if (!s.done) add(h('div', { class: 'row' }, h('button', { onclick: () => c.runAll() }, 'Cut whole program first')), h('p', { class: 'hint' }, 'The comparison uses the stock as cut at the playhead.'));
  add(h('div', { class: 'row' }, h('button', { class: c.compare.on ? 'on' : 'main', disabled: c.compare.busy, onclick: () => c.setCompare(!c.compare.on) }, c.compare.busy ? 'Comparing…' : c.compare.on ? 'Back to tool colours' : 'Compare now')),
    grid(2, field(`Shown as good within ±${u}`, numBox(c, () => c.p.tolerance, v => { c.p.tolerance = v!; if (c.compare.on) c.setCompare(true); }, { len: true, min: 0.001 }))));
  const r = c.compare.result;
  if (c.compare.on && r) {
    add(h('div', { class: 'scale' }), h('div', {}, h('span', {}, 'Gouge'), h('span', {}, 'On size'), h('span', {}, 'Leftover')),
      h('dl', { class: 'kv' }, h('dt', {}, 'Leftover stock'), h('dd', {}, vol(r.leftover, c)), h('dt', {}, 'Thickest leftover'), h('dd', {}, `${fmt(r.maxLeft, c)} ${u}`), h('dt', {}, 'Gouged from part'), h('dd', {}, vol(r.gouge, c)), h('dt', {}, 'Deepest gouge'), h('dd', {}, `${fmt(r.maxGouge, c)} ${u}`), h('dt', {}, 'Part volume'), h('dd', {}, vol(r.partVolume, c))),
      h('p', { class: 'hint' }, `Measured on the grid (${fmt(c.p.resolution, c, 2)} ${u}). Small volumes come from the grid and the STL facets. Full colour is reached at ten times the tolerance.`));
  }
  add(h('button', { onclick: () => { const p = placedPart(c.p); if (p) download('part-as-placed.stl', writeStl(p), 'model/stl'); } }, 'Save part as placed (STL)'));
}
function transformPanel(c: Ctx, add: Add) {
  const x = c.xf, n = (k: keyof Ctx['xf'], label: string) => {
    const i = h('input', { type: 'number', step: 'any', id: `xf-${k}`, value: String(+x[k].toFixed(6)) });
    i.oninput = () => { const v = i.value.trim() === '' ? 0 : Number(i.value); i.classList.toggle('bad', !Number.isFinite(v) || !i.validity.valid); x[k] = i.validity.valid ? v : NaN; c.previewTransform(); };
    i.onkeydown = e => { if (e.key === 'Enter') c.applyTransform(); };
    return field(label, i);
  };
  const centre = (cx: number, cy: number) => { x.cx = cx; x.cy = cy; c.previewTransform(); c.render(); };
  if (!c.res.moves.length) { add(h('p', { class: 'hint' }, 'Open a program first.')); return; }
  add(h('h2', {}, 'Rotate'), grid(1, n('angle', 'Degrees, + is counter-clockwise from above')),
    h('div', { class: 'row' }, ...[90, 180, -90].map(a => h('button', { onclick: () => { x.angle = a; c.previewTransform(); c.render(); } }, `${a}°`))),
    h('p', { class: 'hint' }, 'Turn about this point:'), grid(2, n('cx', 'Centre X'), n('cy', 'Centre Y')),
    h('div', { class: 'row' }, h('button', { onclick: () => centre(0, 0) }, 'Program zero'), h('button', { onclick: () => { const p = c.pathCentre(); if (p) centre(...p); } }, 'Middle of cut')),
    h('h2', {}, 'Move'), h('p', { class: 'hint' }, 'Added after the turn, in program units.'), grid(3, n('dx', 'X'), n('dy', 'Y'), n('dz', 'Z')),
    check('Add a comment line saying what was done', c.xfNote, v => { c.xfNote = v; }),
    h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'main', id: 'xf-go', onclick: () => c.applyTransform() }, 'Make new G-code'), c.xfUndo ? h('button', { onclick: () => c.undoTransform() }, 'Undo') : null),
    h('p', { class: 'hint' }, 'The orange path is a preview. The new program is read back and compared with the original path before it is used. Your file on disk does not change until you save.'),
    h('p', { class: 'hint' }, 'Turn the part or its clamps to match, and check that the rapids still clear them.'));
}
function limits(_c: Ctx, add: Add) {
  add(h('h2', {}, 'What this app does not check'), ...NOT_CHECKED.flatMap(([t, d]) => [h('p', {}, h('b', {}, t + '. '), d)]));
  add(h('h2', {}, 'Your files'), h('p', {}, 'Programs, STL files and settings stay in this browser. The app has no server and sends nothing. Settings (not STL files) are remembered in this browser; use Save project to keep everything in one file.'));
}
