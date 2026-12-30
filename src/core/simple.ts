import { defaultHmc, defaultVmc, emptyOffsets, pos } from './defaults';
import { interpret, type TraceBlock } from './interpreter';
import { PathGeometry } from './path';
import type { MachineConfig, ProgramResult, SourceFile } from './types';

/** Reads a program for viewing only: program coordinates, no offsets, tool lengths, radii or machine positions. */
export function readSimple(files: SourceFile[], base: MachineConfig, onBlock?: (b: TraceBlock) => void): { res: ProgramResult; geo: PathGeometry; machine: MachineConfig } {
  const usesB = files.some(f => /(^|[^A-Z])B\s*[-+]?[\d.]/im.test(f.text.replace(/\([^)]*\)?/g, '')));
  const machine: MachineConfig = {
    ...(usesB ? defaultHmc() : defaultVmc()), origin: { x: 0, y: 0, z: 0 }, home: pos(), rapidPath: 'linear', toolChangeZ: 'none',
    noDecimal: base.noDecimal, blockSkip: base.blockSkip, g73Retract: base.g73Retract, g83Clearance: base.g83Clearance, boreShift: base.boreShift,
    bDirection: base.bDirection, bRollover: base.bRollover,
  };
  const res = interpret({ files, machine, offsets: emptyOffsets(), tools: [], simple: true, onBlock });
  return { res, geo: new PathGeometry(res.moves, [], machine), machine };
}
