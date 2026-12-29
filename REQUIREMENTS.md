# PRECISION DEMOLITION — 3D Structural Collapse Simulator

> **Category:** Realistic 3D Physics Puzzle & Engineering Sandbox  
> **Platform:** Modern Desktop Browsers (Locked 60 FPS, Three.js WebGL2/WebGPU + Rapier3D WASM)  
> **Target Session:** 3–6 minutes per contract (8 handcrafted demolition contracts + Free Sandbox)

---

## 1. High Concept & Core Fantasy

You are a Master Explosive Demolition Engineer hired to bring down condemned concrete skyscrapers, brick smokestacks, steel suspension bridges, and multi-wing factories in dense urban sites—**safely, cleanly, and under budget.**

Armed with a limited supply of shaped cutting charges, directional blast packs, and millisecond delay timers, you inspect real load-bearing stress paths, wire a sequence of detonators (`0.0s → 0.4s → 0.9s`), step back, and pull the plunger. Watch in crisp golden-hour photorealistic 3D (with optional **0.25x Cinema Slow-Mo**) as hundreds of instanced concrete slabs, steel I-beams, and shattering glass panels fail under gravity and collapse *precisely* into your target footprint—without grazing the neighboring hospital or power substation.

---

## 2. Core Gameplay Loop

1. **Survey & Stress Analysis:** Orbit freely around the site. Toggle **Structural Stress X-Ray (`X`)** to visualize live compression/tension load paths across columns, beams, and shear walls.
2. **Place & Sequence Charges:** Click any structural member to attach a charge (Shaped Cutter, Directional Breacher, or Kinetic Pusher). Assign each charge to a **Detonation Group (`A / B / C / D`)** with customizable millisecond delays (`0ms` to `3000ms`) to control which side drops first and induce controlled toppling or inward implosion.
3. **Detonate & Observe:** Press **`SPACE` / Detonate**. The camera smoothly cuts or stays free-orbit while charges fire sequentially. Toggle **Slow-Mo (`T`)** to savor chain-reaction joint snaps, billowing dust plumes, and cascading debris.
4. **Settle & Grade:** Once debris velocities settle (or after 12 seconds), the contract evaluates:
   - **Clearance Target:** $\ge 85\%$ of target structure mass reduced below target height (e.g., `< 4m`).
   - **Collateral Damage:** $0\%$ impact impulse on protected neighbor buildings / red exclusion zones.
   - **Budget Efficiency:** Bonus stars for using fewer charges than the contract limit.
5. **Iterate Instantly (`R`):** One keypress resets the structure with all your placed charges & timers intact so you can tweak timing by `200ms` and re-detonate immediately!

---

## 3. Signature Mechanics & Systems

### 3.1 Real Structural Integrity & Breakable Joint Graph
Buildings are **not** loose stacks of blocks that collapse from a sneeze—they are engineered **rigid-body constraint graphs**:
- Each structural module (concrete column, floor slab, steel beam, masonry wall, glass facade) is a Rapier3D rigid body with realistic material density (`concrete: 2400 kg/m³`, `steel: 7850 kg/m³`, `brick: 1800 kg/m³`, `glass: 2500 kg/m³`).
- Adjacent modules are joined by **Fixed / Spring Joints** with material-specific **Break Force** and **Break Torque** thresholds.
- **Cascading Failure:** When an explosive severs a lower column, the upper floor's weight transfers onto remaining columns. Each physics step computes approximate joint stress; joints exceeding their threshold snap dynamically—producing authentic **pancake collapses**, **hinge topples**, and **shear failures**.

### 3.2 Explosive Toolset (3 Distinct Charge Types)
| Charge Type | Cost | Behavior | Best Used For |
|---|---|---|---|
| **C4 Breacher** | $1,000 | Omnidirectional radial blast impulse + breaks joints within `2.4m` radius | Shattering concrete cores & masonry bases |
| **Linear Shaped Charge** | $1,400 | Cuts high-strength steel beams cleanly with minimal outward debris scatter | Surgical hinges on bridges, cranes & steel frames |
| **Directional Kicker** | $1,200 | Focused cone impulse pushing mass in a user-aimed direction | Nudging a tall smokestack or wing safely into a narrow drop zone |

### 3.3 Detonation Timeline & Sequencer
- Bottom-bar **4-Channel Fuse Sequencer** (`Ch 1`–`Ch 4`, draggable time sliders from `0.00s` to `4.00s` in `0.05s` increments).
- Color-coded glowing LEDs and thin laser-wire previews connect charges in the same channel so you can visually verify your implosion sequence (e.g., *Ch 1: inner core at `0.0s`* → *Ch 2: outer perimeter at `0.35s`* → *Ch 3: upper hinge at `0.80s`*).

### 3.4 Protected Exclusion Zones & Live Collateral Sensor
- Neighboring buildings, roads, and power pylons are marked with crisp ground-painted hazard perimeters and semi-transparent translucent red vertical shields when hovered.
- Any falling debris striking a protected zone flashes red, registers exact impact damage (`$ Collateral`), and triggers dramatic warning audio.

---

## 4. Physics & Graphics Specification (Realistic 60 FPS Budget)

### 4.1 Realistic Graphics Pipeline (Three.js)
To achieve a genuinely realistic, architectural-visualization look in the browser at **locked 60 FPS**:
- **Lighting & Atmosphere:**
  - **Procedural PMREM HDRI Environment Map** (warm golden-hour sky + soft atmospheric horizon fog + realistic specular reflections on glass and steel).
  - Single high-res directional **Sun Light** (`2048x2048` PCFSoft shadows with tight frustum around the site + shadow bias tuning to eliminate acne) + Hemisphere ambient fill.
  - **ACES Filmic Tone Mapping** (`renderer.toneMapping = THREE.ACESFilmicToneMapping`) + sRGB output color space.
- **Procedural PBR Materials (Zero External Texture Downloads):**
  - Generate crisp `512x512` procedural Canvas textures at startup for:
    - Poured weathered concrete (albedo + bump/normal + roughness variation + formwork seams)
    - Exposed rust-flecked steel I-beams (high metalness, low-mid roughness)
    - Red architectural brick with mortar lines
    - Reflective tinted architectural glass (high reflectivity + transparency)
    - Asphalt site lot + painted yellow/black safety markings
- **Draw-Call Optimization (`InstancedMesh`):**
  - All concrete columns, slabs, bricks, steel struts, and fractured debris chunks are rendered via **batched `InstancedMesh` pools** (1 draw call per material type!).
  - Target total scene draw calls: **< 35 draw calls** even when 500+ debris chunks are flying through the air.
- **FX Layer:**
  - Instanced/billboard volumetric-style **expanding dust clouds** (soft radial alpha sprites with warm sunlit rim tinting), fast fiery shockwave flash on detonation, bright steel-cutting spark bursts, and subtle debris-impact dust puffs when heavy slabs hit the ground.

### 4.2 Physics Engine (`Rapier3D WASM`)
- **Engine:** `@dimforge/rapier3d-compat` running fixed `60 Hz` steps (with optional Web Worker offload if active body count exceeds 400).
- **Aggressive Sleeping:** Static/resting chunks sleep cleanly until disturbed by a blast or broken neighbor joint, keeping CPU time `< 4ms/frame`.
- **Sub-Fracture on Heavy Impact:** Glass panels shatter into 4–6 lightweight non-colliding or simplified visual shards on high impulse; concrete blocks swap to dust+rubble particles if crushed beyond threshold.

---

## 5. Controls & Feel (Game Juice)

- **Camera:** Smooth damped **OrbitControls** (Left-drag orbit, Right-drag pan, Scroll zoom) + quick camera presets (`1` Overview, `2` Ground-Level Witness Cam, `3` Top-Down Drop Zone Cam).
- **Build Mode:**
  - Hover any structural element → crisp wireframe highlight + material tooltip (`Reinforced Concrete Column • Load: 84%`).
  - Left-click to place selected charge; Right-click charge to remove; `1–3` switch charge type; `Q/E` cycle fuse channel.
  - `X` toggles **Structural Stress X-Ray** (colors structural elements from cool blue = unloaded to glowing red = critical load-bearing).
- **Detonation Feel:**
  - Dramatic `3... 2... 1...` plunger click (optional instant-fire toggle).
  - Brief crisp white shockwave ring + delayed bass rumble scaled by camera distance.
  - Seamless **`T` Slow-Mo (0.25x)** with time-stretched audio pitch drop.
  - **Instant Reset (`R`)** preserves placed charges so experimentation is frictionless!

---

## 6. Visual Direction, UI & HUD

- **Aesthetic:** Crisp architectural engineering meets tactile industrial realism (*Teardown* lighting mood + *Poly Bridge* clean engineering HUD).
- **Palette:** Golden-hour sunlit concrete (`#D6D3D1`), deep cobalt-amber sky, safety orange (`#F97316`) & hazard yellow (`#FACC15`) UI accents, translucent dark-slate glass HUD panels (`rgba(15, 23, 42, 0.82)`).
- **HUD Layout:**
  - **Top-Left:** Contract title, collapse progress meter (`Height Cleared: 0% / 85%`), collateral damage readout (`$0`).
  - **Top-Right:** Camera presets, X-Ray Stress toggle (`X`), Slow-Mo toggle (`T`), FPS counter toggle.
  - **Bottom-Center:** Explosive palette (C4 / Shaped Cutter / Directional Kicker) + **4-Channel Millisecond Fuse Sequencer** + prominent red **DETONATE (`SPACE`)** & **RESET & EDIT (`R`)** buttons.

---

## 7. Audio Design (Procedural WebAudio)

- **Charge Placement:** Satisfying magnetic clack + short electronic arming beep.
- **Detonation:** Layered sub-bass boom (`40–90Hz` pitch-drop sine) + crackly bandpass noise tail + high-frequency metallic crack for shaped charges.
- **Structural Groan & Concrete Collapse:** Low-frequency creak before collapse begins, followed by impulse-triggered rumble cascades and glass tinkles when debris impacts the ground.
- **Slow-Mo Audio:** Smooth playback-rate / low-pass filter sweep when entering `0.25x` cinema mode.

---

## 8. Content Plan (8 Handcrafted Contracts + Free Sandbox)

1. **Contract 1 — *The Brick Chimney*:** Tall slender masonry smokestack next to a power station. Learn directional hinge-felling into a clear gravel lane.
2. **Contract 2 — *Twin Pillars Warehouse*:** Wide concrete roof on 8 columns. Learn balanced simultaneous cuts to pancake flat without outward kick.
3. **Contract 3 — *The Cantilever Annex*:** L-shaped office building hugging a glass hospital wing. Requires 2-stage timed fuse (`0.0s` / `0.45s`) to pull the annex *away* from the hospital.
4. **Contract 4 — *Old Steel Viaduct*:** Multi-span steel truss bridge over a highway with 2 protected bridge piers you must NOT damage. Introduces Linear Shaped Charges.
5. **Contract 5 — *The Glass Tower*:** 8-story steel-and-glass skyscraper surrounded on 3 sides by exclusion zones. Classic inward **center-core implosion** puzzle.
6. **Contract 6 — *Silo Cluster*:** 4 interconnected cylindrical grain silos; collapsing one tugs the others via overhead skybridges.
7. **Contract 7 — *The Leaning Crane*:** Condemned tower crane perched atop an unfinished concrete shaft—precarious balance, narrow drop alley.
8. **Contract 8 — *Grand Central Complex*:** Massive 10-story dual-tower complex with skybridge, tight budget, and strict `0%` collateral requirement.
- **Free Sandbox Mode:** Spawn preset towers, bridges, or custom grid structures with unlimited charges, gravity slider (`Moon / Earth / Heavy`), and slow-mo toy controls.

---

## 9. Technical Architecture & Browser Stack

- **Stack:** Vite + TypeScript + **Three.js** (WebGL2 with WebGPU-ready clean material setup) + **Rapier3D (`@dimforge/rapier3d-compat`)** + Web Audio API.
- **Recommended Directory Layout:**
  ```text
  src/
    physics/
      rapierWorld.ts      # Rapier3D fixed 60Hz wrapper, rigid body pool, sleep management
      structureGraph.ts   # Breakable joint graph, live stress solver, cascading fracture checks
      explosives.ts       # Fuse sequencer, C4/Shaped/Directional blast impulse & joint severing
    render/
      sceneSetup.ts       # Renderer, ACES tone mapping, procedural PMREM HDRI, sun shadows
      pbrTextures.ts      # Procedural Canvas albedo/normal/roughness maps (concrete, brick, steel, glass)
      instancedSync.ts    # Zero-allocation matrix sync from Rapier3D bodies -> Three.js InstancedMeshes
      vfx.ts              # Dust plume pool, shockwave rings, sparks, glass shards, X-Ray shader tint
    levels/
      contracts.ts        # Parametric building/bridge generators for all 8 contracts + Sandbox
      grader.ts           # Clearance height measurement, collateral impulse tracking, star rating
    audio/
      sfx.ts              # Procedural WebAudio blast, rumble, glass shatter, arming beeps
    ui/
      hud.ts              # Charge palette, 4-channel fuse sequencer, contract select, debrief modal
    main.ts
  ```
- **Performance Guardrails:**
  - Pre-allocate `THREE.Matrix4` / `THREE.Quaternion` / `THREE.Vector3` scratch objects—zero per-frame heap allocations in the render/physics sync loop.
  - Cap dynamic active debris bodies at `~550` per contract; render via `< 10` `InstancedMesh` batches.
  - Target **locked 60 FPS** at `1080p` (`devicePixelRatio` capped at `2.0`) on standard laptops.

---

## 10. Acceptance Criteria & Verification Checklist

- [ ] **Visual Realism Check:** Buildings feature procedural concrete/brick/steel/glass PBR materials, realistic golden-hour HDRI reflections, soft shadows, and expanding sunlit dust clouds—never flat untextured colored boxes.
- [ ] **True Structural Stability:** Every contract building stands completely still before detonation (zero spontaneous wobbling or premature collapse).
- [ ] **Cascading Physics Collapse:** Severing load-bearing supports via shaped/C4 charges causes realistic hinge toppling or inward implosion via dynamic joint failure.
- [ ] **Fuse Sequencer & Retry Loop:** Multi-channel millisecond timing visibly fires sequentially, and pressing `R` restores the building *with all placed charges preserved*.
- [ ] **Accurate Grading:** Clearance %, collateral impact detection, and budget star ratings calculate reliably once debris settles.
- [ ] **Performance Verified:** Steady 60 FPS during active collapse of the 10-story Contract 8 tower.
- [ ] **Automated Tests:** Unit tests verifying structural graph generation, joint break-threshold calculations, fuse timeline scheduling, and collateral zone bounds.
