# Gimbal Gyroscope Designer

**Version 1.0** (October 2026). See section 6 for what's built and what was left for later.

A browser app for designing a nested-ring (gimbal) gyroscope sculpture that holds a 40 mm ping pong ball
on a self-leveling platform. It sizes every ring, pin, bushing pocket and stand from real hardware
dimensions and print tolerances, checks that the design will print, assemble and turn without binding,
and exports a STEP assembly plus printable parts.

The original requirements are in [docs/SPEC.md](docs/SPEC.md). This file explains how the app works as
built, what differs from the spec, and the lessons learned along the way.

---

## 1. Quick start

### Just use it (portable app, like ComfyUI's Windows build)

```bash
npm run package           # -> release/Gyroscope Designer/
```

The release folder contains:
- `Start Gyroscope Designer.bat`
- `server.mjs`, a zero-dependency static server (`scripts/server.mjs`)
- `node.exe`, copied from the installed Node so the folder runs on a PC without Node
- `app/`, the built app
- `README.txt`

Double-click the .bat:
- A console window starts the server on `http://localhost:5173` and opens the browser. Closing the
  window stops it. If the port is already in use, it just opens the browser.
- The folder holds only the built app, with no source and nothing else from the project folder, so it
  can be copied anywhere.
- Re-run `npm run package` after changes to update it. It's about 115 MB, mostly `node.exe`;
  `node scripts/package.mjs --no-node` leaves that out.
- The address is the same as the dev server's, so designs saved in the browser and an antivirus
  exception for `http://localhost:5173/*` carry over.

### Develop

```bash
npm install
npx vite --port 5173      # dev server -> http://localhost:5173
npm test                  # 100 tests, ~45 s: engine, meshes, crescents, assembly guide, CAD via OpenCascade WASM
npm run test:stress       # ~1.5 min: hundreds of random designs through the engine, 25 through the CAD export
npm run typecheck
npm run build             # production build in dist/
npm run serve             # serve dist/ with the release server
```

The stress tests (`tests/stress/`, their own `vitest.stress.config.ts`) fail on crashes, NaN, joints
resting past their stops, quick fixes that crash, export warnings and invalid parts. `SEED`, `N` and
`N_CAD` vary the run.

The dev server ignores `release/`, `scratch/` and `dist/`. Watching the freshly packaged
release while the antivirus scanned it crashed the dev server with `EBUSY`.

- Node 24, npm 11. The project lives at `C:\dev\GyroscopeDesigner` (not on Google Drive, see lessons).
- If the page loads blank, check the browser console for a **403 on `node_modules/.vite/deps/...`**. Avast
  WebShield has flagged the `@react-three/drei` bundle on localhost before; an exception for
  `http://localhost:5173/*` fixes it. The bundle's file name changes when Vite re-optimizes
  dependencies, so use the wildcard; Web Shield may need toggling off and on to pick it up.
- The first load after adding a dependency can reload itself once while Vite pre-bundles. That's normal.

---

## 2. Using the app

### Layout

- **Top bar:** design name, File menu (new, presets, open/save JSON, share link), undo/redo, the four
  modes, the DRC status pill, and the theme toggle.
- **Left panel:** the parameter tree (Design mode) or the Simulate / Assemble / Export panel.
- **Center:** the 3D viewport.
- **Right panel:** tabs for DRC, Fit report, Mass & balance, Size and BOM.
- Both side panels collapse with the tab on their inner edge, or with `[` and `]`. A collapsed panel
  leaves a labeled rail; click it to bring the panel back. The state is remembered.

### Keyboard

| Key | Action |
|---|---|
| `1` `2` `3` `4` | Design / Simulate / Assemble / Export |
| `Ctrl+Z`, `Ctrl+Shift+Z` or `Ctrl+Y` | Undo / redo |
| `Ctrl+S` | Save design JSON |
| `[` `]` | Hide/show the left / right panel |
| Shift-drag a ring or crescent | Turn it in the viewport (stays within its limits) |
| `←` `→` | Previous / next step (Assemble mode) |

### Workflow

1. Start from a preset (Presets section or File menu). **Moon on the axis + inner gimbal** is the main
   design: two crescents on the horizontal axis with two full rings inside.
2. Edit parameters. Most numbers are **auto** (derived, shown in italics) with a lock button to fix a
   value. The **i** next to a label explains how a value was derived (its provenance).
3. Watch the **DRC** tab. Errors block export; each finding has a measured value, a limit, a
   **Zoom** button and often a one-click **fix**. Errors can be overridden with a typed reason, which is
   recorded in the exported README.
4. Run **Sweep test** (viewport toolbar). It steps every joint through its range looking for collisions.
   **Animate** shows the motion and turns colliding parts red.
5. Use the **Joint angles** panel (viewport, bottom-left) to pose the rings. Each row has a **lock**
   button: lock a ring at its current angle, then drag the amber slider to move the lock position.
6. Check the **Size** tab for overall dimensions (mm and inches).
7. **Export** mode: download the full package or `assembly.step`.
8. **Assemble** mode: a step-by-step build guide for the printed parts and hardware (below).

### Assembly guide (Assemble mode)

The guide is built from the resolved design (`src/engine/assembly.ts`), so it always matches the
hardware.

- **The steps:**
  1. lay out the parts (full list of printed parts and hardware);
  2. press in every bushing on the bench;
  3. add the ballast, if any;
  4. fit the rings together, inside-out;
  5. hang Ring A (and, on the moon layout, the crescents) on the stand;
  6. add the ball (and the top cup);
  7. final checks.
- **Each step lists** what it needs (with sizes), numbered actions and a check. Actions are specific to
  each joint type (captured, glued, cantilever, washers, locked joints) and to how the child ring fits
  into its parent (coplanar, turned 90°, or through a C opening).
- **The 3D view shows only that step.**
  - Hardware from later steps is hidden.
  - This step's hardware glows orange and slides into place, showing through the printed parts.
  - Parts not worked on are faded, and the ring being fitted lowers into place.
  - This step's pivot callouts are shown expanded.
- **Navigation:** `←` / `→`, the dots, or the step list. The right panel opens on the BOM.

### Viewport

Standard views (Iso/Front/Top/Right), perspective/ortho, Stand, X-ray, Hardware-only, Envelopes
(swept spheres), CG markers, Axes, Labels, a draggable Section plane, and an Explode slider. Pose modes:
Initial, Rest (gravity), Zero.

- **Labels:** a callout at each pivot.
  - It sits on a leader line along the pivot axis, and its one-line summary lists the hardware there
    (pin, bushings, cap, collar, washer, hub, thrust pads).
  - Hover a callout (or any bushing, pin, collar or washer) to expand the full list: sizes, which part
    each bushing is pressed into, and how the pin is held. That pivot's hardware glows orange and shows
    through the printed parts.
  - On the moon layout each axle is one callout covering the stand arm, the crescent and Ring A.
- **Detail** (on by default): the viewer shows the exported CAD parts, with pin holes, bushing pockets,
  crush ribs and pads.
  - They're built in the CAD worker about 0.7 s after edits pause, which takes a few seconds; the
    button reads "Detail…" meanwhile.
  - Until a build matches the current design, the simplified parts are shown. Those have no holes,
    because they're quick meshes for live editing.
- **Section:** cut faces are filled and hatched. The fill uses the stencil technique in
  `Scene.tsx`, which needs closed meshes.

### Export package

`Full package (.zip)` contains:

| File | Contents |
|---|---|
| `assembly.step` | Named, colored solids at the chosen pose; hardware as separate `PURCHASED_` bodies |
| `parts/*.step` | One STEP per printed part, in its own (print) orientation |
| `print/*.stl` | One STL per printed part |
| `BOM.csv`, `README.md`, `design.json` | Bill of materials, summary with warnings/overrides, source design |
| `EXPORT_WARNINGS.txt` | Only if a CAD feature had to be left out (see lessons) |

Options: **process-compensated** holes (enlarged by the printer's hole compensation) or **nominal**,
and pose **as displayed (rest)** or **all joints at 0°** (locked joints stay at their lock angle).
Export runs the sweep test first if the geometry changed and is blocked by unresolved DRC errors.

**Not in the exported parts:** stops for limited joints, counterweight and detent-magnet pockets, a
bushing's flange, and screw holes in the wall plate. Rule CAD-01 lists the ones a design relies on, so
they can be added in SolidWorks.

---

## 3. Concepts and conventions

- **Units:** millimetres, grams, degrees in the UI (radians inside). World frame is Z-up; the gyro
  center sits at `(0, 0, centerHeight)` above the stand base.
- **Rings:** `rings[0]` is the outermost (on the stand), the last is innermost. The platform is body N.
- **Ring frame:** local Z is the ring's normal; local X is its own pivot axis (to its parent). A child's
  axis sits in the parent's plane at angle φ from the parent's axis (90° = classic gimbal).
- **Joint 0** is the anchor joint (ring 0 to the stand). Its spec is `design.anchor.joint`; for other
  rings the spec is on the ring (`rings[i].joint`).
- **Pivot** = one pin + bushing interface. **Joint** = one or two pivots on a common axis.
- **Joint configurations** (`src/engine/joints.ts`):
  - *captured*: bushing pressed into a blind pocket in the child; the pin slips through the parent and is
    held by a cap and the pocket floor. Default; no pressing at final assembly.
  - *glued-pin*, *double-bushing*, *pin-in-child*: alternatives from the spec.
  - *cantilever*: a single pivot. Two stacked bushings in the parent (a hub if needed), pin fixed in the
    child, collar outside.
  - *frame*: fixed outer ring, no pivots.
- **Ring shapes:**
  - *annulus*: a revolved profile (spherical band, rectangular, D-round, flat-bottom tube or channel),
    full or a C-shaped arc.
  - *crescent*: a flat-faced prism whose outer edge is concentric and whose inner edge is an offset
    circle, with rounded tips.
- **Moon layout** (`design.moon`): two crescents turn independently on the anchor axis, each pinned at
  its back. One pin per side is glued through the crescent's back: it turns in the stand arm's bushings
  outside and carries ring 0's bushing inside. The full rings inside do the leveling.
- **Locked joint:** `type: "fixed"`. It is held at `initialAngle` (shown as "Locked at").
- **Ball seats:** ring, cup, double cup, tripod prongs, caged.
  - The *double cup* repeats the seat upside down above the ball: a top cup, a plate and spokes to the
    same ring, mirrored through the ball center. No ballast pocket on top.
  - The ball is captured, so it stays put upside down (retention 180°, so PHY-02 never fires).
  - The top seat is its own part, **Top cup**. Set the ball in, then glue the top spoke tips to the
    ring.
  - The platform envelope includes the top plate, so the innermost ring grows if it has to. With a
    ballast pocket below, the pocket usually already sets the size.
  - Each cup is capped at 80° from its pole so the two never meet.
  - Geometry is in `cupShell()` and `PlatformResolved.topSeat` (`src/engine/platform.ts`); top-seat
    spokes and arms are flagged `top`. The CAD solids are in `cupSolids()` (`src/cad/build.ts`).

---

## 4. Architecture

Everything runs in the browser. A pure TypeScript resolver turns the design into every derived
dimension in a few milliseconds per edit. Collision sweeps and CAD run in Web Workers.

```
GyroDesign (JSON, Zod schema)          src/model/schema.ts
   │
   ├─ resolve()  ──► ResolvedModel      src/engine/resolver.ts (+ joints, moon, platform, stand, mass, fits)
   │                   │
   │                   ├─ runDrc()      src/engine/drc.ts
   │                   ├─ viewer        src/viewer/*  (three.js meshes from the model)
   │                   ├─ dimensions    src/engine/dimensions.ts
   │                   ├─ assembly      src/engine/assembly.ts
   │                   └─ BOM / README  resolver.ts, report.ts
   │
   ├─ sweepWorker ─► runSweep()         src/engine/sweep.ts (ENV-02)
   └─ cadWorker   ─► buildCad()         src/cad/build.ts (replicad / OpenCascade WASM)
```

### Files

| Path | Role |
|---|---|
| `src/model/schema.ts` | Zod schema, types, `migrateDesign()` (schemaVersion 1) |
| `src/model/defaults.ts` | Materials, process profiles, hardware library, default design and ring/moon factories |
| `src/model/presets.ts` | Starting designs; every preset must pass DRC (tested) |
| `src/engine/resolver.ts` | The main resolver (see below) |
| `src/engine/joints.ts` | Pivot hardware: pads, bushings, pin length, caps, collars, float stack |
| `src/engine/moon.ts` | Crescents on the anchor axis: sizing, axle pins, coaxial clearance |
| `src/engine/crescent.ts` | Crescent geometry (offset circle, tips, eccentric offset, ray tracing) |
| `src/engine/profiles.ts` | Ring cross-section polygons, envelopes, SDFs |
| `src/engine/platform.ts` | Ball seat, ballast pocket, spokes / stem / arms |
| `src/engine/stand.ts` | Stand primitives for each anchor style |
| `src/engine/mass.ts` | Exact mass properties (revolved profiles, prisms, primitives) |
| `src/engine/fits.ts` | Fit classes, tolerance stack-ups, pin length snapping |
| `src/engine/kinematics.ts` | Anchor frame, child frames, `bodyTransforms`, `chainOf` |
| `src/engine/drc.ts` | Design rule checks and one-click fixes |
| `src/engine/sweep.ts` | Collision bodies (SDFs), sampled sweep, free-swing range |
| `src/engine/dimensions.ts` | Overall bounding box and room to spin |
| `src/cad/build.ts` | B-rep solids, features, validation, STEP / STL export |
| `src/store/designStore.ts` | Zustand store, Immer-patch undo/redo, autosave, share URL, snapshots |
| `src/store/sweepRunner.ts`, `cadRunner.ts` | Worker launchers |
| `src/viewer/*` | three.js scene (react-three-fiber), geometry builders, viewport overlays |
| `src/ui/*` | Panels and form fields |

### Resolver passes (`resolveOnce`, iterated up to 6 times to a fixed point)

1. **Joints:** specs, axes, child frames (`childFrame`: X = axis, Z = parent's Z made perpendicular).
2. **Pivot selection:** for each joint, which sides keep a pivot. A side needs material on both rings,
   and for crescents enough thickness: a pocket needs bushing length + floor; a cantilever needs 4.5 mm
   + floor; a pin hole + cap needs about 4.1 mm. Crescent orientation (`backAngle: "auto"`) is picked by
   trying the four quarter turns and scoring the result: two pins > one > none, plus a bonus when
   adjacent crescents face each other.
3. **Ring walls and widths:** the minimum for each ring's roles (pocket, through bushing, pin hole), and
   the axial width needed for the boss around a bushing.
4. **Radius chain:** inside-out from the platform envelope, or outside-in from a locked diameter. A
   child's swept sphere must clear the parent's nearest inner surface by the running gap. Crescents
   use `R = inner / (1 - thicknessRatio)`; `sizeToParent` overrides a crescent's radius afterwards.
5. **Joint hardware per side:** a crescent's two sides differ, so each kept pivot is solved separately;
   the "primary" pivot (a failing one, else the tightest) summarizes the joint.
6. **Moon** (if enabled): crescent sizes, axle pins, stand arm thickness per side.
7. **Stand:** sized from ring 0's extent and swept sphere (or the crescents').
8. **Mass:** exact integrals per ring, hardware as point masses, platform and stand primitives.
9. **Rest pose and balance:** see section 5. Subassembly CG offsets and pendulum periods are evaluated at
   the rest pose.
10. **BOM, size, provenance.**

### DRC rules

The spec's ENV/FIT/MFG/ASM/PHY/ARC/LIM rules, plus these additions:

| Rule | Checks |
|---|---|
| FIT-04 | The bushing keeps positive interference |
| FIT-05 | The pin slips into its hole without force |
| GEO-01 | Pivot bosses on one ring don't overlap |
| GEO-02 | The moon layout uses the side-trunnion anchor |
| ENV-04 | The crescents clear each other and the inner gimbal at every angle |
| LIM-02 | Swing limits are in order (error) and contain the joint's initial angle (warning) |
| CAD-01 | Nothing the design relies on is missing from the exported CAD |

Locked joints add info notes about gluing and how many axes still self-level.

### Persistence

- The design autosaves to IndexedDB (0.8 s after an edit, and at once when the page is hidden or closed).
- Share links carry lz-string-compressed JSON in the URL hash.
- Snapshots are stored in IndexedDB.
- Opening a preset, file, snapshot or share link is one undo step that swaps the whole design.
- `sameGeometry()` (`src/store/designKey.ts`) decides if a sweep result or CAD preview still applies:
  names of the design, colors, loads and DRC overrides don't make them stale.
- Undo/redo uses Immer patches; edits from the same control within 700 ms coalesce into one step.

---

## 5. Engineering model (formulas and choices)

- **Running fit (FIT-01):** worst-case bore after press = `bore_min - closure * contact * interference_max`.
  - `closure` is 0.3 for printed housings and 0.8 for metal (from the spec).
  - `contact` is the crush ribs' share of the circumference: `ribCount * ribTipWidth / (pi * OD)`.
    Ribs load the bushing at points, so only that share closes the bore.
  - The default hardware (h6 pin, sintered bore 3.015–3.030 as supplied) passes. An m6 pin fails unless
    you plan reaming.
- **Pin length:** computed from the stations along the axis, then snapped to a stocked length. Blind
  depth or cap thickness absorbs the difference. Default 3 mm stock runs 4–40 mm (the moon axle pins
  are 28–36 mm).
- **Thrust pads:** fill the gap at the pivot with parent pad + child pad + washer + float/2. The parent
  pad's minimum height includes the sagitta of a curved inner face.
- **Axial float (FIT-02):** four pad faces at ± surface tolerance, washers, and the printer scale error
  applied to the **face gap** (the pads scale with their ring, so scale only acts on the gap itself).
- **Envelope:** the farthest point from the center; spherical bands and tubes use exact radii, not their
  sampled polygons.
- **Crescent:** with outer radius R, back thickness t and tip span C:
  `e = t(2R - t) / (2(R - t + R k))`, `k = -cos(C/2)`, inner radius `r = e + R - t`, offset toward the
  opening. Tips are truncated where the thickness drops to the tip width and rounded. An eccentric
  `offset` shifts the outer circle toward the back; inner/outer distances then come from ray tracing
  the outline.
- **Coaxial clearance (ENV-04):** both crescents turn about the same axis, so compare their swept
  `(x along axis, distance from axis)` regions.
- **Rest pose:**
  1. If the initial pose is already a stable equilibrium of the whole sculpture (with the platform made
     level there), keep it. This covers symmetric rings and rings a hair top-heavy that the hanging
     platform holds upright.
  2. Otherwise, minimize the potential energy of the rings alone. With the platform made level at that
     pose, its weight hangs straight below the center and adds no torque, so it's an exact equilibrium.
  3. The platform's "up" is chosen so it's level at the rest pose.
- **Auto ballast:** sized only for the joint that directly carries the platform (target period 1.25 s).
  If that axis is vertical, no ballast. The pocket is capped at 12 mm deep.
- **Ring stiffness (PHY-03):** closed ring `delta = (pi/4 - 2/pi) P R^3 / EI`; open C-ring or crescent
  `delta = (pi/2) P R^3 / EI`.
- **Tip-over:** `atan(footprint radius / CG height)`. The auto base aims for 25°; DRC warns below 20°.

---

## 6. Status against the spec milestones

| Milestone | Status |
|---|---|
| 1 Resolver and DRC | Done, with unit tests against hand calculations |
| 2 Geometry and viewer | Viewer done; B-rep solids done in the CAD exporter. **Not yet:** fit coupon, test joint, teardrop holes |
| 3 STEP and print export | STEP assembly, per-part STEP and STL done. **Not yet:** 3MF plates with AMS colors, true STEP instancing (shared definitions), STEP re-import validation |
| 4 Assembly planner | Step-by-step guide with per-step parts, actions, checks and animated hardware done. **Not yet:** printable jigs (press anvils, drift guide, cradle, lock-angle jig), PDF instructions |
| 5 Physics | Static balance, rest pose and periods only. **Not yet:** articulated-body simulation with friction, flick, spin-down |
| 6 Presets and polish | Presets, undo/redo, share URL, snapshots, panels done. **Not yet:** snapshot comparison, measure tool |

Added beyond the spec:
- crescent rings, eccentric crescents and the moon-on-axis layout;
- ring locking and swing-limit fitting;
- the double-cup seat;
- the Size tab and collapsible panels;
- hardware labels, hatched section cuts, and the CAD detail view;
- the portable release folder.

---

## 7. Lessons learned

### Environment and tooling

- **Keep `node_modules` off Google Drive.** A Vite/React/OpenCascade project means tens of thousands of
  files, and Drive syncs them all and slows everything down. The project moved from `G:\My Drive\...` to
  `C:\dev`.
- **Antivirus can break localhost dev servers.** Avast WebShield returned 403 "malicious_content" for
  the drei bundle, which showed up as a blank page with no app error. Look in the network tab, not the
  code. Don't try to work around the antivirus; add an exception.
- **Vite reloads the page once after new dependencies** while it pre-bundles. A script or test run
  during that reload is cut off; just rerun it.
- **Windows line endings:** scripts that rewrite files produced CRLF. `.gitattributes` (`eol=lf`)
  normalizes them.
- **Long inline shell scripts with mixed quotes break.** Write a patch script to a file and run it.
- **OpenCascade WASM runs in Vitest under Node** with `locateFile` pointing at the `.wasm` file. Pass
  `print`/`printErr` no-ops or its STEP writer floods the output.

### UI

- **Generic CSS class names collide.** Info-level DRC cards used `.finding.info`, and the provenance
  icon used `.info` (a 14 px circle), which squashed every info card. Give UI-only helpers specific
  names (`.prov`).
- **Show what isn't built.** Export rows labeled only "M3" read as broken buttons. Say what's missing in
  plain words, and don't offer options that silently do something else (the end-style menu offered five
  styles; only two were ever built).

### Meshes (viewer)

- **Check winding numerically, not by eye.**
  - A cap transform with a left-handed basis (radial, Z, tangent) flipped one C-ring end inside-out.
  - Sweeping a whole profile half a turn for a rounded end traced every surface twice with opposite
    winding, giving z-fighting that looked like back-face culling.
  - The fix was explicit outward sides and sweeping only the outer half of the profile. The tests check
    a mesh's signed volume (divergence theorem) and that stored normals agree with the winding.

### Engineering model

- **Spec defaults can contradict each other.** A 0.3 closure factor applied to full rib interference
  made every default joint bind. Modeling the ribs' contact fraction and choosing realistic as-supplied
  bores fixed it, and m6 (ground-over) pins still get flagged.
- **Tolerance stacks need the right correlated term.** Printer scale error applies to the face gap, not
  the whole pad-filled gap.
- **Make the ball platform level where the sculpture rests, not at the zero pose.** A crescent pinned at
  its sides swings heavy side down; with the platform designed for the zero pose, the ball tilted 84°.
  The rings-only rest pose is an exact equilibrium once the platform is level there. But first check
  whether the initial pose is already stable, or near-neutral rings flip upside down.
- **Watch for feedback loops between sizing and mass.** Auto ballast sized on an outer joint asked for
  60 g, which deepened the pocket, grew the platform, grew the rings and made things worse (a 257 mm
  sculpture). Scope the ballast to the platform's own joint and cap the pocket.
- **Crescents pin only where they're thick.** In the logo's facing pose the only shared material is near
  the thin tips, so the crescents can't be pinned to each other there. The working answers were:
  - pin the big crescent at its back (on its own axis) and the small one at the big one's sides;
  - make the small crescent eccentric so its back moves out while its pins stay on the axis;
  - or mount both crescents on the anchor axis with a separate inner gimbal (the main design now).
- **A "fixed" joint must hold an angle, not 0°.** Locking needed a lock angle in the kinematics
  (`fixedAngle`), not just a flag.
- **A limited joint rests against its stop.** The rest-pose search must clamp to the limits, including
  its golden-section refinement, or a ±20° joint settles at 30°.
- **Fixed-point iterations can cycle.** With an innermost crescent the rest pose flipped between 0° and
  −180° every pass: the auto ballast differed between the two poses and tipped the "already stable?"
  test each time, and the platform ended up 47° off level. Once a pose repeats, the resolver now pins it
  (`pinRest`) and lets the ballast and leveling settle around it.
- **Offer quick fixes that work.** Applying every DRC fix to random designs found ones that didn't clear
  their finding:
  - pin lengths rounded outside the required range;
  - a float target change on a joint with no thrust pads;
  - a running-gap change for a crescent sized against its parent;
  - a too-small wall increase;
  - a fix that unlocked a locked joint;
  - a counterweight fix that could crash.

- **Filled section caps need closed, consistently wound meshes.**
  - For each part, back faces add 1 and front faces subtract 1 in the stencil buffer (no depth test).
    Then one hatched cap plane per part, on the cut plane, is drawn where the count isn't zero and
    resets it.
  - Each part needs its own render order: part, then its stencil passes, then its cap. The Canvas must
    be created with `stencil: true`.
- **Flipping `transparent` on a live three.js material needs a recompile.** "Opaque" is a shader define,
  so a material compiled opaque ignores a later `transparent: true` and its opacity. Fading (the
  assembly guide, x-ray) did nothing until `needsUpdate` was set when transparency changes
  (`recompileOnTransparency`).
- **React props that stop being passed are not reset.** A highlight that sets `depthTest: false` must
  pass `depthTest: true` again when it ends, or the part stays see-through.

### Sweep and collisions

- **Rotations about the center don't change a point's distance from it.** Radius-cull each body's
  sample points once per pair instead of once per pose.
- **Use bounding spheres for small features** before evaluating their SDFs. Together these took the
  sweep from about 5 s to about 0.3 s for the classic presets.
- **Bodies that share an axis only depend on the difference of their angles.** Sampling one degree of
  freedom instead of two cut the moon sweep from 9 s to about 2.6 s.
- **Model pins carefully.** A pin passing through a hub must start outside the hub in the collision
  model, or it collides with the part it runs in.

### CAD (OpenCascade via replicad)

- **Tangent surfaces break booleans silently.** A rounded C-ring end made from a cylinder of exactly half
  the wall thickness touched the inner and outer faces tangentially. OpenCascade produced an invalid
  solid, and `exportSTEP` dropped it without an error, so the part simply wasn't in the file. Oversize
  the tool slightly and let the ring trim it.
- **Keep features off a revolve's seam.** Full rings put the seam at 0°, exactly where pivots sit;
  holes there failed. Turning the symmetric ring 13.7° fixed it.
- **Avoid coplanar faces** (for example a rib end flush with a pocket floor). Overlap by 0.05 mm instead.
- **Validate every boolean.** After each fuse or cut, check the volume grows or shrinks as expected,
  with a relative tolerance: crush ribs add about 0.1 mm³, below the volume round-off of a 30,000 mm³
  ring. Skip and report a failing feature instead of losing the part.
- **Batch tiny features.** Fusing a pocket's crush ribs as one tool worked where rib-by-rib failed after
  a few successes.
- **Draw true arcs** (spherical bands, fillets) instead of revolving sampled polygons, so parts open
  cleanly in SolidWorks.
- **Build spherical shells from `makeSphere`, not from revolved arcs, when booleans follow.**
  - A revolved arc becomes a generic surface of revolution. Cutting windows out of one gave volumes
    off by 20–60 %, and its own mesh disagreed with `measureVolume`.
  - True spheres clipped by a straight-line revolved wedge (cones and planes) were exact. This is
    `sphereZone()`.
  - Cut with oversized tools (1 mm beyond each wall) so no faces coincide.
- **Check the exporter against something independent.** Part volumes against the analytic mass model
  and overall size against the assembly's bounding box are both in the tests.
- **replicad's `fuse`/`cut` merge same-surface faces after every boolean (`SimplifyResult`), and on
  torus faces that corrupts the solid.**
  - Flat-tube rings (minimal-2) passed the volume check after a cap counterbore, but every later
    boolean came back empty, so the hoop lost its pivot holes, pockets and ribs.
  - The per-feature booleans now call `BRepAlgoAPI_Fuse`/`Cut` directly (`rawBoolean`).
  - Each result must pass `BRepCheck_Analyzer` (`isValidShape`); if it doesn't, the tool is retried
    turned a few hundredths of a degree.
  - The earlier revolved-arc trouble above may have been the same merge step.
- **A plausible volume doesn't make a valid solid.** OpenCascade booleans can also adjust their inputs'
  tolerances in place, so check validity on the result you keep.
- **History patches only fit the design they were made on.** Restoring a snapshot used to keep the old
  undo steps, and undoing then mixed two designs. A whole-design swap has to be a step of its own.
- **`Number("")` is 0.** An empty list field added a 0° detent; drop empty pieces before converting.
- **Limit numeric fields.** A 2000 mm wall made the resolver work for over a minute; every field that
  drives a size has a maximum now.
- **Stress-test with random designs.**
  - Resolving and checking a thousand random variants found no crashes, but it did find the joint-limit,
    rest-pose and quick-fix bugs above.
  - Building 110 random designs through OpenCascade found the corrupted flat-tube rings, which the
    hand-picked tests missed.
  - Both are kept as `npm run test:stress`; run it after engine or CAD changes.

---

## 8. Ideas and next steps

- Real stops for limited joints, counterweight and magnet pockets, wall-plate screw holes (see CAD-01).
- Base extras: felt-pad recesses, ballast cavity, engraved nameplate, rotating base (the schema has
  fields for them, but nothing builds them, so the panel no longer shows them).
- Fit coupon and test joint export (print these first to calibrate the fits).
- Teardrop or flat-top horizontal holes for FDM; true STEP instancing; STEP re-import validation.
- 3MF plates with AMS colors and ballast modifier volumes.
- Printable jigs, including a lock-angle jig for locked rings.
- Physics simulation (spin-down, flick, ball retention) per spec milestone 5.

---

## License

Required Notice: Copyright 2026 Matt Clatworthy (https://mattclat.com)

Free for any noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use
needs permission first. The open-source packages the app is built with keep their own licenses.
