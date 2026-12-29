import { boxTris, concat, place } from './core/mesh';
import { defaultHmc, defaultVmc, makeTool, SLIM_HOLDER } from './core/defaults';
import { offsetForTablePoint } from './core/kinematics';
import type { Vec3 } from './core/types';
import { circle, PartBuilder, roundedRect, slot, type Frame, type P2 } from './core/partBuilder';
import { blockStock, emptyProject, type Project } from './core/project';
import hmcCode from '../samples/hmc-cube.nc?raw';
import vmcCode from '../samples/vmc-plate.nc?raw';

export interface Sample { name: string; make: () => Project }

/** Finished VMC part: origin at the centre of its underside, 120 x 80 x 29. */
export function vmcPart() {
  const top: Frame = { o: [0, 0, 29], u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] }, bottom: Frame = { o: [0, 0, 0], u: [1, 0, 0], v: [0, -1, 0], n: [0, 0, -1] };
  const rect: P2[] = [[-60, -40], [60, -40], [60, 40], [-60, 40]], holes: P2[] = [[-50, -30], [50, -30], [50, 30], [-50, 30]];
  const pocket = roundedRect(60, 40, 8), b = new PartBuilder(), STEPS = 24;
  // 6 mm ball, 2 mm deep: half width at depth d is sqrt(3² - (1 + d)²).
  const ring = (d: number) => slot(-38, 38, 30, Math.sqrt(Math.max(0, 9 - (1 + d) ** 2)));
  b.face(top, rect, [pocket, ring(0), ...holes.map(h => circle(...h, 5.5))]);
  b.face(bottom, rect, holes.map(h => circle(h[0], -h[1], 5)));
  b.wall(top, pocket, 0, pocket, -10).face(top, pocket, [], -10);
  for (const h of holes) b.wall(top, circle(...h, 5.5), 0, circle(...h, 5), -0.5).wall(top, circle(...h, 5), -0.5, circle(...h, 5), -29);
  // Equal angular steps down the ball.
  const depth = (i: number) => 3 * Math.sin(Math.asin(1 / 3) + (Math.PI / 2 - Math.asin(1 / 3)) * i / STEPS) - 1;
  for (let i = 0; i < STEPS; i++) b.wall(top, ring(depth(i)), -depth(i), ring(depth(i + 1)), -depth(i + 1));
  const s: Frame[] = [
    { o: [60, 0, 0], u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] }, { o: [-60, 0, 0], u: [0, -1, 0], v: [0, 0, 1], n: [-1, 0, 0] },
    { o: [0, 40, 0], u: [-1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] }, { o: [0, -40, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] }];
  s.forEach((f, i) => { const w = i < 2 ? 40 : 60; b.face(f, [[-w, 0], [w, 0], [w, 29], [-w, 29]]); });
  return b.tris();
}
/** Vise with parallels, on the table. */
export const vise = () => concat(
  boxTris([-100, -95, 0], [100, 95, 40]), boxTris([-75, 40, 40], [75, 80, 72]), boxTris([-75, -80, 40], [75, -40, 72]),
  boxTris([-60, 36, 40], [60, 40, 60]), boxTris([-60, -40, 40], [60, -36, 60]));

export function vmcSample(): Project {
  const p = emptyProject();
  p.machine = defaultVmc();
  p.files = [{ name: 'vmc-plate.nc', text: vmcCode }];
  p.stock = blockStock(120, 80, 30); p.setup = place(0, 0, 60);
  p.part = { name: 'vmc-plate-part.stl', scale: 1, tris: vmcPart() };
  p.fixture = { name: 'vmc-vise.stl', scale: 1, tris: vise() };
  p.offsets.G54 = offsetForTablePoint([0, 0, 89], 0, p.machine);
  p.tools = [
    makeTool(1, 'face', 50, { name: '50 face mill' }),
    makeTool(2, 'flat', 10, { name: '10 flat end mill' }),
    makeTool(3, 'drill', 8.5, { name: '8.5 drill', fluteLength: 45, stickout: 62 }),
    makeTool(4, 'chamfer', 12, { name: '12 x 90° chamfer mill', fluteLength: 10, stickout: 35 }),
    makeTool(5, 'flat', 10, { name: 'M10 tap (as Ø10)', fluteLength: 35, stickout: 55, shankDiameter: 7 }),
    makeTool(6, 'ball', 6, { name: '6 ball end mill', fluteLength: 12, stickout: 30, holder: SLIM_HOLDER.map(h => ({ ...h })) }),
  ];
  return p;
}

const HALF = Math.SQRT1_2;
/** Distance of the 45 degree flat from the cube centre. */
export const FLAT = 78;
/** Finished HMC part: 120 mm cube, origin at the centre of its underside. */
export function hmcPart() {
  const b = new PartBuilder(), up: Vec3 = [0, 1, 0], e = 60, k = FLAT * Math.SQRT2 - e, tip = 6 / Math.tan(59 * Math.PI / 180);
  const front: Frame = { o: [0, 60, e], u: [1, 0, 0], v: up, n: [0, 0, 1] }, back: Frame = { o: [0, 60, -e], u: [-1, 0, 0], v: up, n: [0, 0, -1] };
  const right: Frame = { o: [e, 60, 0], u: [0, 0, -1], v: up, n: [1, 0, 0] }, left: Frame = { o: [-e, 60, 0], u: [0, 0, 1], v: up, n: [-1, 0, 0] };
  const corner: Frame = { o: [FLAT * HALF, 60, FLAT * HALF], u: [HALF, 0, -HALF], v: up, n: [HALF, 0, HALF] };
  const top: Frame = { o: [0, 120, 0], u: [1, 0, 0], v: [0, 0, -1], n: up }, bottom: Frame = { o: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] };
  const rect = (x0: number, x1: number): P2[] => [[x0, -60], [x1, -60], [x1, 60], [x0, 60]], c30 = circle(0, 0, 30), c35 = circle(0, 0, 35);
  b.face(front, rect(-e, k), [c30]).wall(front, c30, 0, c30, -15).wall(front, c30, -15, c35, -15).wall(front, c35, -15, c35, -21).wall(front, c35, -21, c30, -21).wall(front, c30, -21, c30, -30).face(front, c30, [], -30);
  b.face(back, rect(-e, e), [c30]).wall(back, c30, 0, c30, -30).face(back, c30, [], -30);
  const holes: P2[] = [[-40, -40], [40, -40], [40, 40], [-40, 40]];
  for (const [f, r] of [[right, rect(-k, e)], [left, rect(-e, e)]] as const) {
    b.face(f, r, holes.map(h => circle(...h, 6)));
    for (const h of holes) b.wall(f, circle(...h, 6), 0, circle(...h, 6), tip - 25).wall(f, circle(...h, 6), tip - 25, circle(...h, 0), -25);
  }
  const w = (e - k) * HALF;
  b.face(corner, rect(-w, w));
  b.face(top, [[-e, -e], [k, -e], [e, -k], [e, e], [-e, e]]).face(bottom, [[-e, -e], [e, -e], [e, k], [k, e], [-e, e]]);
  return b.tris();
}
export function hmcSample(): Project {
  const p = emptyProject(), m = p.machine = defaultHmc();
  // The cube is deliberately off the B centre, so every face needs its own offset.
  const [cx, cy, cz] = [10, 100, -5];
  p.files = [{ name: 'hmc-cube.nc', text: hmcCode }];
  p.stock = blockStock(120, 120, 120); p.setup = place(cx, cy, cz);
  p.part = { name: 'hmc-cube-part.stl', scale: 1, tris: hmcPart() };
  p.fixture = { name: 'hmc-riser.stl', scale: 1, tris: concat(boxTris([-90, 0, -90], [90, 20, 90]), boxTris([cx - 40, 20, cz - 40], [cx + 40, cy, cz + 40])) };
  const zero = (b: number, d = 60) => { const a = b * Math.PI / 180; return offsetForTablePoint([cx + d * Math.sin(a), cy + 60, cz + d * Math.cos(a)], b, m); };
  p.offsets.G54 = zero(0); p.offsets.G55 = zero(90); p.offsets.G56 = zero(180); p.offsets.G57 = zero(45, FLAT); p.offsets['G54.1 P1'] = zero(270);
  p.tools = [
    makeTool(1, 'flat', 20, { name: '20 flat end mill', fluteLength: 40, stickout: 60 }),
    makeTool(2, 'flat', 30, { name: '30 x 6 T-slot cutter', fluteLength: 6, stickout: 60, shankDiameter: 14 }),
    makeTool(3, 'drill', 12, { name: '12 drill', fluteLength: 60, stickout: 75 }),
  ];
  p.resolution = 1;
  return p;
}
export const SAMPLES: Sample[] = [{ name: 'VMC: plate with pocket and holes', make: vmcSample }, { name: 'HMC: cube, five B angles', make: hmcSample }];
