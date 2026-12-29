import { defaultHmc, defaultVmc, emptyOffsets, makeTool, pos } from '../src/core/defaults';
import { interpret } from '../src/core/interpreter';
import type { MachineConfig, Move, OffsetTable, Tool } from '../src/core/types';
import { PT } from '../src/core/types';

/** Zero-length tools make the gauge point equal the tip, so expected positions can be read off the program. */
export const bare = (num: number, dia = 10, over: Partial<Tool> = {}) => makeTool(num, 'flat', dia, { h: 0, ...over });
export interface Opt { machine?: Partial<MachineConfig>; offsets?: Partial<OffsetTable>; tools?: Tool[]; hmc?: boolean; extra?: string[] }
export function run(code: string, o: Opt = {}) {
  const machine = { ...(o.hmc ? defaultHmc() : defaultVmc()), rapidPath: 'linear' as const, ...o.machine };
  const offsets = { ...emptyOffsets(), ...o.offsets } as OffsetTable;
  return interpret({
    files: [code, ...(o.extra ?? [])].map((text, i) => ({ name: `f${i}`, text })),
    machine, offsets, tools: o.tools ?? [bare(1), bare(2), bare(3)],
  });
}
export const end = (m: Move) => { const n = m.pts.length - PT; return pos(m.pts[n], m.pts[n + 1], m.pts[n + 2], m.pts[n + 3]); };
export const ends = (ms: Move[]) => ms.filter(m => m.kind === 'rapid' || m.kind === 'feed').map(m => { const e = end(m); return [e.x, e.y, e.z].map(v => Math.round(v * 1e4) / 1e4 + 0); });
export const last = (code: string, o: Opt = {}) => { const r = run(code, o); const e = end(r.moves[r.moves.length - 1]); return [e.x, e.y, e.z, e.b].map(v => Math.round(v * 1e4) / 1e4 + 0); };
export const codes = (code: string, o: Opt = {}) => run(code, o).diagnostics.map(d => `${d.severity}:${d.code}@${d.line}`);
