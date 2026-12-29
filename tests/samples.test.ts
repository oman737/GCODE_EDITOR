import { describe, expect, it } from 'vitest';
import { interpret } from '../src/core/interpreter';
import { meshVolume } from '../src/core/mesh';
import { moveB, PathGeometry } from '../src/core/path';
import { checkTravel } from '../src/core/travel';
import { FLAT, hmcSample, vmcSample } from '../src/samples';
import { placedFixture, placedPart, placedStock, type Project } from '../src/core/project';
import { SimEngine } from '../src/sim/engine';
import { buildChunk, surfaceVolume } from '../src/sim/surface';

export const solve = (p: Project) => { const r = interpret(p); return { r, g: new PathGeometry(r.moves, p.tools, p.machine) }; };
const relZ = 89; // finished top face on the table

describe('VMC sample program', () => {
  const p = vmcSample(), { r, g } = solve(p);
  const lineEnd = (n: number) => { const i = r.moves.map(m => m.line).lastIndexOf(n), t = g.atTau(i, 1).tip; return [t[0], t[1], t[2] - relZ].map(v => +v.toFixed(3) + 0); };
  it('reads with no reports and stays inside the travels', () => {
    expect(r.diagnostics).toEqual([]);
    expect(checkTravel(r.moves, p.machine)).toEqual([]);
  });
  it('reaches known positions', () => {
    const L = p.files[0].text.split('\n'), at = (s: string, from = 0) => L.findIndex((x, i) => i >= from && x.startsWith(s)) + 1;
    expect(lineEnd(at('X90. F1100.'))).toEqual([90, -20, 0]);
    expect(lineEnd(at('G3 X0. Y-20. R10.'))).toEqual([0, -15, -10]);   // compensated by 5 mm
    expect(lineEnd(at('G1 Y12.'))).toEqual([25, 12, -10]);
    expect(lineEnd(at('G40 G1 X0. Y0.'))).toEqual([0, 0, -10]);
    expect(lineEnd(at('X38. F900.'))).toEqual([38, 30, -2]);
    const drill = r.moves.map((m, i) => ({ m, t: g.atTau(i, 1).tip })).filter(x => x.m.tool === 3 && x.m.kind === 'feed' && Math.abs(x.t[2] - relZ + 33) < 1e-4);
    expect(drill.map(x => [Math.round(x.t[0]), Math.round(x.t[1])])).toEqual([[-50, -30], [50, -30], [50, 30], [-50, 30]]);
  });
  it('the finished part has the volume worked out by hand', () => {
    // plate - pocket - holes - chamfers - ball groove
    const pocket = (60 * 40 - (4 - Math.PI) * 64) * 10, holes = 4 * Math.PI * 25 * 29, chamfer = 4 * (Math.PI * 0.5 / 3 * (5.5 ** 2 + 5.5 * 5 + 25) - Math.PI * 25 * 0.5);
    const groove = (9 * Math.acos(1 / 3) - Math.sqrt(8)) * 76 + Math.PI * 4 * 7 / 3;
    const v = 120 * 80 * 29 - pocket - holes - chamfer - groove;
    expect(Math.abs(meshVolume(p.part!.tris) - v)).toBeLessThan(25);
  });
});

describe('VMC sample cutting', () => {
  it('removes the hand-calculated volume, matches the part, and hits nothing', () => {
    const p = vmcSample(), { r } = solve(p);
    const e = new SimEngine({ stock: placedStock(p)!, fixture: placedFixture(p), part: placedPart(p), moves: r.moves, tools: p.tools, machine: p.machine, resolution: 0.5 });
    e.advance(Infinity, 1, () => false);
    expect(e.issues.map(i => `${i.type}@${r.moves[i.move].line}`)).toEqual([]);
    const pocket = (60 * 40 - (4 - Math.PI) * 64) * 10, holes = 4 * Math.PI * 25 * 29, chamfer = 4 * (Math.PI * 0.5 / 3 * (5.5 ** 2 + 5.5 * 5 + 25) - Math.PI * 25 * 0.5);
    const groove = (9 * Math.acos(1 / 3) - Math.sqrt(8)) * 76 + Math.PI * 4 * 7 / 3, want = 9600 + pocket + holes + chamfer + groove;
    const got = e.stockVolume - surfaceVolume(e.stock), c = e.compare();
    expect(Math.abs(got - want) / want).toBeLessThan(0.002);
    expect(c.leftover).toBeLessThan(20); expect(c.gouge).toBeLessThan(20);
  });
  it('finds a 0.536 mm corner gouge from a roughing pass that runs too deep into the R8 corner', () => {
    const p = vmcSample();
    p.files[0].text = p.files[0].text.replaceAll('23.8', '24.5').replaceAll('13.8', '14.5');
    const { r } = solve(p), e = new SimEngine({ stock: placedStock(p)!, fixture: null, part: placedPart(p), moves: r.moves, tools: p.tools, machine: p.machine, resolution: 0.5 });
    e.advance(Infinity, 1, () => false);
    expect(e.compare().gouge).toBeGreaterThan(80);
    const seen = { left: 0, gouge: 0 }, sh = e.deviationShader(0.05, seen);
    for (let i = 0; i < e.stock.dirty.length; i++) buildChunk(e.stock, i, sh);
    expect(seen.gouge).toBeCloseTo(Math.hypot(2.5, 2.5) + 5 - 8, 2);
  });
});

describe('HMC sample', () => {
  const p = hmcSample(), { r, g } = solve(p), L = p.files[0].text.split('\n');
  // Cube centre on the table: 10, 160, -5.
  const C = [10, 160, -5], hole = (Math.PI * 36) * (25 - 6 / Math.tan(59 * Math.PI / 180) * 2 / 3);
  const want = 2 * Math.PI * 900 * 30 + Math.PI * (35 ** 2 - 30 ** 2) * 6 + 8 * hole + (60 * Math.SQRT2 - FLAT) ** 2 * 120;
  it('reads with no reports, inside the travels, at five B angles', () => {
    expect(r.diagnostics).toEqual([]);
    expect(checkTravel(r.moves, p.machine)).toEqual([]);
    expect([...new Set(r.moves.filter(m => m.kind === 'feed').map(moveB))]).toEqual([0, 180, 90, 270, 45]);
  });
  it('drills reach the expected points on the B90 and B270 faces', () => {
    const tips = r.moves.map((m, i) => ({ m, t: g.atTau(i, 1).tip.map(v => +v.toFixed(3) + 0) }));
    const at = (wcs: string, x: number) => tips.filter(q => q.m.tool === 3 && q.m.wcs === wcs && q.m.kind === 'feed' && Math.abs(q.t[0] - x) < 1e-3).map(q => q.t);
    // On B90 program X runs along table -Z; on B270 along +Z.
    expect(at('G55', C[0] + 35)).toEqual([[45, 120, 35], [45, 120, -45], [45, 200, -45], [45, 200, 35]]);
    expect(at('G54.1 P1', C[0] - 35)).toEqual([[-25, 120, -45], [-25, 120, 35], [-25, 200, 35], [-25, 200, -45]]);
    const flat = tips.filter(q => q.m.line === L.findIndex(x => x.startsWith('G1 Y-75.')) + 1).pop()!.t;
    expect(flat[0]).toBeCloseTo(C[0] + FLAT * Math.SQRT1_2, 3); expect(flat[1]).toBeCloseTo(85, 3); expect(flat[2]).toBeCloseTo(C[2] + FLAT * Math.SQRT1_2, 3);
  });
  it('the finished part has the volume worked out by hand', () => {
    expect(Math.abs(meshVolume(p.part!.tris) - (120 ** 3 - want)) / want).toBeLessThan(0.002);
  });
  const sim = (q: Project) => { const s = solve(q), e = new SimEngine({ stock: placedStock(q)!, fixture: placedFixture(q), part: placedPart(q), moves: s.r.moves, tools: q.tools, machine: q.machine, resolution: 1 }); e.advance(Infinity, 1, () => false); return { e, issues: e.issues.map(i => `${i.type}@${s.r.moves[i.move].line}`) }; };
  it('removes the hand-calculated volume on every face, with the undercut, and hits nothing', () => {
    const { e, issues } = sim(p), got = e.stockVolume - surfaceVolume(e.stock), c = e.compare();
    expect(issues).toEqual([]);
    expect(Math.abs(got - want) / want, `got ${got}, want ${want}`).toBeLessThan(0.004);
    expect(c.leftover / want).toBeLessThan(0.002); expect(c.gouge / want).toBeLessThan(0.002);
    // Groove: open at radius 33 between 15 and 21 mm deep, solid above and below it.
    const probe = (d: number) => e.stock.inside(C[0] + 0.3, C[1] + 33, C[2] + 60 - d);
    expect([probe(10), probe(18), probe(25)]).toEqual([true, false, true]);
  });
  it('shows the effect of the B direction, a shifted setup and a wrong work offset', () => {
    const wrongWay = hmcSample(); wrongWay.machine.bDirection = 'ccw';
    expect(sim(wrongWay).e.compare().gouge).toBeGreaterThan(1000);
    const moved = hmcSample(); moved.setup.x += 5;
    expect(sim(moved).e.compare().gouge).toBeGreaterThan(1000);
    const off = hmcSample(); off.offsets.G55.z -= 60;
    expect(sim(off).issues.some(i => i.startsWith('Rapid through stock'))).toBe(true);
  });
  it('rotating the table with the tool in the part is caught', () => {
    const q = hmcSample(); q.files[0].text = 'T1 M6\nG54 G0 B0. X0. Y0. S1000 M3\nG43 H1 Z5.\nG0 B90.\nM30';
    expect(sim(q).issues).toContain('Rapid through stock@4');
  });
});
