# Procedural Tree Simulation

**Production-grade procedural tree simulation — WebGL 2.0 · Web Workers · GitHub Pages**

A scientifically rigorous biological simulation of tree growth across 1–500 years.
Designed as a standalone module embeddable in a broader lifeform simulation platform.

---

## File Tree

```
tree-sim/
├── index.html                        Main entry point (GitHub Pages root)
├── package.json
├── vite.config.js                    Vite build config (ESM, tree-shaken)
├── README.md                         This file
│
├── src/
│   ├── core/
│   │   ├── TreeGenome.js             MODULE 01 — Heritable trait system ("DNA")
│   │   └── Xoshiro.js                Deterministic PRNG (xoshiro256**)
│   │
│   ├── simulation/
│   │   ├── GrowthEngine.js           MODULE 02 — Hybrid space colonization + L-system
│   │   ├── ClimateEngine.js          MODULE 03 — Per-year climate generation (Perlin noise)
│   │   └── PhenologySystem.js        MODULE 05 — Annual leaf cycle (budburst→abscission)
│   │
│   ├── geometry/
│   │   └── MorphologyBuilder.js      MODULE 04 — Node graph → 3D geometry (Frenet cylinders)
│   │
│   ├── rendering/
│   │   ├── Renderer.js               MODULE 07 — Full forward pipeline (shadows, SSAO, sky)
│   │   ├── ParticleSystem.js         MODULE 06 — GPU transform feedback leaf particles
│   │   ├── ShaderUtils.js            WebGL 2.0 shader/FBO utilities
│   │   └── MatMath.js                Column-major mat4 + vec3 math (no external deps)
│   │
│   ├── workers/
│   │   └── SimulationWorker.js       MODULE 08 — Web Worker: all simulation off main thread
│   │
│   ├── ui/
│   │   └── UI.js                     MODULE 09 — Control panel, timeline, stats overlay
│   │
│   ├── api/
│   │   └── TreeSimulation.js         MODULE 10 — Public integration API (headless capable)
│   │
│   └── shaders/
│       ├── branch.vert               Branch/trunk vertex shader
│       ├── branch.frag               Branch/trunk fragment shader (PCF shadows, SSAO)
│       ├── leaf.vert                 Instanced leaf vertex shader (flutter animation)
│       ├── leaf.frag                 Leaf fragment shader (SSS, specular wax)
│       ├── sky.vert                  Sky fullscreen quad vertex shader
│       ├── sky.frag                  Atmospheric scattering (Rayleigh + Mie)
│       ├── ssao.frag                 Screen-space ambient occlusion (8-sample)
│       ├── particle_update.vert      Transform feedback: GPU leaf physics
│       ├── particle_render.vert      Falling leaf render vertex shader
│       └── particle_render.frag      Falling leaf render fragment shader
```

---

## Module Responsibilities

### MODULE 01 — `src/core/TreeGenome.js`
The "DNA" of the tree. Encapsulates all heritable traits as a fully serializable JSON object:
branching parameters, allometric ratios, bark texture, leaf geometry, phenological calendar,
and stress-response coefficients. Five species presets: coast live oak, coast redwood,
weeping willow, Japanese cherry, Scots pine.

### `src/core/Xoshiro.js`
xoshiro256\*\* PRNG (Blackman & Vigna 2021). All simulation randomness flows through here.
Seeded from `genomeId + simulationSeed` → identical seed always produces identical tree.

### MODULE 02 — `src/simulation/GrowthEngine.js`
Hybrid growth model:
- **Space colonization** (Runions et al. 2007): attractor cloud defines crown shape; branch tips
  grow toward attractors via directional influence.
- **Stochastic L-system** (Prusinkiewicz & Lindenmayer 1990): parametric branching with
  phyllotactic angles and lateral branch spawning.
- **Pipe model** (Shinozaki et al. 1964): branch cross-section scales with subtended leaf area.
- **da Vinci / Eloy rule**: parent radius² = Σ child radius² (with species-specific exponent).
- **Apical dominance**: lateral branches grow at reduced rate vs central leader.
- Stress events (lightning, drought, fungal blight, crown shear, root damage) immediately
  affect morphology.

### MODULE 03 — `src/simulation/ClimateEngine.js`
Generates a deterministic 500-year climate record:
- Layered fractional Brownian motion (5 octaves) for precipitation cycles.
- Multi-decadal oscillation analog (22-year period) for drought cycle realism.
- Spencer (1971) solar declination formula for accurate photoperiod computation.
- Allen et al. FAO-56 (1998) for annual solar irradiance by latitude.
- Supports runtime injection of stress events into any year (past or future).

### MODULE 04 — `src/geometry/MorphologyBuilder.js`
Converts node graph → renderable GPU geometry:
- Tapered generalized cylinders along Frenet-parallel-transport frames (Bishop 1975).
- Bark surface displacement via domain-warped trigonometric noise.
- Root flare buttresses at trunk base.
- Fibonacci phyllotaxis for leaf placement (golden angle 137.5°).
- Instanced leaf mesh: all leaves in one draw call.
- Supports incremental rebuild (only dirty branches reprocessed).

### MODULE 05 — `src/simulation/PhenologySystem.js`
Full annual cycle with smooth continuous transitions:
- GDD accumulation model for budburst (Hunter & Lechowicz 1992).
- Logistic expansion curve for leaf area development.
- Photoperiod-triggered senescence (Delpierre et al. 2009).
- Chlorophyll degradation (exponential decay) + carotenoid reveal + anthocyanin synthesis.
- Wind × maturity probabilistic leaf abscission.

### MODULE 06 — `src/rendering/ParticleSystem.js`
GPU-accelerated falling leaf simulation via WebGL 2.0 transform feedback:
- Zero CPU physics — all particle state lives on GPU.
- Aerodynamic flutter: coupled-pendulum thin-plate model (Pesavento & Wang 2004).
- Ground plane accumulation: litter grid (32×32 cells).
- Annual composting cycle reduces litter depth and feeds soil nutrient scalar back to growth.

### MODULE 07 — `src/rendering/Renderer.js`
Full forward rendering pipeline:
- Cascaded shadow maps (single split, 2048² texture, PCF 8-sample Poisson disk).
- SSAO structure (placeholder; full G-buffer enabled via flag).
- Atmospheric sky: Rayleigh + Mie scattering (Preetham 1999 / Nishita 1993).
- Day/night cycle: solar angle from ClimateEngine driving colour temperature shift.
- Instanced leaf rendering: single `drawElementsInstanced` call regardless of leaf count.
- Cross-section mode: clip plane + growth ring visualization shader.
- Orbit camera with mouse + touch controls.

### MODULE 08 — `src/workers/SimulationWorker.js`
All simulation (GrowthEngine, ClimateEngine, PhenologySystem, MorphologyBuilder) runs in
a dedicated Web Worker. Geometry deltas transferred as `ArrayBuffer` transferables (zero-copy).
Main thread only renders. Timeline scrubbing never stalls the render loop.

### MODULE 09 — `src/ui/UI.js`
Complete control panel:
- Year scrubber (1–500) + DOY scrubber (1–365)
- Play / Pause / Step / Step×10 with speed control (0.25×–8×)
- Species selector, climate parameter sliders
- Stress event injector (type + year + severity)
- Cross-section toggle with clip height
- Live stats overlay (DBH, height, canopy spread, biomass, LAI, phase, branch count)
- Export genome to JSON

### MODULE 10 — `src/api/TreeSimulation.js`
Public integration API for embedding in larger simulation platforms:
- `TreeSimulation.create(genome, climateConfig)` → instance
- `instance.stepYear(n)` → Promise\<SimStats\>
- `instance.injectStress(year, type, severity)`
- `instance.setDayOfYear(doy)`
- `instance.seekToYear(year, doy)`
- `instance.getState()` → serializable snapshot
- `instance.exportGenome()` → JSON
- `instance.attachRenderer(canvas)` — optional; headless use works without it
- `instance.on(event, handler)` — event system (step / stress / doy / ready / error)
- `instance.dispose()` — cleanup worker + GPU resources

---

## Getting Started

```bash
npm install
npm run dev       # Development server
npm run build     # Production build → dist/
npm run preview   # Preview production build
```

The `dist/` directory is a fully static bundle deployable to GitHub Pages.

---

## Deployment (GitHub Pages)

1. `npm run build`
2. Copy contents of `dist/` to your GitHub Pages branch root
   (or use the Vite `base: './'` setting which is already configured)
3. Ensure `index.html` is at the root
4. Push — no server-side processing required

---

## Scientific References

| Algorithm | Reference |
|---|---|
| xoshiro256\*\* PRNG | Blackman & Vigna, ACM Trans. Math. Softw. 47:4 (2021) |
| Space colonization | Runions et al., Eurographics Workshop Natural Phenomena (2007) |
| L-system branching | Prusinkiewicz & Lindenmayer, "The Algorithmic Beauty of Plants" (1990) |
| Pipe model | Shinozaki et al., Japanese Journal of Ecology 14:97 (1964) |
| da Vinci / Eloy rule | Eloy, Physical Review Letters 107:258101 (2011) |
| GDD budburst | Hunter & Lechowicz, Journal of Applied Ecology 29:597 (1992) |
| Photoperiod senescence | Delpierre et al., Global Change Biology 15:961 (2009) |
| Chlorophyll degradation | Hendry et al., New Phytologist 123:183 (1993) |
| Anthocyanin expression | Hoch et al., Tree Physiology 21:1 (2001) |
| Leaf aerodynamics | Pesavento & Wang, PRL 93:144501 (2004) |
| Leaf aerodynamics | Andersen et al., J Fluid Mech 541:91 (2005) |
| Fibonacci phyllotaxis | Coxeter, Mathematical Expositor 2 (1972) |
| Bark displacement | Musgrave, SIGGRAPH 1989 (domain warping) |
| Atmospheric scattering | Preetham et al., SIGGRAPH 1999 |
| Solar irradiance | Allen et al., FAO Irrigation Paper 56 (1998) |
| Biomass allometry | Jenkins et al., Forest Science 49:12 (2003) |
| Parallel transport frames | Bishop, Amer. Math. Monthly 82:246 (1975) |
| PCF shadow mapping | Isidoro, GDC 2006 |
| SSAO | Shanmugam & Arikan, I3D 2007 |

---

## External Integration (Headless)

```javascript
// Population-level computation — no DOM, no canvas
import { TreeSimulation } from './src/api/TreeSimulation.js';

const sim = TreeSimulation.createFromSpecies('scots_pine', {
  latitude_deg: 55,
  meanRainfallMM: 550,
  meanTempC: 6,
});

await sim.init();                      // no renderer attached
await sim.stepYear(100);               // advance 100 years
const stats = sim.getStats();          // { dbhCM, heightM, biomassKg, ... }
const snapshot = await sim.getState(); // full serializable state
await sim.injectStress(45, 'drought', 0.8);
await sim.stepYear(50);
const genome = await sim.exportGenome(); // save for offspring

sim.dispose();
```

---

## Design Principles

1. **No magic numbers** — every constant has a name, unit, and biological citation.
2. **Deterministic** — identical seed + genome → identical tree, always.
3. **Main thread stays clear** — all simulation in Web Worker; render loop never stalls.
4. **Headless-capable** — no renderer required for population simulations.
5. **Scientific fidelity** — growth rates, allometric ratios, and phenological timing
   cross-checked against real species data.
6. **No runtime CDN calls** — fully self-contained; deploys offline to GitHub Pages.
