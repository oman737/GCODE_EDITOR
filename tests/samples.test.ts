import { describe, expect, it } from 'vitest';
import { interpret } from '../src/core/interpreter';
import { meshVolume } from '../src/core/mesh';
import { PathGeometry } from '../src/core/path';
import { checkTravel } from '../src/core/travel';
import { vmcSample } from '../src/samples';
import type { Project } from '../src/core/project';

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
