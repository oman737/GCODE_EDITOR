import { h, toast } from './dom';
import type { Diagnostic } from '../core/types';

const ROW = 20;
/** Plain-text G-code editor with line numbers, problem marks and find/replace. The browser's own undo keeps working. */
export class Editor {
  readonly el: HTMLElement;
  private ta = h('textarea', { id: 'gcode', wrap: 'off', spellcheck: false, autocomplete: 'off', 'aria-label': 'G-code editor', placeholder: 'Open a program, or type or paste G-code here.' });
  private gutter = h('div', { class: 'gut' });
  private bar = h('div', { class: 'hl' });
  private find = h('input', { type: 'text', placeholder: 'Find', 'aria-label': 'Find' });
  private repl = h('input', { type: 'text', placeholder: 'Replace with', 'aria-label': 'Replace with' });
  private marks = new Map<number, { cls: string; tip: string }>();
  private line = 0;
  private count = 1;
  private timer = 0;
  private lastCaret = 1;

  /** onEdit: text changed. onLine: the caret moved to another line. */
  constructor(private onEdit: (text: string) => void, private onLine: (line: number) => void) {
    this.ta.setAttribute('wrap', 'off'); this.ta.setAttribute('spellcheck', 'false');
    this.el = h('div', { class: 'editor' },
      h('div', { class: 'findbar' }, this.find, h('button', { onclick: () => this.next() }, 'Next'), this.repl, h('button', { onclick: () => this.replace() }, 'Replace'), h('button', { onclick: () => this.replaceAll() }, 'All')),
      h('div', { class: 'edwrap' }, this.gutter, h('div', { class: 'edarea' }, this.bar, this.ta)));
    this.ta.addEventListener('scroll', () => this.draw());
    this.ta.addEventListener('input', () => {
      this.recount(); this.lastCaret = this.caretLine(); this.setCurrent(this.lastCaret, false);
      clearTimeout(this.timer); this.timer = window.setTimeout(() => this.flush(), 250);
    });
    const moved = () => { if (this.timer) return; const l = this.caretLine(); if (l !== this.lastCaret) { this.lastCaret = l; this.onLine(l); } };
    this.ta.addEventListener('keyup', moved); this.ta.addEventListener('click', () => { this.lastCaret = 0; moved(); });
    this.find.addEventListener('keydown', e => { if (e.key === 'Enter') this.next(); });
    this.el.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); this.find.focus(); this.find.select(); } });
    new ResizeObserver(() => this.draw()).observe(this.ta);
  }
  /** Hands over any typing still waiting, so that saving never misses the last keystrokes. */
  flush() { if (!this.timer) return; clearTimeout(this.timer); this.timer = 0; this.onEdit(this.ta.value); }
  setText(t: string) {
    clearTimeout(this.timer); this.timer = 0;
    this.ta.value = t; this.ta.setSelectionRange(0, 0); this.ta.scrollTo(0, 0); this.lastCaret = 1; this.recount(); this.draw();
  }
  setMarks(d: Diagnostic[]) {
    this.marks.clear();
    for (const x of d) {
      const m = this.marks.get(x.line), cls = x.severity === 'error' || x.severity === 'unsupported' ? 'bad' : x.severity === 'warning' ? 'warn' : 'info';
      const rank = ['info', 'warn', 'bad'];
      this.marks.set(x.line, { cls: m && rank.indexOf(m.cls) > rank.indexOf(cls) ? m.cls : cls, tip: (m ? m.tip + '\n' : '') + x.message });
    }
    this.draw();
  }
  setCurrent(line: number, scroll = true) {
    this.line = line;
    const y = (line - 1) * ROW, v = this.ta.clientHeight;
    if (scroll && line > 0 && (y < this.ta.scrollTop || y > this.ta.scrollTop + v - 2 * ROW)) this.ta.scrollTo(0, Math.max(0, y - v / 2));
    this.draw();
  }
  /** Puts the caret on a line, ready to edit it. */
  focusLine(line: number) {
    const v = this.ta.value; let a = 0;
    for (let i = 1; i < line; i++) { const n = v.indexOf('\n', a); if (n < 0) break; a = n + 1; }
    const e = v.indexOf('\n', a);
    this.ta.focus({ preventScroll: true }); this.ta.setSelectionRange(e < 0 ? v.length : e, e < 0 ? v.length : e); this.lastCaret = line; this.setCurrent(line);
  }
  private caretLine() { const v = this.ta.value, p = this.ta.selectionStart; let n = 1; for (let i = v.indexOf('\n'); i >= 0 && i < p; i = v.indexOf('\n', i + 1)) n++; return n; }
  private recount() { let n = 1; const v = this.ta.value; for (let i = v.indexOf('\n'); i >= 0; i = v.indexOf('\n', i + 1)) n++; this.count = n; }
  private draw() {
    const top = this.ta.scrollTop, a = Math.floor(top / ROW), b = Math.min(this.count, a + Math.ceil(this.ta.clientHeight / ROW) + 1), out: HTMLElement[] = [];
    for (let i = a; i < b; i++) {
      const m = this.marks.get(i + 1), r = h('div', { class: m?.cls ?? '', title: m?.tip }, String(i + 1));
      r.style.top = i * ROW - top + 'px'; out.push(r);
    }
    this.gutter.replaceChildren(...out);
    this.bar.style.display = this.line ? '' : 'none'; this.bar.style.top = (this.line - 1) * ROW - top + 'px';
  }
  private select(a: number, b: number) {
    this.ta.focus({ preventScroll: true }); this.ta.setSelectionRange(a, b);
    const l = this.caretLine(); this.lastCaret = l; this.setCurrent(l); this.onLine(l);
    this.ta.setSelectionRange(a, b);
  }
  private next(): boolean {
    const f = this.find.value.toLowerCase(); if (!f) return false;
    const v = this.ta.value.toLowerCase(); let i = v.indexOf(f, this.ta.selectionEnd); if (i < 0) i = v.indexOf(f);
    if (i < 0) { toast(`"${this.find.value}" was not found`); return false; }
    this.select(i, i + f.length); return true;
  }
  private put(text: string) {
    this.ta.focus({ preventScroll: true });
    // insertText keeps the change in the undo history; setRangeText is the fallback.
    if (!document.execCommand('insertText', false, text)) { this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, 'end'); this.ta.dispatchEvent(new Event('input')); }
  }
  private replace() {
    const f = this.find.value; if (!f) return;
    if (this.ta.value.slice(this.ta.selectionStart, this.ta.selectionEnd).toLowerCase() === f.toLowerCase()) { this.put(this.repl.value); this.flush(); }
    this.next();
  }
  private replaceAll() {
    const f = this.find.value; if (!f) return;
    const re = new RegExp(f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), v = this.ta.value, n = v.match(re)?.length ?? 0;
    if (!n) { toast(`"${f}" was not found`); return; }
    const top = this.ta.scrollTop, r = this.repl.value;
    this.ta.focus({ preventScroll: true }); this.ta.select(); this.put(v.replace(re, () => r)); this.flush(); this.ta.scrollTo(0, top);
    toast(`${n} replaced. Ctrl+Z undoes it`);
  }
}
