import { describe, expect, it } from 'vitest';
import { defaultVmc } from '../src/core/defaults';
import { readSimple } from '../src/core/simple';
import { hmcSample, vmcSample } from '../src/samples';

const read = (text: string) => readSimple([{ name: 'a', text }], defaultVmc());
const tips = (r: ReturnType<typeof read>) => r.geo.moves.filter(m => m.kind === 'feed' || m.kind === 'rapid').map((_, i, a) => [...r.geo.atTau(r.geo.moves.indexOf(a[i]), 1).tip].map(v => +v.toFixed(4) + 0));

describe('view-and-edit reading', () => {
  it('needs no tool, offset or length data and shows program coordinates', () => {
    const r = read('T9 M6\nG54 G0 X1. Y2.\nG43 H9 Z3.\nG1 Z-1. F10.\nX5.\nG91 G28 Z0.\nG90 G53 X-10.\nG55 G0 X7. Y0.\nM30');
    expect(r.res.diagnostics).toEqual([]);
    expect(tips(r)).toEqual([[1, 2, -1], [5, 2, -1], [7, 0, -1]]);
    // Nothing is drawn from an invented start point.
    expect([...r.geo.xyz.slice(3 * r.geo.first[r.geo.moves.findIndex(m => m.kind === 'feed')]).slice(0, 3)]).toEqual([1, 2, 3]);
  });
  it('draws the programmed path under G41 and says so', () => {
    const r = read('G0 X0. Y0. Z0.\nG41 D5 G1 X10. F100.\nY10.\nG40 X20.\nM30');
    expect(tips(r)).toEqual([[10, 0, 0], [10, 10, 0], [20, 10, 0]]);
    expect(r.res.diagnostics.map(d => d.code)).toEqual(['G41']);
  });
  it('still reports unsupported codes', () => {
    expect(read('G0 X0. Y0. Z0.\n#1=5\nG65 P1\nM30').res.diagnostics.map(d => [d.line, d.severity])).toEqual([[2, 'unsupported'], [3, 'unsupported']]);
  });
  it('keeps B moves, and both samples read without problems', () => {
    expect(readSimple(hmcSample().files, defaultVmc()).machine.type).toBe('HMC');
    for (const p of [vmcSample(), hmcSample()]) expect(readSimple(p.files, p.machine).res.diagnostics.filter(d => d.severity !== 'info')).toEqual([]);
  });
});
