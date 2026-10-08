# Gimbal Gyroscope Designer — Programming Spec

Oct 7, 2026 · @Matt Clatworthy

## Overview and goals

The app is a browser-based parametric designer for a nested-ring (gimbal) gyroscope sculpture that holds a 40 mm ping pong ball on a center platform, simulates its motion, and exports a manufacturable STEP assembly. Every design decision in this spec serves one rule: **if the app shows a green check, the parts print, the hardware presses in, and it assembles and spins without binding.**

**Primary goals (in priority order)**

1. Manufacturability: geometry is driven by real hardware dimensions, process tolerances, and an assembly sequence that is checked, not assumed.
2. Fit: worst-case tolerance stack-ups for every press fit and running fit, with calibration feedback from the user's own printer.
3. Parametric freedom: 1 to 5 rings, each full or C-shaped, any pivot axis angle, multiple anchor styles, swappable hardware sizes.
4. Simulation: real rigid-body gimbal dynamics with joint friction, so you can see how long it spins and how the platform behaves.
5. Export: a STEP AP214 assembly with named parts, purchased hardware as separate bodies, plus 3MF/STL, BOM and assembly instructions.

**Design context**

- Decorative, low-speed use: hand-flicked rings, a few revolutions per second at most. No ball bearings.
- Default hardware: sintered bronze bushings 3 mm bore x 5 mm OD x 4 mm long; 304 stainless dowel pins (3 mm nominal) as axles. Both fully editable.
- Default process: FDM (Bambu H2D class) in PLA/PETG, with profiles for SLA, CNC-machined aluminum and others.

**Non-goals for v1**

- High-speed gyroscopic precession demos (rotor spin-up, flywheel balancing to ISO grades).
- Non-circular rings (elliptical, polygonal) — listed in the roadmap.
- Cloud accounts or collaboration; designs are local JSON files and shareable URLs.

## Units, conventions and coordinate frames

All geometry is in millimeters, mass in grams, angles in degrees in the UI (radians internally). World frame is Z-up, right-handed, with the gyroscope center at `(0, 0, H_center)` above the base origin.

**Ring indexing.** Ring 0 is the outermost ring (attached to the stand). Ring N-1 is the innermost ring. The center platform is body N. The stand is body -1 (ground).

**Local ring frame.** Each ring's local frame has its origin at the gyroscope center and its local Z along the ring's own symmetry axis (normal to the ring plane) at zero joint angle. Local X is the ring's *outer pivot axis* (the axis it rotates about relative to its parent).

**Joint definition.** Ring *k* rotates about its outer pivot axis, which is fixed in the parent's frame. The child's pivot axis is placed in the parent's ring plane at an angle `phi_k` measured from the parent's own pivot axis (default 90 degrees — classic orthogonal gimbal). All rings are concentric; their centers never move.

**Naming.** Feature names used throughout: *boss* (local thickening that houses a bushing or pin), *pivot* (one bushing + pin interface), *joint* (the pair of pivots that define one rotation axis), *gap* (radial distance between a parent's inner surface and a child's outer surface), *envelope* (the space a subassembly can sweep).

## Architecture and tech stack

The app runs entirely in the browser: a numeric resolver and design-rule checker run on every edit, while a real B-rep kernel (OpenCascade compiled to WASM) builds solids in a worker so the STEP output is true CAD geometry, not converted meshes.

**Pipeline**

1. **Design JSON** (user parameters only, versioned schema) is the single source of truth.
2. **Resolver** (pure TypeScript, < 5 ms) derives every dependent dimension: ring radii from gaps, boss sizes from hardware, hole sizes from the process profile, standard pin lengths, envelopes.
3. **DRC** runs on the resolved model and returns errors, warnings and auto-fix suggestions.
4. **Geometry builder** (Web Worker, debounced \~250 ms) builds B-rep solids per part from the resolved model.
5. **Tessellation** feeds the 3D viewer; **mass properties** (volume, CG, inertia tensor) feed the physics engine.
6. **Exporters** write STEP, 3MF/STL, BOM, PDF instructions and the design JSON.

| Layer | Choice | Notes |
| --- | --- | --- |
| Language / UI | TypeScript, React, Vite | Zustand + Immer store; undo/redo from Immer patches |
| Schema / validation | Zod | Versioned design schema with migrations |
| B-rep kernel | OpenCascade.js via replicad, in a Web Worker | Booleans, fillets, chamfers, STEP writer; use OCCT's XCAF document (STEPCAFControl\_Writer) for named, colored assembly structure. Confirm the chosen build exposes XCAF before committing. |
| Viewer | three.js via react-three-fiber + drei | Section planes, exploded view, transform gizmos for joint angles |
| Collision | Analytic envelope checks first; three-mesh-bvh for sampled sweep checks | Sampled checks only on demand or before export |
| Physics | Custom reduced-coordinate articulated-body solver (Featherstone) in a worker | Exact revolute chain, no joint drift; optional Rapier for ball-in-cup contact |
| Storage | IndexedDB (designs, calibration profiles, hardware library) | JSON import/export; shareable URL with lz-string compressed JSON |
| Optional backend | Python FastAPI + build123d or CadQuery | Headless batch export and CI regression of STEP files; not required for normal use |
| Tests | Vitest, Playwright | Golden designs re-imported into OCCT to verify volumes and interference |

**Why reduced coordinates for physics:** a gimbal is a serial chain of revolute joints. Integrating joint angles directly means rings can never drift apart or violate the pivot constraint, which maximal-coordinate engines with constraint solvers can do at low damping.

## Parametric data model

The design file stores only user intent; everything else is derived by the resolver. Most fields default to `"auto"` so the user can lock any value and let the rest flow around it.

```typescript
type Auto<T> = T | "auto";

interface GyroDesign {
  schemaVersion: 1;
  meta: { name: string; notes?: string; created: string; modified: string };
  units: "mm";
  process: ProcessProfileRef;          // see Fit and tolerance engine
  hardware: HardwareSet;               // bushings, pins, washers in use
  layout: LayoutParams;
  rings: RingSpec[];                   // 1 to 5 entries; index 0 = outermost
  platform: PlatformSpec;
  anchor: AnchorSpec;                  // how ring 0 attaches to the stand
  stand: StandSpec;
  simulation: SimParams;
  appearance: AppearanceSpec;          // colors per part, AMS slot mapping
}

interface LayoutParams {
  sizingMode: "outside-in" | "inside-out";  // drive from outer diameter or from platform
  outerDiameter: Auto<number>;         // ring 0 outer diameter
  defaultRadialGap: number;            // running gap between nested rings, default 1.5
  centerHeight: Auto<number>;          // gyro center above stand base
}

interface RingSpec {
  id: string;
  name: string;
  profile: CrossSection;               // see Ring geometry
  radialThickness: Auto<number>;       // wall thickness, min = bushing length + allowance
  axialWidth: Auto<number>;            // ring height, min = boss diameter
  gapToChild: Auto<number>;            // overrides layout.defaultRadialGap
  joint: JointSpec;                    // this ring's joint to its parent
  decoration?: DecorationSpec;         // cutouts, engraving, scallops
  material: MaterialRef;
}

interface JointSpec {
  type: "revolute" | "fixed" | "limited";
  axisAngleInParent: number;           // phi, degrees in parent ring plane; default 90
  axisTiltOutOfPlane?: number;         // non-orthogonal gimbals, default 0
  pivotCount: 1 | 2;                   // derived: a pivot exists only where both rings have material
  bushingSide: "parent" | "child" | "both";   // where the bushing lives
  pinRetention: "press" | "glue" | "cap" | "captured";
  thrust: "boss-face" | "washer" | "none";
  axialFloat: number;                  // total end play, default 0.3
  limits?: { min: number; max: number }; // for "limited" joints, via printed stops
  detents?: number[];                  // optional rest angles via tiny magnets
  initialAngle: number;
}

interface HardwareSet {
  bushing: BushingSpec;                // per-joint override allowed
  pin: PinSpec;
  washer?: WasherSpec;
  ballast?: BallastSpec;               // steel balls / nuts for low CG
}

interface BushingSpec {
  id: string; label: string;
  bore: Tol; od: Tol; length: Tol;     // Tol = { nominal, plus, minus }
  chamferOD: number; chamferBore: number;
  type: "plain" | "flanged";
  flange?: { od: number; thickness: number };
  material: "sintered-bronze" | "brass" | "PTFE" | "other";
  oilImpregnated: boolean;
  supplierUrl?: string; unitCost?: number;
}

interface PinSpec {
  id: string; label: string;
  diameter: Tol;
  availableLengths: number[];          // e.g. [4,5,6,8,10,12,14,16,18,20,25,30]
  endChamfer: number;
  material: "304-ss" | "316-ss" | "hardened-steel" | "brass" | "other";
}

interface PlatformSpec {
  ballDiameter: number;                // default 40.0 (ITTF 40+ balls run 40.0-40.6)
  seat: "cup" | "ring" | "tripod" | "cradle-spokes";
  seatContactAngle: number;            // drives max tilt before the ball rolls out
  mount: "joint" | "spokes-to-inner-ring" | "stem";
  ballast: { enabled: boolean; offsetBelowCenter: Auto<number>; mass: Auto<number> };
}

interface AnchorSpec {
  style: AnchorStyle;                  // see Pivot joint design and anchoring
  axisAngle: number;                   // orientation of ring 0 axis in world
  tilt: number;                        // e.g. 23.4 for an armillary/globe look
  joint: JointSpec;
}
```

Every derived value is stored in a separate `ResolvedModel` object (never saved), each with a provenance note so the UI can show *why* a value is what it is ("ring 2 wall = 4.0 bushing + 0.8 cap allowance = 4.8 mm").

## Hardware library: bushings, pins, washers

Hardware is the fixed reality the printed parts must adapt to, so every hardware dimension is entered as a tolerance band (nominal, plus, minus), and the app strongly prompts for *measured* values before export.

| Item | Default | Editable fields | Role |
| --- | --- | --- | --- |
| Bushing | Sintered bronze, oil-impregnated, 3 bore x 5 OD x 4 L mm, plain | Bore, OD, length (each with tolerance), chamfers, flanged option, material | Pressed into a printed boss; running surface for the pin |
| Pin | 304 stainless dowel, 3 mm, chamfered ends | Diameter tolerance, list of stocked lengths, chamfer | Axle; pressed or glued into one member, rotates in the bushing |
| Thrust washer (optional) | M3 flat washer, 3.2 ID x 7 OD x 0.5 mm (stainless, brass or PTFE) | ID, OD, thickness, material | Low-friction face between boss faces; sets axial float |
| Ballast (optional) | Steel balls or M3 nuts in a printed pocket | Mass, size | Lowers the platform CG so it self-levels |

**Running-fit reality check (built into the resolver).** The pin-to-bore clearance is the single most failure-prone dimension:

- Dowel pins are often ground slightly *over* nominal (for example an m6 class 3 mm pin is roughly 3.002 to 3.008 mm). Check the supplier's tolerance.
- Pressing a bushing into an undersized hole closes its bore. In steel housings closure is a large fraction of the interference; in printed plastic it is smaller but not zero, and it is uneven if the hole is out of round.
- The resolver computes worst-case bore after press = bore\_min − closure\_factor x interference\_max, then the minimum running clearance against pin\_max. Closure factor defaults to 0.3 for printed housings and 0.8 for metal, and is calibratable.
- If minimum clearance < 0.005 mm the joint is flagged *may bind*; the fixes offered are: reduce bushing interference, use crush ribs (which load the bushing at points instead of all around), ream the bushing to 3.01 to 3.02 mm after pressing, or switch the bushing to the fixed side.

**Pin length selection.** The resolver computes the required pin length per pivot (engagement in the fixed member + gap + full bushing length + allowances) and snaps to the nearest stocked length, then adjusts the blind-hole depth or boss length to suit — never the other way around. The BOM lists exactly which stock lengths to buy.

**Library management.** Users can add, duplicate and edit hardware entries, attach supplier links and unit costs, and mark per-joint overrides (for example a longer flanged bushing on the stand pivots, which carry the whole sculpture's weight).

## Ring geometry and cross-section profiles

Ring sizes are derived from a radius chain that guarantees every child can rotate a full 360 degrees inside its parent with the specified running gap. The user picks a profile and a few dimensions; the resolver computes the rest.

**Cross-section profiles**

| Profile | Look | Nesting efficiency | FDM notes |
| --- | --- | --- | --- |
| Spherical band (default) | Classic gyroscope sculpture; inner and outer faces are spherical zones | Best: swept envelope equals outer radius, so gaps stay constant | Prints flat; inner face overhang is shallow at normal widths |
| Rectangular with fillets | Clean, technical | Lower: corners sweep outside the outer radius | Easiest to print and measure |
| D / rounded outer | Soft look | Medium | Prints flat on the flat side |
| Flat-bottom tube | Wire-like, elegant | Medium | Truncated circle so it prints without supports |
| Channel | Groove on the outer face for inlay, LED strip or contrasting color | Same as rectangular | Inlay can be a separate AMS color region |

**Radius chain (outside-in mode)**

For ring *k* with outer radius R\_o, wall thickness t and axial width w: inner radius R\_i = R\_o − t. The child's outer radius is chosen so that its swept envelope clears the parent's inner surface by the gap g:

```latex
R_{o,k+1} = \sqrt{(R_{i,k} - g)^2 - (w_{k+1}/2)^2}\quad\text{(rectangular)},\qquad R_{o,k+1} = R_{i,k} - g\quad\text{(spherical band)}
```

Inside-out mode runs the same chain in reverse, starting from the platform envelope (ball + seat + ballast) so the outer diameter becomes a result. The UI shows the outer diameter live as rings are added.

**Minimum section rules (process-dependent, FDM defaults shown)**

- Wall thickness t ≥ bushing length + 0.6 mm (bushing fully supported; 0.6 mm left as a lip or cap allowance). For the default 4 mm bushing: t ≥ 4.6 mm.
- Axial width w ≥ bushing OD + 2 x 1.6 mm minimum wall around the bushing = 8.2 mm for the default bushing. Below this the app offers a radial hub (in-plane thickening around the pivot) but never an axial flare on FDM, because a flare breaks the flat print face.
- Thrust pads: short, axisymmetric raised discs on the parent's inner face and the child's outer face at each pivot, sized so the face gap per side = washer thickness + axial float / 2. Pads must be bodies of revolution about the joint axis so they never collide when the joint turns.
- Ring stiffness check: a ring loaded by two opposite point forces changes diameter by about 0.149 P R³ / (E I). The resolver flags any ring whose diameter change at its child's pivots exceeds half the axial float, and warns about long-term creep for PLA under constant load (PETG or ASA recommended for permanent display).

### Partial (C-shaped) rings

Any ring can be cut into a C shape with an **Arc coverage** slider (360 degrees = full ring) and an **Opening angle** dial that rotates where the gap sits. The resolver then decides how many dowel pins each joint gets, switching between two-pin and one-pin joints automatically.

**Pin-count rule.** A pin can only go where both rings have solid material around it. Opposed pivots are 180 degrees apart, so:

- Coverage of at least 180 degrees plus one boss width at each end: both pivots fit, normal two-pin joint.
- Anything less — more than about half the ring removed — leaves room for only one pivot: single-pin joint, shown with a "1-pin" badge on the ring.
- Boss angular width = (boss diameter + 2 × end margin) / ring mid-radius. With the default bushing this pushes the two-pin threshold to roughly 190 to 200 degrees, more on small rings, so the true cutoff is a little past your 50% mark.
- A ring carries two sets of pivots — its own (to its parent) and its child's — and the rule is applied to each separately. The slider track shows colored zones where each pivot would be lost, and the opening dial snaps to angles that keep the pivots you want.

**Single-pin joint design.** The captured-pin default relies on the opposite pin to hold the child in place, so a one-pin joint is built differently:

- Pin pressed or glued into a blind hole in one member, at least 4.5 mm engagement (1.5 × pin diameter).
- Two bushings stacked (8 mm bearing length) in a radial hub on the other member, so the pin can't tip in its bore. Hub wall at least 8.6 mm.
- A printed or brass collar glued to the pin's free end captures the joint between the collar and the pad face, with the same 0.3 mm axial float.
- DRC checks pin bending and bushing edge pressure from the overhung load, including the C-ring's off-center weight.

**Other effects the app handles**

- Balance: a C-ring's center of gravity sits toward its solid side. On a two-pin joint it rests heavy-side down; the app shows that rest angle and can add a counterweight pocket opposite the gap to make it neutral.
- Ends: style options are rounded (default), square, chamfered, tapered or a ball finial, with at least 3 mm of material between any end and the nearest pivot boss.
- Stiffness: an open ring flexes far more than a closed one, so PHY-03 uses a curved-cantilever model for C-rings.
- Assembly: a C-ring can often slide onto its child through the opening instead of being turned 90 degrees; ASM-01 accepts whichever path works.
- Platform: if the innermost ring is a C, platform spokes are placed only on the arc; with fewer than two spoke points the platform switches to a stem mount.

```typescript
interface ArcSpec {
  coverage: number;            // degrees of ring kept; 360 = full ring
  openingCenter: number;       // degrees, gap center in the ring's local frame
  endStyle: "round" | "square" | "chamfer" | "taper" | "finial";
  endMarginFromBoss: number;   // minimum material past a boss, default 3 mm
  balance: "natural" | "counterweighted";
}
// RingSpec gains: arc: ArcSpec   (default coverage 360)
```

**Decoration (optional, all DRC-checked)**

- Window cutouts or lattice patterns, kept out of a keep-out radius around every pivot and with a minimum ligament width.
- Engraved or embossed text and degree markings (shallow, so they don't weaken the section).
- Scalloped or wavy edges, per-ring colors mapped to AMS slots, and contrasting inlay channels.

## Pivot joint design and anchoring options

The default joint is a **captured pin**: no part of final assembly needs a press, because the only press fits (bushings) happen on the bench before rings are nested. Pins are slip fits, held in by a cap on the outside and a blind pocket floor on the inside.

**Default captured-pin pivot (one side of a joint, outside to inside)**

1. Parent ring wall: through hole, slip fit for the pin (pin max + 0.05 to 0.10 mm as printed), with a counterbore on the outer face for a cap.
2. Parent thrust pad on the inner face, axisymmetric about the joint axis.
3. Running gap = optional washer + half the axial float.
4. Child ring wall: blind pocket entered from the outside, press fit for the bushing (crush ribs on FDM), bushing end flush with the child's pad face so bronze is the thrust surface.
5. Pocket floor 0.6 to 0.8 mm thick on the child's inner side: keeps the inner surface intact for the next ring's clearance and stops the pin moving inward. Pin tip sits 0.2 mm off the floor, and any contact there is on-axis, so it adds almost no friction torque.
6. Cap: printed plug, dome or decorative button glued or barbed into the counterbore. Cap thickness absorbs the difference between the computed and the stocked pin length.

&#91;embedded content: captured-pin pivot · schematic section\]

Only the bushing is a press fit, and it goes in on the bench — nesting rings and inserting pins needs no force.

**Alternative joint configurations (per joint)**

| Config | Bushing in | Pin fixed in | Retention | Use when |
| --- | --- | --- | --- | --- |
| Captured pin (default) | Child (blind pocket) | Nothing — slip fit, rotates in bushing | Outer cap + pocket floor | Almost always; no pressing during assembly |
| Pin in child | Parent (through) | Child blind hole, press or glue | Press / adhesive | Pin end visible and spinning on the outside is a desired look |
| Glued pin | Child | Parent, adhesive | Adhesive | Metal rings or when caps aren't wanted |
| Double bushing | Both | Nothing | Caps both ends | Machined metal rings, lowest wear |
| Cantilever | Parent, two bushings stacked (8 mm) | Child | Collar on pin + pad face | Single-pivot joints; resolver checks moment capacity |

**Joint parameters per ring:** in-plane axis angle phi (any value, 90 default; 60/120 for 3-ring "tri-axis" looks), out-of-plane tilt (non-orthogonal gimbals), joint type (revolute, fixed, limited with printed stops), optional detent angles using 2 x 1 mm magnets so a ring rests at a preferred pose, and initial angle for display.

**Anchoring options for the outermost ring**

| Anchor style | Axis | Stand needed | Character |
| --- | --- | --- | --- |
| Side trunnion | Horizontal, two pivots | U-yoke or fork | Classic gimbal; most stable |
| Center vertical (polar) | Vertical, pivots top and bottom | C-meridian arc or full meridian ring | Ring 0 spins like a globe around the sculpture's center line |
| Bottom spindle | Vertical, single bottom pivot | Pedestal post | Clean, open top; double bushing stack plus thrust washer carries full weight |
| Tilted axis | Any angle (23.4 deg globe preset) | Tilted meridian arc | Armillary / globe look |
| Side cantilever | Horizontal, one pivot | L-arm from one side | Dramatic and asymmetric; resolver checks pin bending and bushing edge load |
| Fixed outer ring | None (ring 0 is a frame) | Legs or base socket | Ring 0 becomes the frame; inner rings provide all motion |
| Pendant | Vertical, hung from top pivot or swivel | Ceiling hook or arm | Hanging sculpture; gravity keeps the system centered |
| Wall mount | Horizontal trunnion | Wall plate with yoke | Shelf or wall display |
| Double meridian | Ring 0 inside a fixed meridian ring | Pedestal | Adds a visual outer frame without adding a degree of freedom |

The stand-side pivots carry the whole sculpture's weight, so the resolver allows a heavier hardware override there (flanged bushing, longer bushing, or two stacked bushings) and reports the bushing bearing pressure, which is far below sintered bronze limits at this scale but is still shown for completeness.

## Center platform for the ping pong ball

The platform stays level the same way a ship's compass does: its center of gravity sits below the innermost pivot axis, so with two or more rings it hangs level no matter how the outer rings turn. The app sizes the ballast to make that happen and shows the result in simulation.

**Ball and seat**

- Ball diameter default 40.0 mm, designed to a maximum of 40.6 mm plus 0.3 mm clearance, because 40+ balls vary. Ball mass default 2.7 g. Any sphere diameter can be entered (marble, LED orb, older 38 mm ball).
- Placement: *ball-centered* (ball center at the gyroscope center — the default and best looking) or *seat-centered*.
- The resolver reports the tilt at which the ball would roll off. For a seat that touches the ball on a circle of radius a, the ball stays put while platform tilt is below asin(a / R\_ball). Example: a = 15 mm on a 20 mm radius ball gives about 48 degrees.

| Seat style | Retention | Look | Notes |
| --- | --- | --- | --- |
| Ring seat (default) | Moderate; set by contact radius | Ball almost fully visible | Thin ring with a 45 degree chamfer contact |
| Cup | High | Hides the lower third | Spherical cup, optional drain or vent hole |
| Tripod prongs | Moderate | Minimal, floating look | Three fingers with rounded tips |
| Caged | Total — ball can't fall out | Prongs reach just past the equator | Prongs flex to insert the ball; PETG recommended |

**Platform mounting**

- *Spokes to the innermost ring* (default): 2 to 4 thin spokes fix the platform to ring N-1; ring and platform move as one body.
- *Own joint*: the platform is its own body with pivots on ring N-1 (adds one more degree of freedom).
- *Stem*: a post rising from the bottom of the innermost ring, for a minimal look.

**Self-leveling ballast**

- A ballast pocket under the seat holds steel balls or nuts behind a snap cover, or a region printed at 100% infill (exported as a 3MF modifier volume).
- For every body or subassembly the resolver computes CG offset d below its pivot axis, restoring stiffness m·g·d and pendulum period T = 2π·√(I / (m·g·d)). Default target: platform period about 1.0 to 1.5 s, so it settles quickly but still sways visibly.
- If any ring's subassembly CG is *above* its pivot axis, the DRC flags it as top-heavy: it will flop to one side instead of resting where you leave it.
- The envelope used for the next ring out includes the ball top, prongs and ballast pocket, all measured from the gyroscope center.

## Base and stand options

The stand is generated to match the chosen anchor style, sized from the ring 0 envelope plus clearance, and checked for tip-over and printer build volume.

| Stand | Pairs with anchor | Key parameters |
| --- | --- | --- |
| U-yoke on base | Side trunnion | Arm thickness and taper, yoke clearance to ring 0 envelope, base shape |
| Fork on pedestal | Side trunnion | Pedestal height, fork spread, neck profile (straight, tapered, lathe-style revolve) |
| C-meridian | Center vertical, tilted axis | Arc angle (180 to 300 degrees), arc section, tilt |
| Full meridian ring | Double meridian | Ring section, cradle on base |
| Pedestal post | Bottom spindle | Post height and diameter, double bushing housing, thrust washer seat |
| L-arm | Side cantilever | Arm reach, rib depth, base counterweight |
| Hanger | Pendant | Hook or eye, swivel option |
| Wall plate | Wall mount | Screw pattern, keyhole slots |

**Base parameters:** footprint shape (round, square, hexagon, organic spline), diameter, height, chamfer or fillet, felt-pad or rubber-foot recesses, a hidden ballast cavity (steel shot, sand or coins) with a screw-on cover, and an engraved or embossed nameplate.

**Rotating base (optional extra degree of freedom):** a lazy-susan joint between base and stand using the same bushing and pin hardware plus a thrust washer, so the whole sculpture can be turned to face any direction.

**Checks**

- Tip-over angle = atan(footprint radius / CG height) for the complete sculpture; warn below 20 degrees and suggest base ballast or a wider footprint.
- Build-volume check against the selected printer profile. Oversize stands are auto-split at a chosen plane with alignment holes for the same 3 mm dowel pins, plus a glue gap.
- The yoke or meridian must clear ring 0's swept envelope by at least the running gap at every angle, not just at rest.

## Fit, tolerance and manufacturing process engine

Every hole and fit in the model is defined by a named fit class and a process profile, and the as-modeled CAD dimension is computed from both — so the same design exports correctly for FDM, resin or a machine shop.

**Two dimension sets.** The STEP export can carry either *nominal-intent* geometry (true sizes, for a machinist who applies their own tolerances) or *process-compensated* geometry (holes pre-sized for the user's printer). The 3MF/STL export always uses compensated geometry.

**Fit classes (FDM defaults, all editable)**

| Interface | Fit class | Default target |
| --- | --- | --- |
| Bushing OD in printed pocket | Press, via crush ribs | Pocket bore +0.10 mm clear; 4 to 6 ribs with 0.15 to 0.25 mm interference at the tips |
| Pin in parent through hole | Slip | +0.05 to +0.10 mm over pin max |
| Pin in bushing bore | Running | Minimum 0.005 mm after bore closure; flagged if worse |
| Cap in counterbore | Light press + adhesive | 0.10 mm interference, or barbed |
| Ring to ring | Running gap | 1.0 to 2.0 mm FDM; 0.5 to 1.0 mm resin or CNC |
| Thrust pad faces | Axial float | Washer + 0.15 mm per side (0.3 mm total) |
| Ball in seat | Loose | 0.3 mm over 40.6 mm |
| Split stand alignment pins | Press | Same rules as pin holes, tighter class |

**Process profiles.** Each profile holds hole compensation (XY), horizontal-hole strategy, minimum wall, layer height, elephant-foot compensation, overhang limit, build volume, and default material densities.

- **FDM** (default, Bambu H2D class): rings print flat, so all pivot holes are horizontal. Holes use a teardrop or flat-top roof to avoid sagging bridges, with crush ribs placed outside the roof zone. A first-layer chamfer handles elephant foot.
- **Resin (SLA/MSLA):** smaller gaps and walls, shrink compensation, drain holes for hollowed parts.
- **CNC aluminum or brass:** nominal holes with ISO fit callouts (for example H7 for the bushing pocket with a specified interference), internal corner radii set by tool diameter, no crush ribs.
- **SLS/MJF nylon:** powder-escape rules for enclosed cavities, slightly larger running gaps.

**Calibration workflow (the key to fit on your machine)**

1. The app generates a small *fit coupon* for the current printer and material: a row of bushing pockets stepping rib interference from 0.05 to 0.35 mm, a row of pin holes stepping from −0.05 to +0.20 mm, each printed horizontally (as in the rings) and labeled with embossed numbers.
2. You press in a bushing and try a pin in each, then enter the best index for each row.
3. The profile stores the result per printer + material + nozzle and every future design uses it.
4. Optional *test joint*: a two-ring mini gimbal using the real joint geometry, printed in under an hour to confirm a full joint before the big print.

**Stack-up analysis.** For every joint the resolver reports worst-case and RSS (root-sum-square) results for running clearance, axial float and envelope clearance, listing each contributing tolerance so the user can see which one dominates.

## Design rule checks (DRC)

DRC runs on every edit against the resolved model; any *error* blocks export until fixed or explicitly overridden with a typed acknowledgement, which is recorded in the exported README. Each rule shows the measured value, the limit, the parts involved, and a one-click fix where one exists.

| ID | Rule | Severity | Auto-fix |
| --- | --- | --- | --- |
| ENV-01 | Child subassembly envelope clears parent inner surface by the running gap at all angles (analytic) | Error | Shrink child or grow parent |
| ENV-02 | Sampled sweep: every joint stepped through 360 degrees (or its limits) in 5 degree steps, combined, mesh-BVH interference test | Error | Highlights colliding faces |
| ENV-03 | Features inside a joint's axis zone are bodies of revolution about that axis | Error | Regenerates pads as revolves |
| FIT-01 | Pin-to-bore running clearance after bushing press ≥ 0.005 mm worst case | Error / warning | Lower rib interference, suggest reaming |
| FIT-02 | Axial float within 0.1 to 0.6 mm worst case | Warning | Adjust pad height |
| FIT-03 | Stocked pin length exists that satisfies engagement and cap depth | Error | Picks nearest length, adjusts cap |
| MFG-01 | Wall around every bushing pocket ≥ process minimum | Error | Raise axial width or add radial hub |
| MFG-02 | Ring wall ≥ bushing length + floor or lip allowance | Error | Raise wall thickness |
| MFG-03 | Each part has a flat print face and no unsupported overhang beyond the profile limit | Warning | Suggest orientation or profile change |
| MFG-04 | Part fits the printer build volume | Error | Split stand; for rings, suggest smaller design |
| MFG-05 | Decoration cutouts keep minimum ligament and pivot keep-out | Error | Trims pattern |
| ASM-01 | Each child, with bushings fitted, passes through its parent's opening when turned 90 degrees | Error | Reduce pad height or child size |
| ASM-02 | Every pin is insertable along a clear straight path from outside at its assembly step | Error | Reorders assembly or flags joint |
| ASM-03 | Bushing press access: tool path to each pocket is open before nesting | Error | — |
| PHY-01 | Each subassembly CG at or below its pivot axis (unless intentionally neutral) | Warning | Add ballast |
| PHY-02 | Ball stays seated at the maximum expected platform tilt | Warning | Raise seat contact radius or use caged seat |
| PHY-03 | Ring diameter change under load < half the axial float | Warning | Thicker section or stiffer material |
| PHY-04 | Sculpture tip-over angle ≥ 20 degrees | Warning | Widen or ballast base |
| PHY-05 | Pin bending and bushing bearing pressure under weight plus 3x shock factor | Info | — |
| ARC-01 | Every joint keeps at least one pivot on both rings' arcs; two-pin only where coverage clears 180 degrees plus boss widths | Error | Snap opening angle or switch joint to 1-pin |
| ARC-02 | C-ring ends keep at least 3 mm of material past the nearest pivot boss | Error | Increase coverage or rotate opening |
| ARC-03 | Single-pin joints use stacked bushings, a collar, and pass pin bending and edge-pressure checks with the C-ring's offset weight | Error | Add hub, counterweight or stronger material |
| LIM-01 | Ring count is between 1 and 5 | Error | Add-ring button disabled at 5 |

The DRC panel groups results by part, and clicking a result zooms the viewer to the offending feature with a section plane already placed.

## Assembly planning and instructions

The app computes an assembly sequence — inside-out by default — and proves each step is physically possible (ASM rules) before generating illustrated instructions and the printable jigs needed to do it.

**Default sequence (inside-out)**

1. **Prepare parts.** Remove brims, clean every pocket and hole, confirm fits against the calibration coupon results.
2. **Press bushings on the bench.** Every bushing goes into its open pocket before any nesting, backed by a generated *press anvil* (a block curved to the ring's inner face) in a vise or arbor press. Check each with a pin: it must spin freely; ream to 3.01 to 3.02 mm if not.
3. **Build the platform.** Fit ballast and its cover; attach the platform to the innermost ring (or it is printed as one part).
4. **Nest the innermost ring into its parent.** Turn the child 90 degrees so its pads clear, pass it through the parent's opening, rotate it to align pivots.
5. **Place thrust washers** (if used) into the shallow washer seats on the parent's pads, held with a dab of oil.
6. **Insert pins from outside** through the parent's slip hole into the child's bushing until they stop near the pocket floor; fit the caps. Spin-test the joint.
7. **Repeat steps 4 to 6 outward** ring by ring. Each new parent is the outermost part at that moment, so its pin holes are always reachable.
8. **Mount ring 0 in the stand** using the same pin and cap method (double bushings on stand pivots if selected).
9. **Place the ball** last (flex the cage prongs if using a caged seat).

**Generated aids**

- Animated exploded view with a step slider, per-step hardware counts, and the orientation for each nesting move.
- Printable jigs: press anvil per ring size, a pin drift guide that keeps the pin square, and a cradle that holds a subassembly at the right angle while you insert pins.
- Washer seats: a 0.2 to 0.3 mm recess on each parent pad keeps the washer centered during pin insertion.
- PDF instructions with one image per step and a final checklist: free spin on every axis, axial play felt at each joint, platform level at rest.

**Serviceability.** Barbed caps (not glued) are the default so any joint can be taken apart; the instructions recommend gluing caps only after a week of display without issues. Sintered bronze is oil-impregnated; one drop of light machine oil per bushing at assembly is enough.

## Physics simulation

The simulator predicts what you'll actually see on the shelf: how long a flicked ring keeps turning, how the platform sways and settles, and whether the ball stays put — using mass properties taken from the real CAD solids and friction from the real bushings.

**Model**

- Bodies: rings 0 to N-1 plus the platform (and the stand, if the rotating base is enabled), connected by revolute or fixed joints exactly as designed, including non-orthogonal axes.
- Solver: articulated-body algorithm in joint coordinates, semi-implicit integration at 1 to 2 kHz substeps in a worker, rendered at 60 fps.
- Mass properties: volume, CG and inertia tensor from each B-rep part, with an FDM infill model (perimeter shell at full density plus infill fraction). The user can enter the slicer-reported mass per part to rescale. Hardware masses come from the library (bronze about 6.6 g/cm³ for sintered, 304 stainless 7.9 g/cm³).

**Joint friction**

- Coulomb torque = μ\_r · |radial reaction| · r\_pin + μ\_t · |axial reaction| · r\_thrust, using the joint reaction forces the solver computes each step.
- Viscous term b·ω for the oil film, plus a stiction band so rings come to a believable stop instead of creeping forever.
- Defaults: μ about 0.10 for oil-impregnated bronze on stainless; μ about 0.25 for bronze on PLA thrust faces; both editable and fit-able to a measured spin-down.

**Interaction**

- Flick: drag any ring in the viewer to give it an angular velocity proportional to drag speed.
- Presets: "spin outer ring at 1 rev/s", "tilt platform 30 degrees and release", "random shake".
- Display motor (optional): a constant slow speed on one joint, for planning a motorized version.
- Pause, scrub, slow motion, and joint-angle trails drawn in the viewer.

**Outputs**

- Time to stop per joint, energy versus time, platform tilt versus time, and peak joint reaction forces.
- Ball check every step: platform tilt and acceleration at the ball center compared with the seat's retention angle; any loss of seating is marked on the timeline.
- Live collision monitor (envelope test) and a gimbal-lock indicator when two axes line up.

**Calibration from reality.** Film a real spin-down, enter the time to stop for one ring, and the app fits μ and b so future predictions match your hardware.

**Solver validation tests:** energy drift < 0.1% over 60 s with friction off; small-angle platform period within 1% of the analytic pendulum value; zero joint-constraint drift by construction.

## User interface

The UI is a three-panel layout — parameter tree on the left, 3D viewport in the center, DRC and analysis on the right — with four modes along the top: Design, Simulate, Assemble, Export.

**Left panel: parameter tree**

- Sections: Layout, Hardware, Rings (one node per ring, drag to reorder, + / − to add or remove), Platform, Anchor and stand, Process, Appearance.
- Every numeric field shows its resolved value, a lock toggle ("auto" vs fixed), units, and a provenance tooltip explaining how it was derived.
- Per-ring axis dial: a small circular widget to set phi visually, snapping to 0, 30, 45, 60, 90 degrees.
- Presets to start from: Classic 3-axis gimbal, Armillary (tilted polar axis), Minimal 2-ring, Tri-axis 60/120, Pendant, Bottom spindle.

**Center: viewport**

- Orbit, pan, zoom, standard views, perspective/orthographic toggle.
- Section plane (draggable, any axis) to inspect pockets, pads and gaps; a measure tool that snaps to faces and edges.
- Joint-angle gizmos on each ring; "sweep test" animates every joint through its range and colors any collision red.
- Display toggles: hardware only, envelopes as translucent spheres, CG markers with pivot axes, exploded view.

**Right panel**

- DRC list grouped by severity and part, with one-click fixes and zoom-to-feature.
- Fit report per joint (clearances, float, pin length chosen, contributing tolerances).
- Mass and balance summary: total mass, each subassembly's CG offset and pendulum period, tip-over angle.
- Live BOM with quantities, stock lengths and cost.

**Modes**

- *Simulate*: flick and preset controls, time controls, plots (energy, tilt, joint speeds).
- *Assemble*: step slider through the generated sequence with exploded animation.
- *Export*: format checklist, nominal vs compensated toggle, preview of what's in the package.

**General:** unlimited undo/redo, autosave to IndexedDB, version snapshots with side-by-side comparison, JSON import/export, share by URL, keyboard shortcuts, dark/light themes, and a responsive layout usable on a tablet for viewing and simulation.

## STEP export and manufacturing package

Export produces one zip containing a structured STEP assembly that opens in SolidWorks or Rhino as a real assembly, plus everything needed to print, buy and build — and the app re-imports and validates the STEP before offering the download.

**STEP assembly (AP214, millimeters)**

- Product tree: Gyroscope › Stand, Ring\_0 … Ring\_N-1, Platform, Caps, Hardware › Bushing, Pin\_3x\[L\], Washer.
- Each unique part defined once and instanced (one bushing definition with n placements), so CAD tools show quantities correctly.
- Purchased parts named with a `PURCHASED_` prefix and modeled at nominal size with chamfers.
- Part colors and names carried through the XCAF document.
- Exported pose: all joints at zero, or the current viewer pose.
- Geometry mode: nominal-intent or process-compensated (see Fit and tolerance engine).

**Package contents**

| File | Contents |
| --- | --- |
| `assembly.step` | Full assembly as above |
| `parts/*.step` | One STEP per manufactured part |
| `print/*.3mf` | Print-ready plates: parts oriented flat, colors assigned to AMS slots, ballast infill modifier volumes |
| `print/*.stl` | Fallback meshes, one per part |
| `print/fit_coupon.3mf` | Calibration coupon for the active profile |
| `jigs/*.3mf` | Press anvils, pin drift guide, assembly cradle |
| `BOM.csv` | Part, quantity, material, stock size (for example 3 x 12 mm pin), supplier link, unit and total cost |
| `instructions.pdf` | Illustrated assembly steps and final checklist |
| `fit_report.pdf` | Per-joint clearances, float, stack-ups, DRC results and any overrides |
| `design.json` | Source design for reloading |
| `README.md` | Summary, process profile used, warnings |

**Export validation (automatic)**

1. Every solid passes an OCCT validity check (closed, manifold, no self-intersection).
2. Re-imported volumes match the built solids within 0.01%.
3. Interference check at the export pose: zero interference between parts except declared press fits (crush ribs), which are listed.
4. Hardware positions in the STEP match the resolved model to 0.001 mm.

## Extra features and roadmap

These go beyond the core request; the ones marked v1 are cheap to include early because the architecture already supports them.

| Feature | What it adds | Target |
| --- | --- | --- |
| Fit coupon and test-joint generator | Calibrated fits on your own printer before the big print | v1 |
| Printable assembly jigs | Square, supported presses and repeatable pin insertion | v1 |
| Magnetic detents and limited joints | Rings rest at chosen display angles; printed stops limit travel | v1 |
| Optimizer | Search ring sizes, gaps and ballast to minimize outer diameter, maximize spin time, or hit a target platform period, all under DRC constraints | v2 |
| Glowing platform | Coin cell, LED and tilt switch inside the ballast pocket, so the ballast does double duty; lights up when moved | v2 |
| Motorized stand | Small geared or magnetically coupled motor in the stand driving ring 0 slowly; ESP32 control with Wi-Fi scheduling | v2 |
| Python API / CLI | Headless generation and batch export from scripts, sharing the same design JSON | v2 |
| Generative decoration | Voronoi, lattice and text-along-ring patterns with ligament checks | v2 |
| Variable sections | Rings that taper toward or away from the pivots | v2 |
| Non-circular rings | Elliptical, rounded-square and polygon rings with exact swept-envelope checks | v3 |
| AR preview | Export USDZ / glTF to place the sculpture on your shelf with a phone | v3 |
| Metal variant | CNC drawing package with ISO fit callouts and a machinist-ready PDF | v3 |

**Out of scope:** true high-speed gyroscopic demonstrations (precession and nutation of a fast rotor) need ball bearings and balanced rotors; the simulator will still show precession honestly if someone spins a ring fast, but the hardware rules are tuned for slow decorative motion.

## Milestones and acceptance tests

Build in six milestones, each ending in something physically testable; the project is done when a reference design exported by the app prints, assembles and spins on the first attempt.

1. **Resolver and DRC core.** Design schema, radius chain, hardware library, fit classes, all ENV/FIT/MFG rules, unit tests against hand calculations. *Exit:* resolver output for three preset designs matches a spreadsheet check.
2. **Geometry and viewer.** B-rep build of rings, pads, pockets, crush ribs, caps, platform and two stand types in a worker; viewer with section plane and sweep test. *Exit:* fit coupon and test joint export and print correctly.
3. **STEP and print export.** XCAF assembly with instancing and colors, per-part STEP, 3MF plates, BOM, validation pass. *Exit:* assembly opens in SolidWorks and Rhino with correct tree, names and mates-ready geometry.
4. **Assembly planner.** ASM rules, sequence generation, jigs, exploded animation, PDF instructions. *Exit:* a 3-ring reference design is built using only the generated instructions.
5. **Physics.** Articulated-body solver, friction model, flick interaction, plots, spin-down calibration. *Exit:* validation tests pass and predicted spin-down is within 25% of the measured build before calibration.
6. **All anchor styles, presets and polish.** Remaining stands, decoration, undo/versioning, URL sharing. *Exit:* every preset passes DRC and exports cleanly.

**Acceptance tests**

- [ ] Changing bushing or pin dimensions regenerates every dependent pocket, hole, pad, wall and pin length with no manual edits.
- [ ] Ring count can be set from 1 to 5, and a 6th ring is refused; every joint angle and anchor style combination either passes DRC or reports a specific, fixable reason.
- [ ] Sweep test finds no collisions on any passing design; a deliberately undersized gap is caught by both ENV-01 and ENV-02.
- [ ] Exported STEP re-imports with valid solids, matching volumes and zero unintended interference.
- [ ] The reference 3-ring design, printed in PETG on a calibrated profile, assembles with no forcing beyond bushing pressing, and every joint turns freely with perceptible end play.
- [ ] The platform returns to level after a 30 degree disturbance, and the ball stays seated through a hand flick of the outer ring.
- [ ] Simulator energy drift and pendulum-period tests pass.
