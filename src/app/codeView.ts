import { h } from './dom';
import type { Diagnostic } from '../core/types';

const ROW = 20;
/** Read-only, virtualised G-code listing: only the visible lines exist in the page. */
export class CodeView {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private lines: string[] = [];
  private marks = new Map<number, { cls: string; tip: string }>();
  private current = -1;
  constructor(private onClick: (line: number) => void) {
    this.body = h('div', { class: 'code-body' });
    this.el = h('div', { class: 'code', tabIndex: 0, 'aria-label': 'G-code listing' }, this.body);
    this.el.addEventListener('scroll', () => this.draw());
    new ResizeObserver(() => this.draw()).observe(this.el);
    this.body.addEventListener('click', e => {
      const r = (e.target as HTMLElement).closest<HTMLElement>('[data-l]');
      if (r) this.onClick(+r.dataset.l!);
    });
  }
  setText(text: string) {
    this.lines = text.split(/\r\n|\n|\r/);
    this.body.style.height = this.lines.length * ROW + 'px';
    this.body.style.width = Math.max(10, ...this.lines.slice(0, 20000).map(l => l.length)) + 9 + 'ch';
    this.current = -1; this.el.scrollTop = 0; this.draw();
  }
  setMarks(d: Diagnostic[], issues: Map<number, string>) {
    this.marks.clear();
    const rank = { info: 0, warning: 1, unsupported: 2, error: 3 };
    const best = new Map<number, number>();
    for (const x of d) {
      const m = this.marks.get(x.line), r = rank[x.severity];
      if (r >= (best.get(x.line) ?? -1)) best.set(x.line, r);
      this.marks.set(x.line, { cls: ['info', 'warn', 'bad', 'bad'][best.get(x.line)!], tip: (m ? m.tip + '\n' : '') + x.message });
    }
    for (const [l, tip] of issues) this.marks.set(l, { cls: 'bad', tip: (this.marks.get(l)?.tip ?? '') + '\n' + tip });
    this.draw();
  }
  setCurrent(line: number, scroll = true) {
    if (line === this.current) return;
    this.current = line;
    const y = (line - 1) * ROW, v = this.el.clientHeight;
    if (scroll && line > 0 && (y < this.el.scrollTop + ROW * 2 || y > this.el.scrollTop + v - ROW * 3)) this.el.scrollTo(0, Math.max(0, y - v / 2));
    this.draw();
  }
  private draw() {
    const a = Math.max(0, Math.floor(this.el.scrollTop / ROW) - 5), b = Math.min(this.lines.length, a + Math.ceil(this.el.clientHeight / ROW) + 12);
    const out: HTMLElement[] = [];
    for (let i = a; i < b; i++) {
      const m = this.marks.get(i + 1);
      const row = h('div', { class: 'ln' + (i + 1 === this.current ? ' cur' : '') + (m ? ' ' + m.cls : ''), 'data-l': i + 1, title: m?.tip.trim() },
        h('span', { class: 'no' }, String(i + 1)));
      row.style.top = i * ROW + 'px';
      // Comments are dimmed; everything else is shown exactly as in the file.
      for (const s of this.lines[i].split(/(\([^)]*\)?)/)) if (s) row.append(s[0] === '(' ? h('i', {}, s) : s);
      out.push(row);
    }
    this.body.replaceChildren(...out);
  }
}
