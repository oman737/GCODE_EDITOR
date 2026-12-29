import { expect, it, describe } from 'vitest';
import { defaultHmc, defaultVmc, emptyOffsets, makeTool, pos } from '../src/core/defaults';
import { interpret } from '../src/core/interpreter';
import { offsetForTablePoint, toolAxis } from '../src/core/kinematics';
import { PathGeometry, moveB } from '../src/core/path';
import { bounds, boxTris, cylinderTris, meshVolume, parseStl, place, stockTris, transform, writeStl } from '../src/core/mesh';
import { blockStock, deserialize, emptyProject, serialize } from '../src/core/project';
import type { Vec3 } from '../src/core/types';

const near = (a: ArrayLike<number>, b: number[], d = 4) => b.forEach((v, i) => expect(a[i]).toBeCloseTo(v, d));

describe('kinematics', () => {
  it('VMC: the tip reaches program zero whatever the tool length', () => {
    const machine = defaultVmc(), g54 = offsetForTablePoint([10, 20, 60], 0, machine), tools = [makeTool(1, 'flat', 10, { stickout: 37 })];
    const r = interpret({ files: [{ name: 'a', text: 'T1 M6\nG0 X0. Y0.\nG43 H1 Z0.\nX5. Z2.\nM30' }], machine, offsets: { ...emptyOffsets(), G54: g54 }, tools });
    const g = new PathGeometry(r.moves, tools, machine);
    near(g.atTau(r.moves.length - 2, 1).tip, [10, 20, 60]); near(g.atTau(r.moves.length - 1, 1).tip, [15, 20, 62]);
  });
  it('HMC: B90 brings the +X side to the spindle (cw), or the -X side (ccw)', () => {
    const m = defaultHmc();
    near(toolAxis(0, m), [0, 0, 1]); near(toolAxis(90, m), [1, 0, 0]); near(toolAxis(90, { ...m, bDirection: 'ccw' }), [-1, 0, 0]);
  });
  it('HMC: one table point is reached at every B angle with the matching offset', () => {
    const machine = defaultHmc(), q: Vec3 = [30, 160, -45], tools = [makeTool(1, 'flat', 10)];
    for (const b of [0, 37.5, 90, 180, 270]) for (const bDirection of ['cw', 'ccw'] as const) {
      const mc = { ...machine, bDirection };
      const r = interpret({ files: [{ name: 'a', text: `T1 M6\nG0 B${b.toFixed(1)}\nG43 H1 X0. Y0. Z0.\nM30` }], machine: mc, offsets: { ...emptyOffsets(), G54: offsetForTablePoint(q, b, mc) }, tools });
      near(new PathGeometry(r.moves, tools, mc).atTau(r.moves.length - 1, 1).tip, q);
      expect(moveB(r.moves[r.moves.length - 1])).toBe(b);
    }
  });
  it('HMC: a B move swings the tip round the B centre', () => {
    const machine = defaultHmc();
    const r = interpret({ files: [{ name: 'a', text: 'G0 X-280. Y-300. Z-500.\nB90.\nM30' }], machine, offsets: emptyOffsets(), tools: [] });
    const g = new PathGeometry(r.moves, [], machine), R = 200;
    near(g.atTau(1, 0).tip, [0, 310, R]); near(g.atTau(1, 1).tip, [R, 310, 0]);
    near(g.atTau(1, 0.5).tip, [R * Math.SQRT1_2, 310, R * Math.SQRT1_2], 1);
  });
  it('looks up by time', () => {
    const machine = defaultVmc();
    const r = interpret({ files: [{ name: 'a', text: 'G1 X-10. F600.\nX-20.\nM30' }], machine, offsets: emptyOffsets(), tools: [] });
    const g = new PathGeometry(r.moves, [], machine);
    expect(g.moveAt(0.5)).toBe(0); expect(g.moveAt(1.5)).toBe(1); expect(g.at(1.5)!.gauge).toEqual(pos(-15));
  });
});

describe('meshes', () => {
  it('volumes and winding', () => {
    expect(meshVolume(boxTris([0, 0, 0], [2, 3, 4]))).toBeCloseTo(24, 4);
    expect(meshVolume(cylinderTris(10, 10, 720))).toBeCloseTo(Math.PI * 250, 0);
  });
  it('STL round trip, ASCII and rejects rubbish', () => {
    const t = boxTris([0, 0, 0], [2, 3, 4]);
    expect(parseStl(writeStl(t))).toEqual(t);
    const a = new TextEncoder().encode('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1e0 0\nendloop\nendfacet\nendsolid').buffer as ArrayBuffer;
    expect([...parseStl(a)]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(() => parseStl(new TextEncoder().encode('hello there').buffer as ArrayBuffer)).toThrow();
  });
  it('places stock on the table', () => {
    expect(bounds(stockTris(blockStock(10, 20, 30), 'VMC')!)).toEqual({ min: [-5, -10, 0], max: [5, 10, 30] });
    expect(bounds(stockTris(blockStock(10, 20, 30), 'HMC')!)).toEqual({ min: [-5, 0, -15], max: [5, 20, 15] });
    const cyl = (axis: 'X' | 'Y' | 'Z') => bounds(stockTris({ ...blockStock(1, 1, 1), kind: 'cylinder', diameter: 40, length: 100, axis }, 'VMC')!);
    near(cyl('Z').max, [20, 20, 100], 2); near(cyl('X').max, [50, 20, 40], 2); near(cyl('X').min, [-50, -20, 0], 2); near(cyl('Y').max, [20, 50, 40], 2);
    expect(bounds(transform(boxTris([0, 0, 0], [1, 2, 3]), place(10, 0, 0, 0, 0, 90)))).toEqual({ min: [8, 0, 0], max: [10, 1, 3] });
  });
  it('project files survive a save and load', () => {
    const p = { ...emptyProject(), part: { name: 'p.stl', scale: 1, tris: boxTris([0, 0, 0], [1, 2, 3]) } };
    expect(deserialize(serialize(p))).toEqual(p);
    expect(deserialize(serialize(p, false)).part).toBeNull();
    expect(() => deserialize('{}')).toThrow();
  });
});
