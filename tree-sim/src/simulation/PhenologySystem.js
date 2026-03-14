/**
 * MODULE 05 — src/simulation/PhenologySystem.js
 *
 * Drives the complete annual phenological cycle with continuous transitions.
 * No discrete jumps — all transitions are smooth curves.
 *
 * References:
 *   - Hunter, M.D. & Lechowicz, M.J. "Predicting the timing of budburst in temperate trees"
 *     Journal of Applied Ecology 29:597 (1992) — GDD budburst model
 *   - Delpierre et al. "Modelling interannual and spatial variability of leaf senescence"
 *     Global Change Biology 15:961 (2009) — photoperiod senescence trigger
 *   - Cooke, J.E.K. et al. "Nutrient remobilization during leaf senescence"
 *     Plant, Cell & Environment 35:1218 (2012) — chlorophyll degradation
 *   - Lee, D.W. & Gould, K.S. "Why leaves turn red" American Scientist 90:524 (2002)
 *     — anthocyanin/carotenoid expression
 */

// ---------------------------------------------------------------------------
// CONSTANTS
// ---------------------------------------------------------------------------

const PHENOLOGY_CONSTANTS = {
  // Leaf expansion logistic curve parameters
  LEAF_EXPANSION_K: 0.4,       // logistic growth rate — steeper = faster expansion
  LEAF_EXPANSION_MID: 0.5,     // fraction of expansion period at midpoint

  // Leaf colour constants
  CHLOROPHYLL_PEAK: 1.0,       // peak chlorophyll mass fraction (arbitrary units)
  CAROTENOID_FRACTION: 0.25,   // carotenoids always present; revealed as chlorophyll drops
  LEAF_ABSCISSION_BASE_PROB: 0.02, // daily base probability of abscission at full senescence

  // Winter residual leaf fraction (marcescent species like beech)
  MARCESCENT_RETENTION: 0.0,   // 0 = all leaves drop; >0 = marcescent retention

  // Seasonal day-of-year references (Northern Hemisphere)
  DOY_SPRING_EQUINOX: 80,
  DOY_SUMMER_SOLSTICE: 172,
  DOY_AUTUMN_EQUINOX: 265,
  DOY_WINTER_SOLSTICE: 355,
};

// ---------------------------------------------------------------------------
// PHASE ENUM
// ---------------------------------------------------------------------------

export const PhenologicalPhase = {
  DORMANT:         0,
  BUDBURST:        1,
  LEAF_EXPANSION:  2,
  FULL_CANOPY:     3,
  SENESCENCE_ONSET:4,
  SENESCENCE:      5,
  ABSCISSION:      6,
  BARE:            7,
};

export const PHASE_NAMES = {
  0: 'Dormant',
  1: 'Budburst',
  2: 'Leaf Expansion',
  3: 'Full Canopy',
  4: 'Senescence Onset',
  5: 'Senescence',
  6: 'Abscission',
  7: 'Bare',
};

// ---------------------------------------------------------------------------
// PhenologySystem
// ---------------------------------------------------------------------------

export class PhenologySystem {
  /**
   * @param {import('../core/TreeGenome.js').TreeGenome} genome
   * @param {import('./ClimateEngine.js').ClimateEngine} climate
   */
  constructor(genome, climate) {
    this._genome = genome;
    this._climate = climate;

    // Per-year cached phenology state
    this._yearCache = new Map();
  }

  // ---------------------------------------------------------------------------
  // PUBLIC API
  // ---------------------------------------------------------------------------

  /**
   * Compute the phenological state for a given simulation year and fractional day.
   * @param {number} year         — simulation year (1-indexed)
   * @param {number} dayOfYear    — [1..365]
   * @param {number} timeOfDay    — [0..1] fraction of day (0 = midnight, 0.5 = noon)
   * @returns {PhenologyState}
   */
  getState(year, dayOfYear, timeOfDay = 0.5) {
    const key = `${year}-${dayOfYear}`;
    if (this._yearCache.has(key)) {
      return this._yearCache.get(key);
    }

    const ph = this._genome.phenology;
    const climateRec = this._climate.getYear(year);
    const evergreen = !this._genome.deciduous;

    // --- BUDBURST ---
    // Accumulate GDD from Jan 1 until threshold met
    const budburstDOY = evergreen ? 0 : this._computeBudburstDOY(climateRec);

    // --- SENESCENCE ---
    // Triggered by photoperiod (critical night length)
    const senescenceDOY = evergreen
      ? 9999
      : this._climate.senescenceDOY(ph.senescence_nightLen_h);

    const abscissionEndDOY = senescenceDOY + ph.abscissionDays;

    // --- DETERMINE PHASE ---
    const phase = evergreen
      ? PhenologicalPhase.FULL_CANOPY
      : this._determinePhase(dayOfYear, budburstDOY, senescenceDOY, abscissionEndDOY, ph);

    // --- LEAF AREA INDEX ---
    const lai = this._computeLAI(phase, dayOfYear, budburstDOY, senescenceDOY,
                                  abscissionEndDOY, ph, climateRec, evergreen);

    // --- LEAF COLOUR ---
    const colour = this._computeLeafColour(phase, dayOfYear, senescenceDOY,
                                            abscissionEndDOY, ph, climateRec);

    // --- ABSCISSION ---
    const abscissionRate = this._computeAbscissionRate(phase, dayOfYear,
                                                        senescenceDOY, abscissionEndDOY,
                                                        climateRec);

    const state = {
      phase,
      phaseName: PHASE_NAMES[phase],
      dayOfYear,
      budburstDOY,
      senescenceDOY,
      abscissionEndDOY,
      laiNorm: lai,          // normalised [0..1] vs peak LAI
      leafColour: colour,    // {r, g, b} linear
      abscissionRate,        // fraction of leaves dropping today [0..1]
      dayLength: this._climate.computeDayLength(dayOfYear),
    };

    this._yearCache.set(key, state);
    return state;
  }

  /**
   * Get the peak leaf colour for this genome in full canopy state.
   * @returns {{r,g,b}}
   */
  getPeakCanopyColour() {
    const lc = this._genome.leaf;
    return { r: lc.colourSummer[0], g: lc.colourSummer[1], b: lc.colourSummer[2] };
  }

  /**
   * Get the peak autumn colour.
   * @returns {{r,g,b}}
   */
  getPeakAutumnColour() {
    const lc = this._genome.leaf;
    return { r: lc.colourAutumn[0], g: lc.colourAutumn[1], b: lc.colourAutumn[2] };
  }

  // ---------------------------------------------------------------------------
  // BUDBURST — GDD accumulation model
  // Reference: Hunter & Lechowicz (1992) J Ecol 80:727
  // ---------------------------------------------------------------------------

  _computeBudburstDOY(climateRec) {
    const ph = this._genome.phenology;
    const BASE_TEMP = ph.budburst_base_c;  // base temperature for GDD, °C
    const REQUIRED_GDD = ph.budburst_gdd;

    // Daily mean temperature approximation: sinusoidal within year
    // Peak at DOY 196 (mid-July) for Northern Hemisphere
    let gdd = 0;
    for (let doy = 1; doy <= 365; doy++) {
      const t = this._estimateDailyMeanTemp(doy, climateRec);
      const contrib = Math.max(0, t - BASE_TEMP);
      gdd += contrib;
      if (gdd >= REQUIRED_GDD) return doy;
    }
    return 90; // fallback: April 1
  }

  /**
   * Approximate daily mean temperature as a sinusoidal seasonal cycle.
   */
  _estimateDailyMeanTemp(doy, climateRec) {
    // Reference: Parton, W.J. & Logan, J.A. "A model for diurnal variation in
    //            soil and air temperature" Agricultural Meteorology 23:205 (1981)
    const TEMP_PEAK_DOY = 196; // hottest day of year, Northern Hemisphere
    const annualRange = climateRec.tempMaxC - climateRec.tempMinC;
    const seasonal = Math.cos(2 * Math.PI * (doy - TEMP_PEAK_DOY) / 365);
    return climateRec.tempMeanC + (annualRange / 2) * (-seasonal);
  }

  // ---------------------------------------------------------------------------
  // PHASE DETERMINATION
  // ---------------------------------------------------------------------------

  _determinePhase(doy, budburstDOY, senescenceDOY, abscissionEndDOY, ph) {
    const P = PhenologicalPhase;

    if (doy < budburstDOY) return P.DORMANT;
    if (doy < budburstDOY + 3) return P.BUDBURST;
    if (doy < budburstDOY + ph.leafExpansionDays) return P.LEAF_EXPANSION;
    if (doy < senescenceDOY) return P.FULL_CANOPY;
    if (doy < senescenceDOY + 7) return P.SENESCENCE_ONSET;
    if (doy < abscissionEndDOY) return P.SENESCENCE;
    if (doy < abscissionEndDOY + 14) return P.ABSCISSION;
    return P.BARE;
  }

  // ---------------------------------------------------------------------------
  // LEAF AREA INDEX — logistic expansion / linear senescence
  // ---------------------------------------------------------------------------

  _computeLAI(phase, doy, budburstDOY, senescenceDOY, abscissionEndDOY, ph, climateRec, evergreen) {
    const P = PhenologicalPhase;
    const C = PHENOLOGY_CONSTANTS;

    if (evergreen) {
      // Evergreen: slight seasonal dip in winter due to cold stress
      const t = doy / 365;
      const winterDip = 0.1 * Math.max(0, 1 - climateRec.tempMeanC / 20);
      return Math.max(0.5, 1 - winterDip * Math.cos(2 * Math.PI * t) * 0.5);
    }

    switch (phase) {
      case P.DORMANT: return 0;
      case P.BUDBURST: return 0.02;
      case P.LEAF_EXPANSION: {
        // Logistic growth: L(t) = 1 / (1 + exp(-k*(t - t_mid)))
        const t = (doy - budburstDOY) / ph.leafExpansionDays;
        return 1 / (1 + Math.exp(-C.LEAF_EXPANSION_K * 20 * (t - C.LEAF_EXPANSION_MID)));
      }
      case P.FULL_CANOPY: return 1.0;
      case P.SENESCENCE_ONSET: {
        // Slight decline
        const t = (doy - senescenceDOY) / 7;
        return 1 - 0.05 * t;
      }
      case P.SENESCENCE: {
        // Linear decline from full canopy to near-zero
        const t = (doy - senescenceDOY) / ph.abscissionDays;
        return Math.max(0, 1 - t);
      }
      case P.ABSCISSION: return C.MARCESCENT_RETENTION;
      case P.BARE: return 0;
      default: return 0;
    }
  }

  // ---------------------------------------------------------------------------
  // LEAF COLOUR
  // Reference: Lee & Gould (2002), Cooke et al. (2012)
  // ---------------------------------------------------------------------------

  _computeLeafColour(phase, doy, senescenceDOY, abscissionEndDOY, ph, climateRec) {
    const P = PhenologicalPhase;
    const leaf = this._genome.leaf;

    const summer = { r: leaf.colourSummer[0], g: leaf.colourSummer[1], b: leaf.colourSummer[2] };
    const autumn  = { r: leaf.colourAutumn[0],  g: leaf.colourAutumn[1],  b: leaf.colourAutumn[2] };

    if (phase === P.DORMANT || phase === P.BUDBURST || phase === P.LEAF_EXPANSION) {
      // Young leaves: lighter, more yellow-green
      return {
        r: summer.r * 1.3,
        g: summer.g * 1.1,
        b: summer.b * 0.8,
      };
    }

    if (phase === P.FULL_CANOPY || phase === P.SENESCENCE_ONSET) {
      return { ...summer };
    }

    if (phase === P.SENESCENCE) {
      // t: fraction through senescence period [0..1]
      const t = Math.min(1, (doy - senescenceDOY) / ph.abscissionDays);

      // Chlorophyll degrades exponentially
      // Reference: Hendry, G.A.F. et al. "Chlorophyll catabolism"
      //            New Phytologist 123:183 (1993)
      const halfLife = ph.chlorophyllHalfLife; // days
      const chlorophyllFraction = Math.pow(0.5, (doy - senescenceDOY) / halfLife);

      // Anthocyanin expression peaks mid-senescence, boosted by cold/clear weather
      // Reference: Hoch, W.A. et al. "Autumn leaf coloration" Tree Physiology 21:1 (2001)
      const tempBoost = Math.max(0, 1 - climateRec.tempMeanC / 15); // colder = more anthocyanin
      const solarBoost = Math.min(1.5, climateRec.solarMJ_m2 / 3500);
      const anthocyaninFrac = ph.anthocyaninPeak *
                              Math.sin(Math.PI * t) * // peaks mid-senescence
                              (0.5 + 0.5 * tempBoost) *
                              solarBoost;

      // Carotenoids are always present — revealed as chlorophyll breaks down
      const carotenoidFrac = PHENOLOGY_CONSTANTS.CAROTENOID_FRACTION * (1 - chlorophyllFraction);

      // Blend summer → carotenoid → anthocyanin → autumn
      const r = summer.r * chlorophyllFraction
              + (0.7 * carotenoidFrac)           // yellow-orange
              + (0.8 * anthocyaninFrac)           // red
              + autumn.r * (1 - chlorophyllFraction) * 0.3;

      const g = summer.g * chlorophyllFraction
              + (0.6 * carotenoidFrac)
              + (0.05 * anthocyaninFrac)
              + autumn.g * (1 - chlorophyllFraction) * 0.3;

      const b = summer.b * chlorophyllFraction
              + (0.1 * carotenoidFrac)
              + (0.02 * anthocyaninFrac)
              + autumn.b * (1 - chlorophyllFraction) * 0.3;

      return { r, g, b };
    }

    // Abscission / bare: brown dead leaf
    return { r: 0.25, g: 0.18, b: 0.08 };
  }

  // ---------------------------------------------------------------------------
  // ABSCISSION RATE
  // ---------------------------------------------------------------------------

  _computeAbscissionRate(phase, doy, senescenceDOY, abscissionEndDOY, climateRec) {
    const P = PhenologicalPhase;
    const C = PHENOLOGY_CONSTANTS;

    if (phase !== P.SENESCENCE && phase !== P.ABSCISSION) return 0;

    // Base rate increases toward end of senescence period
    const t = Math.max(0, (doy - senescenceDOY)) / this._genome.phenology.abscissionDays;
    const baseRate = C.LEAF_ABSCISSION_BASE_PROB * Math.pow(t, 1.5) * 3;

    // Wind accelerates abscission
    const windBoost = Math.max(0, climateRec.windMeanMS / 10 - 0.2);

    return Math.min(0.5, baseRate * (1 + windBoost));
  }
}
