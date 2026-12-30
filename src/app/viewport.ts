import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { toolAngleRad } from '../core/kinematics';
import { cutterBody, holderBodies, outline, shankBody, type Body } from '../core/toolBody';
import { visible, type Filter, type PathGeometry } from '../core/path';
import type { MachineConfig, Tool, Vec3 } from '../core/types';
import type { Tris } from '../core/mesh';
import { UNVERIFIED } from './colors';

export interface ChunkData { id: number; pos: Float32Array; nor: Int8Array; col: Uint8Array; idx: Uint32Array }
export interface Section { on: boolean; axis: 'x' | 'y' | 'z'; at: number; flip: boolean }
type StaticName = 'stock' | 'part' | 'fixture';

export class Viewport {
  readonly el: HTMLElement;
  onPick: (move: number, tau: number) => void = () => {};
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
  private controls!: OrbitControls;
  /** Everything fixed to the table. Turns with B in machine view. */
  private work = new THREE.Group();
  private table = new THREE.Group();
  private zeros = new THREE.Group();
  private tool = new THREE.Group();
  private chunks = new THREE.Group();
  private caps = new THREE.Group();
  private chunkMeshes = new Map<number, THREE.Mesh[]>();
  private statics: Record<StaticName, THREE.Mesh | null> = { stock: null, part: null, fixture: null };
  private feed: THREE.LineSegments; private rapid: THREE.LineSegments;
  private feedMove = new Uint32Array(0); private rapidMove = new Uint32Array(0);
  private hi: LineSegments2; private hi2: LineSegments2;
  private geo: PathGeometry | null = null;
  private machine: MachineConfig | null = null;
  private plane = new THREE.Plane();
  private section: Section = { on: false, axis: 'x', at: 0, flip: false };
  private capPlane: THREE.Mesh;
  private stockMat: THREE.MeshStandardMaterial;
  private stencil: THREE.MeshBasicMaterial[];
  private dirty = true;
  private toolKey = '';
  machineView = false;
  /** View-only: just the path, with sizes taken from the path itself. */
  simple = false;
  private span = 100;
  private dot = marker();
  private ghost = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#f06a00', depthTest: false, transparent: true }));
  private b = 0;

  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.localClippingEnabled = true;
    this.el = document.createElement('div'); this.el.className = 'view3d';
    this.el.append(this.renderer.domElement);
    this.scene.background = new THREE.Color('#dfe1e0');
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8e9296', 2.1), this.camera);
    const key = new THREE.DirectionalLight('#fff', 1.9); key.position.set(0.5, 0.9, 1); this.camera.add(key, key.target); key.target.position.set(0, 0, -1);
    this.scene.add(this.work);
    this.stockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15, side: THREE.DoubleSide });
    const st = (side: THREE.Side, op: THREE.StencilOp) => new THREE.MeshBasicMaterial({ side, depthWrite: false, depthTest: false, colorWrite: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: op, stencilFail: op, stencilZFail: op, clippingPlanes: [this.plane] });
    this.stencil = [st(THREE.BackSide, THREE.IncrementWrapStencilOp), st(THREE.FrontSide, THREE.DecrementWrapStencilOp)];
    this.capPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: hatch(), side: THREE.DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc, stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp }));
    this.capPlane.renderOrder = 2; this.capPlane.visible = false;
    this.capPlane.onAfterRender = r => r.clearStencil();
    this.feed = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true }));
    this.rapid = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 3, gapSize: 2.5, transparent: true, opacity: 0.6 }));
    const fat = (color: string, linewidth: number, order: number) => {
      const l = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ color, linewidth, depthTest: false, transparent: true }));
      l.renderOrder = order; l.visible = false; l.frustumCulled = false; return l;
    };
    this.hi = fat('#1c1c1a', 6, 10); this.hi2 = fat('#ffd900', 3, 11);
    for (const l of [this.feed, this.rapid]) { l.frustumCulled = false; l.renderOrder = 5; }
    this.caps.visible = false;
    this.work.add(this.table, this.zeros, this.chunks, this.caps, this.capPlane, this.feed, this.rapid, this.hi, this.hi2, this.tool, this.dot, this.ghost);
    this.ghost.visible = false; this.ghost.frustumCulled = false; this.ghost.matrixAutoUpdate = false; this.ghost.renderOrder = 7;
    this.makeControls('VMC');
    new ResizeObserver(() => this.resize()).observe(this.el);
    let down: [number, number] = [0, 0];
    const c = this.renderer.domElement;
    c.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    c.addEventListener('pointerup', e => { if (e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this.pick(e); });
    const loop = () => { requestAnimationFrame(loop); this.controls.update(); if (this.dirty) { this.dirty = false; this.renderer.render(this.scene, this.camera); } };
    loop();
  }
  redraw() { this.dirty = true; }
  private resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.redraw();
  }
  private makeControls(type: MachineConfig['type']) {
    const t = this.controls?.target.clone();
    this.controls?.dispose();
    this.camera.up.set(0, type === 'HMC' ? 1 : 0, type === 'HMC' ? 0 : 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    if (t) this.controls.target.copy(t);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', () => this.redraw());
  }

  // ---------------------------------------------------------------- setup objects
  setMachine(m: MachineConfig) {
    const turned = !this.machine || this.machine.type !== m.type;
    this.machine = m;
    if (turned) this.makeControls(m.type);
    disposeKids(this.table);
    const { width: w, depth: d, thickness: t } = m.table, hmc = m.type === 'HMC';
    const box = new THREE.Mesh(hmc ? new THREE.BoxGeometry(w, t, d) : new THREE.BoxGeometry(w, d, t), new THREE.MeshStandardMaterial({ color: '#b4b8ba', roughness: 0.8 }));
    box.position.set(0, hmc ? -t / 2 - 0.05 : 0, hmc ? 0 : -t / 2 - 0.05);
    const pts: number[] = [], s = 50;
    for (let x = -Math.floor(w / 2 / s) * s; x <= w / 2; x += s) pts.push(...(hmc ? [x, 0.1, -d / 2, x, 0.1, d / 2] : [x, -d / 2, 0.1, x, d / 2, 0.1]));
    for (let y = -Math.floor(d / 2 / s) * s; y <= d / 2; y += s) pts.push(...(hmc ? [-w / 2, 0.1, y, w / 2, 0.1, y] : [-w / 2, y, 0.1, w / 2, y, 0.1]));
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.table.add(box, new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#8f9497' })));
    if (hmc) {
      const a = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -t, 0), new THREE.Vector3(0, 420, 0)]);
      this.table.add(new THREE.Line(a, new THREE.LineBasicMaterial({ color: '#6b7073' })));
    }
    this.setB(this.b); this.redraw();
  }
  /** Shows the cutting path turned about (cx, cy) by a cos/sin pair and moved. */
  setGhost(g: { c: number; s: number; cx: number; cy: number; dx: number; dy: number; dz: number } | null) {
    this.ghost.visible = g !== null;
    if (g) {
      this.ghost.geometry = this.feed.geometry;
      this.ghost.matrix.set(g.c, -g.s, 0, g.cx - g.c * g.cx + g.s * g.cy + g.dx, g.s, g.c, 0, g.cy - g.s * g.cx - g.c * g.cy + g.dy, 0, 0, 1, g.dz, 0, 0, 0, 1);
      this.ghost.matrixWorldNeedsUpdate = true;
    }
    this.redraw();
  }
  /** Marks the current point in view-only mode. */
  setDot(at: Vec3 | null, b = 0) { this.dot.visible = at !== null; if (at) { this.dot.position.set(...at); this.setB(b); } this.redraw(); }
  setZeros(list: { name: string; at: Vec3; b: number }[]) {
    disposeKids(this.zeros);
    for (const z of list) {
      const g = new THREE.Group(); g.position.set(...z.at);
      if (this.machine) g.rotation.y = toolAngleRad(z.b, this.machine);
      const size = this.simple ? this.span / 7 : 18;
      const ax = new THREE.AxesHelper(size); (ax.material as THREE.Material).depthTest = false; ax.renderOrder = 8;
      const s = label(z.name); s.position.set(size / 6, size / 6, size / 3);
      g.add(ax, s); this.zeros.add(g);
    }
    this.redraw();
  }
  setStatic(name: StaticName, tris: Tris | null) {
    const old = this.statics[name];
    if (old) { this.work.remove(old); old.geometry.dispose(); (old.material as THREE.Material).dispose(); }
    this.statics[name] = null;
    if (tris?.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(tris, 3)); g.computeVertexNormals();
      const mat = name === 'fixture' ? new THREE.MeshStandardMaterial({ color: '#6f7a84', roughness: 0.7, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 })
        : name === 'part' ? new THREE.MeshStandardMaterial({ color: '#2f9e62', transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })
          : new THREE.MeshStandardMaterial({ color: '#c6cacc', transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
      const m = new THREE.Mesh(g, mat); m.renderOrder = name === 'fixture' ? 0 : 3;
      this.statics[name] = m; this.work.add(m);
    }
    this.applySection();
  }
  show(what: 'path' | 'zeros' | 'tool' | 'table' | 'chunks' | StaticName, on: boolean) {
    if (what === 'path') { this.feed.visible = this.rapid.visible = on; }
    else if (what === 'zeros') this.zeros.visible = on;
    else if (what === 'tool') this.tool.visible = on;
    else if (what === 'table') this.table.visible = on;
    else if (what === 'chunks') { this.chunks.visible = on; this.applySection(); }
    else if (this.statics[what]) this.statics[what]!.visible = on;
    this.redraw();
  }
  pathOnTop(on: boolean) {
    for (const l of [this.feed, this.rapid]) (l.material as THREE.Material).depthTest = !on;
    this.redraw();
  }

  // ---------------------------------------------------------------- toolpath
  setPath(geo: PathGeometry, f: Filter, color: (tool: number) => string) {
    this.geo = geo;
    const count = { feed: 0, rapid: 0 };
    geo.moves.forEach((m, i) => {
      if ((m.kind === 'feed' || m.kind === 'rapid') && visible(m, f)) count[m.kind] += geo.first[i + 1] - geo.first[i] - 1;
    });
    const fill = (kind: 'feed' | 'rapid', line: THREE.LineSegments) => {
      const n = count[kind], p = new Float32Array(n * 6), c = new Uint8Array(n * 6), dist = kind === 'rapid' ? new Float32Array(n * 2) : null, map = new Uint32Array(n);
      const cache = new Map<string, THREE.Color>();
      let s = 0, run = 0;
      geo.moves.forEach((m, i) => {
        if (m.kind !== kind || !visible(m, f)) return;
        const key = m.unverified ? UNVERIFIED : color(m.tool);
        let col = cache.get(key); if (!col) cache.set(key, col = new THREE.Color(key).convertLinearToSRGB());
        for (let v = geo.first[i]; v < geo.first[i + 1] - 1; v++, s++) {
          p.set(geo.xyz.subarray(v * 3, v * 3 + 6), s * 6);
          for (let k = 0; k < 2; k++) { c[s * 6 + k * 3] = col.r * 255; c[s * 6 + k * 3 + 1] = col.g * 255; c[s * 6 + k * 3 + 2] = col.b * 255; }
          if (dist) { dist[s * 2] = run; run += Math.hypot(p[s * 6 + 3] - p[s * 6], p[s * 6 + 4] - p[s * 6 + 1], p[s * 6 + 5] - p[s * 6 + 2]); dist[s * 2 + 1] = run; }
          map[s] = i;
        }
      });
      line.geometry.dispose();
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setAttribute('color', new THREE.BufferAttribute(c.map(v => srgbToLinear(v)), 3, true));
      if (dist) g.setAttribute('lineDistance', new THREE.BufferAttribute(dist, 1));
      line.geometry = g;
      return map;
    };
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    geo.moves.forEach((m, i) => { if (m.kind === 'feed') for (let v = geo.first[i] * 3; v < geo.first[i + 1] * 3; v++) { const k = v % 3; lo[k] = Math.min(lo[k], geo.xyz[v]); hi[k] = Math.max(hi[k], geo.xyz[v]); } });
    this.span = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 100; if (!Number.isFinite(this.span)) this.span = 100;
    const dash = this.rapid.material as THREE.LineDashedMaterial;
    dash.dashSize = this.simple ? this.span / 60 : 3; dash.gapSize = dash.dashSize * 0.8;
    this.feedMove = fill('feed', this.feed); this.rapidMove = fill('rapid', this.rapid);
    this.redraw();
  }
  highlight(move: number | null) {
    const g = this.geo, on = g !== null && move !== null && move < g.moves.length && g.first[move + 1] - g.first[move] > 1;
    this.hi.visible = this.hi2.visible = on;
    if (on) {
      const p: number[] = [];
      for (let v = g.first[move!]; v < g.first[move! + 1] - 1; v++) for (let k = 0; k < 6; k++) p.push(g.xyz[v * 3 + k]);
      for (const l of [this.hi, this.hi2]) { l.geometry.dispose(); l.geometry = new LineSegmentsGeometry().setPositions(p); }
    }
    this.redraw();
  }
  /** Nearest visible path segment within 9 px of the click. */
  private pick(e: PointerEvent) {
    if (!this.geo || !this.feed.visible) return;
    const r = this.renderer.domElement.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    this.work.updateMatrixWorld();
    const M = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(this.work.matrixWorld).elements;
    let best = 9, bestDepth = Infinity, seg = -1, frac = 0, map = this.feedMove;
    for (const [line, mm] of [[this.feed, this.feedMove], [this.rapid, this.rapidMove]] as const) {
      const p = line.geometry.getAttribute('position')?.array as Float32Array | undefined;
      if (!p) continue;
      const pr = (o: number) => {
        const x = p[o], y = p[o + 1], z = p[o + 2], w = M[3] * x + M[7] * y + M[11] * z + M[15];
        return w <= 0 ? null : [((M[0] * x + M[4] * y + M[8] * z + M[12]) / w + 1) / 2 * r.width, (1 - (M[1] * x + M[5] * y + M[9] * z + M[13]) / w) / 2 * r.height, w];
      };
      for (let s = 0; s < mm.length; s++) {
        const a = pr(s * 6), b = pr(s * 6 + 3);
        if (!a || !b) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L > 0 ? Math.min(1, Math.max(0, ((mx - a[0]) * dx + (my - a[1]) * dy) / L)) : 0;
        const d = Math.hypot(a[0] + dx * t - mx, a[1] + dy * t - my), depth = a[2] + (b[2] - a[2]) * t;
        if (d < best - 1.5 || (d < best + 1.5 && d < 9 && depth < bestDepth)) { best = d; bestDepth = depth; seg = s; frac = t; map = mm; }
      }
    }
    if (seg < 0) return;
    const move = map[seg];
    let start = seg; while (start > 0 && map[start - 1] === move) start--;
    const pts = this.geo.moves[move].pts, i = seg - start;
    this.onPick(move, pts[i * 5 + 4] + (pts[i * 5 + 9] - pts[i * 5 + 4]) * frac);
  }

  // ---------------------------------------------------------------- tool
  setTool(t: Tool | null, tip: Vec3, b: number, color: string) {
    const key = t ? JSON.stringify(t) + color : '';
    if (key !== this.toolKey) {
      this.toolKey = key; disposeKids(this.tool);
      if (t && this.machine) {
        const add = (body: Body, c: string, opacity = 1, metal = 0.4) => {
          const g = new THREE.LatheGeometry(outline(body, 14).map(([r, z]) => new THREE.Vector2(r, z)), 48);
          g.rotateX(Math.PI / 2);
          const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: c, roughness: 0.4, metalness: metal, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity === 1 }));
          m.position.z = body.z0; m.renderOrder = opacity < 1 ? 6 : 1; this.tool.add(m);
        };
        add(cutterBody(t), color, 1, 0.1);
        const s = shankBody(t); if (s) add(s, '#d5d8da');
        const hs = holderBodies(t, this.machine);
        hs.forEach((x, i) => i === hs.length - 1 && this.machine!.spindleNose.length > 0 ? add(x, '#777d82', 0.25) : add(x, '#4b5258', 0.85));
      }
    }
    this.tool.position.set(...tip);
    if (this.machine) this.tool.rotation.y = toolAngleRad(b, this.machine);
    this.setB(b);
    this.redraw();
  }
  setB(b: number) {
    this.b = b;
    this.work.rotation.y = this.machineView && this.machine ? -toolAngleRad(b, this.machine) : 0;
    this.applySection();
  }

  // ---------------------------------------------------------------- simulated stock
  setChunk(d: ChunkData) {
    const old = this.chunkMeshes.get(d.id);
    if (old) { old[0].geometry.dispose(); this.chunks.remove(old[0]); this.caps.remove(old[1], old[2]); this.chunkMeshes.delete(d.id); }
    if (d.idx.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(d.nor, 3, true));
      g.setAttribute('color', new THREE.BufferAttribute(d.col, 3, true)); g.setIndex(new THREE.BufferAttribute(d.idx, 1));
      const m = new THREE.Mesh(g, this.stockMat), a = new THREE.Mesh(g, this.stencil[0]), b = new THREE.Mesh(g, this.stencil[1]);
      a.renderOrder = b.renderOrder = 1; m.renderOrder = 1;
      this.chunks.add(m); this.caps.add(a, b); this.chunkMeshes.set(d.id, [m, a, b]);
    }
    this.redraw();
  }
  clearChunks() {
    for (const m of this.chunkMeshes.values()) m[0].geometry.dispose();
    this.chunkMeshes.clear(); this.chunks.clear(); this.caps.clear(); this.redraw();
  }
  setSection(s: Section) { this.section = s; this.applySection(); }
  private applySection() {
    const s = this.section, n = new THREE.Vector3(s.axis === 'x' ? 1 : 0, s.axis === 'y' ? 1 : 0, s.axis === 'z' ? 1 : 0).multiplyScalar(s.flip ? 1 : -1);
    this.work.updateMatrixWorld();
    // Keeps the side the normal points to.
    this.plane.setFromNormalAndCoplanarPoint(n, n.clone().multiplyScalar(s.flip ? s.at : -s.at)).applyMatrix4(this.work.matrixWorld);
    const p = s.on ? [this.plane] : [];
    const set = (m: THREE.Material) => { if ((m.clippingPlanes?.length ?? 0) !== p.length) { m.clippingPlanes = p; m.needsUpdate = true; } };
    set(this.stockMat);
    for (const k of ['stock', 'part', 'fixture'] as const) if (this.statics[k]) set(this.statics[k]!.material as THREE.Material);
    this.caps.visible = this.capPlane.visible = s.on && this.chunks.visible && this.chunkMeshes.size > 0;
    const size = 2000;
    this.capPlane.scale.set(size, size, 1);
    this.capPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this.capPlane.position.set(s.axis === 'x' ? s.at : 0, s.axis === 'y' ? s.at : 0, s.axis === 'z' ? s.at : 0);
    this.redraw();
  }

  // ---------------------------------------------------------------- camera
  private focusBox(): THREE.Box3 {
    const b = new THREE.Box3();
    for (const k of ['stock', 'part'] as const) if (this.statics[k]) b.union(new THREE.Box3().setFromBufferAttribute(this.statics[k]!.geometry.getAttribute('position') as THREE.BufferAttribute));
    if (b.isEmpty() && this.feedMove.length) b.setFromBufferAttribute(this.feed.geometry.getAttribute('position') as THREE.BufferAttribute);
    if (b.isEmpty()) b.set(new THREE.Vector3(-100, -100, -100), new THREE.Vector3(100, 100, 100));
    return b;
  }
  look(v: 'iso' | 'top' | 'front' | 'right' | 'fit') {
    const b = this.focusBox(), c = b.getCenter(new THREE.Vector3()), R = Math.max(this.simple ? this.span / 4 : 30, b.getSize(new THREE.Vector3()).length() / 2), hmc = this.machine?.type === 'HMC';
    const dirs = hmc ? { iso: [0.75, 0.6, 1], top: [0, 1, 0.001], front: [0, 0, 1], right: [1, 0, 0] } : { iso: [0.75, -1, 0.8], top: [0, -0.001, 1], front: [0, -1, 0], right: [1, 0, 0] };
    const d = v === 'fit' ? this.camera.position.clone().sub(this.controls.target).normalize() : new THREE.Vector3(...dirs[v] as Vec3).normalize();
    const D = R / Math.sin(this.camera.fov * Math.PI / 360) * Math.max(1, 1 / this.camera.aspect) * 1.3;
    this.controls.target.copy(c); this.camera.position.copy(c).addScaledVector(d, D);
    this.camera.near = this.simple ? D / 200 : Math.max(0.5, D / 200); this.camera.far = this.simple ? D * 60 : D + 8000; this.camera.updateProjectionMatrix();
    this.controls.update(); this.redraw();
  }
}
const srgbToLinear = (v: number) => { const c = v / 255; return Math.round(255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); };
function disposeKids(g: THREE.Group) {
  g.traverse(o => { const m = o as THREE.Mesh; if (o !== g && m.geometry) { m.geometry.dispose(); (m.material as THREE.Material)?.dispose?.(); } });
  g.clear();
}
function label(text: string): THREE.Sprite {
  const c = document.createElement('canvas'), x = c.getContext('2d')!, f = '600 44px system-ui, sans-serif';
  x.font = f; c.width = x.measureText(text).width + 32; c.height = 64;
  x.font = f; x.fillStyle = '#1c1c1a'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.fillText(text, 16, 47);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.018 * c.width / c.height, 0.018, 1); s.center.set(0, 0); s.renderOrder = 9;
  return s;
}
function marker(): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d')!; x.beginPath(); x.arc(32, 32, 24, 0, 7); x.fillStyle = '#ffd900'; x.fill(); x.lineWidth = 9; x.strokeStyle = '#1c1c1a'; x.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false }));
  s.scale.set(0.011, 0.011, 1); s.renderOrder = 12; s.visible = false; return s;
}
function hatch(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d')!; x.fillStyle = '#f0d9a0'; x.fillRect(0, 0, 64, 64); x.strokeStyle = '#8a7440'; x.lineWidth = 5;
  for (const o of [-64, 0, 64]) { x.beginPath(); x.moveTo(o - 4, 68); x.lineTo(o + 68, -4); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(500, 500); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
