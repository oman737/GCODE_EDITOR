/** Shown in the app under "Not checked" and repeated in the README. */
export const NOT_CHECKED: [string, string][] = [
  ['It does not prove a program safe', 'Use it to find mistakes, not to replace a dry run, single block and a hand on feed hold. No reports means no problem was found within the limits below.'],
  ['Your setup data is taken as true', 'Offsets, tool lengths, holder shapes, stock and fixture positions are used exactly as entered. A wrong length or offset on the real machine will not show up here.'],
  ['Cutting forces and tool load', 'Chip load, spindle power, deflection, chatter, tool wear, heat, chips and coolant are not calculated. Speeds and feeds are never judged.'],
  ['Clamping', 'Whether the part, vise, clamps or tombstone hold is not checked, nor what happens to offcuts that come loose.'],
  ['Machine structure', 'Only the table top, your fixture model, the holder and a plain cylinder for the spindle nose are checked. The column, doors, way covers, tool changer, probes, hoses, spindle head and neighbouring pallet are not.'],
  ['Tools are plain round bodies', 'Tools are turned profiles with no teeth, runout or centre-cutting check. Taps and thread mills cut a plain cylinder, not a thread. Pitch against feed and speed is not checked.'],
  ['Oriented-spindle moves', 'The sideways shift and retract in G76 and G87 are assumed clear: the cutter is not checked there, only the holder.'],
  ['Control behaviour', 'The code is read as standard Fanuc, with the options in Setup > Control. Machine-builder M codes, parameters, macros, external axes and look-ahead differ between machines. Cutter compensation uses start-up and cancel type A.'],
  ['Resolution', 'Removal is exact only on a grid. Details, walls and overlaps smaller than about one grid step can be missed or misplaced, and collisions are tested at small steps along each move, with contact up to about a quarter of a grid step ignored.'],
  ['Time is an estimate', 'It uses programmed feeds, axis rapid rates, dwells and one fixed tool change time. Acceleration, corner slowdown, spindle run-up, override and pallet changes are left out.'],
  ['Finished-part comparison', 'It compares shape with your STL only. It knows nothing about tolerances on the drawing, surface finish, threads or datums, and an STL has its own faceting error.'],
];
