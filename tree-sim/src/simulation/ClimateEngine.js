/**
 * MODULE 03 — src/simulation/ClimateEngine.js
 *
 * Generates per-year climate records for the full simulation span.
 * Uses layered Perlin-style noise for realistic multi-decade drought cycles.
 *
 * References:
 *   - Perlin, K. "An Image Synthesizer" SIGGRAPH 1985 — noise algorithm basis
 *   - Mitchell, T.D. & Jones, P.D. "An improved method of constructing a database
 *     of monthly climate observations" Int. J. Climatol 25:693 (2005) — realism targets
 *   - Allen, R.G. et al., "Crop Evapotranspiration" FAO Irrigation Paper 56 (1998)
 *     — solar irradiance and reference ET formulas
 */

import { Xoshiro256 } from '../core/Xoshiro.js';

// ---------------------------------------------------------------------------
// CONSTANTS — biological and physical meaning documented per requirement
// ---------------------------------------------------------------------------

const CLIMATE_CONSTANTS = {
  // Perlin noise octave configuration
  PRECIP_OCTAVES: 5,            // number of noise octaves for precipitation
  PRECIP_LACUNARITY: 2.1,       // frequency multiplier per octave
  PRECIP_PERSISTENCE: 0.55,     // amplitude multiplier per octave (roughness)

  TEMP_OCTAVES: 4,
  TEMP_LACUNARITY: 2.0,
  TEMP_PERSISTENCE: 0.50,

  // Interannual variability scales
  PRECIP_VARIABILITY_CV: 0.30,  // coefficient of variation for annual precip
  TEMP_VARIABILITY_STD_C: 1.8,  // std dev of mean annual temperature, °C
  SOLAR_VARIABILITY_FRAC: 0.08, // fractional interannual solar variability

  // Solar constant approximation for photoperiod
  SOLAR_CONSTANT_W_M2: 1361,    // W/m² — Kopp & Lean (2011) Solar Phys 268:255

  // Wind model
  WIND_BASE_MS: 3.5,            // mean wind speed at 2m height, m/s (temperate)
  WIND_GUST_MULTIPLIER: 2.8,    // annual max gust / mean ratio

  // Frost probability
  FROST_BASE_DAYS_PER_YEAR: 80, // baseline frost days for latitude 45°N

  // Drought definition: precip < DROUGHT_THRESHOLD_FRAC of 30-year mean
  DROUGHT_THRESHOLD_FRAC: 0.65,

  // Multi-decadal oscillation period (simulating PDO/AMO influence)
  DECADAL_OSCILLATION_PERIOD_YR: 22,
};

// ---------------------------------------------------------------------------
// STRESS EVENT TYPES
// ---------------------------------------------------------------------------

export const STRESS_EVENTS = {
  DROUGHT:        'drought',
  LIGHTNING:      'lightning',
  FUNGAL_BLIGHT:  'fungal_blight',
  CROWN_SHEAR:    'crown_shear',
  ROOT_DAMAGE:    'root_damage',
  LATE_FROST:     'late_frost',
  INSECT_OUTBREAK:'insect_outbreak',
};

// ---------------------------------------------------------------------------
// PER-YEAR CLIMATE RECORD TYPE
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} YearClimate
 * @property {number} year               — simulation year (1-indexed)
 * @property {number} precipMM           — total annual precipitation, mm
 * @property {number} tempMeanC          — mean annual temperature, °C
 * @property {number} tempMinC           — absolute minimum temperature, °C
 * @property {number} tempMaxC           — absolute maximum temperature, °C
 * @property {number} solarMJ_m2         — annual total solar irradiance, MJ/m²
 * @property {number[]} windVec          — prevailing wind vector [x, z] normalised
 * @property {number} windMeanMS         — mean annual wind speed at 2m, m/s
 * @property {number} windMaxMS          — annual maximum gust speed, m/s
 * @property {number} frostDays          — number of frost days (Tmin < 0°C)
 * @property {number} gdd                — growing degree days (base 5°C)
 * @property {number} stressIndex        — composite stress scalar [0..1], 0 = ideal
 * @property {StressEvent[]} events      — injected stress events this year
 */

/**
 * @typedef {Object} StressEvent
 * @property {string} type      — from STRESS_EVENTS
 * @property {number} severity  — [0..1]
 * @property {string} [note]    — human-readable description
 */

// ---------------------------------------------------------------------------
// VALUE NOISE — lightweight 1D/2D smooth noise (no external dependency)
// Uses a permutation table seeded by the tree's RNG.
// References: Perlin (1985), and Gustavson, "Simplex noise demystified" (2005)
// ---------------------------------------------------------------------------

class ValueNoise {
  constructor(rng) {
    // Build a 512-entry permutation table
    const perm = new Uint8Array(256);
    for (let i = 0; i < 256; i++) perm[i] = i;
    // Fisher-Yates shuffle
    for (let i = 255; i > 0; i--) {
      const j = rng.nextInt(0, i);
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    this._perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this._perm[i] = perm[i & 255];
  }

  /** Smooth interpolation (Ken Perlin's fade function: 6t^5−15t^4+10t^3) */
  _fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

  _lerp(a, b, t) { return a + t * (b - a); }

  /** 1D gradient noise in [-1, 1] */
  _grad1(hash, x) {
    return (hash & 1) ? x : -x;
  }

  /** 1D Perlin noise, input can be any real */
  noise1(x) {
    const X = Math.floor(x) & 255;
    const xf = x - Math.floor(x);
    const u = this._fade(xf);
    const a = this._perm[X];
    const b = this._perm[X + 1];
    return this._lerp(this._grad1(a, xf), this._grad1(b, xf - 1), u);
  }

  /** Fractional Brownian Motion — octave-layered noise */
  fbm(x, octaves, lacunarity, persistence) {
    let v = 0, amp = 1, freq = 1, maxAmp = 0;
    for (let i = 0; i < octaves; i++) {
      v += this.noise1(x * freq) * amp;
      maxAmp += amp;
      amp *= persistence;
      freq *= lacunarity;
    }
    return v / maxAmp; // normalise to [-1, 1]
  }
}

// ---------------------------------------------------------------------------
// ClimateEngine
// ---------------------------------------------------------------------------

export class ClimateEngine {
  /**
   * @param {Object} config
   * @param {number}   config.seed           — PRNG seed (integer)
   * @param {number}   config.latitude_deg   — site latitude, °N (affects photoperiod & solar)
   * @param {number}   config.meanRainfallMM — 30-year normal annual precipitation, mm
   * @param {number}   config.meanTempC      — 30-year normal mean temperature, °C
   * @param {number}   config.soilRichness   — [0..1] affects stress index magnitude
   * @param {number[]} config.windDir        — prevailing wind direction unit vector [x, z]
   * @param {number}   config.windSpeedMS    — mean annual wind speed at 2m, m/s
   * @param {number}   config.maxYears       — pre-generate this many years
   */
  constructor(config) {
    this._config = {
      seed: 12345,
      latitude_deg: 45,
      meanRainfallMM: 700,
      meanTempC: 10,
      soilRichness: 0.6,
      windDir: [1, 0],
      windSpeedMS: CLIMATE_CONSTANTS.WIND_BASE_MS,
      maxYears: 500,
      ...config,
    };

    this._rng = new Xoshiro256(this._config.seed);
    this._noise = new ValueNoise(this._rng);

    /** @type {Map<number, YearClimate>} */
    this._records = new Map();

    /** @type {Map<number, StressEvent[]>} */
    this._injectedEvents = new Map();

    // Pre-generate the full climate history
    this._generate(this._config.maxYears);
  }

  // ---------------------------------------------------------------------------
  // PUBLIC API
  // ---------------------------------------------------------------------------

  /**
   * Get the climate record for a specific year (1-indexed).
   * @param {number} year
   * @returns {YearClimate}
   */
  getYear(year) {
    const rec = this._records.get(year);
    if (!rec) throw new RangeError(`Year ${year} out of range (1–${this._config.maxYears})`);
    return rec;
  }

  /**
   * Get a slice of annual records.
   * @param {number} fromYear
   * @param {number} toYear
   * @returns {YearClimate[]}
   */
  getRange(fromYear, toYear) {
    const out = [];
    for (let y = fromYear; y <= toYear; y++) out.push(this.getYear(y));
    return out;
  }

  /**
   * Inject a stress event into the climate record.
   * Mutates the immutable record by appending to its events array.
   * @param {number} year
   * @param {string} type — from STRESS_EVENTS
   * @param {number} severity — [0..1]
   * @param {string} [note]
   */
  injectStress(year, type, severity, note = '') {
    const rec = this.getYear(year);
    const event = { type, severity, note };
    rec.events.push(event);

    // Recompute composite stress index
    rec.stressIndex = this._computeStressIndex(rec);

    // Store for serialization
    if (!this._injectedEvents.has(year)) this._injectedEvents.set(year, []);
    this._injectedEvents.get(year).push(event);
  }

  /**
   * Compute photoperiod (day length) for a given day-of-year and latitude.
   * Uses the Spencer (1971) solar declination formula.
   * Reference: Spencer, J.W. "Fourier series representation of the position of the sun"
   *            Search 2(5):172 (1971)
   * @param {number} doy  — day of year [1..365]
   * @param {number} [lat_deg] — latitude in degrees; defaults to config
   * @returns {number} day length in hours
   */
  computeDayLength(doy, lat_deg = this._config.latitude_deg) {
    const phi = lat_deg * Math.PI / 180;
    // Solar declination (radians)
    const B = (2 * Math.PI / 365) * (doy - 1);
    const decl = 0.006918 - 0.399912 * Math.cos(B) + 0.070257 * Math.sin(B)
               - 0.006758 * Math.cos(2*B) + 0.000907 * Math.sin(2*B)
               - 0.002697 * Math.cos(3*B) + 0.00148  * Math.sin(3*B);
    // Hour angle of sunrise
    const cosH = -Math.tan(phi) * Math.tan(decl);
    if (cosH >= 1) return 0;   // polar night
    if (cosH <= -1) return 24; // midnight sun
    const H = Math.acos(cosH);
    return (2 * H * 180 / Math.PI) / 15; // convert to hours
  }

  /**
   * Compute maximum night length during the autumn season (Jul–Nov) for a year.
   * Used by PhenologySystem for senescence trigger.
   * @param {number} [lat_deg]
   * @returns {number} maximum night length in hours
   */
  computeMaxNightLength(lat_deg = this._config.latitude_deg) {
    // The longest night in the year is around the winter solstice (~doy 355)
    // But senescence is triggered by the first night exceeding the threshold,
    // which occurs in late summer/autumn
    let maxNight = 0;
    for (let doy = 180; doy <= 330; doy++) {
      const dayLen = this.computeDayLength(doy, lat_deg);
      const nightLen = 24 - dayLen;
      if (nightLen > maxNight) maxNight = nightLen;
    }
    return maxNight;
  }

  /**
   * Get the day-of-year when night length first exceeds threshold (senescence trigger).
   * @param {number} threshold_h — night length threshold, hours
   * @param {number} [lat_deg]
   * @returns {number} day of year [1..365], or 999 if never exceeded
   */
  senescenceDOY(threshold_h, lat_deg = this._config.latitude_deg) {
    for (let doy = 180; doy <= 365; doy++) {
      const nightLen = 24 - this.computeDayLength(doy, lat_deg);
      if (nightLen >= threshold_h) return doy;
    }
    return 999; // evergreen — never triggered
  }

  /**
   * Serialize all records + injected events for snapshot/restore.
   * @returns {Object}
   */
  serialize() {
    const records = {};
    for (const [year, rec] of this._records) records[year] = rec;
    const injected = {};
    for (const [year, evts] of this._injectedEvents) injected[year] = evts;
    return { config: this._config, records, injected };
  }

  // ---------------------------------------------------------------------------
  // GENERATION — private
  // ---------------------------------------------------------------------------

  _generate(maxYears) {
    const C = CLIMATE_CONSTANTS;
    const cfg = this._config;

    // Separate RNG streams per variable to avoid correlation artifacts
    const precipRng = new Xoshiro256(BigInt(cfg.seed) ^ 0xAABBCCDDn);
    const tempRng   = new Xoshiro256(BigInt(cfg.seed) ^ 0x11223344n);
    const solarRng  = new Xoshiro256(BigInt(cfg.seed) ^ 0xDEADBEEFn);
    const windRng   = new Xoshiro256(BigInt(cfg.seed) ^ 0xFACEBADDn);
    const frostRng  = new Xoshiro256(BigInt(cfg.seed) ^ 0xC0FFEEn);

    const precipNoise = new ValueNoise(precipRng);
    const tempNoise   = new ValueNoise(tempRng);

    // 30-year running mean precip (for drought detection)
    const precipHistory = [];

    for (let year = 1; year <= maxYears; year++) {
      // --- PRECIPITATION ---
      // FBM noise drives multi-decade variation; white noise adds interannual scatter
      const precipFBM = precipNoise.fbm(
        year / 30,  // time axis — period ~30 years for lowest octave
        C.PRECIP_OCTAVES, C.PRECIP_LACUNARITY, C.PRECIP_PERSISTENCE
      );
      // Multi-decadal oscillation (PDO analog)
      const mdo = 0.15 * Math.sin(2 * Math.PI * year / C.DECADAL_OSCILLATION_PERIOD_YR);
      const precipAnom = precipFBM * C.PRECIP_VARIABILITY_CV + mdo;
      const precipMM = Math.max(10, cfg.meanRainfallMM * (1 + precipAnom));
      precipHistory.push(precipMM);

      // --- TEMPERATURE ---
      const tempFBM = tempNoise.fbm(year / 20, C.TEMP_OCTAVES, C.TEMP_LACUNARITY, C.TEMP_PERSISTENCE);
      const tempC = cfg.meanTempC + tempFBM * C.TEMP_VARIABILITY_STD_C;
      // Daily range: colder years tend to have larger diurnal ranges
      const tempRange = 8 + 4 * (1 - precipMM / (cfg.meanRainfallMM + 1));
      const tempMinC = tempC - tempRange / 2 - Math.abs(tempRng.nextGaussian(0, 2));
      const tempMaxC = tempC + tempRange / 2 + Math.abs(tempRng.nextGaussian(0, 1.5));

      // --- SOLAR ---
      const solarBase = this._annualSolarMJ(cfg.latitude_deg);
      const solarAnom = solarRng.nextGaussian(0, C.SOLAR_VARIABILITY_FRAC);
      const solarMJ = solarBase * (1 + solarAnom);

      // --- WIND ---
      const windMean = cfg.windSpeedMS * (1 + windRng.nextGaussian(0, 0.15));
      const windMax  = windMean * C.WIND_GUST_MULTIPLIER * (1 + windRng.nextFloat() * 0.5);
      // Wind direction slight annual variation
      const windAngleBase = Math.atan2(cfg.windDir[1], cfg.windDir[0]);
      const windAngle = windAngleBase + windRng.nextGaussian(0, 0.2); // ±~11° std
      const windVec = [Math.cos(windAngle), Math.sin(windAngle)];

      // --- FROST DAYS ---
      const baseFrost = C.FROST_BASE_DAYS_PER_YEAR * (1 - (cfg.latitude_deg - 45) / 90);
      const frostDays = Math.max(0, Math.round(
        baseFrost + frostRng.nextGaussian(0, 12) - 4 * (tempC - cfg.meanTempC)
      ));

      // --- GROWING DEGREE DAYS (base 5°C) ---
      // Approximation: GDD ≈ max(0, Tmean - Tbase) × growing_season_days
      // Growing season ≈ days where Tmean > Tbase
      const BASE_TEMP_C = 5; // base temperature for GDD accumulation in deciduous species, °C
      const growingSeasonDays = Math.max(0, 365 - frostDays * 1.5);
      const gdd = Math.max(0, (tempC - BASE_TEMP_C) * growingSeasonDays);

      // --- STRESS INDEX ---
      const rec = {
        year,
        precipMM,
        tempMeanC: tempC,
        tempMinC,
        tempMaxC,
        solarMJ_m2: solarMJ,
        windVec,
        windMeanMS: windMean,
        windMaxMS: windMax,
        frostDays,
        gdd,
        stressIndex: 0,  // computed below
        events: [],
      };

      rec.stressIndex = this._computeStressIndex(rec, precipHistory);
      this._records.set(year, rec);
    }
  }

  /**
   * Estimate annual total solar radiation for a latitude using Allen et al. (1998) FAO-56.
   * @param {number} lat_deg
   * @returns {number} MJ/m²/year
   */
  _annualSolarMJ(lat_deg) {
    let total = 0;
    for (let doy = 1; doy <= 365; doy++) {
      const B = (2 * Math.PI / 365) * (doy - 1);
      const dr = 1 + 0.033 * Math.cos(B); // inverse relative distance earth-sun
      const decl = 0.409 * Math.sin(B - 1.39); // solar declination, rad
      const phi = lat_deg * Math.PI / 180;
      const cosH = -Math.tan(phi) * Math.tan(decl);
      const ws = (cosH >= 1) ? 0 : (cosH <= -1) ? Math.PI : Math.acos(cosH);
      // Extraterrestrial radiation MJ/m²/day (Allen et al. Eq.21)
      const Ra = (24 * 60 / Math.PI) * 0.0820 * dr *
        (ws * Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.sin(ws));
      total += Ra * 0.75; // approximate clear-sky fraction
    }
    return total;
  }

  /**
   * Composite stress index: 0 = ideal growing conditions, 1 = maximum stress.
   */
  _computeStressIndex(rec, precipHistory = null) {
    const cfg = this._config;
    let stress = 0;
    let components = 0;

    // Drought stress
    const precipFrac = rec.precipMM / cfg.meanRainfallMM;
    if (precipFrac < 1) {
      stress += Math.max(0, 1 - precipFrac);
      components++;
    }

    // Frost stress
    const normalFrost = CLIMATE_CONSTANTS.FROST_BASE_DAYS_PER_YEAR;
    if (rec.frostDays > normalFrost) {
      stress += Math.min(1, (rec.frostDays - normalFrost) / normalFrost);
      components++;
    }

    // Temperature extreme stress
    const tempAnomaly = Math.abs(rec.tempMeanC - cfg.meanTempC) / 5;
    stress += Math.min(1, tempAnomaly);
    components++;

    // Injected event stress
    for (const ev of rec.events) {
      stress += ev.severity * 0.8;
      components++;
    }

    // Soil richness reduces effective stress
    const soilMitigaton = cfg.soilRichness * 0.3;

    return components > 0
      ? Math.min(1, Math.max(0, (stress / components) - soilMitigaton))
      : 0;
  }
}
