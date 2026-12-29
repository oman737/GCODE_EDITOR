import type { Tool } from '../core/types';
/** Distinct on the light ground; red and magenta are reserved for crashes and unverified moves. */
export const PALETTE = ['#1769c4', '#e07a00', '#1f8f4e', '#7b3fc0', '#0a8f9c', '#8a5a1c', '#c43d86', '#5c7a00', '#3b4a9e', '#c96a4a', '#4a6670', '#a08a00'];
export const CRASH = '#e01717', UNVERIFIED = '#ff00c8', RAW = '#b9bcbe';
export function toolColor(num: number, tools: Tool[]): string {
  const i = tools.findIndex(t => t.num === num);
  return i < 0 ? '#555555' : PALETTE[i % PALETTE.length];
}
export const rgb = (hex: string): [number, number, number] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
