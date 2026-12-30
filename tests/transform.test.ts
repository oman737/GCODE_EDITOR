import { describe, expect, it } from 'vitest';
import { defaultVmc } from '../src/core/defaults';
import { addNote, transformProgram, type Transform } from '../src/core/transform';
import { hmcSample, vmcSample } from '../src/samples';

const T = (o: Partial<Transform>): Transform => ({ angle: 0, cx: 0, cy: 0, dx: 0, dy: 0, dz: 0, ...o });
const go = (text: string, o: Partial<Transform>) => transformProgram([{ name: 'a', text }], defaultVmc(), T(o)).files[0].text;
const fails = (text: string, o: Partial<Transform> = { angle: 90 }) => { try { go(text, o); return 'ok'; } catch (e) { return `${(e as { line: number }).line}: ${(e as Error).message}`; } };

describe('rotate and move a program', () => {
  it('writes the missing axis and keeps everything else on the line', () => {
    expect(go('O1 (X5. STAYS)\nG0 X10. Y0. (X1.);\nG43 Z1. H1;\nG1 X20. F40.;\nY5.;\nM30', { angle: 90 }))
      .toBe('O1 (X5. STAYS)\nG0 X0. Y10. (X1.);\nG43 Z1. H1;\nG1 X0. Y20. F40.;\nX-5. Y20.;\nM30');
  });
  it('turns about a chosen centre, then moves', () => {
    expect(go('G0 X10. Y0. Z1.\nM30', { angle: 180, cx: 5, cy: 5, dx: 1, dz: -0.25 })).toBe('G0 X1. Y10. Z0.75\nM30');
  });
  it('arcs with I J, with R, and helices', () => {
    expect(go('G0 X10. Y0. Z0.\nG3 X0. Y10. I-10. F10.\nG2 X10. Y0. R10. Z-1.\nM30', { angle: 90 })).toBe('G0 X0. Y10. Z0.\nG3 X-10. Y0. I0. J-10. F10.\nG2 X0. Y10. R10. Z-1.\nM30');
  });
  it('incremental moves turn but do not shift', () => {
    expect(go('G90 G0 X1. Y1. Z0.\nG91 G1 X2. F10.\nY1.\nG28 Z0.\nG28 X0. Y0.\nM30', { angle: 90, dx: 10 })).toBe('G90 G0 X9. Y1. Z0.\nG91 G1 X0. Y2. F10.\nX-1. Y0.\nG28 Z0.\nG28 X0. Y0.\nM30');
  });
  it('canned cycles: hole positions turn, Z and R take the Z shift', () => {
    expect(go('G0 X10. Y0. Z5.\nG99 G81 X10. Y0. Z-3. R1. F10.\nX20.\nG80\nM30', { angle: 90, dz: 1 })).toBe('G0 X0. Y10. Z6.\nG99 G81 X0. Y10. Z-2. R2. F10.\nX0. Y20.\nG80\nM30');
  });
  it('keeps number style, packed blocks and line endings', () => {
    expect(go('G0X.5Y0.Z1.\r\nX.25\r\nM30\r\n', { angle: 90 })).toBe('G0X0.Y0.5Z1.\r\nX0. Y.25\r\nM30\r\n');
  });
  it('shift alone touches only the words that are there', () => {
    expect(go('G0 X1. Y2. Z3.\nX4.\nZ1.\nM30', { dx: 0.5, dz: 0.1 })).toBe('G0 X1.5 Y2. Z3.1\nX4.5\nZ1.1\nM30');
  });
  it('both samples turn by odd angles and prove out, subprograms included', () => {
    const v = transformProgram(vmcSample().files, defaultVmc(), T({ angle: 33.3, cx: 4, cy: -7, dx: 2 }));
    expect(v.deviation).toBeLessThan(0.02);
    expect(transformProgram(hmcSample().files, hmcSample().machine, T({ angle: 17 })).warnings.length).toBe(1);
  });
  it('turning there and back returns the original positions', () => {
    const a = 'G0 X1.2345 Y-0.5 Z0.1\nG1 X2. Y0.25 F5.\nG3 X2.5 Y0.75 I0. J0.5\nM30';
    expect(go(go(a, { angle: 90 }), { angle: -90 })).toBe('G0 X1.2345 Y-0.5 Z0.1\nG1 X2. Y0.25 F5.\nG3 X2.5 Y0.75 I0. J0.5\nM30');
  });
  it('refuses, with the line, what it cannot convert exactly', () => {
    expect(fails('G0 X1.\nM30')).toMatch(/^1: .*Add the missing Y/);
    expect(fails('G0 X1. Y1. Z1.\nG52 X1.\nM30')).toMatch(/^2: G52/);
    expect(fails('G0 X1. Y1. Z1.\nG68 X0. Y0. R5.\nM30')).toMatch(/^2: G68/);
    expect(fails('G0 X1. Y1. Z1.\nG1 X#5 F1.\nM30')).toMatch(/^2: /);
    expect(fails('G0 X1. Y1. Z1.\nG18 G2 X2. Z0. R5. F1.\nM30')).toMatch(/^2: .*G18/);
    expect(fails('G0 X1. Y1. Z1.\nM30\nX5.')).toMatch(/^3: .*never run/);
    expect(fails('O1\nG0 X1. Y1. Z1.\nM98 P2\nX2. Y2.\nM98 P2\nM30\nO2\nG1 X5. F1.\nM99')).toMatch(/^8: .*more than once/);
    expect(fails('G54 G0 X1. Y1. Z1.\nG55 X2.\nM30')).toMatch(/^2: /);
    expect(fails('G20 G0 X1. Y1.\nG21 X2.\nM30')).toMatch(/both G20/);
  });
  it('adds a note after the program number', () => { expect(addNote('%\r\nO7\r\nM30', 'HI')).toBe('%\r\nO7\r\n(HI)\r\nM30'); });
});
