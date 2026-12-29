import type { FromWorker, ToWorker } from '../worker/sim.worker';
import type { SimInput } from '../sim/engine';
import { TAG_CRASH } from '../sim/engine';
import { CRASH, PALETTE, RAW, rgb } from './colors';

/** Owns the worker. Replies from an older setup are dropped by generation number. */
export class SimClient {
  private w: Worker | null = null;
  private gen = 0;
  constructor(private on: (m: FromWorker) => void) {}
  start(input: SimInput) {
    this.w?.terminate();
    this.w = new Worker(new URL('../worker/sim.worker.ts', import.meta.url), { type: 'module' });
    const gen = ++this.gen;
    this.w.onmessage = (e: MessageEvent<FromWorker>) => { if (e.data.gen === this.gen) this.on(e.data); };
    this.w.onerror = e => { e.preventDefault(); if (gen === this.gen) this.on({ k: 'error', gen, message: e.message || 'The simulation stopped unexpectedly; try a larger grid step' }); };
    const palette = new Uint8Array(256 * 3), lin = (v: number) => { v /= 255; return Math.round(255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); };
    for (let i = 0; i < 256; i++) palette.set(rgb(i === 0 ? RAW : i === TAG_CRASH ? CRASH : PALETTE[(i - 1) % PALETTE.length]).map(lin), i * 3);
    this.send({ k: 'init', gen, input, palette });
  }
  stop() { this.w?.terminate(); this.w = null; this.gen++; }
  send(m: ToWorker) { this.w?.postMessage(m); }
}
