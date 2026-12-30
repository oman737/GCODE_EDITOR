/** All lengths are millimetres, angles degrees, feeds mm/min and times seconds unless a name says otherwise. */
export type Vec3 = [number, number, number];
export interface Pos { x: number; y: number; z: number; b: number }
export type AxisName = 'x' | 'y' | 'z' | 'b';

export interface MachineConfig {
  type: 'VMC' | 'HMC';
  limits: Record<'x' | 'y' | 'z', { min: number; max: number }>;
  /** width = X. depth = Y on a VMC, Z on an HMC. */
  table: { width: number; depth: number; thickness: number };
  /**
   * Machine coordinates at which the spindle gauge point would sit on the table-top centre.
   * On an HMC, X and Z of this point are the B-axis centre of rotation and Y is the table top.
   */
  origin: { x: number; y: number; z: number };
  /** Which way the table turns for +B, seen from above. 'cw' is the ISO 841 convention. */
  bDirection: 'cw' | 'ccw';
  /** 'shortest': absolute B moves take the shortest way round. 'direct': signed, no roll-over. */
  bRollover: 'shortest' | 'direct';
  home: Pos;
  ref2: Pos;
  rapid: Pos;
  /** 'dogleg': every axis at its own rapid rate (Fanuc default, LRP=0). 'linear': straight line (LRP=1). */
  rapidPath: 'dogleg' | 'linear';
  toolChangeZ: 'home' | 'ref2' | 'none';
  toolChangeTime: number;
  spindleNose: { diameter: number; length: number };
  /** Tool already in the spindle, and whether it is turning, when the program starts. 0 = no tool. */
  startTool: number;
  startSpindle: boolean;
  powerOnUnits: 'mm' | 'inch';
  /** Meaning of X100 with no decimal point: 100 units, or 100 least increments. */
  noDecimal: 'units' | 'increment';
  g73Retract: number;
  g83Clearance: number;
  boreShift: '+X' | '-X' | '+Y' | '-Y';
  blockSkip: boolean;
  /** Allowed difference between arc start and end radius. */
  arcRadiusTolerance: number;
}

/** Keys: EXT, G54..G59, "G54.1 P1".."G54.1 P48". */
export type OffsetTable = Record<string, Pos>;

export type ToolType = 'flat' | 'ball' | 'bull' | 'drill' | 'chamfer' | 'face';
/** One holder section, listed from the nose upward. d1 is the lower diameter. */
export interface HolderSection { d1: number; d2: number; length: number }
export interface Tool {
  num: number;
  name: string;
  type: ToolType;
  diameter: number;
  cornerRadius: number;
  /** Drill point angle or chamfer included angle. */
  angle: number;
  /** Flat diameter at the tip of a chamfer mill. */
  tipDiameter: number;
  fluteLength: number;
  /** Tool tip to holder nose. */
  stickout: number;
  shankDiameter: number;
  holder: HolderSection[];
  /** H register. null = same as the real length (stickout + holder). */
  h: number | null;
  /** D register (radius). null = diameter / 2. */
  d: number | null;
}

export type Severity = 'error' | 'unsupported' | 'warning' | 'info';
export interface Diagnostic { severity: Severity; code: string; message: string; file: number; line: number }

export type MoveKind = 'rapid' | 'feed' | 'dwell' | 'toolchange';
export interface Move {
  kind: MoveKind;
  file: number;
  /** 1-based source line. */
  line: number;
  tool: number;
  wcs: string;
  op: number;
  feed: number;
  rpm: number;
  spindle: -1 | 0 | 1;
  /** Oriented-stop shift or retract (G76/G87): the simulator removes nothing and checks only the holder. */
  noCut: boolean;
  /** True when an earlier unsupported code or alarm means this position cannot be trusted. */
  unverified: boolean;
  /** Flat [x, y, z, b, tau]*n. Machine position of the spindle gauge point; tau is 0..1 of the move time. */
  pts: number[];
  t0: number;
  dt: number;
  length: number;
}
export interface Operation { id: number; name: string; tool: number }
export interface SourceFile { name: string; text: string }
export interface ProgramResult {
  moves: Move[];
  diagnostics: Diagnostic[];
  operations: Operation[];
  totalTime: number;
  units: 'mm' | 'inch';
}

export const PT = 5;
export const gaugeLength = (t: Tool) => t.stickout + t.holder.reduce((s, h) => s + h.length, 0);
export const hValue = (t: Tool) => t.h ?? gaugeLength(t);
export const dValue = (t: Tool) => t.d ?? t.diameter / 2;
export const norm360 = (a: number) => { const r = ((a % 360) + 360) % 360; return Math.abs(r - 360) < 1e-6 ? 0 : r; };
