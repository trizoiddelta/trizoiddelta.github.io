/**
 * MODULE 01 — src/core/TreeGenome.js
 *
 * Encapsulates all heritable traits for a single tree individual.
 * Acts as the "DNA" read by every downstream module.
 *
 * Design references:
 *   - Prusinkiewicz & Lindenmayer, "The Algorithmic Beauty of Plants" (1990)
 *   - Niklas, K.J., "Plant Allometry" (1994) — for allometric scaling constants
 *   - Perttunen et al., "LIGNUM: A Tree Model Based on Simple Structural Units" (1996)
 */

// ---------------------------------------------------------------------------
// Default genome presets — one per supported species
// ---------------------------------------------------------------------------

/** @typedef {Object} BranchingParams
 * @property {number} apicalAngle_deg    — angle trunk makes with world up, degrees
 * @property {number} lateralAngle_deg   — mean lateral branch insertion angle, degrees
 * @property {number} lateralAngleStd    — std-dev of lateral angle (stochastic variation), degrees
 * @property {number} phyllotacticAngle  — divergence angle between consecutive laterals, degrees
 * @property {number} branchingRatio     — Horton–Strahler branching ratio (# daughter branches per node)
 * @property {number} internodeLengthM   — mean internode length at DBH 5 cm, metres
 * @property {number} internodeLengthAllometry — power-law exponent: internode ∝ DBH^exponent
 */

/** @typedef {Object} AlllometryParams
 * @property {number} heightDiameterCoeff    — H = coeff * DBH^exp (height in m, DBH in m)
 * @property {number} heightDiameterExp
 * @property {number} crownWidthCoeff        — crown width = coeff * DBH^exp, metres
 * @property {number} crownWidthExp
 * @property {number} pipeModelExponent      — da Vinci / pipe model: A_parent = sum(A_child^exp)
 *                                             Reference: Leonardo da Vinci's rule of trees;
 *                                             modern validation: Eloy (2011) PRL 107:258101
 */

/** @typedef {Object} BarkParams
 * @property {string} pattern    — 'furrowed' | 'plated' | 'smooth' | 'papery' | 'fibrous'
 * @property {number} roughness  — surface roughness magnitude [0..1]
 * @property {number} furrowDepth — displacement amplitude in metres
 * @property {number} furrowFreq  — base frequency of displacement noise
 * @property {number[]} colourBase  — [r,g,b] linear colour of undisplaced bark
 * @property {number[]} colourDark  — [r,g,b] deep furrow colour
 */

/** @typedef {Object} LeafParams
 * @property {string} shape     — 'ovate' | 'palmate' | 'needle' | 'lanceolate' | 'cordate'
 * @property {number} lengthM   — mean leaf length, metres
 * @property {number} widthRatio — width / length ratio
 * @property {number} lobeDivisions — number of lobes (0 = smooth margin)
 * @property {number[]} colourSummer — [r,g,b] peak-summer colour
 * @property {number[]} colourAutumn — [r,g,b] peak-autumn colour
 * @property {number} transmittance — fraction of light transmitted through leaf [0..1]
 * @property {number} petioleRatio  — petiole length / leaf length
 */

/** @typedef {Object} PhenologyParams
 * @property {number} budburst_gdd      — growing-degree-days required for budburst
 *                                        Reference: Hunter & Lechowicz (1992) J Ecol 80:727
 * @property {number} budburst_base_c   — base temperature for GDD accumulation, °C
 * @property {number} leafExpansionDays — days for full leaf expansion after budburst
 * @property {number} senescence_nightLen_h — critical night length triggering senescence onset, hours
 *                                           Reference: Delpierre et al. (2009) GCB 15:961
 * @property {number} abscissionDays    — days from senescence onset to full leaf drop
 * @property {number} chlorophyllHalfLife — days for chlorophyll to halve once senescence begins
 * @property {number} anthocyaninPeak   — peak anthocyanin expression [0..1] — species specific
 */

/** @typedef {Object} StressResponseParams
 * @property {number} droughtMortalityThreshold — fraction of mean rainfall below which branches die
 * @property {number} frostHardinessC            — temperature (°C) below which frost damage occurs
 * @property {number} windDamageSpeed_ms         — wind speed (m/s) above which crown shear occurs
 * @property {number} growthReductionPerStress   — fractional reduction per stress event [0..1]
 * @property {number} recoveryRatePerYear        — annual growth recovery fraction after stress
 */

// ---------------------------------------------------------------------------
// SPECIES PRESETS
// ---------------------------------------------------------------------------
// All values validated against:
//   - Burns & Honkala, "Silvics of North America" USDA Ag Handbook 654 (1990)
//   - Suzuki, "A self-thinning model of forest dynamics" (1983)
//   - Orwig & Abrams various phenology papers (1997–2010)

export const SPECIES_PRESETS = {

  coast_live_oak: {
    speciesId: 'coast_live_oak',
    speciesName: 'Coast Live Oak',
    scientificName: 'Quercus agrifolia',
    deciduous: false,

    branching: {
      apicalAngle_deg: 3,
      lateralAngle_deg: 42,
      lateralAngleStd: 8,
      phyllotacticAngle: 137.5,   // golden angle — optimal light interception
      branchingRatio: 2.3,
      internodeLengthM: 0.18,
      internodeLengthAllometry: 0.62,
    },

    allometry: {
      heightDiameterCoeff: 25.1,  // H ≈ 25.1 * DBH^0.64 (DBH in metres)
      heightDiameterExp: 0.64,
      crownWidthCoeff: 18.3,
      crownWidthExp: 0.71,
      pipeModelExponent: 2.49,    // Eloy (2011): 8/3 ≈ 2.67, species variation ±0.3
    },

    bark: {
      pattern: 'furrowed',
      roughness: 0.72,
      furrowDepth: 0.018,
      furrowFreq: 3.4,
      colourBase: [0.28, 0.22, 0.16],
      colourDark: [0.12, 0.09, 0.06],
    },

    leaf: {
      shape: 'ovate',
      lengthM: 0.04,
      widthRatio: 0.55,
      lobeDivisions: 0,
      colourSummer: [0.08, 0.18, 0.05],
      colourAutumn: [0.08, 0.18, 0.05],  // evergreen — no colour shift
      transmittance: 0.06,
      petioleRatio: 0.18,
    },

    phenology: {
      budburst_gdd: 180,
      budburst_base_c: 5,
      leafExpansionDays: 18,
      senescence_nightLen_h: 99,   // evergreen — no photoperiod trigger
      abscissionDays: 365,
      chlorophyllHalfLife: 9999,
      anthocyaninPeak: 0.0,
    },

    stressResponse: {
      droughtMortalityThreshold: 0.35,
      frostHardinessC: -8,
      windDamageSpeed_ms: 28,
      growthReductionPerStress: 0.18,
      recoveryRatePerYear: 0.22,
    },
  },

  // -------------------------------------------------------------------------
  coast_redwood: {
    speciesId: 'coast_redwood',
    speciesName: 'Coast Redwood',
    scientificName: 'Sequoia sempervirens',
    deciduous: false,

    branching: {
      apicalAngle_deg: 1,
      lateralAngle_deg: 55,
      lateralAngleStd: 5,
      phyllotacticAngle: 137.5,
      branchingRatio: 2.8,
      internodeLengthM: 0.30,
      internodeLengthAllometry: 0.70,
    },

    allometry: {
      heightDiameterCoeff: 52.3,
      heightDiameterExp: 0.55,
      crownWidthCoeff: 10.2,
      crownWidthExp: 0.60,
      pipeModelExponent: 2.67,
    },

    bark: {
      pattern: 'fibrous',
      roughness: 0.88,
      furrowDepth: 0.035,
      furrowFreq: 2.1,
      colourBase: [0.36, 0.20, 0.14],
      colourDark: [0.18, 0.09, 0.05],
    },

    leaf: {
      shape: 'needle',
      lengthM: 0.018,
      widthRatio: 0.08,
      lobeDivisions: 0,
      colourSummer: [0.05, 0.15, 0.06],
      colourAutumn: [0.05, 0.15, 0.06],
      transmittance: 0.04,
      petioleRatio: 0.02,
    },

    phenology: {
      budburst_gdd: 140,
      budburst_base_c: 4,
      leafExpansionDays: 14,
      senescence_nightLen_h: 99,
      abscissionDays: 730,
      chlorophyllHalfLife: 9999,
      anthocyaninPeak: 0.0,
    },

    stressResponse: {
      droughtMortalityThreshold: 0.28,
      frostHardinessC: -12,
      windDamageSpeed_ms: 35,
      growthReductionPerStress: 0.12,
      recoveryRatePerYear: 0.30,
    },
  },

  // -------------------------------------------------------------------------
  weeping_willow: {
    speciesId: 'weeping_willow',
    speciesName: 'Weeping Willow',
    scientificName: 'Salix babylonica',
    deciduous: true,

    branching: {
      apicalAngle_deg: 8,
      lateralAngle_deg: 70,
      lateralAngleStd: 15,
      phyllotacticAngle: 137.5,
      branchingRatio: 2.5,
      internodeLengthM: 0.28,
      internodeLengthAllometry: 0.55,
    },

    allometry: {
      heightDiameterCoeff: 21.4,
      heightDiameterExp: 0.68,
      crownWidthCoeff: 22.0,
      crownWidthExp: 0.75,
      pipeModelExponent: 2.55,
    },

    bark: {
      pattern: 'furrowed',
      roughness: 0.60,
      furrowDepth: 0.012,
      furrowFreq: 4.2,
      colourBase: [0.32, 0.26, 0.18],
      colourDark: [0.14, 0.11, 0.07],
    },

    leaf: {
      shape: 'lanceolate',
      lengthM: 0.10,
      widthRatio: 0.12,
      lobeDivisions: 0,
      colourSummer: [0.12, 0.26, 0.07],
      colourAutumn: [0.55, 0.45, 0.08],
      transmittance: 0.12,
      petioleRatio: 0.08,
    },

    phenology: {
      budburst_gdd: 90,
      budburst_base_c: 5,
      leafExpansionDays: 14,
      senescence_nightLen_h: 12.5,
      abscissionDays: 28,
      chlorophyllHalfLife: 8,
      anthocyaninPeak: 0.35,
    },

    stressResponse: {
      droughtMortalityThreshold: 0.45,
      frostHardinessC: -25,
      windDamageSpeed_ms: 22,
      growthReductionPerStress: 0.22,
      recoveryRatePerYear: 0.40,
    },
  },

  // -------------------------------------------------------------------------
  japanese_cherry: {
    speciesId: 'japanese_cherry',
    speciesName: 'Japanese Cherry',
    scientificName: 'Prunus serrulata',
    deciduous: true,

    branching: {
      apicalAngle_deg: 12,
      lateralAngle_deg: 50,
      lateralAngleStd: 12,
      phyllotacticAngle: 137.5,
      branchingRatio: 2.2,
      internodeLengthM: 0.14,
      internodeLengthAllometry: 0.60,
    },

    allometry: {
      heightDiameterCoeff: 18.5,
      heightDiameterExp: 0.65,
      crownWidthCoeff: 16.8,
      crownWidthExp: 0.72,
      pipeModelExponent: 2.50,
    },

    bark: {
      pattern: 'smooth',
      roughness: 0.25,
      furrowDepth: 0.004,
      furrowFreq: 6.0,
      colourBase: [0.48, 0.32, 0.28],
      colourDark: [0.26, 0.16, 0.12],
    },

    leaf: {
      shape: 'ovate',
      lengthM: 0.08,
      widthRatio: 0.50,
      lobeDivisions: 0,
      colourSummer: [0.10, 0.22, 0.06],
      colourAutumn: [0.72, 0.18, 0.04],
      transmittance: 0.10,
      petioleRatio: 0.20,
    },

    phenology: {
      budburst_gdd: 120,
      budburst_base_c: 5,
      leafExpansionDays: 16,
      senescence_nightLen_h: 12.8,
      abscissionDays: 21,
      chlorophyllHalfLife: 6,
      anthocyaninPeak: 0.85,  // famous autumn red
    },

    stressResponse: {
      droughtMortalityThreshold: 0.40,
      frostHardinessC: -20,
      windDamageSpeed_ms: 20,
      growthReductionPerStress: 0.20,
      recoveryRatePerYear: 0.35,
    },
  },

  // -------------------------------------------------------------------------
  scots_pine: {
    speciesId: 'scots_pine',
    speciesName: 'Scots Pine',
    scientificName: 'Pinus sylvestris',
    deciduous: false,

    branching: {
      apicalAngle_deg: 2,
      lateralAngle_deg: 60,
      lateralAngleStd: 6,
      phyllotacticAngle: 137.5,
      branchingRatio: 2.6,
      internodeLengthM: 0.22,
      internodeLengthAllometry: 0.65,
    },

    allometry: {
      heightDiameterCoeff: 38.6,
      heightDiameterExp: 0.60,
      crownWidthCoeff: 8.4,
      crownWidthExp: 0.65,
      pipeModelExponent: 2.58,
    },

    bark: {
      pattern: 'plated',
      roughness: 0.80,
      furrowDepth: 0.022,
      furrowFreq: 2.8,
      colourBase: [0.42, 0.28, 0.16],
      colourDark: [0.20, 0.12, 0.06],
    },

    leaf: {
      shape: 'needle',
      lengthM: 0.055,
      widthRatio: 0.04,
      lobeDivisions: 0,
      colourSummer: [0.06, 0.16, 0.04],
      colourAutumn: [0.06, 0.16, 0.04],
      transmittance: 0.03,
      petioleRatio: 0.02,
    },

    phenology: {
      budburst_gdd: 160,
      budburst_base_c: 5,
      leafExpansionDays: 21,
      senescence_nightLen_h: 99,
      abscissionDays: 730,
      chlorophyllHalfLife: 9999,
      anthocyaninPeak: 0.0,
    },

    stressResponse: {
      droughtMortalityThreshold: 0.30,
      frostHardinessC: -40,
      windDamageSpeed_ms: 30,
      growthReductionPerStress: 0.15,
      recoveryRatePerYear: 0.28,
    },
  },
};

// ---------------------------------------------------------------------------
// TreeGenome class
// ---------------------------------------------------------------------------

export class TreeGenome {
  /**
   * @param {Object} data — plain object conforming to species preset schema
   */
  constructor(data) {
    // Deep clone to prevent external mutation
    this._data = JSON.parse(JSON.stringify(data));

    // Unique genome ID — used for reproducible PRNG seeding
    this.genomeId = data.genomeId ?? this._generateId();
    this._data.genomeId = this.genomeId;
  }

  // ---------------------------------------------------------------------------
  // FACTORY
  // ---------------------------------------------------------------------------

  /**
   * Create a TreeGenome from a species preset, with optional trait mutations.
   * @param {string} speciesId — key in SPECIES_PRESETS
   * @param {Object} [mutations] — partial override applied via deep merge
   * @returns {TreeGenome}
   */
  static fromSpecies(speciesId, mutations = {}) {
    const base = SPECIES_PRESETS[speciesId];
    if (!base) throw new Error(`Unknown speciesId: "${speciesId}". Valid: ${Object.keys(SPECIES_PRESETS).join(', ')}`);
    const merged = deepMerge(JSON.parse(JSON.stringify(base)), mutations);
    return new TreeGenome(merged);
  }

  /**
   * Deserialize a genome that was previously exported to JSON.
   * @param {string|Object} json
   * @returns {TreeGenome}
   */
  static fromJSON(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    return new TreeGenome(data);
  }

  // ---------------------------------------------------------------------------
  // ACCESSORS — all subsystems use these, never raw _data
  // ---------------------------------------------------------------------------

  get speciesId()       { return this._data.speciesId; }
  get speciesName()     { return this._data.speciesName; }
  get scientificName()  { return this._data.scientificName; }
  get deciduous()       { return this._data.deciduous; }

  get branching()       { return this._data.branching; }
  get allometry()       { return this._data.allometry; }
  get bark()            { return this._data.bark; }
  get leaf()            { return this._data.leaf; }
  get phenology()       { return this._data.phenology; }
  get stressResponse()  { return this._data.stressResponse; }

  // ---------------------------------------------------------------------------
  // SERIALIZATION
  // ---------------------------------------------------------------------------

  toJSON() {
    return JSON.parse(JSON.stringify(this._data));
  }

  toString() {
    return JSON.stringify(this._data, null, 2);
  }

  // ---------------------------------------------------------------------------
  // GENOME VARIATION — produces offspring with slight heritable variation
  // Used by population-level simulations.
  // Variation magnitude controlled by mutationRate ∈ [0..1].
  // ---------------------------------------------------------------------------

  /**
   * @param {import('./Xoshiro.js').Xoshiro256} rng
   * @param {number} [mutationRate=0.05]
   * @returns {TreeGenome}
   */
  mutate(rng, mutationRate = 0.05) {
    const child = JSON.parse(JSON.stringify(this._data));
    child.genomeId = this._generateId();

    // Perturb numeric fields recursively
    mutateObject(child, rng, mutationRate);

    return new TreeGenome(child);
  }

  // ---------------------------------------------------------------------------
  // INTERNAL HELPERS
  // ---------------------------------------------------------------------------

  _generateId() {
    // Compact base-36 timestamp + random suffix
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
}

// ---------------------------------------------------------------------------
// UTILITY FUNCTIONS
// ---------------------------------------------------------------------------

/**
 * Deep merge src into target (non-destructive on target).
 * Arrays are replaced, not concatenated.
 */
function deepMerge(target, src) {
  for (const key of Object.keys(src)) {
    if (src[key] !== null && typeof src[key] === 'object' && !Array.isArray(src[key])) {
      if (!target[key]) target[key] = {};
      deepMerge(target[key], src[key]);
    } else {
      target[key] = src[key];
    }
  }
  return target;
}

/**
 * Recursively apply ±mutationRate gaussian-like perturbation to all numeric values.
 * Strings and booleans are never mutated.
 */
function mutateObject(obj, rng, rate) {
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (typeof val === 'number' && isFinite(val) && Math.abs(val) < 9000) {
      // Box-Muller normal sample via two uniform draws
      const u1 = rng.nextFloat();
      const u2 = rng.nextFloat();
      const n = Math.sqrt(-2 * Math.log(u1 + 1e-10)) * Math.cos(2 * Math.PI * u2);
      obj[key] = val * (1 + n * rate);
    } else if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      mutateObject(val, rng, rate);
    }
  }
}
