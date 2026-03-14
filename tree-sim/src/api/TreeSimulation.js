/**
 * MODULE 10 — src/api/TreeSimulation.js
 *
 * External integration interface for the procedural tree simulation.
 * Designed to be embedded in a larger biological lifeform simulation platform.
 *
 * Supports both headed (with WebGL renderer) and headless (worker-only) operation.
 * All public methods are fully JSDoc'd for downstream consumers.
 *
 * @example — Headed use:
 *   const canvas = document.getElementById('tree-canvas');
 *   const sim = TreeSimulation.create(
 *     TreeGenome.fromSpecies('coast_live_oak'),
 *     { latitude_deg: 37, meanRainfallMM: 600 }
 *   );
 *   await sim.attachRenderer(canvas);
 *   await sim.stepYear(50);
 *   console.log(sim.getStats());
 *
 * @example — Headless use (population level):
 *   const sim = TreeSimulation.create(genome, config);
 *   await sim.init();
 *   await sim.stepYear(200);
 *   const snapshot = sim.getState();
 */

import { TreeGenome, SPECIES_PRESETS } from '../core/TreeGenome.js';
import { STRESS_EVENTS } from '../simulation/ClimateEngine.js';

// ---------------------------------------------------------------------------
// TreeSimulation
// ---------------------------------------------------------------------------

export class TreeSimulation {
  /**
   * @private — use TreeSimulation.create() instead
   */
  constructor(genome, climateConfig, seed) {
    this._genome = genome;
    this._climateConfig = climateConfig;
    this._seed = seed ?? Date.now();
    this._worker = null;
    this._renderer = null;
    this._stats = null;
    this._phenoState = null;
    this._currentYear = 0;
    this._pendingCallbacks = new Map(); // messageId → {resolve, reject}
    this._msgId = 0;
    this._initialized = false;
    this._listeners = new Map(); // eventName → Set<handler>
  }

  // ---------------------------------------------------------------------------
  // FACTORY
  // ---------------------------------------------------------------------------

  /**
   * Create a new TreeSimulation instance.
   * Call init() or attachRenderer() before calling any simulation methods.
   *
   * @param {TreeGenome} genome         — heritable traits (use TreeGenome.fromSpecies())
   * @param {Object}     climateConfig  — see ClimateEngine constructor for full schema
   * @param {Object}     [opts]
   * @param {number}     [opts.seed]    — PRNG seed (omit for random)
   * @returns {TreeSimulation}
   */
  static create(genome, climateConfig = {}, opts = {}) {
    return new TreeSimulation(genome, climateConfig, opts.seed);
  }

  /**
   * Convenience: create from a named species preset.
   * @param {string} speciesId — one of: 'coast_live_oak' | 'coast_redwood' |
   *                             'weeping_willow' | 'japanese_cherry' | 'scots_pine'
   * @param {Object} climateConfig
   * @param {Object} [opts]
   * @returns {TreeSimulation}
   */
  static createFromSpecies(speciesId, climateConfig = {}, opts = {}) {
    const genome = TreeGenome.fromSpecies(speciesId);
    return new TreeSimulation(genome, climateConfig, opts.seed);
  }

  /**
   * List available species IDs.
   * @returns {string[]}
   */
  static getAvailableSpecies() {
    return Object.keys(SPECIES_PRESETS);
  }

  /**
   * List available stress event types.
   * @returns {string[]}
   */
  static getStressEventTypes() {
    return Object.values(STRESS_EVENTS);
  }

  // ---------------------------------------------------------------------------
  // INITIALIZATION
  // ---------------------------------------------------------------------------

  /**
   * Initialize the simulation engine (headless — no renderer).
   * Required before calling stepYear() in headless mode.
   * @returns {Promise<void>}
   */
  async init() {
    if (this._initialized) return;
    await this._initWorker();
    this._initialized = true;
  }

  /**
   * Attach a WebGL renderer to this simulation.
   * Also initializes the worker engine.
   * Optional — simulation runs headlessly without a canvas.
   *
   * @param {HTMLCanvasElement} canvas
   * @returns {Promise<void>}
   */
  async attachRenderer(canvas) {
    // Dynamic imports to avoid loading GL code in headless environments
    const [{ Renderer }, { ParticleSystem }] = await Promise.all([
      import('../rendering/Renderer.js'),
      import('../rendering/ParticleSystem.js'),
    ]);

    // Particle system needs shader source strings
    const [updateSrc, renderVertSrc, renderFragSrc] = await Promise.all([
      fetch(new URL('../shaders/particle_update.vert', import.meta.url)).then(r => r.text()),
      fetch(new URL('../shaders/particle_render.vert', import.meta.url)).then(r => r.text()),
      fetch(new URL('../shaders/particle_render.frag', import.meta.url)).then(r => r.text()),
    ]).catch(() => ['', '', '']); // silently skip if fetch fails in Vite dev

    const gl = canvas.getContext('webgl2');
    let particles = null;
    if (gl && updateSrc) {
      try {
        particles = new ParticleSystem(gl, updateSrc, renderVertSrc, renderFragSrc);
      } catch (e) {
        console.warn('ParticleSystem init failed:', e.message);
      }
    }

    this._renderer = new Renderer(canvas, particles);
    this._particles = particles;
    this._renderer.setLatitude(this._climateConfig.latitude_deg ?? 45);

    if (!this._initialized) {
      await this._initWorker();
      this._initialized = true;
    }
  }

  // ---------------------------------------------------------------------------
  // SIMULATION CONTROL
  // ---------------------------------------------------------------------------

  /**
   * Advance simulation by n years.
   * Geometry is automatically rebuilt and uploaded to GPU if renderer is attached.
   *
   * @param {number} [n=1] — number of years to advance
   * @returns {Promise<SimStats>} — stats snapshot after advancement
   */
  async stepYear(n = 1) {
    if (!this._initialized) await this.init();
    const result = await this._sendMessage('STEP', { years: n });
    this._applyStepResult(result.payload);
    this._currentYear = result.payload.stats.year;
    this._emit('step', result.payload.stats);
    return result.payload.stats;
  }

  /**
   * Inject a stress event into a specific year's climate record.
   * Takes effect immediately if the year has already been simulated —
   * morphological consequences appear in subsequent stepYear() calls.
   *
   * @param {number} year     — simulation year (1-indexed)
   * @param {string} type     — from TreeSimulation.getStressEventTypes()
   * @param {number} severity — [0..1] event intensity
   * @param {string} [note]   — optional human-readable description
   * @returns {Promise<void>}
   */
  async injectStress(year, type, severity, note = '') {
    if (!this._initialized) await this.init();
    await this._sendMessage('INJECT_STRESS', { year, type, severity, note });
    this._emit('stress', { year, type, severity });
  }

  /**
   * Set the simulation's current day-of-year (for phenology display).
   * Does not advance the year counter.
   *
   * @param {number} doy        — day of year [1..365]
   * @param {number} [timeOfDay=0.5] — fraction of day [0..1]
   * @returns {Promise<void>}
   */
  async setDayOfYear(doy, timeOfDay = 0.5) {
    if (!this._initialized) await this.init();
    const result = await this._sendMessage('SET_DOY', { doy, timeOfDay });
    if (this._renderer) {
      this._renderer.setDayOfYear(doy);
      // Upload new leaf geometry
      const p = result.payload;
      this._renderer.uploadLeafGeometry(p.leafMeshGeo, p.leafInstGeo);
    }
    this._phenoState = result.payload.phenoState;
    this._emit('doy', { doy, phenoState: this._phenoState });
  }

  /**
   * Scrub to a specific simulation year.
   * Only forward movement is supported (backward requires full reset).
   *
   * @param {number} year
   * @param {number} [doy=172]
   * @returns {Promise<SimStats>}
   */
  async seekToYear(year, doy = 172) {
    if (!this._initialized) await this.init();
    const result = await this._sendMessage('SET_YEAR', { year, doy });
    this._applyStepResult(result.payload);
    this._currentYear = result.payload.stats.year;
    return result.payload.stats;
  }

  // ---------------------------------------------------------------------------
  // STATE
  // ---------------------------------------------------------------------------

  /**
   * Get a serializable snapshot of the full simulation state.
   * Can be stored and used for save/restore.
   *
   * @returns {Promise<Object>} — full snapshot object
   */
  async getState() {
    if (!this._initialized) await this.init();
    const result = await this._sendMessage('GET_STATE', {});
    return result.payload;
  }

  /**
   * Get the current genome as a plain JSON-serializable object.
   * @returns {Promise<Object>}
   */
  async exportGenome() {
    if (!this._initialized) await this.init();
    const result = await this._sendMessage('EXPORT_GENOME', {});
    return result.payload.json;
  }

  /**
   * Get latest simulation statistics (synchronous — returns cached value).
   * Updated automatically after each stepYear().
   *
   * @returns {SimStats|null}
   */
  getStats() {
    return this._stats;
  }

  /**
   * Get the current phenological state (synchronous — returns cached value).
   * @returns {Object|null}
   */
  getPhenologyState() {
    return this._phenoState;
  }

  /**
   * Get the current simulation year.
   * @returns {number}
   */
  get currentYear() { return this._currentYear; }

  // ---------------------------------------------------------------------------
  // RENDERER CONTROLS
  // ---------------------------------------------------------------------------

  /**
   * Enable or disable the trunk cross-section visualization.
   * When enabled, a clip plane slices the trunk to show growth rings.
   *
   * @param {boolean} enabled
   * @param {number}  [height=1.0] — height of clip plane in metres (1.3m = breast height)
   */
  setCrossSectionMode(enabled, height = 1.3) {
    if (this._renderer) {
      this._renderer.setCrossSectionMode(enabled);
      this._renderer.setCrossSectionHeight(height);
    }
  }

  // ---------------------------------------------------------------------------
  // EVENT SYSTEM
  // ---------------------------------------------------------------------------

  /**
   * Subscribe to simulation events.
   * @param {'step'|'stress'|'doy'|'ready'|'error'} event
   * @param {Function} handler
   */
  on(event, handler) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(handler);
    return this; // chainable
  }

  /**
   * Unsubscribe from simulation events.
   * @param {string} event
   * @param {Function} handler
   */
  off(event, handler) {
    this._listeners.get(event)?.delete(handler);
    return this;
  }

  _emit(event, data) {
    this._listeners.get(event)?.forEach(h => h(data));
  }

  // ---------------------------------------------------------------------------
  // CLEANUP
  // ---------------------------------------------------------------------------

  /**
   * Shut down the simulation worker and release all GPU resources.
   */
  dispose() {
    if (this._worker) this._worker.terminate();
    if (this._renderer) this._renderer.dispose();
    this._pendingCallbacks.forEach(({ reject }) =>
      reject(new Error('TreeSimulation disposed'))
    );
    this._pendingCallbacks.clear();
    this._initialized = false;
  }

  // ---------------------------------------------------------------------------
  // INTERNAL
  // ---------------------------------------------------------------------------

  async _initWorker() {
    return new Promise((resolve, reject) => {
      this._worker = new Worker(
        new URL('../workers/SimulationWorker.js', import.meta.url),
        { type: 'module' }
      );

      this._worker.onmessage = (event) => this._handleWorkerMessage(event);
      this._worker.onerror   = (err)   => this._handleWorkerError(err);

      // Register READY callback
      const onReady = () => { resolve(); this.off('ready', onReady); };
      this.on('ready', onReady);

      // Send INIT
      this._worker.postMessage({
        type: 'INIT',
        payload: {
          genomeData:    this._genome.toJSON(),
          climateConfig: this._climateConfig,
          seed:          this._seed,
        },
      });
    });
  }

  _handleWorkerMessage(event) {
    const { type, payload } = event.data;

    switch (type) {
      case 'READY':
        this._emit('ready', {});
        break;

      case 'STEP_COMPLETE':
      case 'STATE':
      case 'GENOME':
      case 'STRESS_INJECTED':
      case 'DOY_UPDATE':
        // Resolve pending promise for this message type
        for (const [id, cb] of this._pendingCallbacks) {
          if (cb.expectedType === type) {
            this._pendingCallbacks.delete(id);
            cb.resolve(event.data);
            break;
          }
        }
        break;

      case 'ERROR':
        this._emit('error', payload);
        // Reject oldest pending callback
        const first = this._pendingCallbacks.values().next().value;
        if (first) {
          first.reject(new Error(payload.message));
          this._pendingCallbacks.delete(this._pendingCallbacks.keys().next().value);
        }
        break;
    }
  }

  _handleWorkerError(err) {
    this._emit('error', { message: err.message });
  }

  _sendMessage(type, payload) {
    return new Promise((resolve, reject) => {
      const id = this._msgId++;
      const expectedType = this._messageTypeToResponse(type);
      this._pendingCallbacks.set(id, { resolve, reject, expectedType });
      this._worker.postMessage({ type, payload });
    });
  }

  _messageTypeToResponse(type) {
    return {
      'STEP':          'STEP_COMPLETE',
      'GET_STATE':     'STATE',
      'EXPORT_GENOME': 'GENOME',
      'INJECT_STRESS': 'STRESS_INJECTED',
      'SET_YEAR':      'STEP_COMPLETE',
      'SET_DOY':       'DOY_UPDATE',
    }[type] ?? 'STEP_COMPLETE';
  }

  _applyStepResult(payload) {
    this._stats = payload.stats;
    this._phenoState = payload.phenoState;

    if (this._renderer) {
      this._renderer.uploadBranchGeometry(payload.branchGeo);
      this._renderer.uploadLeafGeometry(payload.leafMeshGeo, payload.leafInstGeo);
      this._renderer.setDayOfYear(172);
    }

    // Spawn leaf particles if in abscission phase
    if (this._particles && payload.phenoState.abscissionRate > 0.001) {
      const colour = payload.phenoState.leafColour;
      const canopyR = (payload.stats.canopySpreadM ?? 5) / 2;
      const windDir = [0.5, 0.5]; // placeholder
      this._particles.spawn(
        Math.ceil(payload.phenoState.abscissionRate * 30),
        [0, payload.stats.heightM * 0.7, 0],
        canopyR,
        colour,
        3.0,
        windDir,
      );
    }
  }
}

/**
 * @typedef {Object} SimStats
 * @property {number} year          — current simulation year
 * @property {number} dbhCM         — diameter at breast height, cm
 * @property {number} heightM       — total tree height, metres
 * @property {number} canopySpreadM — canopy diameter, metres
 * @property {number} totalLeafAreaM2 — total leaf area, m²
 * @property {number} biomassKg     — estimated dry biomass, kg
 * @property {number} branchCount   — total living branch segments
 * @property {number} lai           — leaf area index (m²/m²)
 * @property {string} phase         — current phenological phase name
 */
