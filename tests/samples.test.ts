import { describe, expect, it } from 'vitest';
import { interpret } from '../src/core/interpreter';
import { meshVolume } from '../src/core/mesh';
import { PathGeometry } from '../src/core/path';
import { checkTravel } from '../src/core/travel';
import { vmcSample } from '../src/samples';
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
