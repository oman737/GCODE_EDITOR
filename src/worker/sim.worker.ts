/// <reference lib="webworker" />
import { SimEngine, TAG_CRASH, type SimInput, type SimIssue } from '../sim/engine';
import { buildChunk, type Shader, type SurfaceChunk } from '../sim/surface';

export type ToWorker =
  | { k: 'init'; gen: number; input: SimInput; palette: Uint8Array }
  | { k: 'seek'; move: number; tau: number }
  | { k: 'compare'; on: boolean; tolerance: number }
  | { k: 'stop' };
export type FromWorker =
  | { k: 'ready'; gen: number; stockVolume: number; warnings: string[] }
  | { k: 'error'; gen: number; message: string }
  | { k: 'update'; gen: number; chunks: SurfaceChunk[]; issues: SimIssue[]; volume: number; move: number; tau: number; settled: boolean; done: boolean }
  | { k: 'compared'; gen: number; leftover: number; gouge: number; partVolume: number; maxLeft: number; maxGouge: number; warnings: string[] };

const post = (m: FromWorker, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
let drawn = 0;
let gen = 0, eng: SimEngine | null = null, palette = new Uint8Array(0), volumes = new Float64Array(0);
let target = { move: 0, tau: 0 }, scheduled = false, sentIssues = 0, lastSent = '', deviation: Shader | null = null;

const byTool: Shader = (tag, _x, _y, _z, out, at) => { const o = (tag === TAG_CRASH ? 255 : tag) * 3; out[at] = palette[o]; out[at + 1] = palette[o + 1]; out[at + 2] = palette[o + 2]; };

function flush(settled: boolean, budget: number) {
  const D = eng!.stock, chunks: SurfaceChunk[] = [], end = performance.now() + budget;
  let left = false;
  for (let i = 0; i < D.dirty.length; i++) {
    if (!D.dirty[i]) continue;
    if (performance.now() > end) { left = true; break; }
    D.dirty[i] = 0;
    const c = buildChunk(D, i, deviation ?? byTool);
    volumes[i] = c.volume; chunks.push(c);
  }
  const issues = eng!.issues.slice(sentIssues); sentIssues = eng!.issues.length;
  const { move, tau } = eng!.cur, key = `${move}/${tau}/${settled && !left}`;
  if (chunks.length || issues.length || key !== lastSent) {
    lastSent = key;
    post({ k: 'update', gen, chunks, issues, volume: volumes.reduce((a, b) => a + b, 0), move, tau, settled: settled && !left, done: eng!.done }, chunks.flatMap(c => [c.pos.buffer, c.nor.buffer, c.col.buffer, c.idx.buffer]));
  }
  return left;
}
/** Works in short slices so that a new target is noticed quickly. */
function slice() {
  scheduled = false;
  if (!eng) return;
  eng.rewindTo(target.move, target.tau);
  const end = performance.now() + 30, there = eng.advance(target.move, target.tau, () => performance.now() > end);
  // While catching up, draw only now and then; once there, finish it.
  if (!there && performance.now() - drawn < 150) { schedule(); return; }
  const left = flush(there, there ? 60 : 30);
  drawn = performance.now();
  if (!there || left) schedule();
}
function schedule() { if (!scheduled) { scheduled = true; setTimeout(slice, 0); } }

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.k === 'init') {
    gen = m.gen; eng = null; deviation = null; palette = new Uint8Array(m.palette); sentIssues = 0; lastSent = ''; target = { move: 0, tau: 0 };
    try {
      eng = new SimEngine(m.input);
      volumes = new Float64Array(eng.stock.dirty.length);
      post({ k: 'ready', gen, stockVolume: eng.stockVolume, warnings: eng.warnings });
      schedule();
    } catch (err) { post({ k: 'error', gen, message: (err as Error).message }); }
  } else if (m.k === 'seek') { target = { move: m.move, tau: m.tau }; lastSent = ''; schedule(); }  // every seek gets an answer, even to where we already are
  else if (m.k === 'stop') { eng = null; }
  else if (m.k === 'compare' && eng) {
    try {
      if (m.on) {
        const r = eng.compare(), seen = { left: 0, gouge: 0 };
        deviation = eng.deviationShader(m.tolerance, seen);
        eng.stock.dirty.fill(1); flush(true, Infinity);
        post({ k: 'compared', gen, ...r, maxLeft: seen.left, maxGouge: seen.gouge, warnings: eng.warnings });
      } else { deviation = null; eng.stock.dirty.fill(1); schedule(); }
    } catch (err) { post({ k: 'error', gen, message: (err as Error).message }); }
  }
};
