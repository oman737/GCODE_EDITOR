import './style.css';
import { h, download, pickFiles, toast } from './dom';
import { Editor } from './editor';
import { CodeView } from './codeView';
import { Viewport, type Section } from './viewport';
import { PALETTE, toolColor, CRASH } from './colors';
import { fmt, panel, SIMPLE_TABS, TABS, tabLabel, unit, type Tab } from './panels';
import type { Ctx, Issue, What } from './state';
import { readSimple } from '../core/simple';
import { addNote, cosSin, transformProgram, TransformError, type Transform } from '../core/transform';
import { interpret } from '../core/interpreter';
import { tipInTable } from '../core/kinematics';
import { bounds } from '../core/mesh';
import { moveB, PathGeometry, type Filter } from '../core/path';
import { deserialize, emptyProject, placedFixture, placedPart, placedStock, serialize, type Project } from '../core/project';
import { checkTravel } from '../core/travel';
import { norm360, type SourceFile } from '../core/types';
import { SimClient } from './simClient';
import type { FromWorker } from '../worker/sim.worker';
import { SAMPLES } from '../samples';

// Storage keys keep the app's first name so that saved settings survive the rename.
const STORE = 'mill-check-project';
const MODE = 'mill-check-mode';
const SPEEDS = [0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 1000];
const noTransform = (): Transform => ({ angle: 0, cx: 0, cy: 0, dx: 0, dy: 0, dz: 0 });
const newFilter = (): Filter => ({ tools: new Set(), ops: new Set(), wcs: new Set(), bs: new Set(), rapids: true, feeds: true });

class App implements Ctx {
  p: Project = emptyProject();
  res = interpret({ files: [], machine: this.p.machine, offsets: this.p.offsets, tools: this.p.tools });
  geo = new PathGeometry([], [], this.p.machine);
  filter = newFilter();
  inch = false;
  simple = true;
  private edited = false;
  xf: Transform = noTransform();
  xfNote = true;
  private xfBefore: { files: SourceFile[]; edited: boolean } | null = null;
  get xfUndo() { return this.xfBefore !== null; }
  private editor = new Editor(t => this.textEdited(t), l => this.gotoLine(this.file, l, false));
  travel: Issue[] = [];
  simIssues: Issue[] = [];
  selTool = 1;
  sim: Ctx['sim'] = { on: true, ready: false, error: '', stockVolume: 0, volume: 0, done: false, warnings: [] };
  compare: Ctx['compare'] = { on: false, busy: false, result: null };
  show: Ctx['show'] = { path: true, onTop: true, stock: true, part: false, fixture: true, tool: true, table: true, zeros: true, machineView: false };

  private view = new Viewport();
  private code = new CodeView(l => this.gotoLine(this.file, l));
  private tab: Tab = 'Checks';
  private file = 0;
  private t = 0;
  private playing = false;
  private speed = 10;
  private curMove = -1;
  private section: Section = { on: false, axis: 'x', at: 0, flip: false };
  private timer: Record<string, number> = {};
  private el!: Record<'files' | 'dro' | 'tabs' | 'side' | 'status' | 'time' | 'mode' | 'savebtn' | 'code' | 'note' | 'sect' | 'simstate' | 'play' | 'simbtn' | 'center' | 'unit', HTMLElement>;
  private tl!: HTMLCanvasElement;

  constructor() {
    this.build();
    this.view.onPick = (m, tau) => { this.pause(); this.editor.flush(); const mv = this.geo.moves[m]; if (!mv) return; this.seek(mv.t0 + mv.dt * tau, m); if (this.simple) this.editor.focusLine(mv.line); };
    try { this.simple = localStorage.getItem(MODE) !== 'full'; } catch { /* storage blocked: start in the simple view */ }
    window.addEventListener('beforeunload', ev => { this.editor.flush(); if (this.edited) ev.preventDefault(); });
    let stored: string | null = null;
    try { stored = localStorage.getItem(STORE); } catch { /* storage blocked: start empty */ }
    if (stored) try { this.p = deserialize(stored); this.selTool = this.p.tools[0]?.num ?? 0; if (stored.includes('"f32":""')) toast('Settings restored. STL files are not remembered: load them again in the Stock tab, or open a saved project'); } catch { /* unreadable autosave: start empty */ }
    this.applyMode();
    let last = performance.now();
    const loop = (now: number) => { requestAnimationFrame(loop); const dt = Math.min(0.1, (now - last) / 1000); last = now; if (this.playing) this.tick(dt); };
    requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------ layout
  private build() {
    const e = {} as App['el'];
    const btn = (label: string, on: () => void, cls = '', title?: string) => h('button', { class: cls, onclick: on, title }, label);
    const sample = h('select', { 'aria-label': 'Open a sample' }, h('option', { value: '' }, 'Samples'), ...SAMPLES.map((s, i) => h('option', { value: i }, s.name)));
    sample.className = 'full-only';
    sample.onchange = () => { if (sample.value !== '' && this.mayDiscard()) this.load(SAMPLES[+sample.value].make()); sample.value = ''; };
    const top = h('header', {}, h('h1', {}, 'ChipHawk'), e.mode = h('div', { class: 'seg' }),
      btn('Open program', async () => this.openFiles(await pickFiles('.nc,.tap,.txt,.cnc,.ngc,.eia,.min,.mpf,.ptp,*', true)), 'main', 'Several files may be chosen; the first is the main program, the others are searched for subprograms'),
      e.savebtn = btn('Save program', () => this.saveProgram(), 'simple-only', 'Saves the G-code exactly as shown in the editor'),
      sample, btn('Open project', async () => { const [f] = await pickFiles('.json'); if (f && this.mayDiscard()) this.openProject(await f.text()); }, 'full-only'),
      btn('Save project', () => download('chiphawk-project.json', serialize(this.p), 'application/json'), 'full-only', 'Program, setup, tools, offsets and STL files in one file on your disk'),
      e.unit = btn('Show inch', () => { this.inch = !this.inch; this.el.unit.textContent = this.inch ? 'Show mm' : 'Show inch'; this.render(); this.drawDro(); this.drawSection(); }, 'full-only'),
      h('span', { class: 'gap' }), e.simbtn = btn('Cutting simulation: off', () => this.setSim(!this.sim.on)), e.status = h('button', { class: 'status', onclick: () => this.setTab('Checks') }));
    const left = h('section', { class: 'left' }, e.files = h('div', { class: 'files', role: 'tablist' }), e.code = h('div', { class: 'codebox' }), e.dro = h('div', { class: 'dro' }));
    const views = h('div', { class: 'seg' }, ...(['iso', 'top', 'front', 'right', 'fit'] as const).map(v => btn({ iso: 'Iso', top: 'Top', front: 'Front', right: 'Right', fit: 'Fit' }[v], () => this.view.look(v))));
    const center = h('main', { class: 'center' }, this.view.el, h('div', { class: 'vtools' }, views, e.sect = h('div', { class: 'sect' })), e.note = h('div', {}));
    const side = h('section', { class: 'side' }, e.tabs = h('div', { class: 'tabs', role: 'tablist' }), e.side = h('div', { class: 'panel' }));
    this.tl = h('canvas');
    const tl = h('div', { class: 'tl', tabIndex: 0, role: 'slider', 'aria-label': 'Timeline', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 }, this.tl);
    const sp = h('select', { 'aria-label': 'Playback speed' }, ...SPEEDS.map(s => h('option', { value: s, selected: s === this.speed }, `${s}× speed`)));
    sp.onchange = () => { this.speed = +sp.value; };
    const bar = h('footer', {}, h('div', { class: 'seg' }, btn('⏮', () => { this.pause(); this.seek(0, 0); }, '', 'Start (Home)'), btn('◀', () => this.step(-1), '', 'Previous move (left arrow)'),
      e.play = btn('▶', () => this.toggle(), '', 'Play or pause (space)'), btn('▶|', () => this.step(1), '', 'Next move (right arrow)'), btn('⏭', () => { this.pause(); this.seek(this.res.totalTime); }, '', 'End (End)')),
      sp, tl, e.time = h('div', { class: 'time' }), e.simstate = h('div', { class: 'simstate' }));
    document.getElementById('app')!.append(top, left, center, side, bar);
    e.center = center; this.el = e;
    const drag = (ev: PointerEvent) => { const r = tl.getBoundingClientRect(); this.seek(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * this.res.totalTime); };
    tl.addEventListener('pointerdown', ev => { this.pause(); tl.setPointerCapture(ev.pointerId); drag(ev); });
    tl.addEventListener('pointermove', ev => { if (tl.hasPointerCapture(ev.pointerId)) drag(ev); });
    new ResizeObserver(() => this.drawTimeline()).observe(tl);
    window.addEventListener('keydown', ev => {
      if ((ev.target as HTMLElement).closest('input, select, textarea')) return;
      const k = ev.key, act = k === ' ' && !(ev.target as HTMLElement).closest('button') ? () => this.toggle() : k === 'ArrowRight' ? () => this.step(1) : k === 'ArrowLeft' ? () => this.step(-1) : k === 'Home' ? () => this.seek(0, 0) : k === 'End' ? () => this.seek(this.res.totalTime) : null;
      if (act) { ev.preventDefault(); act(); }
    });
    for (const n of ['dragover', 'dragleave', 'drop'] as const) document.body.addEventListener(n, ev => {
      ev.preventDefault(); center.classList.toggle('drop', n === 'dragover');
      if (n === 'drop') this.openFiles([...ev.dataTransfer?.files ?? []]);
    });
    this.drawSection();
  }
  private applyMode() {
    document.getElementById('app')!.classList.toggle('simple', this.simple);
    this.el.mode.replaceChildren(...([[true, 'View and edit'], [false, 'Machine simulation']] as const).map(([v, l]) => h('button', { class: v === this.simple ? 'on' : '', 'aria-pressed': v === this.simple ? 'true' : 'false', onclick: () => this.setMode(v) }, l)));
    this.el.code.replaceChildren(this.simple ? this.editor.el : this.code.el);
    if (this.simple && !SIMPLE_TABS.includes(this.tab)) this.tab = 'Checks';
    if (this.simple) this.section.on = false; else if (this.el.unit) { this.inch = false; this.el.unit.textContent = 'Show inch'; }
    this.view.simple = this.simple; this.filter = newFilter(); this.curMove = -1; this.t = 0;
    this.reparse(); this.statics(); this.drawSection(); this.view.look('iso'); this.render();
  }
  private setMode(simple: boolean) {
    if (simple === this.simple) return;
    this.pause(); this.editor.flush(); this.simple = simple;
    try { localStorage.setItem(MODE, simple ? 'simple' : 'full'); } catch { /* not remembered */ }
    this.applyMode();
  }
  color(tool: number): string {
    if (!this.simple) return toolColor(tool, this.p.tools);
    const i = [...new Set(this.res.operations.map(o => o.tool))].indexOf(tool);
    return PALETTE[Math.max(0, i) % PALETTE.length];
  }
  pathCentre(): [number, number] | null {
    const u = this.inch ? 25.4 : 1, lo = [Infinity, Infinity], hi = [-Infinity, -Infinity], { moves } = this.geo;
    for (const m of moves) if (m.kind === 'feed') for (let i = 0; i < m.pts.length; i += 5) for (let k = 0; k < 2; k++) { lo[k] = Math.min(lo[k], m.pts[i + k]); hi[k] = Math.max(hi[k], m.pts[i + k]); }
    return hi[0] < lo[0] ? null : [0, 1].map(k => +((lo[k] + hi[k]) / 2 / u).toFixed(4)) as [number, number];
  }
  previewTransform() {
    const x = this.xf, u = this.inch ? 25.4 : 1, on = this.simple && this.tab === 'Rotate / move' && Object.values(x).every(Number.isFinite) && (x.angle % 360 !== 0 || !!x.dx || !!x.dy || !!x.dz);
    const [c, s] = cosSin(x.angle);
    this.view.setGhost(on ? { c, s, cx: x.cx * u, cy: x.cy * u, dx: x.dx * u, dy: x.dy * u, dz: x.dz * u } : null);
  }
  applyTransform() {
    this.editor.flush(); this.pause();
    const x = this.xf, f = this.p.files;
    if (!(x.angle % 360) && !x.dx && !x.dy && !x.dz && Object.values(x).every(Number.isFinite)) { toast('Enter an angle or a distance first'); return; }
    try {
      const r = transformProgram(f, this.p.machine, x), n = (v: number) => String(+v.toFixed(5));
      const turn = x.angle % 360 !== 0, moved = x.dx || x.dy || x.dz;
      const what = [turn ? `ROTATED ${n(x.angle)} DEG CCW ABOUT X${n(x.cx)} Y${n(x.cy)}` : '', moved ? `MOVED X${n(x.dx)} Y${n(x.dy)} Z${n(x.dz)}` : ''].filter(Boolean).join(' THEN ');
      this.xfBefore = { files: f.map(q => ({ ...q })), edited: this.edited };
      // A new name, so that saving does not land on the original by accident.
      const tag = [turn ? `rot${n(x.angle)}` : '', moved ? 'moved' : ''].filter(Boolean).join('-');
      this.p.files = r.files.map((q, i) => ({ name: q.name.replace(/(\.[^.]*)?$/, e => `-${tag}${e}`), text: this.xfNote && i === 0 ? addNote(q.text, what) : q.text }));
      this.xf = noTransform(); this.edited = true;
      this.filter = newFilter(); this.t = 0; this.reparse(); this.render(); this.view.look('fit');
      toast(r.warnings.length ? r.warnings.join('. ') : `New G-code made: ${r.changed} lines changed, path checked. Use Save program to keep it`, r.warnings.length > 0);
    } catch (e) {
      if (!(e instanceof TransformError)) throw e;
      toast((e.line ? `${f.length > 1 ? f[e.file].name + ', ' : ''}line ${e.line}: ` : '') + e.message + '. Nothing was changed', true);
      if (e.line) { this.showFile(e.file); this.editor.focusLine(e.line); }
    }
  }
  undoTransform() {
    if (!this.xfBefore) return;
    this.p.files = this.xfBefore.files; this.edited = this.xfBefore.edited; this.xfBefore = null;
    this.t = 0; this.reparse(); this.render(); this.view.look('fit'); toast('Back to the program as it was');
  }
  /** Typing in the editor. Line endings of the original file are kept. */
  private textEdited(text: string) {
    const f = this.p.files[this.file];
    if (f) { if (f.text.includes('\r\n')) text = text.replace(/\n/g, '\r\n'); if (text === f.text) return; f.text = text; } else this.p.files = [{ name: 'program.nc', text }];
    this.edited = true; this.xfBefore = null;
    this.reparse(true); this.render();
  }
  private async saveProgram() {
    this.editor.flush();
    const f = this.p.files[this.file];
    if (!f) { toast('There is no program to save'); return; }
    if (f.text.includes('\ufffd')) toast('Some characters in this file could not be read when it was opened and will be saved as \ufffd. Check the comments', true);
    const pick = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<{ name: string; createWritable(): Promise<{ write(s: string): Promise<void>; close(): Promise<void> }> }> }).showSaveFilePicker;
    if (pick) {
      try { const to = await pick({ suggestedName: f.name }), w = await to.createWritable(); await w.write(f.text); await w.close(); f.name = to.name; toast(`Saved ${to.name}`); }
      catch (e) { if ((e as Error).name !== 'AbortError') toast(`Not saved: ${(e as Error).message}`, true); return; }
    } else download(f.name, f.text, 'text/plain');
    this.edited = false; this.fileTabs();
  }
  private setTab(t: Tab) { this.tab = t; this.render(); }
  render() {
    const y = this.el.side.scrollTop, same = this.el.side.dataset.tab === this.tab;
    this.el.tabs.replaceChildren(...(this.simple ? SIMPLE_TABS : TABS).map(t => h('button', { role: 'tab', 'aria-selected': t === this.tab ? 'true' : 'false', onclick: () => this.setTab(t) }, tabLabel(t, this.simple))));
    const n = panel(this.tab, this); n.dataset.tab = this.tab;
    this.el.side.replaceWith(n); this.el.side = n;
    if (same) n.scrollTop = y;
    this.drawStatus(); this.previewTransform();
  }
  private drawStatus() {
    const bad = this.res.diagnostics.filter(d => d.severity === 'error' || d.severity === 'unsupported').length + new Set([...this.travel, ...this.simIssues].map(i => i.type + i.file + ':' + i.line)).size;
    const warn = this.res.diagnostics.filter(d => d.severity === 'warning').length, s = this.el.status;
    s.className = 'status ' + (bad ? 'bad' : warn ? 'warn' : 'good');
    s.textContent = !this.p.files.length ? 'No program' : bad ? `${bad} problem${bad > 1 ? 's' : ''}` : warn ? `${warn} warning${warn > 1 ? 's' : ''}` : 'No problems found';
    this.el.simbtn.textContent = `Cutting simulation: ${this.sim.on ? 'on' : 'off'}`; this.el.simbtn.className = 'full-only' + (this.sim.on ? ' on' : '');
    const first = this.res.moves.find(m => m.unverified);
    this.el.note.replaceChildren(
      ...(first ? [h('div', { class: 'note bad' }, `Not trustworthy from line ${first.line}: an earlier block was not executed. `, h('button', { onclick: () => this.setTab('Checks') }, 'See why'))] : []),
      ...(!first && !this.simple && this.pathMissesStock() ? [h('div', { class: 'note bad' }, 'The cutting path does not reach the stock. ', h('button', { onclick: () => this.setTab('Offsets') }, 'Set the work offset'))] : []),
      this.simple ? h('div', { class: 'note' }, 'Programmed path only. Nothing is checked against the machine, tool or stock.') : h('div', { class: 'note' }, 'Not a substitute for a dry run. ', h('button', { onclick: () => this.setTab('Not checked') }, 'What this does not check')));
  }
  /** True when no feed move comes near the stock, which nearly always means a work offset is not set. */
  private pathMissesStock(): boolean {
    const st = placedStock(this.p); if (!st) return false;
    const b = bounds(st), g = this.geo, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], R = Math.max(1, ...this.p.tools.map(t => t.diameter / 2));
    g.moves.forEach((m, i) => { if (m.kind === 'feed') for (let v = g.first[i] * 3; v < g.first[i + 1] * 3; v++) { const k = v % 3, x = g.xyz[v]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; } });
    return lo[0] !== Infinity && [0, 1, 2].some(k => lo[k] > b.max[k] + R || hi[k] < b.min[k] - R);
  }
  private drawSection() {
    const s = this.section, k = 'xyz'.indexOf(s.axis), st = placedStock(this.p), b = st ? bounds(st) : { min: [-100, -100, -100], max: [100, 100, 100] };
    const lo = b.min[k] - 1, hi = b.max[k] + 1;
    const apply = () => this.view.setSection(s);
    if (!s.on) { this.el.sect.replaceChildren(h('button', { onclick: () => { s.on = true; s.at = (lo + hi) / 2; this.drawSection(); } }, 'Section view')); apply(); return; }
    const out = h('output', {}, fmt(s.at, this, 2)), r = h('input', { type: 'range', min: String(lo), max: String(hi), step: String((hi - lo) / 500), 'aria-label': 'Section position' });
    r.value = String(s.at); r.oninput = () => { s.at = +r.value; out.textContent = fmt(s.at, this, 2); apply(); };
    const ax = h('select', { 'aria-label': 'Section axis' }, ...(['x', 'y', 'z'] as const).map(a => h('option', { value: a, selected: a === s.axis }, `Section ${a.toUpperCase()}`)));
    ax.onchange = () => { s.axis = ax.value as 'x'; const i = 'xyz'.indexOf(s.axis); s.at = (b.min[i] + b.max[i]) / 2; this.drawSection(); };
    this.el.sect.replaceChildren(ax, r, out, h('button', { onclick: () => { s.flip = !s.flip; apply(); } }, 'Flip'), h('button', { onclick: () => { s.on = false; this.drawSection(); } }, 'Close'));
    apply();
  }

  // ------------------------------------------------------------------ files
  private mayDiscard() { return !this.edited || confirm('The program has changes that are not saved to a file. Open another one and lose them?'); }
  private async openFiles(files: File[]) {
    if (!files.length) return;
    this.editor.flush();
    if (!this.mayDiscard()) return;
    const nc: SourceFile[] = [];
    for (const f of files) {
      if (/\.stl$/i.test(f.name)) { toast('Load STL files from the Stock tab, so it is clear what each one is', true); continue; }
      const text = await f.text();
      if (/\.json$/i.test(f.name)) { this.openProject(text); return; }
      if (text.includes('\u0000')) { toast(`${f.name} is not a text file`, true); continue; }
      nc.push({ name: f.name, text });
    }
    if (nc.length) {
      this.edited = false; this.xfBefore = null; this.xf = noTransform(); this.p.files = nc; this.file = 0; this.filter = newFilter(); this.t = 0; this.reparse(); this.render(); this.view.look('fit'); }
  }
  private openProject(text: string) { try { this.load(deserialize(text)); } catch (e) { toast((e as Error).message, true); } }
  private load(p: Project) {
    this.edited = false; this.xfBefore = null; this.xf = noTransform(); this.pause(); this.p = p; this.file = 0; this.t = 0; this.filter = newFilter(); this.selTool = p.tools[0]?.num ?? 0; this.compare = { on: false, busy: false, result: null };
    this.section.on = false;
    this.reparse(); this.statics(); this.drawSection(); this.view.look('iso'); this.render();
  }
  private save() {
    clearTimeout(this.timer.save);
    this.timer.save = window.setTimeout(() => { try { localStorage.setItem(STORE, serialize(this.p, false)); } catch { /* too large or blocked: Save project still works */ } }, 500);
  }

  // ------------------------------------------------------------------ rebuilds
  changed(what: What) {
    clearTimeout(this.timer[what]);
    this.timer[what] = window.setTimeout(() => {
      if (what === 'program') { this.reparse(); if (this.tab === 'Checks' || this.tab === 'Show') this.render(); else this.drawStatus(); }
      else if (what === 'statics') { this.statics(); this.drawSection(); if (this.tab === 'Stock') this.render(); else this.drawStatus(); }
      this.resetSim();
    }, 120);
    this.save();
  }
  private reparse(typing = false) {
    const p = this.p;
    this.res = interpret({ files: p.files, machine: p.machine, offsets: p.offsets, tools: p.tools });
    this.geo = new PathGeometry(this.res.moves, p.tools, p.machine);
    if (this.simple) { const s = readSimple(p.files, p.machine); this.res = s.res; this.geo = s.geo; this.inch = s.res.units === 'inch'; }
    this.travel = (this.simple ? [] : checkTravel(this.res.moves, p.machine)).map(i => {
      const m = this.res.moves[i.move];
      return { type: 'Over-travel', move: i.move, file: m.file, line: m.line, message: `${i.axis} reaches ${fmt(i.value, this)}, limit ${fmt(i.limit, this)} ${unit(this)} (machine)` };
    });
    this.fileTabs();
    if (!this.simple) this.code.setText(p.files[this.file]?.text ?? ''); else if (!typing) this.editor.setText(p.files[this.file]?.text ?? '');
    this.marks();
    this.view.setMachine(this.geo.machine);
    this.view.setPath(this.geo, this.filter, n => this.color(n));
    this.zeros();
    this.t = Math.min(this.t, this.res.totalTime); this.curMove = -1;
    this.resetSim(); this.quiet = typing; this.seek(this.t); this.quiet = false; this.drawTimeline(); this.drawStatus(); this.save();
  }
  private quiet = false;
  private zeros() {
    if (this.simple) { this.view.setZeros([{ name: 'X0 Y0 Z0', at: [0, 0, 0], b: 0 }]); return; }
    const seen = new Map<string, { name: string; at: [number, number, number]; b: number }>(), { offsets: o, machine: m } = this.p;
    for (const mv of this.res.moves) {
      const b = moveB(mv);
      if (mv.kind !== 'feed' || seen.has(mv.wcs + b) || seen.size > 24) continue;
      const w = o[mv.wcs], e = o.EXT;
      seen.set(mv.wcs + b, { name: mv.wcs + (m.type === 'HMC' ? ` B${b}` : ''), b, at: tipInTable({ x: w.x + e.x, y: w.y + e.y, z: w.z + e.z, b }, 0, m) });
    }
    this.view.setZeros([...seen.values()]);
  }
  private statics() {
    const on = !this.simple;
    this.view.setStatic('stock', on ? placedStock(this.p) : null); this.view.setStatic('part', on ? placedPart(this.p) : null); this.view.setStatic('fixture', on ? placedFixture(this.p) : null);
    this.resetSim(); this.showChanged(); this.save();
  }
  private marks() {
    const iss = new Map<number, string>();
    for (const i of [...this.travel, ...this.simIssues]) if (i.file === this.file) iss.set(i.line, (iss.get(i.line) ? iss.get(i.line) + '\n' : '') + `${i.type}: ${i.message}`);
    if (this.simple) { this.editor.setMarks(this.res.diagnostics.filter(d => d.file === this.file)); return; }
    this.code.setMarks(this.res.diagnostics.filter(d => d.file === this.file), iss);
  }
  private showFile(i: number) {
    if (i === this.file) return;
    this.editor.flush();
    this.file = i; if (this.simple) this.editor.setText(this.p.files[i].text); else this.code.setText(this.p.files[i].text); this.marks();
    this.fileTabs();
  }
  private fileTabs() {
    const f = this.p.files;
    this.el.files.replaceChildren(...(f.length ? f.map((x, i) => h('button', { role: 'tab', 'aria-selected': i === this.file ? 'true' : 'false', title: i ? 'Searched for subprograms' : 'Main program', onclick: () => this.showFile(i) }, x.name + (this.simple && this.edited && i === this.file ? ' (edited)' : ''))) : [h('span', { class: 'empty' }, 'Open a program or drop it here.')]),
      ...(this.file > 0 ? [h('button', { onclick: () => { f.unshift(...f.splice(this.file, 1)); this.file = 0; this.filter = newFilter(); this.t = 0; this.reparse(); this.render(); } }, 'Use as main program')] : []));
  }
  filterChanged() { this.view.setPath(this.geo, this.filter, n => this.color(n)); }
  showChanged() {
    const s = this.show;
    this.view.show('path', s.path); this.view.pathOnTop(s.onTop); this.view.show('part', s.part); this.view.show('fixture', s.fixture); this.view.show('tool', s.tool); this.view.show('table', s.table && !this.simple); this.view.show('zeros', s.zeros);
    this.view.show('stock', s.stock && (!this.sim.on || !!this.sim.error)); this.view.show('chunks', s.stock && this.sim.on && !this.simple);
    this.view.machineView = s.machineView && !this.simple; this.drawTool();
  }

  // ------------------------------------------------------------------ playback
  goto(file: number, line: number, move?: number) {
    this.showFile(file);
    if (move !== undefined) { this.pause(); const m = this.geo.moves[move]; this.seek(m.t0 + m.dt, move); } else this.gotoLine(file, line);
    if (this.simple) this.editor.focusLine(line);
  }
  private gotoLine(file: number, line: number, scroll = true) {
    this.pause(); this.quiet = !scroll;
    const i = this.geo.moves.findIndex(m => m.file === file && m.line === line);
    if (i >= 0) this.seek(this.geo.moves[i].t0 + this.geo.moves[i].dt, i); else { this.code.setCurrent(line); this.editor.setCurrent(line, scroll); this.view.highlight(null); }
    if (i >= 0) this.editor.setCurrent(line, scroll);
    this.quiet = false;
  }
  private toggle() {
    if (this.playing) return this.pause();
    if (!this.res.moves.length) return;
    if (this.t >= this.res.totalTime - 1e-6) this.seek(0, 0);
    this.playing = true; this.el.play.textContent = '❚❚';
  }
  private pause() { this.playing = false; if (this.el) this.el.play.textContent = '▶'; }
  private tick(dt: number) {
    // Playback waits for the cutting to keep up, so the tool never runs ahead of the stock by more than a blink.
    if (this.sim.on && !this.simple && !this.sim.error && (!this.sim.ready || this.t - this.simTime > Math.max(0.05, 0.15 * this.speed))) return;
    const t = this.t + dt * this.speed;
    if (t >= this.res.totalTime) { this.seek(this.res.totalTime); this.pause(); } else this.seek(t);
  }
  private step(d: 1 | -1) {
    this.pause();
    const n = this.geo.moves.length; if (!n) return;
    const m = this.geo.moves[this.curMove], end = m.t0 + m.dt;
    let i = this.curMove;
    if (d === 1) i = this.t < end - 1e-9 ? i : Math.min(n - 1, i + 1); else i = Math.max(0, i - 1);
    this.seek(this.geo.moves[i].t0 + this.geo.moves[i].dt, i);
  }
  /** move pins the current move where several share the same instant. */
  private seek(t: number, move?: number) {
    this.t = Math.min(this.res.totalTime, Math.max(0, t));
    const i = this.geo.moves.length ? move ?? this.geo.moveAt(this.t) : -1;
    if (i !== this.curMove) {
      this.curMove = i;
      if (i >= 0) { const m = this.geo.moves[i]; this.showFile(m.file); this.code.setCurrent(m.line); if (!this.quiet) this.editor.setCurrent(m.line); }
      this.view.highlight(i >= 0 ? i : null);
    }
    this.drawTool(); this.drawDro(); this.drawHead(); this.simSeek();
  }
  private point() {
    const i = this.curMove; if (i < 0) return null;
    const m = this.geo.moves[i];
    return this.geo.atTau(i, m.dt > 0 ? Math.min(1, Math.max(0, (this.t - m.t0) / m.dt)) : 1);
  }
  private drawTool() {
    const p = this.point(); if (!p) { this.view.setTool(null, [0, 0, 0], 0, ''); this.view.setDot(null); return; }
    if (this.simple) { this.view.setTool(null, p.tip, p.gauge.b, ''); this.view.setDot(p.tip, p.gauge.b); return; }
    this.view.setDot(null);
    const t = this.p.tools.find(t => t.num === this.geo.moves[p.move].tool) ?? null;
    this.view.setTool(t, p.tip, p.gauge.b, t ? toolColor(t.num, this.p.tools) : '');
  }
  private drawDro() {
    const p = this.point(), hmc = this.geo.machine.type === 'HMC';
    if (!p) { this.el.dro.replaceChildren(h('span', { class: 'hint' }, 'Position appears here once a program is open.')); this.el.time.textContent = '0:00 / 0:00'; return; }
    const m = this.geo.moves[p.move], none = { x: 0, y: 0, z: 0, b: 0 }, w = this.simple ? none : this.p.offsets[m.wcs], e = this.simple ? none : this.p.offsets.EXT, L = this.geo.toolLength(m.tool), g = p.gauge;
    const rows: [string, number, number, boolean][] = [['X', g.x - w.x - e.x, g.x, true], ['Y', g.y - w.y - e.y, g.y, true], ['Z', g.z - L - w.z - e.z, g.z, true]];
    if (hmc) rows.push(['B', norm360(g.b - w.b - e.b), norm360(g.b), false]);
    const tool = this.p.tools.find(t => t.num === m.tool);
    const dd = (l: string, v: string, wide = false) => [h('dt', {}, l), h('dd', { class: wide ? 'wide' : '', title: v }, v)];
    this.el.dro.replaceChildren(h('table', {}, this.simple ? null : h('tr', {}, h('th', {}), h('th', {}, `Tip in ${m.wcs}`), h('th', {}, 'Machine')),
      ...rows.map(([a, v, mm, len]) => h('tr', {}, h('td', {}, a), h('td', {}, len ? fmt(v, this, this.simple ? 4 : undefined) : v.toFixed(3)), this.simple ? null : h('td', { class: 'm' }, len ? fmt(mm, this) : mm.toFixed(3))))),
      h('dl', {}, ...dd('Tool', m.tool ? this.simple ? `T${m.tool}` : `T${m.tool} ${tool?.name ?? '(not in tool table)'}` : 'None', true), ...dd('Operation', this.res.operations[m.op]?.name ?? '', true),
        ...dd('Feed', m.kind === 'rapid' ? 'Rapid' : m.kind === 'dwell' ? 'Dwell' : m.kind === 'toolchange' ? 'Tool change' : this.simple ? `F${fmt(m.feed, this, 2)}` : `${fmt(m.feed, this, this.inch ? 2 : 0)} ${unit(this)}/min`, true), ...dd('Spindle', m.spindle ? `${m.rpm} rpm ${m.spindle > 0 ? 'CW' : 'CCW'}` : 'Stopped', true)));
  }
  private drawHead() {
    const f = (s: number) => { s = Math.floor(s + 1e-6); const H = Math.floor(s / 3600), M = Math.floor(s / 60) % 60, S = String(s % 60).padStart(2, '0'); return H ? `${H}:${String(M).padStart(2, '0')}:${S}` : `${M}:${S}`; };
    this.el.time.textContent = `${f(this.t)} / ${f(this.res.totalTime)}`; this.el.time.title = 'Position / estimated cycle time';
    this.paintTimeline();
  }
  private tlBase: HTMLCanvasElement | null = null;
  /** Tool colours, rapids as a thin line, and a tick for every problem. */
  private drawTimeline() {
    const c = this.tl, r = Math.min(2, devicePixelRatio), W = Math.round(c.clientWidth * r), H = Math.round(c.clientHeight * r);
    if (!W || !H) return;
    c.width = W; c.height = H;
    const b = this.tlBase = document.createElement('canvas'); b.width = W; b.height = H;
    const x = b.getContext('2d')!, T = this.res.totalTime || 1;
    x.fillStyle = '#e3e4e0'; x.fillRect(0, H * 0.32, W, H * 0.36);
    for (const m of this.res.moves) {
      x.fillStyle = this.color(m.tool);
      const a = m.t0 / T * W, w = Math.max(0.5, m.dt / T * W);
      if (m.kind === 'rapid' || m.kind === 'toolchange') x.fillRect(a, H * 0.47, w, H * 0.06); else x.fillRect(a, H * 0.32, w, H * 0.36);
    }
    x.fillStyle = CRASH;
    for (const i of [...this.travel, ...this.simIssues]) { const m = this.res.moves[i.move]; if (m) x.fillRect((m.t0 + m.dt / 2) / T * W - r, 0, 2 * r, H * 0.28); }
    this.paintTimeline();
  }
  private paintTimeline() {
    const c = this.tl, x = c.getContext('2d')!; if (!this.tlBase) return;
    x.clearRect(0, 0, c.width, c.height); x.drawImage(this.tlBase, 0, 0);
    const r = Math.min(2, devicePixelRatio), f = this.t / (this.res.totalTime || 1), at = Math.min(c.width - 1.5 * r, Math.max(1.5 * r, f * c.width));
    x.fillStyle = '#1c1c1a'; x.fillRect(at - 1.5 * r, 0, 3 * r, c.height);
    c.parentElement!.setAttribute('aria-valuenow', String(Math.round(f * 100)));
  }

  // ------------------------------------------------------------------ simulation
  private client = new SimClient(m => this.simMessage(m));
  /** Where the worker has got to, on the program clock. */
  private simTime = 0;
  private settled = false;

  setSim(on: boolean) {
    this.sim.on = on; this.resetSim(); this.showChanged(); this.render();
  }
  private resetSim() {
    clearTimeout(this.timer.sim2);
    const s = this.sim;
    s.ready = false; s.done = false; s.error = ''; s.warnings = []; this.simIssues = []; this.compare = { on: false, busy: false, result: null }; this.simTime = 0; this.settled = false;
    this.client.stop();
    if (!s.on || this.simple) { this.view.clearChunks(); this.simLabel(); return; }
    // Setup, stock and program often change together; build once.
    this.timer.sim2 = window.setTimeout(() => {
      const p = this.p, stock = placedStock(p);
      this.view.clearChunks();
      if (!stock) { s.error = 'Set up the stock first'; this.simLabel(); toast(s.error, true); return; }
      this.client.start({ stock, fixture: placedFixture(p), part: placedPart(p), moves: this.res.moves, tools: p.tools, machine: p.machine, resolution: p.resolution });
      this.simSeek();
    }, 30);
    this.simLabel(); this.marks(); this.drawTimeline();
  }
  private simSeek() {
    if (!this.sim.on || this.simple || this.curMove < 0) return;
    if (this.compare.on) { this.compare = { on: false, busy: false, result: null }; this.client.send({ k: 'compare', on: false, tolerance: 0 }); if (this.tab === 'Compare') this.render(); }
    const m = this.geo.moves[this.curMove], f = m.dt > 0 ? (this.t - m.t0) / m.dt : 1, tau = f > 1 - 1e-6 ? 1 : Math.max(0, f);
    this.settled = false;
    this.client.send({ k: 'seek', move: this.curMove, tau });
    this.simLabel();
  }
  runAll() { this.pause(); this.seek(this.res.totalTime, this.geo.moves.length - 1); }
  setCompare(on: boolean) {
    this.pause();
    if (on && !this.settled) { toast('Wait until cutting has caught up, then compare'); return; }
    this.compare = { on, busy: on, result: on ? this.compare.result : null };
    this.client.send({ k: 'compare', on, tolerance: this.p.tolerance }); this.render();
  }
  private simMessage(m: FromWorker) {
    const s = this.sim;
    if (m.k === 'ready') { s.ready = true; s.stockVolume = s.volume = m.stockVolume; s.warnings = m.warnings; for (const w of m.warnings) toast(w, true); }
    else if (m.k === 'error') { s.error = m.message; this.showChanged(); this.compare.busy = false; toast(m.message, true); this.render(); }
    else if (m.k === 'compared') {
      this.compare = { on: true, busy: false, result: m };
      const fresh = m.warnings.filter(w => !s.warnings.includes(w)); s.warnings = m.warnings; for (const w of fresh) toast(w, true);
      this.render();
    } else {
      for (const c of m.chunks) this.view.setChunk(c);
      s.volume = m.volume; s.done = m.done;
      const mv = this.geo.moves[m.move]; this.simTime = mv ? mv.t0 + mv.dt * m.tau : this.res.totalTime;
      const was = this.settled; this.settled = m.settled;
      if (m.issues.length) {
        for (const i of m.issues) { const v = this.geo.moves[i.move]; this.simIssues.push({ type: i.type, move: i.move, file: v.file, line: v.line, message: [`T${v.tool}`, this.res.operations[v.op]?.name].filter((x, n, a) => x && a.indexOf(x) === n).join(', ') }); }
        this.simIssues.sort((a, b) => a.move - b.move);
        this.marks(); this.drawTimeline(); this.drawStatus();
      }
      if ((this.tab === 'Checks' && (m.issues.length || was !== m.settled)) || (this.tab === 'Compare' && !this.compare.busy && was !== m.settled)) this.render();
    }
    this.simLabel();
  }
  private simLabel() {
    const s = this.sim;
    this.el.simstate.textContent = this.simple ? '' : !s.on ? 'Path only' : s.error ? 'Simulation error' : !s.ready ? 'Preparing stock…' : this.settled ? 'Cut up to here' : 'Cutting…';
    this.el.simstate.title = s.error;
  }
}
const app = new App();
app.render();
