import { defaultVmc, emptyOffsets, makeTool } from './defaults';
import { place, stockTris, transform, type Placement, type StlAsset, type StockDef, type Tris } from './mesh';
import type { MachineConfig, OffsetTable, SourceFile, Tool } from './types';

export interface Project {
  version: 1;
  files: SourceFile[];
  machine: MachineConfig;
  offsets: OffsetTable;
  tools: Tool[];
  stock: StockDef;
  part: StlAsset | null;
  fixture: StlAsset | null;
  /** Stock and part together, on the table. */
  setup: Placement;
  /** Part relative to the stock's own origin. */
  partPlace: Placement;
  fixturePlace: Placement;
  resolution: number;
  tolerance: number;
}
export const blockStock = (x: number, y: number, z: number): StockDef =>
  ({ kind: 'block', x, y, z, diameter: 80, length: 50, axis: 'Z', stl: null });

export function emptyProject(): Project {
  return {
    version: 1, files: [], machine: defaultVmc(), offsets: emptyOffsets(),
    tools: [makeTool(1, 'flat', 10)], stock: blockStock(100, 100, 30), part: null, fixture: null,
    setup: place(), partPlace: place(), fixturePlace: place(), resolution: 0.75, tolerance: 0.1,
  };
}
export const placedStock = (p: Project): Tris | null => { const t = stockTris(p.stock, p.machine.type); return t && transform(t, p.setup); };
export const placedPart = (p: Project): Tris | null => p.part && transform(transform(p.part.tris, p.partPlace, p.part.scale), p.setup);
export const placedFixture = (p: Project): Tris | null => p.fixture && transform(p.fixture.tris, p.fixturePlace, p.fixture.scale);

const b64 = (f: Float32Array) => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Float32Array(u.buffer); };
/** withMeshes=false drops imported STL data (used for the browser autosave). */
export function serialize(p: Project, withMeshes = true): string {
  return JSON.stringify(p, (_k, v) => v instanceof Float32Array ? { f32: withMeshes ? b64(v) : '' } : v, withMeshes ? 1 : 0);
}
export function deserialize(text: string): Project {
  const raw = JSON.parse(text, (_k, v) => v && typeof v === 'object' && typeof v.f32 === 'string' ? unb64(v.f32) : v);
  if (!raw || raw.version !== 1 || !raw.machine || !Array.isArray(raw.tools) || !Array.isArray(raw.files)) throw new Error('This is not a project file from this app');
  const e = emptyProject();
  const p: Project = { ...e, ...raw, machine: { ...e.machine, ...raw.machine }, offsets: { ...e.offsets, ...raw.offsets } };
  if (p.part && !p.part.tris.length) p.part = null;
  if (p.fixture && !p.fixture.tris.length) p.fixture = null;
  if (p.stock.stl && !p.stock.stl.tris.length) p.stock = { ...p.stock, kind: p.stock.kind === 'stl' ? 'block' : p.stock.kind, stl: null };
  return p;
}
