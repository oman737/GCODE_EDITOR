import { describe, expect, it } from 'vitest';
import { defaultHmc, defaultVmc, emptyOffsets, makeTool } from '../src/core/defaults';
import { interpret } from '../src/core/interpreter';
import { offsetForTablePoint } from '../src/core/kinematics';
import { boxTris, meshVolume, place, stockTris, transform, type Tris } from '../src/core/mesh';
import { blockStock } from '../src/core/project';
import type { MachineConfig, OffsetTable, Tool, Vec3 } from '../src/core/types';
import { SimEngine, TAG_CRASH } from '../src/sim/engine';
import { TriBvh } from '../src/sim/bvh';
import { buildChunk, surfaceVolume } from '../src/sim/surface';
import { attrTag } from '../src/sim/dexel';

const PI = Math.PI;
interface Case { code: string; tools: Tool[]; stock?: Tris; fixture?: Tris; part?: Tris; zero?: Vec3; res?: number; machine?: MachineConfig; offsets?: Record<string, [Vec3, number]> }
/** Default: 40 x 40 x 20 block on the table, zero at the centre of its top face. */
export function cut(c: Case) {
  const machine = { ...(c.machine ?? defaultVmc()), rapidPath: 'linear' as const };
  const offsets: OffsetTable = { ...emptyOffsets(), G54: offsetForTablePoint(c.zero ?? [0, 0, 20], 0, machine) };
  for (const [k, [q, b]] of Object.entries(c.offsets ?? {})) offsets[k] = offsetForTablePoint(q, b, machine);
  const r = interpret({ files: [{ name: 't', text: c.code + '\nM30' }], machine, offsets, tools: c.tools });
  expect(r.diagnostics.filter(d => d.severity === 'error' || d.severity === 'unsupported')).toEqual([]);
  const e = new SimEngine({ stock: c.stock ?? boxTris([-20, -20, 0], [20, 20, 20]), fixture: c.fixture ?? null, part: c.part ?? null, moves: r.moves, tools: c.tools, machine, resolution: c.res ?? 0.5 });
  const run = () => e.advance(Infinity, 1, () => false);
  return { e, r, run, all: () => { run(); return e; }, removed: () => { run(); return e.stockVolume - surfaceVolume(e.stock); }, issues: () => { run(); return e.issues.map(i => `${i.type}@${r.moves[i.move].line}`); } };
}
const start = (t = 1) => `T${t} M6\nS1000 M3\nG0 X0. Y0.\nG43 H${t} Z30.\n`;
const within = (v: number, want: number, pct: number) => expect(Math.abs(v - want) / want * 100, `got ${v.toFixed(2)}, expected ${want.toFixed(2)}`).toBeLessThan(pct);
const flat = makeTool(1, 'flat', 10, { fluteLength: 25, stickout: 40 });

describe('stock volumes', () => {
  it('block, cylinder and turned block', () => {
    expect(cut({ code: '', tools: [] }).e.stockVolume).toBeCloseTo(32000, 0);
    const cyl = stockTris({ ...blockStock(1, 1, 1), kind: 'cylinder', diameter: 40, length: 30 }, 'VMC')!;
    within(cut({ code: '', tools: [], stock: cyl }).e.stockVolume, PI * 400 * 30, 0.2);
    const t = transform(boxTris([-20, -20, 0], [20, 20, 20]), place(3, 5, 1, 0, 0, 30));
    within(cut({ code: '', tools: [], stock: t }).e.stockVolume, 32000, 0.2);
  });
  it('reads an inside-out mesh and warns about an open one', () => {
    const b = boxTris([-20, -20, 0], [20, 20, 20]), inv = b.slice();
    for (let i = 0; i < b.length; i += 9) for (let k = 0; k < 3; k++) { inv[i + 3 + k] = b[i + 6 + k]; inv[i + 6 + k] = b[i + 3 + k]; }
    expect(cut({ code: '', tools: [], stock: inv }).e.stockVolume).toBeCloseTo(32000, 0);
    expect(cut({ code: '', tools: [], stock: b.slice(18) }).e.warnings.length).toBe(1);
  });
});

describe('removed volumes against hand calculation', () => {
  it('flat end mill slot with open ends', () => {
    within(cut({ code: start() + 'G0 X-30.\nZ-5.\nG1 X30. F500.\nG0 Z30.', tools: [flat] }).removed(), 40 * 10 * 5, 0.5);
  });
  it('flat end mill slot with round ends', () => {
    within(cut({ code: start() + 'G1 X-10. Z2. F500.\nZ-5.\nX10.\nG0 Z30.', tools: [flat] }).removed(), (20 * 10 + PI * 25) * 5, 1);
  });
  it('ball end mill groove', () => {
    const t = makeTool(1, 'ball', 10, { fluteLength: 25, stickout: 40 }), R = 5, h = 3;
    const seg = R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(2 * R * h - h * h);
    within(cut({ code: start() + 'G1 X-30. Z2. F500.\nZ-3.\nX30.\nG0 Z30.', tools: [t], res: 0.4 }).removed(), seg * 40, 1);
  });
  it('bull-nose slot', () => {
    const t = makeTool(1, 'bull', 10, { cornerRadius: 2, fluteLength: 25, stickout: 40 });
    within(cut({ code: start() + 'G1 X-30. Z2. F500.\nZ-5.\nX30.\nG0 Z30.', tools: [t], res: 0.4 }).removed(), (50 - (4 - PI) * 4 / 2) * 40, 1);
  });
  it('drill with a 118 degree point', () => {
    const t = makeTool(1, 'drill', 8, { fluteLength: 40, stickout: 50 }), tip = 4 / Math.tan(59 * PI / 180);
    within(cut({ code: start() + 'G99 G83 Z-15. R2. Q4. F200.\nG80 G0 Z30.', tools: [t], res: 0.3 }).removed(), PI * 16 * (15 - tip) + PI * 16 * tip / 3, 1);
  });
  it('chamfer mill along an edge', () => {
    const t = makeTool(1, 'chamfer', 12, { fluteLength: 8, stickout: 30 });
    // Point 2 mm outside the wall and 5 mm down: a 3 mm chamfer.
    within(cut({ code: start() + 'G0 X22. Y-30.\nZ-5.\nG1 Y30. F500.\nG0 Z30.', tools: [t], res: 0.25 }).removed(), 4.5 * 40, 2);
  });
  it('face mill', () => {
    within(cut({ code: start() + 'G0 X-50.\nZ-1.5\nG1 X50. F500.\nG0 Z30.', tools: [makeTool(1, 'face', 50)] }).removed(), 40 * 40 * 1.5, 0.5);
  });
  it('helical bore with cutter compensation', () => {
    const code = start() + 'G1 Z0. F500.\nG41 D1 X12.\nG3 I-12. Z-2.\nG3 I-12. Z-4.\nG3 I-12. Z-6.\nG3 I-12.\nG40 G1 X0.\nX2.\nX0.\nG0 Z30.';
    within(cut({ code, tools: [flat] }).removed(), PI * 144 * 6, 1.5);
  });
  it('G18 arc with a ball mill dips 15 mm in the XZ plane', () => {
    const t = makeTool(1, 'ball', 10, { fluteLength: 30, stickout: 45 });
    const r = cut({ code: start() + 'G0 X-15. Z0.\nG18 G2 X15. Z0. I15. K0. F500.\nG17 G0 Z30.', tools: [t], res: 0.4 });
    expect(r.issues()).toEqual([]);
    const solid = (x: number, y: number, z: number) => r.e.stock.inside(x, y, 20 + z);
    // Lowest point under the middle, and 10.6 mm across and down at 45 degrees (tip path z = -15 cos a, x = 15 sin a).
    expect([solid(0.1, 0.1, -14.6), solid(0.1, 0.1, -15.4), solid(10.6, 0.1, -10), solid(0.1, 5.6, -8), solid(0.1, 4.5, -8)]).toEqual([false, true, false, true, false]);
  });
  it('does not depend on how playback was sliced', () => {
    const c = { code: start() + 'G1 X-10. Z2. F500.\nZ-5.\nX10.\nG0 Z30.', tools: [flat] };
    const a = cut(c).removed(), b = cut(c);
    for (let i = 0; i < b.r.moves.length; i++) for (const t of [0.13, 0.5, 0.77, 1]) b.e.advance(i, t, () => false);
    within(b.e.stockVolume - surfaceVolume(b.e.stock), a, 0.3);
  });
  it('does not rewind when it is already at the target', () => {
    const c = cut({ code: start() + 'G1 Z-5. F500.\nX10.\nG0 Z30.', tools: [flat] }), last = c.r.moves.length - 1;
    for (const [m, t] of [[3, 0.5], [3, 1], [last, 1]]) { c.e.advance(m, t, () => false); expect(c.e.rewindTo(m, t)).toBe(false); }
  });
  it('rewinds to an earlier state', () => {
    const c = cut({ code: start() + 'G1 X-10. Z2. F500.\nZ-5.\nX10.\nG0 Z30.', tools: [flat] });
    const i = c.r.moves.findIndex(m => m.line === 6);
    c.e.advance(i, 1, () => false); const v = surfaceVolume(c.e.stock);
    c.run(); expect(surfaceVolume(c.e.stock)).toBeLessThan(v - 100);
    expect(c.e.rewindTo(i, 1)).toBe(true); c.e.advance(i, 1, () => false);
    expect(surfaceVolume(c.e.stock)).toBeCloseTo(v, 3);
  });
});

describe('undercuts', () => {
  it('T-slot cutter leaves the top of the slot narrower than the bottom', () => {
    const slot = makeTool(1, 'flat', 8, { fluteLength: 25, stickout: 40 }), tee = makeTool(2, 'flat', 18, { fluteLength: 5, shankDiameter: 7, stickout: 40 });
    const code = start() + 'G0 X-40.\nZ-15.\nG1 X40. F500.\nG0 Z30.\nT2 M6\nM3\nG0 X-40. Y0.\nG43 H2 Z-15.\nG1 X40. F300.\nG0 Z30.';
    const c = cut({ code, tools: [slot, tee] });
    within(c.removed(), 40 * (8 * 15 + 10 * 5), 0.5);
    expect(c.issues()).toEqual([]);
    expect([c.e.stock.inside(0, 7, 17), c.e.stock.inside(0, 7, 8), c.e.stock.inside(0, 7, 3)]).toEqual([true, false, true]);
  });
});

describe('collision checks', () => {
  const t = [flat];
  it('rapid through stock is flagged and marked, a clear rapid is not', () => {
    const c = cut({ code: start() + 'G0 X-30.\nZ-5.\nX30.\nZ30.', tools: t });
    expect(c.issues()).toEqual(['Rapid through stock@7']);
    const f = c.e.stock.fams[2]; let crash = false;
    for (let r = 0; r < f.cnt.length; r++) for (let i = 0; i < f.cnt[r] * 2; i++) if (attrTag(f.attr[f.start[r] + i]) === TAG_CRASH) crash = true;
    expect(crash).toBe(true);
    expect(cut({ code: start() + 'G0 X-30.\nZ-5.\nG1 X30. F500.\nG0 X-30.\nZ0.\nY10.\nX30.\nZ30.', tools: t }).issues()).toEqual([]);
  });
  it('feed with the spindle stopped', () => {
    expect(cut({ code: start() + 'M5\nG1 Z-2. F100.\nG0 Z30.', tools: t }).issues()).toContain('Spindle stopped in cut@6');
  });
  it('shank and holder', () => {
    const s = makeTool(1, 'flat', 10, { fluteLength: 5, stickout: 30, shankDiameter: 12 });
    expect(cut({ code: start() + 'G0 X-30.\nZ-8.\nG1 X0. F500.\nG0 Z30.', tools: [s] }).issues()).toEqual(['Shank hits stock@7', 'Rapid through stock@8', 'Shank hits stock@8']);
    const h = makeTool(1, 'flat', 10, { fluteLength: 12, stickout: 12 });
    expect(cut({ code: start() + 'G0 X-50.\nZ-14.\nG1 X-20. F500.\nG0 Z30.', tools: [h] }).issues()).toEqual(['Holder hits stock@7', 'Rapid through stock@8']);
  });
  it('fixture and table', () => {
    const fixture = boxTris([22, -20, 0], [32, 20, 18]);
    expect(cut({ code: start() + 'G0 X-30.\nZ-5.\nG1 X30. F500.\nG0 Z30.', tools: t, fixture }).issues()).toEqual(['Tool hits fixture@7', 'Holder hits fixture@7'].slice(0, 1));
    expect(cut({ code: start() + 'G1 Z-20. F100.\nZ-22.\nG0 Z30.', tools: t }).issues()).toEqual(['Tool hits table@6']);
  });
  it('a wrong H value shows up as a crash', () => {
    const bad = { ...flat, h: 60 };
    expect(cut({ code: start() + 'G0 Z2.', tools: [bad] }).issues()[0]).toMatch(/Rapid through stock/);
  });
  it('G76 shift does not cut and is not flagged', () => {
    const code = start() + 'G98 G76 X0. Y0. Z-10. R2. Q0.5 F100.\nG80 G0 Z30.';
    const c = cut({ code, tools: [flat] });
    within(c.removed(), PI * 25 * 10, 1); expect(c.issues()).toEqual([]);
  });
});

describe('comparison with a finished part', () => {
  const part = boxTris([-20, -20, 0], [20, 20, 18]);
  const go = (z: string) => { const c = cut({ code: start() + `G0 X-60.\nZ${z}\nG1 X60. F500.\nG0 Z30.`, tools: [makeTool(1, 'face', 60)], part }); c.run(); return c.e; };
  it('leftover and gouge volumes and depths', () => {
    const seen = (e: SimEngine) => { const s = { left: 0, gouge: 0 }, sh = e.deviationShader(0.05, s); for (let i = 0; i < e.stock.dirty.length; i++) buildChunk(e.stock, i, sh); return s; };
    let e = go('-1.5'), r = e.compare();
    within(r.leftover, 40 * 40 * 0.5, 0.5); expect(r.gouge).toBeLessThan(1); expect(seen(e).left).toBeCloseTo(0.5, 2);
    e = go('-2.3'); r = e.compare();
    within(r.gouge, 40 * 40 * 0.3, 0.5); expect(r.leftover).toBeLessThan(1); expect(seen(e).gouge).toBeCloseTo(0.3, 2);
  });
  it('signed distance', () => {
    const b = new TriBvh(part);
    expect(b.distance(0, 0, 20)).toBeCloseTo(2, 5); expect(b.distance(0, 0, 17)).toBeCloseTo(-1, 5);
    expect(b.distance(23, 24, 10)).toBeCloseTo(5, 5); expect(b.distance(23, 0, 22)).toBeCloseTo(5, 5);
  });
});

describe('surface mesh', () => {
  const mesh = (e: SimEngine) => {
    const v: number[] = [];
    for (let i = 0; i < e.stock.dirty.length; i++) { const c = buildChunk(e.stock, i, () => {}); for (const k of c.idx) v.push(c.pos[k * 3], c.pos[k * 3 + 1], c.pos[k * 3 + 2]); }
    return new Float32Array(v);
  };
  it('is closed and keeps sharp corners: the block mesh has the block volume', () => {
    expect(meshVolume(mesh(cut({ code: '', tools: [] }).e))).toBeCloseTo(32000, 0);
  });
  it('mesh volume matches after cutting', () => {
    const e = cut({ code: start() + 'G1 X-10. Z2. F500.\nZ-5.\nX10.\nG0 Z30.', tools: [flat] }).all();
    within(meshVolume(mesh(e)), surfaceVolume(e.stock), 0.3);
  });
});

describe('horizontal machine', () => {
  const machine = defaultHmc(), tools = [makeTool(1, 'flat', 10, { fluteLength: 30, stickout: 45 })];
  const cube = boxTris([-20, 100, -20], [20, 140, 20]);
  const face = (b: number, d = 20): [Vec3, number] => [[d * Math.sin(b * PI / 180), 120, d * Math.cos(b * PI / 180)], b];
  it('cuts the same slot at any B angle', () => {
    for (const b of [0, 90, 180, 270]) {
      const c = cut({ machine, stock: cube, tools, res: 0.5, offsets: { G54: face(b) }, code: `T1 M6\nS1000 M3\nG0 B${b}.\nX0. Y30.\nG43 H1 Z-5.\nG1 Y-30. F500.\nG0 Z50.` });
      within(c.removed(), 40 * 10 * 5, 0.5); expect(c.issues()).toEqual([]);
    }
  });
  it('tilted axis: hole into a cylinder at B30 matches the same hole at B0', () => {
    // A plain cylinder about B looks the same from every angle, so the volume must too.
    const drum = transform(stockTris({ ...blockStock(1, 1, 1), kind: 'cylinder', diameter: 40, length: 40, axis: 'Y' }, 'HMC')!, place(0, 100, 0));
    const ball = [makeTool(1, 'ball', 10, { fluteLength: 30, stickout: 45 })];
    for (const ts of [tools, ball]) {
      const at = (b: number) => cut({ machine, stock: drum, tools: ts, res: 0.5, offsets: { G54: face(b) }, code: `T1 M6\nS1000 M3\nG0 B${b}.\nX0. Y0.\nG43 H1 Z5.\nG1 Z-12. F100.\nX4.\nG0 Z50.` }).removed();
      const base = at(0); for (const b of [30, 45, 77]) within(at(b), base, 0.6);
    }
  });
  it('turning B under feed cuts a ring', () => {
    // Tip 15 mm from the B centre, square to it, through a full turn: leaves a 30 mm core over the cutter height.
    const drum = transform(stockTris({ ...blockStock(1, 1, 1), kind: 'cylinder', diameter: 40, length: 40, axis: 'Y' }, 'HMC')!, place(0, 100, 0));
    const c = cut({ machine: { ...machine, bRollover: 'direct' }, stock: drum, tools, res: 0.5, offsets: { G54: face(0) }, code: 'T1 M6\nS1000 M3\nG0 X0. Y0.\nG43 H1 Z5.\nG1 Z-5. F200.\nB360. F2000.\nG0 Z50.' });
    // The middle of the flat end passes 15 mm from the centre at every height the cutter reaches.
    within(c.removed(), PI * (400 - 225) * 10, 1);
  });
  it('low cutter over the table is flagged', () => {
    const c = cut({ machine, stock: cube, tools, offsets: { G54: [[0, 3, 100], 0] }, code: 'T1 M6\nS1000 M3\nG0 X0. Y0.\nG43 H1 Z0.\nG0 Z150.' });
    expect(c.issues()).toContain('Tool hits table@4');
  });
});
