import type { Filter, PathGeometry } from '../core/path';
import type { Project } from '../core/project';
import type { Transform } from '../core/transform';
import type { ProgramResult } from '../core/types';

export interface Issue { type: string; move: number; file: number; line: number; message: string }
export interface CompareResult { leftover: number; gouge: number; maxLeft: number; maxGouge: number; partVolume: number }
export type What = 'program' | 'statics' | 'sim';

/** What the panels need from the app. */
export interface Ctx {
  p: Project;
  res: ProgramResult;
  geo: PathGeometry;
  filter: Filter;
  inch: boolean;
  /** View-and-edit mode: no machine, offsets, tools or cutting. */
  simple: boolean;
  color(tool: number): string;
  /** Values in the Rotate / move tab, in program units. */
  xf: Transform; xfNote: boolean; xfUndo: boolean;
  previewTransform(): void; applyTransform(): void; undoTransform(): void; pathCentre(): [number, number] | null;
  travel: Issue[];
  simIssues: Issue[];
  selTool: number;
  sim: { on: boolean; ready: boolean; error: string; stockVolume: number; volume: number; done: boolean; warnings: string[] };
  compare: { on: boolean; busy: boolean; result: CompareResult | null };
  show: { path: boolean; onTop: boolean; stock: boolean; part: boolean; fixture: boolean; tool: boolean; table: boolean; zeros: boolean; machineView: boolean };
  changed(what: What): void;
  filterChanged(): void;
  showChanged(): void;
  goto(file: number, line: number, move?: number): void;
  setSim(on: boolean): void;
  setCompare(on: boolean): void;
  runAll(): void;
  render(): void;
}
