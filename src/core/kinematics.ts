import type { MachineConfig, Pos, Vec3 } from './types';

/**
 * Table frame: origin on the table-top centre (B centre on an HMC), axes parallel to the machine axes
 * with the table at B0, turning with the table. The spindle axis is machine Z on both machine types.
 */

/** Angle by which a machine-fixed direction is rotated about +Y to express it in the table frame. */
export function toolAngleRad(b: number, m: MachineConfig): number {
  if (m.type === 'VMC') return 0;
  return (m.bDirection === 'cw' ? b : -b) * Math.PI / 180;
}
export function rotY(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a), s = Math.sin(a);
  return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
}
/** Tool tip in the table frame for a gauge-point machine position and a real tool length. */
export function tipInTable(p: Pos, length: number, m: MachineConfig): Vec3 {
  return rotY([p.x - m.origin.x, p.y - m.origin.y, p.z - length - m.origin.z], toolAngleRad(p.b, m));
}
/** Direction from tool tip to holder, in the table frame. */
export function toolAxis(b: number, m: MachineConfig): Vec3 {
  return rotY([0, 0, 1], toolAngleRad(b, m));
}
/**
 * Work offset (without length comp) that puts program zero on a table-frame point when the table is at angle b.
 */
export function offsetForTablePoint(q: Vec3, b: number, m: MachineConfig): Pos {
  const v = rotY(q, -toolAngleRad(b, m));
  return { x: v[0] + m.origin.x, y: v[1] + m.origin.y, z: v[2] + m.origin.z, b: 0 };
}
