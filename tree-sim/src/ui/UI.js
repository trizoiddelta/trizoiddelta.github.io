/**
 * MODULE 09 — src/ui/UI.js
 *
 * Full control interface:
 *   - Year timeline scrubber (1–500) with playback controls
 *   - Species selector (5 presets)
 *   - Climate parameter panel
 *   - Stress event injector
 *   - Live stats overlay
 *   - Export genome button
 */

import { TreeSimulation } from '../api/TreeSimulation.js';
import { STRESS_EVENTS } from '../simulation/ClimateEngine.js';

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

export class UI {
  /**
   * @param {HTMLElement} container — root element to render UI into
   * @param {HTMLCanvasElement} canvas — WebGL canvas
   */
  constructor(container, canvas) {
    this._container = container;
    this._canvas = canvas;
    this._sim = null;

    // Playback state
    this._playbackActive = false;
    this._playbackSpeed = 1;        // years per second
    this._playbackAccum = 0;        // accumulated time since last step
    this._targetYear = 1;
    this._currentDOY = 172;
    this._animFrame = null;

    this._build();
    this._bindPlayback();
  }

  // ---------------------------------------------------------------------------
  // BUILD UI
  // ---------------------------------------------------------------------------

  _build() {
    this._container.innerHTML = `
      <div id="ui-root">
        <!-- Stats overlay -->
        <div id="stats-overlay">
          <div class="stat-row"><span class="stat-label">Year</span><span id="stat-year">—</span></div>
          <div class="stat-row"><span class="stat-label">DBH</span><span id="stat-dbh">—</span></div>
          <div class="stat-row"><span class="stat-label">Height</span><span id="stat-height">—</span></div>
          <div class="stat-row"><span class="stat-label">Canopy</span><span id="stat-canopy">—</span></div>
          <div class="stat-row"><span class="stat-label">Biomass</span><span id="stat-biomass">—</span></div>
          <div class="stat-row"><span class="stat-label">LAI</span><span id="stat-lai">—</span></div>
          <div class="stat-row"><span class="stat-label">Branches</span><span id="stat-branches">—</span></div>
          <div class="stat-row"><span class="stat-label">Phase</span><span id="stat-phase">—</span></div>
        </div>

        <!-- Control panel -->
        <div id="control-panel">
          <!-- Species -->
          <section class="panel-section">
            <h3>Species</h3>
            <select id="species-select">
              <option value="coast_live_oak">Coast Live Oak (Quercus agrifolia)</option>
              <option value="coast_redwood">Coast Redwood (Sequoia sempervirens)</option>
              <option value="weeping_willow">Weeping Willow (Salix babylonica)</option>
              <option value="japanese_cherry">Japanese Cherry (Prunus serrulata)</option>
              <option value="scots_pine">Scots Pine (Pinus sylvestris)</option>
            </select>
            <button id="btn-init">Initialize Tree</button>
          </section>

          <!-- Timeline -->
          <section class="panel-section">
            <h3>Timeline</h3>
            <div class="slider-row">
              <label>Year: <span id="year-display">1</span></label>
              <input type="range" id="year-slider" min="1" max="500" value="1">
            </div>
            <div class="slider-row">
              <label>Day of Year: <span id="doy-display">172</span></label>
              <input type="range" id="doy-slider" min="1" max="365" value="172">
            </div>
            <div id="playback-controls">
              <button id="btn-play" title="Play">▶</button>
              <button id="btn-pause" title="Pause">⏸</button>
              <button id="btn-step" title="Step 1 year">+1yr</button>
              <button id="btn-step10" title="Step 10 years">+10yr</button>
              <select id="speed-select" title="Playback speed">
                <option value="0.25">0.25×</option>
                <option value="0.5">0.5×</option>
                <option value="1" selected>1×</option>
                <option value="2">2×</option>
                <option value="4">4×</option>
                <option value="8">8×</option>
              </select>
            </div>
          </section>

          <!-- Climate -->
          <section class="panel-section">
            <h3>Climate Parameters</h3>
            <div class="slider-row">
              <label>Soil Richness: <span id="soil-display">0.60</span></label>
              <input type="range" id="soil-slider" min="0" max="1" step="0.01" value="0.60">
            </div>
            <div class="slider-row">
              <label>Annual Rain (mm): <span id="rain-display">700</span></label>
              <input type="range" id="rain-slider" min="100" max="3000" step="10" value="700">
            </div>
            <div class="slider-row">
              <label>Latitude (°N): <span id="lat-display">45</span></label>
              <input type="range" id="lat-slider" min="5" max="70" value="45">
            </div>
            <div class="slider-row">
              <label>Wind Speed (m/s): <span id="wind-display">3.5</span></label>
              <input type="range" id="wind-slider" min="0" max="20" step="0.5" value="3.5">
            </div>
          </section>

          <!-- Stress events -->
          <section class="panel-section">
            <h3>Inject Stress Event</h3>
            <div class="form-row">
              <label>Year</label>
              <input type="number" id="stress-year" value="1" min="1" max="500">
            </div>
            <div class="form-row">
              <label>Event</label>
              <select id="stress-type">
                <option value="drought">Drought</option>
                <option value="lightning">Lightning Strike</option>
                <option value="fungal_blight">Fungal Blight</option>
                <option value="crown_shear">Crown Shear (Wind)</option>
                <option value="root_damage">Root Damage</option>
                <option value="late_frost">Late Frost</option>
                <option value="insect_outbreak">Insect Outbreak</option>
              </select>
            </div>
            <div class="form-row">
              <label>Severity</label>
              <input type="range" id="stress-severity" min="0" max="1" step="0.05" value="0.5">
              <span id="stress-sev-display">0.50</span>
            </div>
            <button id="btn-inject-stress">Inject Event</button>
          </section>

          <!-- Visualization -->
          <section class="panel-section">
            <h3>Visualization</h3>
            <label>
              <input type="checkbox" id="cross-section-toggle"> Cross-section mode
            </label>
            <div class="slider-row" id="cross-section-row" style="display:none">
              <label>Clip height (m): <span id="clip-height-display">1.3</span></label>
              <input type="range" id="clip-height-slider" min="0.1" max="30" step="0.1" value="1.3">
            </div>
          </section>

          <!-- Export -->
          <section class="panel-section">
            <button id="btn-export">⬇ Export Genome JSON</button>
          </section>

          <!-- Error log -->
          <div id="error-log"></div>
        </div>
      </div>
    `;

    this._injectStyles();
    this._bindControls();
  }

  _injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
      #ui-root { font-family: 'Courier New', monospace; font-size: 12px; color: #e0e0c0; }

      #stats-overlay {
        position: fixed; top: 12px; left: 12px;
        background: rgba(0,0,0,0.65); backdrop-filter: blur(4px);
        border: 1px solid rgba(255,255,200,0.2);
        border-radius: 4px; padding: 10px 14px;
        min-width: 180px; pointer-events: none; z-index: 100;
      }
      .stat-row { display: flex; justify-content: space-between; gap: 16px; line-height: 1.7; }
      .stat-label { color: #aaa; }

      #control-panel {
        position: fixed; top: 0; right: 0; bottom: 0;
        width: 280px; background: rgba(10,12,8,0.90);
        backdrop-filter: blur(6px);
        border-left: 1px solid rgba(255,255,200,0.15);
        overflow-y: auto; padding: 12px; z-index: 100;
      }
      .panel-section {
        border-bottom: 1px solid rgba(255,255,255,0.08);
        padding: 10px 0; margin-bottom: 4px;
      }
      .panel-section h3 {
        margin: 0 0 8px; font-size: 11px; text-transform: uppercase;
        letter-spacing: 0.1em; color: #8cba8c;
      }
      .slider-row { display: flex; flex-direction: column; gap: 2px; margin-bottom: 6px; }
      .slider-row label { font-size: 11px; }
      .slider-row input[type=range] { width: 100%; accent-color: #8cba8c; }
      .form-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
      .form-row label { width: 64px; font-size: 11px; color: #aaa; flex-shrink: 0; }
      .form-row select, .form-row input[type=number] {
        flex: 1; background: #1a1e14; color: #e0e0c0;
        border: 1px solid rgba(255,255,255,0.15); border-radius: 3px;
        padding: 3px 6px; font-size: 11px;
      }
      select#species-select {
        width: 100%; background: #1a1e14; color: #e0e0c0;
        border: 1px solid rgba(255,255,255,0.15); border-radius: 3px;
        padding: 4px 6px; margin-bottom: 6px; font-size: 11px;
      }
      button {
        background: #2a3a24; color: #a8d898; border: 1px solid #4a6a3a;
        border-radius: 3px; padding: 5px 10px; cursor: pointer;
        font-size: 11px; font-family: inherit;
        transition: background 0.15s;
      }
      button:hover { background: #3a4e2e; }
      button:active { background: #1e2e1a; }
      #playback-controls { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; }
      #playback-controls button { padding: 4px 8px; }
      #playback-controls select {
        background: #1a1e14; color: #e0e0c0;
        border: 1px solid rgba(255,255,255,0.15); border-radius: 3px;
        padding: 3px 4px; font-size: 11px;
      }
      #btn-init, #btn-inject-stress, #btn-export {
        width: 100%; margin-top: 4px;
      }
      #error-log {
        color: #ff8080; font-size: 10px; padding: 4px;
        white-space: pre-wrap; max-height: 80px; overflow-y: auto;
      }
      input[type=checkbox] { accent-color: #8cba8c; }
    `;
    document.head.appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // BIND CONTROLS
  // ---------------------------------------------------------------------------

  _bindControls() {
    // Init button
    document.getElementById('btn-init').onclick = () => this._initTree();

    // Year slider — seeks on mouseup (not dragging)
    const yearSlider = document.getElementById('year-slider');
    yearSlider.oninput = () => {
      this._targetYear = parseInt(yearSlider.value);
      document.getElementById('year-display').textContent = this._targetYear;
    };
    yearSlider.onchange = () => this._seekYear(this._targetYear);

    // DOY slider
    const doySlider = document.getElementById('doy-slider');
    doySlider.oninput = () => {
      this._currentDOY = parseInt(doySlider.value);
      document.getElementById('doy-display').textContent = this._currentDOY;
      if (this._sim) this._sim.setDayOfYear(this._currentDOY);
    };

    // Climate sliders
    const bindSlider = (id, displayId, decimals = 0) => {
      const el = document.getElementById(id);
      el.oninput = () => {
        document.getElementById(displayId).textContent =
          parseFloat(el.value).toFixed(decimals);
      };
    };
    bindSlider('soil-slider', 'soil-display', 2);
    bindSlider('rain-slider', 'rain-display', 0);
    bindSlider('lat-slider',  'lat-display',  0);
    bindSlider('wind-slider', 'wind-display', 1);

    // Stress severity display
    document.getElementById('stress-severity').oninput = (e) => {
      document.getElementById('stress-sev-display').textContent =
        parseFloat(e.target.value).toFixed(2);
    };

    // Inject stress
    document.getElementById('btn-inject-stress').onclick = () => this._injectStress();

    // Cross-section
    const csToggle = document.getElementById('cross-section-toggle');
    csToggle.onchange = () => {
      const row = document.getElementById('cross-section-row');
      row.style.display = csToggle.checked ? 'block' : 'none';
      if (this._sim) this._sim.setCrossSectionMode(csToggle.checked,
        parseFloat(document.getElementById('clip-height-slider').value));
    };

    document.getElementById('clip-height-slider').oninput = (e) => {
      document.getElementById('clip-height-display').textContent =
        parseFloat(e.target.value).toFixed(1);
      if (this._sim && document.getElementById('cross-section-toggle').checked) {
        this._sim.setCrossSectionMode(true, parseFloat(e.target.value));
      }
    };

    // Speed selector
    document.getElementById('speed-select').onchange = (e) => {
      this._playbackSpeed = parseFloat(e.target.value);
    };

    // Export
    document.getElementById('btn-export').onclick = () => this._exportGenome();
  }

  // ---------------------------------------------------------------------------
  // PLAYBACK
  // ---------------------------------------------------------------------------

  _bindPlayback() {
    document.getElementById('btn-play').onclick  = () => this._startPlayback();
    document.getElementById('btn-pause').onclick = () => this._stopPlayback();
    document.getElementById('btn-step').onclick  = () => this._stepYears(1);
    document.getElementById('btn-step10').onclick= () => this._stepYears(10);
  }

  _startPlayback() {
    this._playbackActive = true;
    let lastTime = performance.now();

    const tick = (now) => {
      if (!this._playbackActive || !this._sim) return;

      const dt = (now - lastTime) / 1000;
      lastTime = now;
      this._playbackAccum += dt * this._playbackSpeed;

      if (this._playbackAccum >= 1) {
        const years = Math.floor(this._playbackAccum);
        this._playbackAccum -= years;
        const targetYear = Math.min(500, this._currentSimYear + years);
        if (targetYear <= 500) this._stepYears(years);
        else this._stopPlayback();
      }
      this._animFrame = requestAnimationFrame(tick);
    };
    this._animFrame = requestAnimationFrame(tick);
  }

  _stopPlayback() {
    this._playbackActive = false;
    if (this._animFrame) {
      cancelAnimationFrame(this._animFrame);
      this._animFrame = null;
    }
  }

  async _stepYears(n) {
    if (!this._sim) return;
    try {
      const stats = await this._sim.stepYear(n);
      this._updateStatsDisplay(stats);
      this._currentSimYear = stats.year;
      // Sync slider
      document.getElementById('year-slider').value = stats.year;
      document.getElementById('year-display').textContent = stats.year;
    } catch (e) {
      this._logError(e.message);
    }
  }

  async _seekYear(year) {
    if (!this._sim) return;
    try {
      const stats = await this._sim.seekToYear(year, this._currentDOY);
      this._updateStatsDisplay(stats);
      this._currentSimYear = stats.year;
    } catch (e) {
      this._logError(e.message);
    }
  }

  // ---------------------------------------------------------------------------
  // TREE INITIALIZATION
  // ---------------------------------------------------------------------------

  async _initTree() {
    this._stopPlayback();

    const speciesId = document.getElementById('species-select').value;
    const climateConfig = {
      soilRichness:   parseFloat(document.getElementById('soil-slider').value),
      meanRainfallMM: parseFloat(document.getElementById('rain-slider').value),
      latitude_deg:   parseFloat(document.getElementById('lat-slider').value),
      windSpeedMS:    parseFloat(document.getElementById('wind-slider').value),
      meanTempC:      10,
      windDir:        [1, 0],
    };

    // Dispose old sim
    if (this._sim) this._sim.dispose();

    try {
      this._sim = TreeSimulation.createFromSpecies(speciesId, climateConfig, {
        seed: Math.floor(Math.random() * 1e9),
      });

      this._sim.on('error', (e) => this._logError(e.message));

      await this._sim.attachRenderer(this._canvas);
      this._currentSimYear = 0;

      // Auto-step to year 1 to show sapling
      const stats = await this._sim.stepYear(1);
      this._updateStatsDisplay(stats);
      this._currentSimYear = 1;

      document.getElementById('year-slider').value = 1;
      document.getElementById('year-display').textContent = '1';
      document.getElementById('stress-year').value = 1;

    } catch (e) {
      this._logError(e.message);
      console.error(e);
    }
  }

  // ---------------------------------------------------------------------------
  // STRESS INJECTION
  // ---------------------------------------------------------------------------

  async _injectStress() {
    if (!this._sim) {
      this._logError('Initialize a tree first.');
      return;
    }
    const year     = parseInt(document.getElementById('stress-year').value);
    const type     = document.getElementById('stress-type').value;
    const severity = parseFloat(document.getElementById('stress-severity').value);

    try {
      await this._sim.injectStress(year, type, severity);
      // Show brief confirmation
      const btn = document.getElementById('btn-inject-stress');
      const orig = btn.textContent;
      btn.textContent = '✓ Injected';
      setTimeout(() => { btn.textContent = orig; }, 1200);
    } catch (e) {
      this._logError(e.message);
    }
  }

  // ---------------------------------------------------------------------------
  // EXPORT
  // ---------------------------------------------------------------------------

  async _exportGenome() {
    if (!this._sim) {
      this._logError('No simulation running.');
      return;
    }
    const genome = await this._sim.exportGenome();
    const blob = new Blob([JSON.stringify(genome, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tree-genome-${genome.speciesId}-yr${this._currentSimYear}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ---------------------------------------------------------------------------
  // STATS DISPLAY
  // ---------------------------------------------------------------------------

  _updateStatsDisplay(stats) {
    if (!stats) return;
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set('stat-year',     stats.year);
    set('stat-dbh',      `${stats.dbhCM?.toFixed(1)} cm`);
    set('stat-height',   `${stats.heightM?.toFixed(1)} m`);
    set('stat-canopy',   `${stats.canopySpreadM?.toFixed(1)} m`);
    set('stat-biomass',  `${stats.biomassKg?.toFixed(0)} kg`);
    set('stat-lai',      stats.lai?.toFixed(2));
    set('stat-branches', stats.branchCount?.toLocaleString());
    set('stat-phase',    stats.phase ?? '—');
  }

  _logError(msg) {
    const el = document.getElementById('error-log');
    if (!el) return;
    el.textContent += `[ERR] ${msg}\n`;
    el.scrollTop = el.scrollHeight;
  }
}
