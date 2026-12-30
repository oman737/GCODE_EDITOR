import type { HolderSection, MachineConfig, OffsetTable, Pos, Tool, ToolType } from './types';

export const pos = (x = 0, y = 0, z = 0, b = 0): Pos => ({ x, y, z, b });

const common = {
  bDirection: 'cw', bRollover: 'shortest', home: pos(), rapidPath: 'dogleg', toolChangeZ: 'home',
  startTool: 0, startSpindle: false, powerOnUnits: 'mm', noDecimal: 'units', g73Retract: 0.5, g83Clearance: 0.5, boreShift: '+X',
  blockSkip: false, arcRadiusTolerance: 0.02,
} as const;

export const defaultVmc = (): MachineConfig => ({
  ...common, type: 'VMC', home: pos(), ref2: pos(0, 0, -100),
  limits: { x: { min: -762, max: 0 }, y: { min: -406, max: 0 }, z: { min: -508, max: 0 } },
  table: { width: 914, depth: 356, thickness: 40 },
  origin: { x: -381, y: -203, z: -610 },
  rapid: pos(25000, 25000, 25000, 7200), toolChangeTime: 5, spindleNose: { diameter: 110, length: 120 },
});

export const defaultHmc = (): MachineConfig => ({
  ...common, type: 'HMC', home: pos(), ref2: pos(0, 0, -100),
  limits: { x: { min: -560, max: 0 }, y: { min: -560, max: 0 }, z: { min: -560, max: 0 } },
  table: { width: 400, depth: 400, thickness: 60 },
  origin: { x: -280, y: -610, z: -700 },
  rapid: pos(50000, 50000, 50000, 14400), toolChangeTime: 4, spindleNose: { diameter: 120, length: 150 },
});

export function wcsKeys(): string[] {
  const k = ['EXT', 'G54', 'G55', 'G56', 'G57', 'G58', 'G59'];
  for (let p = 1; p <= 48; p++) k.push(`G54.1 P${p}`);
  return k;
}
export function emptyOffsets(): OffsetTable {
  return Object.fromEntries(wcsKeys().map(k => [k, pos()]));
}

export const COLLET_HOLDER: HolderSection[] = [{ d1: 40, d2: 40, length: 45 }, { d1: 63, d2: 63, length: 25 }];
export const SLIM_HOLDER: HolderSection[] = [{ d1: 20, d2: 32, length: 60 }, { d1: 63, d2: 63, length: 25 }];
export const ARBOR_HOLDER: HolderSection[] = [{ d1: 44, d2: 44, length: 30 }, { d1: 63, d2: 63, length: 25 }];

export function makeTool(num: number, type: ToolType, diameter: number, over: Partial<Tool> = {}): Tool {
  const flute = type === 'face' ? 12 : Math.max(diameter * 2.5, 8);
  return {
    num, type, diameter, name: '',
    cornerRadius: type === 'ball' ? diameter / 2 : type === 'bull' ? Math.min(1, diameter / 4) : 0,
    angle: type === 'chamfer' ? 90 : 118, tipDiameter: 0,
    fluteLength: flute, stickout: type === 'face' ? 45 : flute + 15,
    shankDiameter: type === 'face' ? Math.min(diameter, 40) : diameter,
    holder: (type === 'face' ? ARBOR_HOLDER : COLLET_HOLDER).map(h => ({ ...h })), h: null, d: null, ...over,
  };
}
