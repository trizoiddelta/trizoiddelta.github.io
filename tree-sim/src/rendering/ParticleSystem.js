/**
 * MODULE 06 — src/rendering/ParticleSystem.js
 *
 * GPU-accelerated falling leaf physics via WebGL 2.0 transform feedback.
 * Zero CPU-side particle integration — all physics runs on the GPU.
 *
 * Per-particle state (ping-pong between two VAOs):
 *   position (vec3), velocity (vec3), angularVelocity (vec3),
 *   orientation (vec4 quaternion), shapeIndex (float), colour (vec3),
 *   age (float), settled (float)
 *
 * Total: 20 floats = 80 bytes per particle
 *
 * References:
 *   - Pesavento, U. & Wang, Z.J. "Falling paper: Navier-Stokes solutions,
 *     model of fluid forces, and center of mass elevation" PRL 93:144501 (2004)
 *   - Andersen, A. et al. "Analysis of transitions between fluttering, tumbling,
 *     and steady descent of falling cards" Journal of Fluid Mechanics 541:91 (2005)
 *   - GPU transform feedback: OpenGL ES 3.0 specification §11.1
 *
 * Leaf litter: settled particles accumulate on ground cells.
 * Composting: per-cell litter depth decreases over years, feeding soil nutrients.
 */

import { loadShader, createProgram } from './ShaderUtils.js';

// ---------------------------------------------------------------------------
// CONSTANTS
// ---------------------------------------------------------------------------

const PARTICLE_CONSTANTS = {
  MAX_PARTICLES: 5000,         // maximum simultaneous falling leaves
  FLOATS_PER_PARTICLE: 20,     // see struct above
  GRAVITY: 9.81,               // m/s² gravitational acceleration
  GROUND_Y: 0.0,               // ground plane Y coordinate (metres)

  // Ground litter grid
  LITTER_GRID_RES: 32,         // 32×32 cells covering ±15m around tree base
  LITTER_GRID_SIZE: 30,        // total grid size in metres

  // Composting rate: fraction of litter decomposed per simulated year
  // Reference: Heal et al. (1997) "Plant litter quality and decomposition"
  COMPOST_RATE_PER_YEAR: 0.35,
};

// Particle struct layout (float offsets within FLOATS_PER_PARTICLE)
const POFF = {
  POS:     0,   // vec3 [0..2]
  VEL:     3,   // vec3 [3..5]
  ANG_VEL: 6,   // vec3 [6..8]
  ORIENT:  9,   // vec4 [9..12]
  SHAPE:   13,  // float
  COLOUR:  14,  // vec3 [14..16]
  AGE:     17,  // float
  SETTLED: 18,  // float
  _PAD:    19,  // padding
};

// ---------------------------------------------------------------------------
// ParticleSystem
// ---------------------------------------------------------------------------

export class ParticleSystem {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {string} updateVertSrc  — GLSL source for particle_update.vert
   * @param {string} renderVertSrc  — GLSL source for particle_render.vert
   * @param {string} renderFragSrc  — GLSL source for particle_render.frag
   */
  constructor(gl, updateVertSrc, renderVertSrc, renderFragSrc) {
    this._gl = gl;
    this._activeCount = 0;
    this._pingPong = 0; // 0 or 1 — which buffer is current

    // Ground litter grid: Float32Array of depth values
    const G = PARTICLE_CONSTANTS.LITTER_GRID_RES;
    this._litterGrid = new Float32Array(G * G);
    this._soilNutrient = 0.5; // [0..1] — feeds back into GrowthEngine

    // Spawn queue: particles to add next frame
    this._spawnQueue = [];

    this._initGL(updateVertSrc, renderVertSrc, renderFragSrc);
  }

  // ---------------------------------------------------------------------------
  // GL INITIALISATION
  // ---------------------------------------------------------------------------

  _initGL(updateVertSrc, renderVertSrc, renderFragSrc) {
    const gl = this._gl;
    const MAX = PARTICLE_CONSTANTS.MAX_PARTICLES;
    const FLOATS = PARTICLE_CONSTANTS.FLOATS_PER_PARTICLE;

    // --- UPDATE PROGRAM (transform feedback) ---
    // The update shader writes to transform feedback — no fragment stage needed
    this._updateProg = this._createTransformFeedbackProgram(
      updateVertSrc,
      [
        'tf_pos', 'tf_vel', 'tf_angVel', 'tf_orient',
        'tf_shapeIdx', 'tf_colour', 'tf_age', 'tf_settled',
      ]
    );

    // --- RENDER PROGRAM ---
    this._renderProg = createProgram(gl, renderVertSrc, renderFragSrc);

    // --- PING-PONG BUFFERS ---
    // Each "slot" has: a VBO (particle state), a VAO, and a Transform Feedback Object
    this._buffers = [
      this._createParticleBuffer(MAX, FLOATS),
      this._createParticleBuffer(MAX, FLOATS),
    ];

    // Seed initial particle data (inactive — all settled = 1)
    const initData = new Float32Array(MAX * FLOATS);
    for (let i = 0; i < MAX; i++) {
      const base = i * FLOATS;
      initData[base + POFF.POS + 0] = 0;
      initData[base + POFF.POS + 1] = -100; // far below ground — inactive
      initData[base + POFF.POS + 2] = 0;
      initData[base + POFF.ORIENT + 3] = 1;  // identity quaternion w = 1
      initData[base + POFF.SETTLED] = 1.0;
      initData[base + POFF.AGE] = 0.0;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers[0].vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, initData);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers[1].vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, initData);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  _createTransformFeedbackProgram(vertSrc, varyings) {
    const gl = this._gl;
    const vert = loadShader(gl, gl.VERTEX_SHADER, vertSrc);
    // No fragment shader — rasterization disabled via gl.RASTERIZER_DISCARD
    const prog = gl.createProgram();
    gl.attachShader(prog, vert);
    gl.transformFeedbackVaryings(prog, varyings, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Transform feedback program link error: ' + gl.getProgramInfoLog(prog));
    }
    return prog;
  }

  _createParticleBuffer(maxParticles, floatsPerParticle) {
    const gl = this._gl;
    const byteSize = maxParticles * floatsPerParticle * 4; // 4 bytes per float

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, byteSize, gl.DYNAMIC_COPY);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    const tf = gl.createTransformFeedback();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, vbo);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);

    return { vbo, tf };
  }

  // ---------------------------------------------------------------------------
  // PUBLIC API
  // ---------------------------------------------------------------------------

  /**
   * Spawn new falling leaf particles.
   * Called by PhenologySystem when abscission is active.
   * @param {number}   count        — number of particles to spawn
   * @param {number[]} origin       — [x,y,z] spawn origin (canopy centre)
   * @param {number}   canopyRadius — horizontal spread radius
   * @param {{r,g,b}}  colour       — leaf colour
   * @param {number}   windSpeed    — current wind speed m/s
   * @param {number[]} windDir      — [dx, dz] wind direction
   */
  spawn(count, origin, canopyRadius, colour, windSpeed, windDir) {
    for (let i = 0; i < count; i++) {
      // Random position within canopy
      const angle = Math.random() * 2 * Math.PI;
      const r = Math.random() * canopyRadius;
      const height = origin[1] * (0.4 + Math.random() * 0.6);

      // Initial velocity: slight wind-driven lateral + small downward
      const windInfluence = windSpeed * 0.1;
      this._spawnQueue.push({
        pos:    [origin[0] + Math.cos(angle)*r, height, origin[2] + Math.sin(angle)*r],
        vel:    [windDir[0]*windInfluence + (Math.random()-0.5)*0.3,
                 -0.1 - Math.random()*0.2,
                 windDir[1]*windInfluence + (Math.random()-0.5)*0.3],
        angVel: [(Math.random()-0.5)*2, (Math.random()-0.5)*2, (Math.random()-0.5)*2],
        orient: this._randomQuaternion(),
        shape:  Math.floor(Math.random() * 5),
        colour: [colour.r + (Math.random()-0.5)*0.05,
                 colour.g + (Math.random()-0.5)*0.05,
                 colour.b + (Math.random()-0.5)*0.05],
        age:    0,
        settled: 0,
      });
    }
  }

  /**
   * Update all particles (GPU physics step).
   * @param {number} dt       — delta time in seconds
   * @param {number[]} wind   — [dx, dy, dz] wind velocity
   */
  update(dt, wind) {
    const gl = this._gl;
    const MAX = PARTICLE_CONSTANTS.MAX_PARTICLES;

    // Inject queued spawn particles
    if (this._spawnQueue.length > 0) {
      this._injectSpawnParticles();
    }

    if (this._activeCount === 0) return;

    const src = this._buffers[this._pingPong];
    const dst = this._buffers[1 - this._pingPong];

    gl.useProgram(this._updateProg);

    // Set uniforms
    const ug = (name) => gl.getUniformLocation(this._updateProg, name);
    gl.uniform1f(ug('u_dt'), dt);
    gl.uniform3f(ug('u_wind'), wind[0], wind[1], wind[2]);
    gl.uniform1f(ug('u_gravity'), PARTICLE_CONSTANTS.GRAVITY);
    gl.uniform1f(ug('u_groundY'), PARTICLE_CONSTANTS.GROUND_Y);

    // Bind source VBO as input
    gl.bindBuffer(gl.ARRAY_BUFFER, src.vbo);
    this._bindUpdateAttribs();

    // Bind destination as transform feedback output
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, dst.tf);

    // Disable rasterization — physics only
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, this._activeCount);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);

    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // Swap ping-pong
    this._pingPong = 1 - this._pingPong;

    // Update litter grid (CPU-side approximate — settled particles contribute)
    // Full accuracy would require readback; approximate with spawn rate
    this._updateLitterGrid(dt);
  }

  /**
   * Render all particles.
   * @param {Object} uniforms — { view, proj, leafSize, sunDir }
   */
  render(uniforms) {
    const gl = this._gl;
    if (this._activeCount === 0) return;

    const current = this._buffers[this._pingPong];

    gl.useProgram(this._renderProg);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const up = (name) => gl.getUniformLocation(this._renderProg, name);
    gl.uniformMatrix4fv(up('u_view'), false, uniforms.view);
    gl.uniformMatrix4fv(up('u_proj'), false, uniforms.proj);
    gl.uniform1f(up('u_leafSize'), uniforms.leafSize ?? 0.06);

    gl.bindBuffer(gl.ARRAY_BUFFER, current.vbo);
    this._bindRenderAttribs();

    // 4 vertices per particle (quad), using gl_VertexID for corner selection
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, this._activeCount * 4);

    gl.disable(gl.BLEND);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /**
   * Returns the current soil nutrient scalar [0..1].
   * Feeds back into GrowthEngine to modulate growth rates.
   */
  getSoilNutrient() {
    return this._soilNutrient;
  }

  /**
   * Advance the annual composting cycle.
   * Call once per simulated year.
   */
  advanceYear() {
    const rate = PARTICLE_CONSTANTS.COMPOST_RATE_PER_YEAR;
    let totalLitter = 0;

    for (let i = 0; i < this._litterGrid.length; i++) {
      this._litterGrid[i] *= (1 - rate);
      totalLitter += this._litterGrid[i];
    }

    // Soil nutrient is a function of litter depth + baseline
    const maxLitter = PARTICLE_CONSTANTS.LITTER_GRID_RES ** 2 * 0.05; // max 5cm per cell
    this._soilNutrient = Math.min(1, 0.3 + 0.7 * (totalLitter / maxLitter));
  }

  // ---------------------------------------------------------------------------
  // PRIVATE
  // ---------------------------------------------------------------------------

  _injectSpawnParticles() {
    const gl = this._gl;
    const FLOATS = PARTICLE_CONSTANTS.FLOATS_PER_PARTICLE;
    const MAX = PARTICLE_CONSTANTS.MAX_PARTICLES;
    const available = MAX - this._activeCount;
    const toSpawn = Math.min(this._spawnQueue.length, available);

    if (toSpawn === 0) {
      this._spawnQueue = [];
      return;
    }

    const data = new Float32Array(toSpawn * FLOATS);
    for (let i = 0; i < toSpawn; i++) {
      const p = this._spawnQueue[i];
      const b = i * FLOATS;
      data[b + POFF.POS + 0] = p.pos[0];
      data[b + POFF.POS + 1] = p.pos[1];
      data[b + POFF.POS + 2] = p.pos[2];
      data[b + POFF.VEL + 0] = p.vel[0];
      data[b + POFF.VEL + 1] = p.vel[1];
      data[b + POFF.VEL + 2] = p.vel[2];
      data[b + POFF.ANG_VEL + 0] = p.angVel[0];
      data[b + POFF.ANG_VEL + 1] = p.angVel[1];
      data[b + POFF.ANG_VEL + 2] = p.angVel[2];
      data[b + POFF.ORIENT + 0] = p.orient[0];
      data[b + POFF.ORIENT + 1] = p.orient[1];
      data[b + POFF.ORIENT + 2] = p.orient[2];
      data[b + POFF.ORIENT + 3] = p.orient[3];
      data[b + POFF.SHAPE]       = p.shape;
      data[b + POFF.COLOUR + 0]  = p.colour[0];
      data[b + POFF.COLOUR + 1]  = p.colour[1];
      data[b + POFF.COLOUR + 2]  = p.colour[2];
      data[b + POFF.AGE]         = 0;
      data[b + POFF.SETTLED]     = 0;
    }

    // Append to current buffer at activeCount offset
    const byteOffset = this._activeCount * FLOATS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this._buffers[this._pingPong].vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, byteOffset, data);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this._activeCount += toSpawn;
    this._spawnQueue = this._spawnQueue.slice(toSpawn);
  }

  _bindUpdateAttribs() {
    const gl = this._gl;
    const prog = this._updateProg;
    const FLOATS = PARTICLE_CONSTANTS.FLOATS_PER_PARTICLE;
    const STRIDE = FLOATS * 4;

    const loc = (name) => gl.getAttribLocation(prog, name);
    const enableF = (name, size, offset) => {
      const l = loc(name);
      if (l < 0) return;
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, STRIDE, offset * 4);
    };

    enableF('a_pos',     3, POFF.POS);
    enableF('a_vel',     3, POFF.VEL);
    enableF('a_angVel',  3, POFF.ANG_VEL);
    enableF('a_orient',  4, POFF.ORIENT);
    enableF('a_shapeIdx',1, POFF.SHAPE);
    enableF('a_colour',  3, POFF.COLOUR);
    enableF('a_age',     1, POFF.AGE);
    enableF('a_settled', 1, POFF.SETTLED);
  }

  _bindRenderAttribs() {
    const gl = this._gl;
    const prog = this._renderProg;
    const FLOATS = PARTICLE_CONSTANTS.FLOATS_PER_PARTICLE;
    const STRIDE = FLOATS * 4;

    const loc = (name) => gl.getAttribLocation(prog, name);
    const enableF = (name, size, offset) => {
      const l = loc(name);
      if (l < 0) return;
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, STRIDE, offset * 4);
      gl.vertexAttribDivisor(l, 1); // one per particle instance
    };

    enableF('a_pos',     3, POFF.POS);
    enableF('a_orient',  4, POFF.ORIENT);
    enableF('a_colour',  3, POFF.COLOUR);
    enableF('a_shapeIdx',1, POFF.SHAPE);
    enableF('a_settled', 1, POFF.SETTLED);
  }

  _updateLitterGrid(dt) {
    // Approximate: each active non-settled particle contributes to nearest cell
    // Full precision requires GPU readback (too slow) — we use spawn-rate approximation
    const G = PARTICLE_CONSTANTS.LITTER_GRID_RES;
    const SIZE = PARTICLE_CONSTANTS.LITTER_GRID_SIZE;
    const cellSize = SIZE / G;

    // Settled particles add litter at grid centre (approximation)
    // Real implementation would read back positions via fence sync
    // For now: increment grid centre by a small amount proportional to settled rate
    const cx = Math.floor(G / 2), cy = Math.floor(G / 2);
    const settleRate = 0.001 * dt;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const gx = Math.min(G-1, Math.max(0, cx + dx));
        const gy = Math.min(G-1, Math.max(0, cy + dy));
        this._litterGrid[gy * G + gx] += settleRate *
          Math.exp(-(dx*dx + dy*dy) * 0.5); // Gaussian spread
      }
    }
  }

  _randomQuaternion() {
    // Uniform random quaternion via Shoemake (1992)
    const u1 = Math.random(), u2 = Math.random(), u3 = Math.random();
    const s1 = Math.sqrt(1 - u1), s2 = Math.sqrt(u1);
    return [
      s1 * Math.sin(2 * Math.PI * u2),
      s1 * Math.cos(2 * Math.PI * u2),
      s2 * Math.sin(2 * Math.PI * u3),
      s2 * Math.cos(2 * Math.PI * u3),
    ];
  }

  dispose() {
    const gl = this._gl;
    for (const buf of this._buffers) {
      gl.deleteBuffer(buf.vbo);
      gl.deleteTransformFeedback(buf.tf);
    }
    gl.deleteProgram(this._updateProg);
    gl.deleteProgram(this._renderProg);
  }
}
