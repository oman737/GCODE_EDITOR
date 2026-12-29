import type { MachineConfig, Move } from './types';
import { PT } from './types';

export interface TravelIssue { move: number; axis: 'X' | 'Y' | 'Z' | 'B'; value: number; limit: number }
/** First and worst over-travel per axis for every move, from the gauge-point machine position. */
export function checkTravel(moves: Move[], m: MachineConfig): TravelIssue[] {
  const out: TravelIssue[] = [];
  const ax = ['x', 'y', 'z'] as const;
  moves.forEach((mv, move) => {
    for (let k = 0; k < 3; k++) {
      const { min, max } = m.limits[ax[k]];
      let worst = 0, value = 0, limit = 0;
      for (let i = k; i < mv.pts.length; i += PT) {
        const v = mv.pts[i], over = v > max ? v - max : min - v;
        if (over > 1e-3 && over > worst) { worst = over; value = v; limit = v > max ? max : min; }
      }
      if (worst) out.push({ move, axis: ax[k].toUpperCase() as 'X', value, limit });
    }
  });
  return out;
}
