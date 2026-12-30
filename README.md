# Mill Check

Toolpath viewer and material removal simulator for vertical (VMC) and horizontal (HMC) machining centers. It reads Fanuc-style G-code and runs in a desktop browser on your own computer. Nothing is uploaded: there is no server part, and the built app carries a content security policy that blocks connections to anywhere else.

**It is not a substitute for a dry run.** Read [what it does not check](#what-it-does-not-check).

## Run it

**Windows:** install Node.js (LTS) from https://nodejs.org, then double-click `start-windows.bat`. It installs what is needed the first time, builds the app and opens it in your browser. Keep its window open while you use the app.

**Any system, by hand:**

Needs Node.js 20.19 or newer. The first command needs internet access; after that it works offline.

```bash
npm install
```

```bash
npm run build
```

```bash
npm run preview
```

Then open http://127.0.0.1:4173. Use `npm run dev` instead of the last two while changing the code.

## Two modes

- **View and edit** (the default): the toolpath in the program's own coordinates beside a G-code editor. The path redraws as you type. Click a path segment to jump to its line, or a line to see its move. Find and replace, undo (Ctrl+Z) and **Save program** are there. No machine, tool, stock or offsets are needed, and none are checked. All work offsets share one zero, moves to machine positions (G28, G30, G53) are left out, and G41/G42 show the programmed path.
  - **Rotate / move** turns the program by any angle about a chosen point, shifts it in X, Y and Z, and writes new G-code. X/Y words are added where a line needs both, and I/J are turned. The result is read back and compared with the original path before it is used, and saved under a new name. It stops with a line number at anything it cannot convert exactly: macros, G52, G92, G68, arcs outside G17, positions the program never gave, or a subprogram line that would need different numbers on each call.
- **Machine simulation**: the full setup, cutting and collision checks described below. Edits made in the other mode carry over; the code is read-only here.

## Machine simulation

Pick a program from **Samples** to see everything working, then:

1. **Open program** (or drop files). Choose several files if subprograms are separate; the first is the main program.
2. **Setup**: VMC or HMC, travel limits, table, B centre and direction, and how your control reads numbers without a decimal point.
3. **Tools**: diameter, corner radius, flute length, stickout, holder. H and D default to the real length and radius.
4. **Stock**: block, cylinder or STL, its place on the table, and optional part and fixture STL.
5. For a program with no T, M6, M3 or G20/G21, set the tool, spindle and units it relies on in **Setup** (At program start, and Control).
6. **Offsets**: type them in, or let the app work one out from the stock face.
7. **Checks**: unsupported codes, over-travel, collisions. Click an entry to go to its line.

**Save project** puts program, setup and STL files in one file on your disk.

## Coordinates

- Offsets are machine positions of program zero without tool length, as on the control. With G43, machine Z = program Z + offset + H.
- The *table frame* used for stock and fixtures has its origin in the middle of the table top (VMC) or on the B centre at table-top height (HMC), with the axes parallel to the machine at B0. Its place in machine coordinates is set in Setup.
- +B turns the table clockwise seen from above by default (ISO 841), so B90 brings the table's +X side to the spindle.

## G-code

| | |
|---|---|
| Motion | G0 (dogleg or straight), G1, G2/G3 with I J K or R, full circles, helices, G17 G18 G19 |
| Modes | G20 G21 G90 G91 G94 G95 |
| Coordinates | G54-G59, G54.1 P1-P48, external offset, G52, G92, G53, G28, G30 (P2), G68/G69 in plane |
| Tools | T, M6, G43 G44 G49, G40 G41 G42 (type A start-up) |
| Cycles | G73 G74 G76 G80-G89, G98 G99, K or L repeats |
| Program | M98 (P, L, and Pnnnnoooo), M99 (and M99 P), M0 M1 M2 M30, block skip |

Anything else is reported with its line number and the block is not executed. If that leaves a position or mode in doubt, later moves are drawn in magenta and marked as not trustworthy until the program sets that position again. Macros (`#`, `IF`, `WHILE`, `GOTO`, G65, G66) are always reported. An unknown M code is reported but axis motion in its block still runs.

## How cutting works

The stock is a tri-dexel model: three sets of rays along X, Y and Z, each holding any number of solid intervals, so undercuts and cuts from any B angle are kept. The tool is stepped along each move in a Web Worker and its exact profile is taken from the rays. Volumes are measured on the extracted surface.

| Code | |
|---|---|
| `src/core` | interpreter, cutter compensation, kinematics, STL, project files (no browser code) |
| `src/sim` | tri-dexel grid, surface extraction, collision checks, comparison |
| `src/worker` | Web Worker wrapper |
| `src/app` | interface and 3D view |
| `samples` | programs, STL files and projects; `npm run samples` rewrites the STL and project files |
| `tests` | `npm test` |

The tests compare positions and removed volumes with values worked out by hand, for both sample programs and for each tool type. On the samples they require the removed volume to be within 0.2% (VMC, 0.5 mm grid) and 0.4% (HMC, 1 mm grid).

## What it does not check

- **It does not prove a program safe.** Use it to find mistakes, not to replace a dry run, single block and a hand on feed hold. No reports means no problem was found within the limits below.
- **Your setup data is taken as true.** Offsets, tool lengths, holder shapes, stock and fixture positions are used exactly as entered. A wrong length or offset on the real machine will not show up here.
- **Cutting forces and tool load.** Chip load, spindle power, deflection, chatter, tool wear, heat, chips and coolant are not calculated. Speeds and feeds are never judged.
- **Clamping.** Whether the part, vise, clamps or tombstone hold is not checked, nor what happens to offcuts that come loose.
- **Machine structure.** Only the table top, your fixture model, the holder and a plain cylinder for the spindle nose are checked. The column, doors, way covers, tool changer, probes, hoses, spindle head and neighbouring pallet are not.
- **Tools are plain round bodies.** Tools are turned profiles with no teeth, runout or centre-cutting check. Taps and thread mills cut a plain cylinder, not a thread. Pitch against feed and speed is not checked.
- **Oriented-spindle moves.** The sideways shift and retract in G76 and G87 are assumed clear: the cutter is not checked there, only the holder.
- **Control behaviour.** The code is read as standard Fanuc, with the options in Setup > Control. Machine-builder M codes, parameters, macros, external axes and look-ahead differ between machines. Cutter compensation uses start-up and cancel type A.
- **Resolution.** Removal is exact only on a grid. Details, walls and overlaps smaller than about one grid step can be missed or misplaced, and collisions are tested at small steps along each move, with contact up to about a quarter of a grid step ignored.
- **Time is an estimate.** It uses programmed feeds, axis rapid rates, dwells and one fixed tool change time. Acceleration, corner slowdown, spindle run-up, override and pallet changes are left out.
- **Finished-part comparison.** It compares shape with your STL only. It knows nothing about tolerances on the drawing, surface finish, threads or datums, and an STL has its own faceting error.
