/**
 * MODULE 02 — src/simulation/GrowthEngine.js
 *
 * Hybrid growth model combining:
 *   1. Space colonization algorithm for canopy shape and competition
 *   2. Parametric L-system with stochastic rewriting for structural recursion
 *   3. Pipe model theory for branch cross-section scaling
 *   4. da Vinci's rule for branch diameter allometry
 *
 * References:
 *   - Runions et al. "Modeling Trees with a Space Colonization Algorithm"
 *     Eurographics Workshop on Natural Phenomena (2007) — space colonization
 *   - Prusinkiewicz & Lindenmayer, "The Algorithmic Beauty of Plants" (1990)
 *     — L-system foundations, stochastic rewriting rules
 *   - Shinozaki et al. "A quantitative analysis of plant form — the pipe model theory"
 *     Japanese Journal of Ecology 14:97 (1964) — pipe model
 *   - da Vinci, Leonardo. Notebooks (~1490s) — branch diameter allometry rule
 *     Modern validation: Eloy, C. "Leonardo's Rule, Self-Similarity, and Wind-Induced
 *     Stresses in Trees" Physical Review Letters 107:258101 (2011)
 *   - Niklas, K.J. "Plant Allometry" Univ of Chicago Press (1994) — allometric constants
 */

import { Xoshiro256 } from '../core/Xoshiro.js';

// ---------------------------------------------------------------------------
// CONSTANTS
// ---------------------------------------------------------------------------

const GROWTH_CONSTANTS = {
  // Space colonization parameters
  ATTRACTION_RADIUS: 3.5,       // normalised units: attraction zone radius per canopy width
  KILL_RADIUS: 0.6,             // attractor kill distance (branch too close → remove attractor)
  SEGMENT_LENGTH_BASE: 0.05,    // base branch segment length as fraction of canopy radius

  // L-system recursion
  MAX_BRANCH_ORDER: 8,          // maximum Strahler branch order
  MIN_BRANCH_DIAMETER_M: 0.001, // branches thinner than 1mm are pruned (self-thinning)

  // Pipe model
  // k_p: pipe model constant — leaf area ∝ basal area
  // Reference: Chiba et al. (1998) J Plant Res 111:285
  PIPE_MODEL_LEAF_AREA_PER_CM2: 180, // cm² leaf area per cm² basal area (species mean)

  // Annual growth rates (normalised, modified by climate)
  BASE_ANNUAL_HEIGHT_GAIN_M: 0.45,    // m/year in ideal conditions (young tree)
  BASE_ANNUAL_DBH_GAIN_CM: 0.65,      // cm/year in ideal conditions
  HEIGHT_GROWTH_SENESCENCE_DBH: 30,   // DBH (cm) at which height growth starts to plateau
  DIAMETER_GROWTH_SENESCENCE_DBH: 80, // DBH (cm) at which diameter growth is near zero

  // Apical dominance
  // Reference: Cline, M.G. "Apical dominance" Bot Rev 57:318 (1991)
  APICAL_DOMINANCE_DECAY: 0.85,      // lateral branch growth factor vs parent

  // Crown plasticity: branches bend toward light
  PHOTOTROPISM_STRENGTH: 0.08,       // radians/year maximum phototropic bending

  // Root flare
  ROOT_FLARE_BASE_RADIUS_FACTOR: 2.2, // root flare radius = trunk radius × factor
  ROOT_FLARE_HEIGHT_FACTOR: 0.6,      // root flare height = trunk radius × factor
};

// ---------------------------------------------------------------------------
// TREE NODE — fundamental unit of the branch graph
// ---------------------------------------------------------------------------

let _nodeIdCounter = 0;

export class TreeNode {
  constructor({
    id = null,
    position = [0, 0, 0],
    direction = [0, 1, 0],
    parent = null,
    order = 0,
    depth = 0,
  } = {}) {
    this.id = id ?? _nodeIdCounter++;
    this.position = Float32Array.from(position);    // [x, y, z] metres
    this.direction = Float32Array.from(direction);  // unit vector
    this.parent = parent;                           // TreeNode | null
    this.children = [];
    this.order = order;     // Strahler stream order (0 = tip)
    this.depth = depth;     // distance from root in node count
    this.radiusM = 0.001;   // cross-section radius, metres (updated by pipe model)
    this.lengthM = 0.1;     // segment length
    this.leafArea = 0;      // subtended leaf area, m²
    this.alive = true;
    this.yearBorn = 1;
    this.yearDied = null;
    this.bentDir = null;    // phototropically adjusted direction (lazy)
    this.dirty = true;      // geometry needs rebuild
  }

  get posX() { return this.position[0]; }
  get posY() { return this.position[1]; }
  get posZ() { return this.position[2]; }
}

// ---------------------------------------------------------------------------
// GROWTH ENGINE
// ---------------------------------------------------------------------------

export class GrowthEngine {
  /**
   * @param {import('../core/TreeGenome.js').TreeGenome} genome
   * @param {import('./ClimateEngine.js').ClimateEngine} climate
   * @param {number} seed — PRNG seed
   */
  constructor(genome, climate, seed) {
    this._genome = genome;
    this._climate = climate;
    this._rng = new Xoshiro256(seed ^ 0x7A9E2Fn);

    // Core tree state
    this._root = null;        // TreeNode (base of trunk)
    this._nodes = new Map();  // id → TreeNode
    this._currentYear = 0;
    this._dbhCM = 0;          // diameter at breast height (1.3m), cm
    this._heightM = 0;        // total tree height, m
    this._totalLeafArea = 0;  // m²
    this._totalBiomassKg = 0; // dry biomass
    this._canopySpreadM = 0;  // horizontal canopy spread
    this._stressAccumulator = 0; // cumulative stress (reduces growth)

    // Attractor cloud for space colonization
    this._attractors = [];    // [{pos: [x,y,z], active: bool}]

    this._initialize();
  }

  // ---------------------------------------------------------------------------
  // PUBLIC API
  // ---------------------------------------------------------------------------

  get root() { return this._root; }
  get nodes() { return this._nodes; }
  get currentYear() { return this._currentYear; }
  get dbhCM() { return this._dbhCM; }
  get heightM() { return this._heightM; }
  get totalLeafArea() { return this._totalLeafArea; }
  get totalBiomassKg() { return this._totalBiomassKg; }
  get canopySpreadM() { return this._canopySpreadM; }

  /** Advance the simulation by n years. */
  stepYear(n = 1) {
    for (let i = 0; i < n; i++) {
      this._currentYear++;
      const climate = this._climate.getYear(this._currentYear);
      this._growOneYear(climate);
    }
  }

  /** Collect all leaf-bearing tip nodes. */
  getLeafNodes() {
    const tips = [];
    for (const node of this._nodes.values()) {
      if (node.alive && node.children.length === 0 && node.order === 0) {
        tips.push(node);
      }
    }
    return tips;
  }

  /** Return all nodes as an array (for geometry builder). */
  getAllNodes() {
    return Array.from(this._nodes.values());
  }

  /** Trunk node. */
  getTrunkNodes() {
    const trunk = [];
    let n = this._root;
    while (n && n.children.length > 0) {
      trunk.push(n);
      // Follow the thickest child (apical leader)
      n = n.children.reduce((best, c) => c.radiusM > best.radiusM ? c : best, n.children[0]);
    }
    return trunk;
  }

  /** Serializable state snapshot. */
  getState() {
    // Serialize node graph — only essential fields
    const nodes = [];
    for (const node of this._nodes.values()) {
      nodes.push({
        id: node.id,
        pos: Array.from(node.position),
        dir: Array.from(node.direction),
        parentId: node.parent ? node.parent.id : null,
        order: node.order,
        depth: node.depth,
        radiusM: node.radiusM,
        lengthM: node.lengthM,
        leafArea: node.leafArea,
        alive: node.alive,
        yearBorn: node.yearBorn,
        yearDied: node.yearDied,
      });
    }
    return {
      year: this._currentYear,
      dbhCM: this._dbhCM,
      heightM: this._heightM,
      totalLeafArea: this._totalLeafArea,
      totalBiomassKg: this._totalBiomassKg,
      canopySpreadM: this._canopySpreadM,
      nodes,
    };
  }

  // ---------------------------------------------------------------------------
  // INITIALIZATION
  // ---------------------------------------------------------------------------

  _initialize() {
    _nodeIdCounter = 0;
    const root = new TreeNode({
      position: [0, 0, 0],
      direction: [0, 1, 0],
      order: 0,
      depth: 0,
    });
    root.yearBorn = 1;
    root.radiusM = 0.005; // sapling trunk 1cm diameter
    root.lengthM = 0.05;  // 5cm initial height

    this._root = root;
    this._nodes.set(root.id, root);

    // Generate attractor cloud for space colonization
    this._generateAttractors();
  }

  // ---------------------------------------------------------------------------
  // ATTRACTOR CLOUD — defines the target canopy shape
  // ---------------------------------------------------------------------------

  /**
   * Generate attraction points within the species' target crown envelope.
   * Points are used by space colonization to pull branch growth into the crown.
   *
   * Crown shape varies by species:
   *   - Redwood, pine: narrow conical
   *   - Oak: broad spreading
   *   - Willow: weeping ovoid
   */
  _generateAttractors() {
    const genome = this._genome;
    const al = genome.allometry;

    // Target crown at maturity (DBH = 30cm as reference)
    const refDBH = 0.30; // m
    const targetHeight = al.heightDiameterCoeff * Math.pow(refDBH, al.heightDiameterExp);
    const targetCrownW = al.crownWidthCoeff * Math.pow(refDBH, al.crownWidthExp);
    const crownBase = targetHeight * 0.3; // crown starts at 30% of height

    const N_ATTRACTORS = 800;
    this._attractors = [];

    for (let i = 0; i < N_ATTRACTORS; i++) {
      let pos;
      let attempts = 0;
      do {
        // Sample within an ellipsoid centred at crown midpoint
        const theta = this._rng.nextFloat() * 2 * Math.PI;
        const phi = Math.acos(2 * this._rng.nextFloat() - 1);
        const r = Math.cbrt(this._rng.nextFloat()); // uniform in sphere volume

        // Ellipsoid semi-axes
        const rx = targetCrownW * 0.5;
        const ry = (targetHeight - crownBase) * 0.5;
        const rz = targetCrownW * 0.5;

        const x = rx * r * Math.sin(phi) * Math.cos(theta);
        const y = crownBase + (targetHeight - crownBase) * 0.5 + ry * r * Math.cos(phi);
        const z = rz * r * Math.sin(phi) * Math.sin(theta);

        // Weeping willow: pull attractors downward
        const yAdj = genome.speciesId === 'weeping_willow'
          ? y - Math.pow(Math.sqrt(x*x + z*z) / rx, 1.5) * targetHeight * 0.4
          : y;

        pos = [x, Math.max(crownBase * 0.5, yAdj), z];
        attempts++;
      } while (attempts < 20 && pos[1] < 0);

      this._attractors.push({ pos, active: true });
    }
  }

  // ---------------------------------------------------------------------------
  // ANNUAL GROWTH STEP
  // ---------------------------------------------------------------------------

  _growOneYear(climate) {
    const genome = this._genome;
    const C = GROWTH_CONSTANTS;

    // --- 1. COMPUTE GROWTH MODIFIER ---
    // Annual growth is scaled by climate stress and accumulated stress
    const climateGrowthFactor = this._computeGrowthFactor(climate);

    // --- 2. HANDLE STRESS EVENTS ---
    for (const event of climate.events) {
      this._applyStressEvent(event);
    }

    // --- 3. DIAMETER GROWTH (secondary thickening) ---
    // Ring width tapers as tree matures — follows Bertalanffy growth curve
    // Reference: Zeide, B. "Analysis of growth equations" Forest Sci 39:594 (1993)
    const dbhSenFactor = Math.exp(-this._dbhCM / C.DIAMETER_GROWTH_SENESCENCE_DBH);
    const annualDBHGain = C.BASE_ANNUAL_DBH_GAIN_CM * climateGrowthFactor * dbhSenFactor;
    this._dbhCM = Math.max(0.1, this._dbhCM + annualDBHGain);

    // --- 4. HEIGHT GROWTH (primary extension) ---
    // Monotone increasing until physiological height maximum
    const maxH = genome.allometry.heightDiameterCoeff *
                 Math.pow(this._dbhCM / 100, genome.allometry.heightDiameterExp);
    const htSenFactor = Math.max(0, 1 - this._heightM / maxH);
    const annualHtGain = C.BASE_ANNUAL_HEIGHT_GAIN_M * climateGrowthFactor * htSenFactor;
    this._heightM += annualHtGain;

    // --- 5. STRUCTURAL GROWTH via Space Colonization ---
    this._spaceColonizationStep(annualHtGain, climateGrowthFactor, climate);

    // --- 6. APPLY PIPE MODEL — update all branch radii ---
    this._applyPipeModel(this._root);

    // --- 7. PRUNE DEAD / SELF-SHADED BRANCHES ---
    this._pruneDeadBranches(climate);

    // --- 8. UPDATE AGGREGATE METRICS ---
    this._updateMetrics();
  }

  // ---------------------------------------------------------------------------
  // CLIMATE → GROWTH FACTOR
  // ---------------------------------------------------------------------------

  _computeGrowthFactor(climate) {
    const genome = this._genome;
    const sr = genome.stressResponse;

    let factor = 1.0;

    // Drought impact
    const precipNorm = climate.precipMM / this._climate._config.meanRainfallMM;
    if (precipNorm < sr.droughtMortalityThreshold * 2) {
      factor *= Math.max(0.05, precipNorm / (sr.droughtMortalityThreshold * 2));
    }

    // Frost impact
    if (climate.tempMinC < sr.frostHardinessC) {
      const severity = Math.min(1, (sr.frostHardinessC - climate.tempMinC) / 15);
      factor *= (1 - severity * 0.5);
    }

    // Wind impact on growth (mild wind increases wood strength; extreme damages)
    if (climate.windMaxMS > sr.windDamageSpeed_ms) {
      factor *= 0.85;
    }

    // Solar radiation — photosynthesis scales with available light
    const solarNorm = climate.solarMJ_m2 / 3500; // 3500 MJ/m²/yr ≈ optimal
    factor *= Math.min(1.2, solarNorm);

    // Accumulated stress reduces recovery
    factor *= (1 - this._stressAccumulator * 0.15);

    // Annual stress recovery
    this._stressAccumulator = Math.max(0,
      this._stressAccumulator - genome.stressResponse.recoveryRatePerYear * 0.1
    );

    return Math.max(0.02, Math.min(1.5, factor));
  }

  // ---------------------------------------------------------------------------
  // SPACE COLONIZATION ALGORITHM
  // Reference: Runions et al. (2007) — Algorithm 1
  // ---------------------------------------------------------------------------

  _spaceColonizationStep(heightGain, growthFactor, climate) {
    const C = GROWTH_CONSTANTS;
    const genome = this._genome;
    const al = genome.allometry;
    const br = genome.branching;

    // Scale attractors to current tree size
    const currentCrownW = al.crownWidthCoeff * Math.pow(this._dbhCM / 100, al.crownWidthExp);
    const killDist = C.KILL_RADIUS * currentCrownW;
    const attractDist = C.ATTRACTION_RADIUS * currentCrownW;
    const segLen = Math.max(0.05, C.SEGMENT_LENGTH_BASE * currentCrownW) * growthFactor;

    // Scale attractor positions to current height
    const heightScale = this._heightM / Math.max(0.5,
      al.heightDiameterCoeff * Math.pow(0.30, al.heightDiameterExp)
    );

    // Build list of growing tips (nodes without children or with room to branch)
    const tips = [];
    for (const node of this._nodes.values()) {
      if (node.alive && node.children.length === 0 && node.order < C.MAX_BRANCH_ORDER) {
        tips.push(node);
      }
    }
    if (tips.length === 0) return;

    // For each active attractor, find the closest tip
    const tipInfluences = new Map(); // nodeId → [sum of direction vectors]

    for (const attr of this._attractors) {
      if (!attr.active) continue;

      // Scale attractor to current height
      const scaledPos = [
        attr.pos[0] * heightScale,
        attr.pos[1] * heightScale,
        attr.pos[2] * heightScale,
      ];

      let closest = null;
      let closestDist = Infinity;

      for (const tip of tips) {
        const dx = scaledPos[0] - tip.posX;
        const dy = scaledPos[1] - tip.posY;
        const dz = scaledPos[2] - tip.posZ;
        const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);

        // Kill attractor if too close
        if (dist < killDist) {
          attr.active = false;
          break;
        }

        if (dist < attractDist && dist < closestDist) {
          closestDist = dist;
          closest = { tip, dx: dx/dist, dy: dy/dist, dz: dz/dist };
        }
      }

      if (!attr.active) continue;

      if (closest) {
        const id = closest.tip.id;
        if (!tipInfluences.has(id)) tipInfluences.set(id, [0, 0, 0]);
        const inf = tipInfluences.get(id);
        inf[0] += closest.dx;
        inf[1] += closest.dy;
        inf[2] += closest.dz;
      }
    }

    // Grow new segments toward attractor influence + apical tendency
    const newNodes = [];

    for (const [nodeId, influence] of tipInfluences) {
      const tip = this._nodes.get(nodeId);
      if (!tip || !tip.alive) continue;

      // Normalise influence vector
      const len = Math.sqrt(influence[0]**2 + influence[1]**2 + influence[2]**2);
      if (len < 1e-6) continue;
      const ni = [influence[0]/len, influence[1]/len, influence[2]/len];

      // Blend with current branch direction (apical dominance)
      const apical = br.apicalAngle_deg * Math.PI / 180;
      const blend = 0.6; // weight on attractor vs current direction
      let nx = blend * ni[0] + (1 - blend) * tip.direction[0];
      let ny = blend * ni[1] + (1 - blend) * tip.direction[1];
      let nz = blend * ni[2] + (1 - blend) * tip.direction[2];

      // Add stochastic variation (wind, local heterogeneity)
      nx += this._rng.nextGaussian(0, 0.05);
      ny += this._rng.nextGaussian(0, 0.03);
      nz += this._rng.nextGaussian(0, 0.05);

      // Normalise
      const nlen = Math.sqrt(nx*nx + ny*ny + nz*nz);
      nx /= nlen; ny /= nlen; nz /= nlen;

      const newPos = [
        tip.posX + nx * segLen,
        tip.posY + ny * segLen,
        tip.posZ + nz * segLen,
      ];

      const child = new TreeNode({
        position: newPos,
        direction: [nx, ny, nz],
        parent: tip,
        order: 0,
        depth: tip.depth + 1,
      });
      child.yearBorn = this._currentYear;
      child.lengthM = segLen;

      tip.children.push(child);
      this._nodes.set(child.id, child);
      newNodes.push(child);

      // Phototropism: bend existing branches toward light
      this._applyPhototropism(tip, climate);
    }

    // If tree is young and has no attractor influence yet,
    // grow apically via L-system rules
    if (newNodes.length === 0 || this._heightM < 0.5) {
      this._lSystemStep(segLen, growthFactor);
    }

    // Update Strahler orders from root
    this._updateStrahlerOrders(this._root);
  }

  // ---------------------------------------------------------------------------
  // L-SYSTEM PARAMETRIC GROWTH
  // Reference: Prusinkiewicz & Lindenmayer (1990) Chapter 1–2
  // ---------------------------------------------------------------------------

  _lSystemStep(segLen, growthFactor) {
    const genome = this._genome;
    const br = genome.branching;
    const C = GROWTH_CONSTANTS;

    // Only apply to very young trees or when space colonization has few active tips
    const allTips = this.getLeafNodes();

    for (const tip of allTips) {
      if (tip.depth < 2) {
        // Grow apically
        const apicalAngleRad = br.apicalAngle_deg * Math.PI / 180 * this._rng.nextGaussian(0, 0.3);
        const newDir = rotateVector(tip.direction, apicalAngleRad, [1, 0, 0]);
        const newPos = [
          tip.posX + newDir[0] * segLen,
          tip.posY + newDir[1] * segLen,
          tip.posZ + newDir[2] * segLen,
        ];

        const child = new TreeNode({
          position: newPos,
          direction: newDir,
          parent: tip,
          order: 0,
          depth: tip.depth + 1,
        });
        child.yearBorn = this._currentYear;
        child.lengthM = segLen;
        tip.children.push(child);
        this._nodes.set(child.id, child);

        // Stochastic lateral branching
        const lateralProb = 0.4 * growthFactor;
        if (this._rng.nextFloat() < lateralProb && tip.depth > 1) {
          this._spawnLateralBranch(tip, segLen, growthFactor);
        }
      }
    }
  }

  _spawnLateralBranch(parent, segLen, growthFactor) {
    const br = this._genome.branching;

    const lateralAngleRad = this._rng.nextGaussian(
      br.lateralAngle_deg, br.lateralAngleStd
    ) * Math.PI / 180;

    const phyllotacticRad = br.phyllotacticAngle * Math.PI / 180 *
                            (parent.children.length + 1);

    const lateralDir = rotateVector(
      parent.direction,
      lateralAngleRad,
      perpVector(parent.direction, phyllotacticRad)
    );

    const lateralPos = [
      parent.posX + lateralDir[0] * segLen * 0.8,
      parent.posY + lateralDir[1] * segLen * 0.8,
      parent.posZ + lateralDir[2] * segLen * 0.8,
    ];

    const lateral = new TreeNode({
      position: lateralPos,
      direction: lateralDir,
      parent,
      order: 0,
      depth: parent.depth + 1,
    });
    lateral.yearBorn = this._currentYear;
    lateral.lengthM = segLen * 0.8;
    parent.children.push(lateral);
    this._nodes.set(lateral.id, lateral);
  }

  // ---------------------------------------------------------------------------
  // PIPE MODEL — Shinozaki et al. (1964)
  // Every branch cross-section must equal the sum of all subtended leaf-bearing pipe areas.
  // This creates the tapering behaviour seen in real trees.
  // ---------------------------------------------------------------------------

  _applyPipeModel(node) {
    const C = GROWTH_CONSTANTS;
    const pipeExp = this._genome.allometry.pipeModelExponent;

    if (!node || !node.alive) return 0;

    if (node.children.length === 0) {
      // Leaf node — minimum pipe area
      node.leafArea = this._genome.leaf.lengthM *
                      this._genome.leaf.lengthM *
                      this._genome.leaf.widthRatio * 0.7; // approximation
      const pipeArea = node.leafArea / C.PIPE_MODEL_LEAF_AREA_PER_CM2 * 1e-4; // m²
      node.radiusM = Math.sqrt(pipeArea / Math.PI);
      return Math.pow(node.radiusM, pipeExp);
    }

    let sumChildPower = 0;
    let totalLeafArea = 0;

    for (const child of node.children) {
      if (!child.alive) continue;
      sumChildPower += this._applyPipeModel(child);
      totalLeafArea += child.leafArea;
    }

    node.leafArea = totalLeafArea;

    // da Vinci / pipe model: r_parent^p = Σ r_child^p
    node.radiusM = Math.pow(sumChildPower, 1 / pipeExp);

    // Override trunk base with DBH measurement
    if (node === this._root) {
      node.radiusM = Math.max(node.radiusM, this._dbhCM / 200); // DBH in metres radius
    }

    return Math.pow(node.radiusM, pipeExp);
  }

  // ---------------------------------------------------------------------------
  // PRUNING — self-thinning and stress-induced branch death
  // ---------------------------------------------------------------------------

  _pruneDeadBranches(climate) {
    const C = GROWTH_CONSTANTS;
    const sr = this._genome.stressResponse;

    for (const node of this._nodes.values()) {
      if (!node.alive) continue;

      // Prune branches below minimum diameter threshold (self-shading)
      if (node.radiusM < C.MIN_BRANCH_DIAMETER_M && node !== this._root) {
        node.alive = false;
        node.yearDied = this._currentYear;
        node.dirty = true;
      }

      // Wind pruning — random branch loss during high-wind years
      if (climate.windMaxMS > sr.windDamageSpeed_ms) {
        const breakProb = 0.05 * (climate.windMaxMS - sr.windDamageSpeed_ms) / 10;
        if (this._rng.nextFloat() < breakProb && node.depth > 3) {
          node.alive = false;
          node.yearDied = this._currentYear;
          node.dirty = true;
          // Kill subtree
          this._killSubtree(node);
        }
      }
    }
  }

  _killSubtree(node) {
    for (const child of node.children) {
      child.alive = false;
      child.yearDied = this._currentYear;
      child.dirty = true;
      this._killSubtree(child);
    }
  }

  // ---------------------------------------------------------------------------
  // STRESS EVENTS
  // ---------------------------------------------------------------------------

  _applyStressEvent(event) {
    const sr = this._genome.stressResponse;
    this._stressAccumulator = Math.min(1,
      this._stressAccumulator + event.severity * sr.growthReductionPerStress
    );

    switch (event.type) {
      case 'lightning':
        this._applyLightningStrike(event.severity);
        break;
      case 'crown_shear':
        this._applyCrownShear(event.severity);
        break;
      case 'root_damage':
        // Root damage reduces effective leaf area and therefore pipe model radii
        this._dbhCM *= (1 - event.severity * 0.3);
        break;
      case 'fungal_blight':
        // Fungal blight kills a fraction of outer branches
        this._applyFungalBlight(event.severity);
        break;
      case 'insect_outbreak':
        // Defoliation — kills all current-year leaf nodes
        for (const node of this._nodes.values()) {
          if (node.alive && node.yearBorn === this._currentYear && node.depth > 4) {
            if (this._rng.nextFloat() < event.severity) {
              node.alive = false;
              node.yearDied = this._currentYear;
              this._killSubtree(node);
            }
          }
        }
        break;
    }
  }

  _applyLightningStrike(severity) {
    // Lightning strikes the top portion of the crown, killing the main leader
    const topY = this._heightM * (1 - severity * 0.4);
    for (const node of this._nodes.values()) {
      if (node.alive && node.posY > topY) {
        node.alive = false;
        node.yearDied = this._currentYear;
        node.dirty = true;
      }
    }
    this._heightM *= (1 - severity * 0.4);
  }

  _applyCrownShear(severity) {
    // Crown shear removes lateral branches above a wind plane
    // Approximated as killing branches with |x| or |z| > threshold
    const threshold = this._canopySpreadM * (1 - severity * 0.5);
    for (const node of this._nodes.values()) {
      if (node.alive) {
        const lateralDist = Math.sqrt(node.posX**2 + node.posZ**2);
        if (lateralDist > threshold && this._rng.nextFloat() < severity) {
          node.alive = false;
          node.yearDied = this._currentYear;
          node.dirty = true;
        }
      }
    }
  }

  _applyFungalBlight(severity) {
    // Blight preferentially kills smaller-diameter outer branches
    for (const node of this._nodes.values()) {
      if (node.alive && node.radiusM < 0.01) {
        if (this._rng.nextFloat() < severity * 0.6) {
          node.alive = false;
          node.yearDied = this._currentYear;
          node.dirty = true;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // PHOTOTROPISM
  // ---------------------------------------------------------------------------

  _applyPhototropism(node, climate) {
    // Solar altitude drives phototropic bending
    // Simplified: branches bend toward the sun (equator-facing side)
    const sunDir = [0, 1, 0]; // simplified — Renderer uses accurate solar angle
    const bendStrength = GROWTH_CONSTANTS.PHOTOTROPISM_STRENGTH *
                         (climate.solarMJ_m2 / 3500);

    const newDir = [
      node.direction[0] + sunDir[0] * bendStrength,
      node.direction[1] + sunDir[1] * bendStrength * 0.5,
      node.direction[2] + sunDir[2] * bendStrength,
    ];
    const len = Math.sqrt(newDir[0]**2 + newDir[1]**2 + newDir[2]**2);
    node.direction[0] = newDir[0] / len;
    node.direction[1] = newDir[1] / len;
    node.direction[2] = newDir[2] / len;
    node.dirty = true;
  }

  // ---------------------------------------------------------------------------
  // STRAHLER ORDER UPDATE
  // Reference: Strahler, A.N. "Dynamic Basis of Geomorphology" GSA Bull 63 (1952)
  // ---------------------------------------------------------------------------

  _updateStrahlerOrders(node) {
    if (!node) return 0;

    if (node.children.length === 0) {
      node.order = 1;
      return 1;
    }

    const childOrders = node.children
      .filter(c => c.alive)
      .map(c => this._updateStrahlerOrders(c))
      .sort((a, b) => b - a);

    if (childOrders.length === 0) {
      node.order = 1;
      return 1;
    }

    if (childOrders.length >= 2 && childOrders[0] === childOrders[1]) {
      node.order = childOrders[0] + 1;
    } else {
      node.order = childOrders[0];
    }
    return node.order;
  }

  // ---------------------------------------------------------------------------
  // METRICS
  // ---------------------------------------------------------------------------

  _updateMetrics() {
    let maxY = 0, maxSpread = 0, totalLeaf = 0;
    let branchCount = 0;

    for (const node of this._nodes.values()) {
      if (!node.alive) continue;
      if (node.posY > maxY) maxY = node.posY;
      const spread = Math.sqrt(node.posX**2 + node.posZ**2);
      if (spread > maxSpread) maxSpread = spread;
      totalLeaf += node.leafArea;
      branchCount++;
    }

    this._heightM = Math.max(this._heightM, maxY);
    this._canopySpreadM = maxSpread * 2;
    this._totalLeafArea = totalLeaf;

    // Dry biomass — Jenkins (2003) allometric equations for forest trees
    // Reference: Jenkins, J.C. et al. "National-scale biomass estimators for
    //            United States tree species" Forest Sci 49:12 (2003)
    const dbhCM = Math.max(0.1, this._dbhCM);
    // ln(biomass) = a + b * ln(DBH_cm)  — species-specific, using generic hardwood
    const A = -2.5384, B = 2.4814; // generic hardwood coefficients
    this._totalBiomassKg = Math.exp(A + B * Math.log(dbhCM));

    this._branchCount = branchCount;
  }

  get branchCount() { return this._branchCount ?? 0; }
}

// ---------------------------------------------------------------------------
// VECTOR MATH UTILITIES (no external library)
// ---------------------------------------------------------------------------

/** Rotate vector v by angle around axis a */
function rotateVector(v, angle, axis) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const ax = axis[0], ay = axis[1], az = axis[2];
  const vx = v[0], vy = v[1], vz = v[2];
  // Rodrigues' rotation formula
  const dot = ax*vx + ay*vy + az*vz;
  const cx = ay*vz - az*vy, cy = az*vx - ax*vz, cz = ax*vy - ay*vx;
  return [
    vx*cos + cx*sin + ax*dot*(1-cos),
    vy*cos + cy*sin + ay*dot*(1-cos),
    vz*cos + cz*sin + az*dot*(1-cos),
  ];
}

/** Return a vector perpendicular to v, rotated by azimuth angle phi */
function perpVector(v, phi) {
  // Build an orthonormal basis
  let ux, uy, uz;
  if (Math.abs(v[1]) < 0.9) {
    // Cross with world up
    const len = Math.sqrt(v[0]**2 + v[2]**2);
    ux = -v[2]/len; uy = 0; uz = v[0]/len;
  } else {
    // Cross with world forward
    const len = Math.sqrt(v[0]**2 + v[1]**2);
    ux = -v[1]/len; uy = v[0]/len; uz = 0;
  }
  // Second perpendicular
  const wx = v[1]*uz - v[2]*uy;
  const wy = v[2]*ux - v[0]*uz;
  const wz = v[0]*uy - v[1]*ux;
  // Combine via phi
  return [
    Math.cos(phi)*ux + Math.sin(phi)*wx,
    Math.cos(phi)*uy + Math.sin(phi)*wy,
    Math.cos(phi)*uz + Math.sin(phi)*wz,
  ];
}
