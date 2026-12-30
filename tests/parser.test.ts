import { describe, expect, it } from 'vitest';
import { lexLine } from '../src/core/lexer';
import { checkTravel } from '../src/core/travel';
import { defaultVmc, makeTool, pos } from '../src/core/defaults';
import { bare, codes, end, ends, last, run } from './helpers';

describe('lexer', () => {
  it('reads packed words, comments and block skip', () => {
    const b = lexLine('/N10G01X-1.5Y.25(feed in)F200.');
    expect(b.skip).toBe(true);
    expect(b.words.map(w => [w.letter, w.value])).toEqual([['N', 10], ['G', 1], ['X', -1.5], ['Y', 0.25], ['F', 200]]);
    expect(b.comments).toEqual(['feed in']);
  });
  it('flags unreadable text and macros', () => {
    expect(lexLine('G1 X').problems.length).toBe(1);
    expect(lexLine('G1 X10. ,C2.').problems.length).toBe(1);
    expect(lexLine('(open').problems.length).toBe(1);
    for (const m of ['#100=5', 'IF [#1 GT 2] GOTO 10', 'G1 X#5', 'WHILE [1] DO1']) expect(lexLine(m).macro).not.toBeNull();
  });
});

describe('modes and coordinates', () => {
  it('G90/G91, modal motion and unprogrammed axes', () => {
    expect(ends(run('G90 G0 X10. Y5.\nZ-3.\nG91 X1. Z-1.\nG90 G1 Y0. F100.\nM30').moves)).toEqual([[10, 5, 0], [10, 5, -3], [11, 5, -4], [11, 0, -4]]);
  });
  it('G20 scales positions and feed', () => {
    const r = run('G20\nG1 X1. F10.\nM30');
    expect(end(r.moves[0]).x).toBeCloseTo(25.4); expect(r.moves[0].feed).toBeCloseTo(254); expect(r.moves[0].dt).toBeCloseTo(6);
  });
  it('work offsets, EXT and G54.1 P', () => {
    const offsets = { EXT: pos(1), G54: pos(-100, -50, -200), G55: pos(-300), 'G54.1 P48': pos(-7, -8, -9) };
    expect(last('G54 G0 X10. Y0. Z0.\nM30', { offsets })).toEqual([-89, -50, -200, 0]);
    // Y was not programmed after the offset change, so the machine does not move in Y.
    expect(last('G54 G0 X0. Y0.\nG55 X0.\nM30', { offsets })).toEqual([-299, -50, 0, 0]);
    expect(last('G54.1 P48 G0 X0. Y0. Z0.\nM30', { offsets })).toEqual([-6, -8, -9, 0]);
    expect(codes('G54.1 P49 G0 X0.\nM30')).toContain('error:G54.1@1');
  });
  it('G52 shifts and cancels; G92 presets', () => {
    expect(last('G52 X5. Y6.\nG0 X1. Y1.\nM30')).toEqual([6, 7, 0, 0]);
    expect(last('G52 X5.\nG52 X0.\nG0 X1.\nM30')).toEqual([1, 0, 0, 0]);
    expect(last('G0 X-50. Y-20.\nG92 X0. Y10.\nG0 X5. Y0.\nM30')).toEqual([-45, -30, 0, 0]);
    // G92 moves every work coordinate system by the same amount.
    expect(last('G0 X-50.\nG92 X0.\nG55 G0 X5.\nM30', { offsets: { G55: pos(-100) } })).toEqual([-145, 0, 0, 0]);
  });
  it('G53 and G28/G30 go to machine positions', () => {
    const offsets = { G54: pos(-100, -100, -100) };
    expect(last('G54 G0 X0. Y0.\nG53 Z-20.\nM30', { offsets })).toEqual([-100, -100, -20, 0]);
    expect(ends(run('G0 X-50. Z-80.\nG91 G28 Z10.\nM30').moves)).toEqual([[-50, 0, -80], [-50, 0, -70], [-50, 0, 0]]);
    expect(last('G0 X-50. Z-80.\nG91 G30 Z0.\nM30')).toEqual([-50, 0, -100, 0]);
    expect(codes('G91 G53 X0.\nM30')).toContain('error:G53@1');
    expect(codes('G30 P3 Z0.\nM30')).toContain('unsupported:G30@1');
  });
  it('G43/G44/G49 use the H register', () => {
    const tools = [bare(1, 10, { h: 120 })], offsets = { G54: pos(0, 0, -400) };
    expect(last('T1 M6\nG43 H1 Z5.\nM30', { tools, offsets })[2]).toBe(-275);
    expect(last('T1 M6\nG43 H1 Z5.\nG49 Z5.\nM30', { tools, offsets })[2]).toBe(-395);
    expect(last('T1 M6\nG44 H1 Z5.\nM30', { tools, offsets })[2]).toBe(-515);
    expect(codes('T1 M6\nG43 H7 Z5.\nM30', { tools })).toContain('error:H@2');
  });
  it('H defaults to stickout + holder length', () => {
    expect(last('T1 M6\nG43 H1 Z0.\nM30', { tools: [makeTool(1, 'flat', 10, { stickout: 40, holder: [{ d1: 40, d2: 40, length: 60 }] })] })[2]).toBe(100);
  });
  it('G68 rotates about its centre; G69 cancels', () => {
    expect(last('G68 X10. Y0. R90.\nG0 X20. Y0.\nM30')).toEqual([10, 10, 0, 0]);
    expect(last('G68 X0. Y0. R90.\nG0 X20. Y5.\nG69\nG0 X1. Y2.\nM30')).toEqual([1, 2, 0, 0]);
    expect(last('G68 X0. Y0. R30.\nG91 G0 X10.\nM30')).toEqual([8.6603, 5, 0, 0]);
  });
  it('no-decimal setting', () => {
    expect(last('G0 X100 Y2.\nM30')).toEqual([100, 2, 0, 0]);
    expect(last('G0 X100 Y2.\nM30', { machine: { noDecimal: 'increment' } })).toEqual([0.1, 2, 0, 0]);
    expect(last('G20 G0 X10000\nM30', { machine: { noDecimal: 'increment' } })[0]).toBeCloseTo(25.4);
    expect(codes('G0 X100\nM30')).toContain('warning:DECIMAL@1');
  });
});

describe('arcs', () => {
  const mid = (code: string, i = 1) => { const p = run(code).moves[i].pts, k = Math.floor(p.length / 5 / 2) * 5; return [p[k], p[k + 1], p[k + 2]]; };
  it('G2/G3 with IJ and R', () => {
    const r = run('G0 X10. Y0.\nG3 X0. Y10. I-10. J0. F100.\nM30');
    expect(r.moves[1].length).toBeCloseTo(Math.PI * 5, 6);
    for (let i = 0; i < r.moves[1].pts.length; i += 5) expect(Math.hypot(r.moves[1].pts[i], r.moves[1].pts[i + 1])).toBeCloseTo(10, 6);
    expect(run('G0 X10. Y0.\nG3 X0. Y10. R10. F100.\nM30').moves[1].length).toBeCloseTo(Math.PI * 5, 6);
    expect(run('G0 X10. Y0.\nG3 X0. Y10. R-10. F100.\nM30').moves[1].length).toBeCloseTo(Math.PI * 15, 6);
    expect(run('G0 X10. Y0.\nG2 X0. Y10. I-10. F100.\nM30').moves[1].length).toBeCloseTo(Math.PI * 15, 6);
  });
  it('full circle and helix', () => {
    const r = run('G0 X10. Y0. Z0.\nG2 I-10. Z-4. F100.\nM30').moves[1];
    expect(r.length).toBeCloseTo(Math.hypot(Math.PI * 20, 4), 6);
    expect(end(r)).toEqual(pos(10, 0, -4));
  });
  it('G18 and G19 direction', () => {
    // G18: G3 turns Z towards X.  G19: G3 turns Y towards Z.
    const a = mid('G18 G0 X0. Z10.\nG3 X10. Z0. R10. F100.\nM30');
    expect(Math.hypot(a[0], a[2])).toBeCloseTo(10, 6); expect(a[0]).toBeGreaterThan(5); expect(a[2]).toBeGreaterThan(5);
    const b = mid('G19 G0 Y10. Z0.\nG3 Y0. Z10. J-10. F100.\nM30');
    expect(Math.hypot(b[1], b[2])).toBeCloseTo(10, 6); expect(b[2]).toBeGreaterThan(5);
  });
  it('rotates with G68', () => {
    const r = run('G68 X0. Y0. R90.\nG0 X10. Y0.\nG3 X0. Y10. I-10. F100.\nM30');
    expect(ends(r.moves)[1]).toEqual([-10, 0, 0]);
    expect(r.moves[1].length).toBeCloseTo(Math.PI * 5, 6);
  });
  it('rejects a bad centre and does not move', () => {
    const r = run('G0 X10. Y0.\nG3 X0. Y12. I-10. F100.\nG1 X5.\nM30');
    expect(r.diagnostics.some(d => d.severity === 'error' && d.line === 2)).toBe(true);
    expect(r.moves[1].unverified).toBe(true);
    expect(ends(r.moves)).toEqual([[10, 0, 0], [5, 0, 0]]);
  });
});

describe('cutter compensation', () => {
  const xy = (code: string) => ends(run(code).moves).map(p => p.slice(0, 2));
  it('outside square, G41 clockwise', () => {
    // 5 mm radius tool, climb milling round a 20 square whose corner is at 0,0.
    const p = xy('T1 M6\nG0 X-20. Y-20.\nG41 D1 G1 X0. Y-10. F100.\nY20.\nX20.\nY0.\nX-10.\nG40 X-20. Y-20.\nM30');
    expect(p).toEqual([[-20, -20], [-5, -10], [-5, 25], [25, 25], [25, -5], [-10, -5], [-20, -20]]);
  });
  it('inside corner uses the intersection', () => {
    const q = xy('T1 M6\nG0 X20. Y20.\nG41 D1 G1 X0. Y20. F100.\nY0.\nX40.\nG40 Y20.\nM30');
    expect(q).toEqual([[20, 20], [5, 20], [5, 5], [40, 5], [40, 20]]);
  });
  it('bore with tangent arcs keeps radius R - r', () => {
    const r = run('T1 M6\nG0 X0. Y0.\nG41 D1 G1 X10. Y-10. F100.\nG3 X20. Y0. R10.\nG3 I-20.\nG3 X10. Y10. R10.\nG40 G1 X0. Y0.\nM30');
    expect(r.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
    const full = r.moves.find(m => m.line === 5)!;
    for (let i = 0; i < full.pts.length; i += 5) expect(Math.hypot(full.pts[i], full.pts[i + 1])).toBeCloseTo(15, 5);
    expect(full.length).toBeCloseTo(2 * Math.PI * 15, 5);
    expect(ends(r.moves).pop()).toEqual([0, 0, 0]);
  });
  it('acute outside corner adds the extension moves', () => {
    const p = xy('T1 M6\nG0 X-10. Y-20.\nG41 D1 G1 X0. Y-20. F100.\nY0.\nX10. Y-20.\nG40 X30.\nM30');
    expect(p).toContainEqual([-5, 5]);
  });
  it('reports arc smaller than tool, arc start-up and missing D', () => {
    expect(codes('T1 M6\nG41 D1 G1 X10. F100.\nG3 X10. Y4. R2.\nG1 X0.\nG40 X-10.\nM30')).toContain('error:COMP@3');
    expect(codes('T1 M6\nG41 D1\nG3 X10. Y0. R5. F100.\nG1 X20.\nG40 X30.\nM30')).toContain('error:G41@3');
    expect(codes('G41 G1 X10. F100.\nM30')).toContain('error:G41@1');
  });
  it('Z moves inside a compensated run happen at the offset corner', () => {
    const p = ends(run('T1 M6\nG0 X-10. Y-10.\nG41 D1 G1 X0. Y-10. F100.\nZ-5.\nY20.\nG40 X-20.\nM30').moves);
    expect(p).toEqual([[-10, -10, 0], [-5, -10, 0], [-5, -10, -5], [-5, 20, -5], [-20, 20, -5]]);
  });
});

describe('canned cycles', () => {
  const z = (c: string, o = {}) => ends(run(`G0 Z50.\n${c}\nG80\nM30`, o).moves).slice(1).map(p => p[2]);
  it('G81 with G98 and G99', () => {
    expect(ends(run('G0 Z50.\nG98 G81 X10. Y5. Z-10. R2. F100.\nX20.\nG99 X30.\nG80\nM30').moves).slice(1)).toEqual([
      [10, 5, 50], [10, 5, 2], [10, 5, -10], [10, 5, 50], [20, 5, 50], [20, 5, 2], [20, 5, -10], [20, 5, 50],
      [30, 5, 50], [30, 5, 2], [30, 5, -10], [30, 5, 2]]);
  });
  it('G73 and G83 pecks', () => {
    expect(z('G99 G83 X0. Z-10. R2. Q5. F100.')).toEqual([2, -3, 2, -2.5, -8, 2, -7.5, -10, 2]);
    expect(z('G99 G73 X0. Z-10. R2. Q5. F100.')).toEqual([2, -3, -2.5, -8, -7.5, -10, 2]);
    expect(codes('G0 Z50.\nG83 X0. Z-10. R2. F100.\nM30')).toContain('error:G83@2');
  });
  it('G91 with K repeats', () => {
    const p = ends(run('G0 X0. Z50.\nG91 G99 G81 X10. Z-12. R-48. K3 F100.\nG80\nM30').moves).filter(q => q[2] === -10);
    expect(p.map(q => q[0])).toEqual([10, 20, 30]);
  });
  it('feed or rapid retract, dwell and spindle reversal', () => {
    const kinds = (g: string, x = '') => run(`M3 S500\nG0 Z50.\nG99 ${g} X0. Z-10. R2. ${x} F100.\nG80\nM30`).moves.slice(1).map(m => m.kind[0]).join('');
    expect(kinds('G81')).toBe('rfr'); expect(kinds('G82', 'P500')).toBe('rfdr');
    expect(kinds('G85')).toBe('rff'); expect(kinds('G89', 'P500')).toBe('rfdf'); expect(kinds('G86')).toBe('rfr');
    const tap = run('M3 S500\nG0 Z50.\nG99 G84 X0. Z-10. R2. F500.\nG80\nM30').moves.slice(2);
    expect(tap.map(m => [m.kind, m.spindle])).toEqual([['feed', 1], ['feed', -1]]);
    expect(codes('M3 S500\nG0 Z50.\nG74 X0. Z-10. R2. F500.\nG80\nM30')).toContain('error:G74@3');
  });
  it('G76 and G87 shifts are marked as non-cutting', () => {
    const r = run('M3 S500\nG0 Z50.\nG99 G76 X0. Y0. Z-10. R2. Q0.3 F100.\nG80\nM30');
    expect(ends(r.moves).slice(1)).toEqual([[0, 0, 2], [0, 0, -10], [0.3, 0, -10], [0.3, 0, 2], [0, 0, 2]]);
    expect(r.moves.filter(m => m.noCut).length).toBe(3);
    const b = run('M3 S500\nG0 Z50.\nG98 G87 X0. Y0. Z-5. R-20. Q1. F100.\nG80\nM30');
    expect(ends(b.moves).slice(1)).toEqual([[1, 0, 50], [1, 0, -20], [0, 0, -20], [0, 0, -5], [1, 0, -5], [1, 0, 50], [0, 0, 50]]);
  });
  it('G0 cancels a cycle', () => {
    expect(ends(run('G0 Z50.\nG99 G81 X0. Z-10. R2. F100.\nG0 X10.\nM30').moves).pop()).toEqual([10, 0, 2]);
  });
});

describe('subprograms', () => {
  it('M98 P L, old-style repeats, nesting and M99 P', () => {
    const sub = 'O2000\nG91 G0 X1.\nG90\nM99';
    expect(last(`O1\nM98 P2000 L3\nM30\n${sub}`)[0]).toBe(3);
    expect(last(`O1\nM98 P42000\nM30\n${sub}`)[0]).toBe(4);
    expect(last(`O1\nM98 P2\nM30\nO2\nM98 P2000 L2\nM98 P2000\nM99\n${sub}`)[0]).toBe(3);
    expect(last('O1\nM98 P2\nG0 X99.\nN50 G0 Y1.\nM30\nO2\nG0 X1.\nM99 P50')).toEqual([1, 1, 0, 0]);
    expect(last('O1\nM98 P7\nM30', { extra: ['O7\nG0 X7.\nM99'] })[0]).toBe(7);
  });
  it('reports a missing subprogram and endless recursion', () => {
    expect(codes('O1\nM98 P9\nM30')).toContain('error:M98@2');
    expect(codes('O1\nM98 P1\nM30')).toContain('error:M98@2');
  });
});

describe('reporting', () => {
  it('reports every unsupported code with its line and does not run the block', () => {
    const r = run('G0 X1.\nG65 P9810 X5.\n#100=3\nG1 X#100 F100.\nG12.1\nG10 L2 P1 X0.\nM123\nG0 X9.\nM30');
    const u = r.diagnostics.filter(d => d.severity === 'unsupported').map(d => [d.line, d.code]);
    expect(u).toEqual([[2, 'G65'], [3, 'MACRO'], [4, 'MACRO'], [5, 'G12.1'], [6, 'G10'], [7, 'M123']]);
    expect(ends(r.moves)).toEqual([[1, 0, 0], [9, 0, 0]]);
    expect(r.moves.map(m => m.unverified)).toEqual([false, true]);
  });
  it('trust returns when the axis is programmed again after a skipped block', () => {
    const r = run('G16 X5.\nG15\nG0 Y1.\nX2.\nM30');
    expect(r.moves.map(m => m.unverified)).toEqual([true, false]);
  });
  it('B on a VMC, A axis, stray addresses, missing feed, missing M30', () => {
    expect(codes('G0 B90.\nM30')).toContain('unsupported:B@1');
    expect(codes('G0 A90.\nM30')).toContain('unsupported:A@1');
    expect(codes('G0 X1. Q5.\nM30')).toContain('warning:Q@1');
    expect(codes('G1 X1.\nM30')).toContain('error:F@1');
    expect(codes('G0 X1.')).toContain('warning:M30@1');
  });
  it('a clean safety line gives no reports', () => {
    expect(codes('%\nO1 (OK)\nG0 G17 G21 G40 G49 G50 G69 G80 G90 G94 G98\nT1 M6\nG54 G0 X0. Y0. S5000 M3\nG43 H1 Z5.\nG1 Z0. F100.\nG0 G53 Z0.\nM30\n%')).toEqual([]);
  });
});

describe('time and travel', () => {
  it('feed, G95, dwell and rapid times', () => {
    const t = (c: string, o = {}) => run(c + '\nM30', o).totalTime;
    expect(t('G1 X100. F200.')).toBeCloseTo(30);
    expect(t('S1000 M3\nG95 G1 X100. F0.2')).toBeCloseTo(30);
    expect(t('G4 P1500')).toBeCloseTo(1.5); expect(t('G4 X2.')).toBeCloseTo(2);
    expect(t('G0 X100. Y50.', { machine: { rapid: pos(6000, 6000, 6000, 3600) } })).toBeCloseTo(1);
  });
  it('dogleg rapid path', () => {
    const m = run('G0 X100. Y50.\nM30', { machine: { rapidPath: 'dogleg', rapid: pos(6000, 6000, 6000, 3600) } }).moves[0];
    expect(m.pts).toEqual([0, 0, 0, 0, 0, 50, 50, 0, 0, 0.5, 100, 50, 0, 0, 1]);
  });
  it('over-travel includes the length offset', () => {
    const tools = [bare(1, 10, { h: 100 })], r = run('T1 M6\nG43 H1 G0 Z-50.\nX-10.\nX5.\nM30', { tools });
    expect(checkTravel(r.moves, defaultVmc()).map(i => [r.moves[i.move].line, i.axis, i.value])).toEqual([[2, 'Z', 50], [3, 'Z', 50], [4, 'X', 5], [4, 'Z', 50]]);
  });
});

describe('B axis words (HMC)', () => {
  const b = (c: string, m = {}) => last(c + '\nM30', { hmc: true, machine: m })[3];
  it('absolute, incremental and work offset', () => {
    expect(b('G0 B90.')).toBe(90); expect(b('G0 B90.\nG91 B45.')).toBe(135);
    expect(last('G54 G0 B90.\nM30', { hmc: true, offsets: { G54: pos(0, 0, 0, 10) } })[3]).toBe(100);
  });
  it('shortest way or direct', () => {
    expect(b('G0 B270.')).toBe(-90); expect(b('G0 B270.', { bRollover: 'direct' })).toBe(270);
    expect(b('G0 B350.\nB10.')).toBe(10);
  });
});

describe('program without its own set-up codes', () => {
  const code = 'G54\nG0 X1.\nG43 H1 Z1.\nG1 X2. F10.\nM30';
  it('warns about missing units, tool and spindle', () => {
    expect(codes(code)).toEqual(['warning:UNITS@2', 'warning:TOOL@4', 'warning:SPINDLE@4']);
  });
  it('takes tool, spindle and units from Setup', () => {
    const r = run(code, { machine: { startTool: 1, startSpindle: true, powerOnUnits: 'inch' } });
    expect(r.diagnostics.map(d => d.code)).toEqual(['UNITS']);
    expect([r.moves[0].tool, r.moves[0].spindle, r.units]).toEqual([1, 1, 'inch']);
    expect(end(r.moves[2]).x).toBeCloseTo(50.8);
  });
});
