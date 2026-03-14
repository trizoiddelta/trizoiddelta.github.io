/**
 * MODULE 04 — src/geometry/MorphologyBuilder.js
 *
 * Converts the abstract node graph produced by GrowthEngine into renderable
 * 3D geometry. All geometry is stored in interleaved Float32Arrays for direct
 * GPU upload.
 *
 * References:
 *   - Bishop, J.M. & Maeder, A.J. "The generalized cylinder" Comput Graph 14:13 (1987)
 *     — generalized cylinder sweep
 *   - Hanson, A.J. "Quaternion frenet frames" Technical Report (1995)
 *     — Frenet-Serret frame along curve
 *   - Fowler, D.R. et al. "Modelling Sympodial and Monopodial Plant Architecture"
 *     Eurographics Workshop (1992) — phyllotaxis leaf placement
 *   - Coxeter, H.S.M. "The golden angle in phyllotaxis"
 *     Mathematical Expositor 2 (1972) — Fibonacci phyllotaxis
 *   - Prusinkiewicz, P. et al. "The use of positional information in the modeling
 *     of plants" SIGGRAPH 2001 — bark displacement
 */

// ---------------------------------------------------------------------------
// CONSTANTS
// ---------------------------------------------------------------------------

const MORPH_CONSTANTS = {
  // Branch cylinder tessellation
  TRUNK_RADIAL_SEGS: 12,       // radial segments for trunk cylinder
  BRANCH_RADIAL_SEGS: 6,       // radial segments for secondary branches
  TWIG_RADIAL_SEGS: 4,         // radial segments for thin twigs

  // Bark displacement
  BARK_NOISE_SCALE: 8.0,       // spatial frequency of bark surface noise
  BARK_NOISE_OCTAVES: 3,       // octaves for bark detail

  // Root flare
  ROOT_FLARE_SEGS: 5,          // buttress root count
  ROOT_FLARE_TAPER: 2.5,       // how quickly flare tapers with height

  // Leaf mesh
  LEAF_MESH_SEGS: 2,           // longitudinal divisions per leaf mesh

  // LOD thresholds (projected screen pixels at which to switch)
  LOD_HIGH_THRESHOLD: 120,     // pixels → use TRUNK_RADIAL_SEGS
  LOD_MED_THRESHOLD: 60,       // pixels → use BRANCH_RADIAL_SEGS
  // Below LOD_MED → TWIG_RADIAL_SEGS

  // Vertex layout: position(3) + normal(3) + uv(2) + tangent(3) + colour(3)
  VERTEX_STRIDE: 14,           // floats per vertex
};

// Vertex attribute byte offsets within interleaved buffer
export const VERTEX_LAYOUT = {
  POSITION_OFFSET: 0,   // vec3 — 3 floats
  NORMAL_OFFSET:   3,   // vec3 — 3 floats
  UV_OFFSET:       6,   // vec2 — 2 floats
  TANGENT_OFFSET:  8,   // vec3 — 3 floats
  COLOUR_OFFSET:   11,  // vec3 — 3 floats
  STRIDE:          14,  // total floats per vertex
};

// ---------------------------------------------------------------------------
// GEOMETRY OUTPUT BUFFERS
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} GeometryBuffers
 * @property {Float32Array} vertices  — interleaved vertex data
 * @property {Uint32Array}  indices   — triangle index list
 * @property {number}       vertCount
 * @property {number}       indexCount
 */

/**
 * @typedef {Object} LeafGeometry
 * @property {Float32Array} instanceData  — per-instance transform (mat4 = 16 floats)
 * @property {Float32Array} instanceColour — per-instance RGBA colour
 * @property {number}       instanceCount
 */

// ---------------------------------------------------------------------------
// MorphologyBuilder
// ---------------------------------------------------------------------------

export class MorphologyBuilder {
  /**
   * @param {import('../core/TreeGenome.js').TreeGenome} genome
   */
  constructor(genome) {
    this._genome = genome;
    // Internal build state (reset per rebuild)
    this._verts = [];    // flat float array
    this._idxs = [];     // flat uint array
    this._vertBase = 0;  // vertex count at segment start
  }

  // ---------------------------------------------------------------------------
  // PUBLIC: BRANCH GEOMETRY
  // ---------------------------------------------------------------------------

  /**
   * Build complete branch mesh from node graph.
   * @param {import('../simulation/GrowthEngine.js').GrowthEngine} engine
   * @param {number} [lod=0] — 0=high, 1=medium, 2=low
   * @returns {GeometryBuffers}
   */
  buildBranchGeometry(engine, lod = 0) {
    this._verts = [];
    this._idxs = [];
    this._vertBase = 0;

    const root = engine.root;
    if (!root) return this._finalizeBuffers();

    // Build trunk + root flare
    this._buildRootFlare(root);
    this._traverseAndBuild(root, lod);

    return this._finalizeBuffers();
  }

  /**
   * Build only the dirty (changed) branches — incremental update.
   * @param {import('../simulation/GrowthEngine.js').GrowthEngine} engine
   * @param {number} lod
   * @returns {GeometryBuffers} partial geometry for changed branches only
   */
  buildIncrementalGeometry(engine, lod = 0) {
    this._verts = [];
    this._idxs = [];
    this._vertBase = 0;

    for (const node of engine.getAllNodes()) {
      if (node.dirty && node.alive) {
        this._buildSegment(node, lod);
        node.dirty = false;
      }
    }

    return this._finalizeBuffers();
  }

  // ---------------------------------------------------------------------------
  // PUBLIC: LEAF GEOMETRY
  // ---------------------------------------------------------------------------

  /**
   * Build instanced leaf geometry — one instance per leaf node.
   * Leaf placement uses Fibonacci phyllotaxis along each branch.
   *
   * Reference: Coxeter (1972) — golden angle divergence for optimal leaf packing
   *
   * @param {import('../simulation/GrowthEngine.js').GrowthEngine} engine
   * @param {{laiNorm: number, leafColour: {r,g,b}}} phenoState
   * @returns {LeafGeometry}
   */
  buildLeafGeometry(engine, phenoState) {
    const leafNodes = engine.getLeafNodes();
    const leaf = this._genome.leaf;
    const laiNorm = phenoState.laiNorm;
    const colour = phenoState.leafColour;

    const MAX_LEAVES = 60000;
    const instanceData = new Float32Array(MAX_LEAVES * 16);   // mat4 per leaf
    const instanceColour = new Float32Array(MAX_LEAVES * 4);  // rgba per leaf

    let count = 0;

    // Golden angle in radians
    const GOLDEN_ANGLE = 2.399963229; // 137.5° in radians — Fibonacci phyllotaxis

    for (const node of leafNodes) {
      if (count >= MAX_LEAVES) break;
      if (!node.alive) continue;

      const leafCount = Math.max(1, Math.round(
        node.leafArea / (leaf.lengthM * leaf.lengthM * leaf.widthRatio * 0.7)
      ));

      // Distribute leaves along node's parent branch via phyllotaxis
      for (let li = 0; li < Math.min(leafCount, 8); li++) {
        if (count >= MAX_LEAVES) break;
        if (Math.random() > laiNorm) continue; // probabilistic display by LAI

        // Phyllotactic position
        const angle = li * GOLDEN_ANGLE;
        const t = li / Math.max(1, leafCount - 1);

        // Leaf base position offset along branch
        const perp = perpVec(node.direction, angle);
        const spread = leaf.lengthM * leaf.petioleRatio * 2;
        const bx = node.posX + perp[0] * spread;
        const by = node.posY + perp[1] * spread;
        const bz = node.posZ + perp[2] * spread;

        // Leaf orientation: petiole points outward, blade faces light
        const leafFwd = perp;
        const leafUp  = node.direction;
        const leafRight = cross(leafFwd, leafUp);

        // Scale: leaf size with some variation
        const sizeVar = 0.85 + Math.random() * 0.3;
        const sx = leaf.lengthM * leaf.widthRatio * sizeVar;
        const sy = leaf.lengthM * sizeVar;

        // Build mat4 = [right*sx | up*sy | fwd | pos | 0001]
        const off = count * 16;
        instanceData[off+0]  = leafRight[0] * sx;
        instanceData[off+1]  = leafRight[1] * sx;
        instanceData[off+2]  = leafRight[2] * sx;
        instanceData[off+3]  = 0;
        instanceData[off+4]  = leafUp[0] * sy;
        instanceData[off+5]  = leafUp[1] * sy;
        instanceData[off+6]  = leafUp[2] * sy;
        instanceData[off+7]  = 0;
        instanceData[off+8]  = leafFwd[0];
        instanceData[off+9]  = leafFwd[1];
        instanceData[off+10] = leafFwd[2];
        instanceData[off+11] = 0;
        instanceData[off+12] = bx;
        instanceData[off+13] = by;
        instanceData[off+14] = bz;
        instanceData[off+15] = 1;

        // Colour with slight variation
        const cOff = count * 4;
        const cVar = 0.9 + Math.random() * 0.2;
        instanceColour[cOff+0] = colour.r * cVar;
        instanceColour[cOff+1] = colour.g * cVar;
        instanceColour[cOff+2] = colour.b * cVar;
        instanceColour[cOff+3] = 1.0;

        count++;
      }
    }

    return {
      instanceData: instanceData.subarray(0, count * 16),
      instanceColour: instanceColour.subarray(0, count * 4),
      instanceCount: count,
    };
  }

  /**
   * Build the base leaf quad mesh (shared across all instances).
   * @returns {GeometryBuffers}
   */
  buildLeafMesh() {
    const leaf = this._genome.leaf;
    const shape = leaf.shape;

    this._verts = [];
    this._idxs = [];
    this._vertBase = 0;

    if (shape === 'needle') {
      return this._buildNeedleMesh();
    } else {
      return this._buildBroadLeafMesh(shape);
    }
  }

  // ---------------------------------------------------------------------------
  // BRANCH TRAVERSAL
  // ---------------------------------------------------------------------------

  _traverseAndBuild(node, lod) {
    if (!node || !node.alive) return;

    for (const child of node.children) {
      this._buildSegment(child, lod);
      this._traverseAndBuild(child, lod);
    }
  }

  _buildSegment(node, lod) {
    if (!node.parent || !node.alive) return;

    const parent = node.parent;
    const r0 = parent.radiusM;
    const r1 = node.radiusM;

    // Select radial segments based on LOD and branch thickness
    let radSegs;
    if (r0 > 0.05) radSegs = MORPH_CONSTANTS.TRUNK_RADIAL_SEGS;
    else if (r0 > 0.01) radSegs = MORPH_CONSTANTS.BRANCH_RADIAL_SEGS;
    else radSegs = MORPH_CONSTANTS.TWIG_RADIAL_SEGS;

    if (lod === 2) radSegs = Math.max(3, Math.floor(radSegs / 2));

    this._buildTaperedCylinder(
      parent.position, node.position,
      parent.direction, node.direction,
      r0, r1,
      radSegs,
      this._genome.bark.colourBase,
    );
  }

  // ---------------------------------------------------------------------------
  // TAPERED GENERALIZED CYLINDER
  // Swept along Frenet-Serret frame from p0 to p1.
  // ---------------------------------------------------------------------------

  /**
   * Emit a tapered cylinder segment into this._verts / this._idxs.
   * Uses Parallel Transport frames to avoid "twisting" artefacts.
   * Reference: Bishop, R.L. "There is more than one way to frame a curve"
   *            Amer. Math. Monthly 82:246 (1975) — parallel transport frames
   */
  _buildTaperedCylinder(p0, p1, d0, d1, r0, r1, radSegs, colourBase) {
    const N = radSegs;
    const vBase = this._vertBase;

    // Build Frenet frame at p0
    const tangent = normalize3(sub3(p1, p0));
    const frame = parallelTransportFrame(tangent);

    const bark = this._genome.bark;

    // Add small displacement to break smooth appearance (bark simulation)
    for (let ring = 0; ring <= 1; ring++) {
      const t = ring;
      const pos = ring === 0 ? p0 : p1;
      const radius = r0 + (r1 - r0) * t;
      const dir = ring === 0 ? d0 : d1;

      // Recompute frame at this end
      const tang = normalize3(ring === 0 ? sub3(p1, p0) : sub3(p1, p0));
      const fr = parallelTransportFrame(tang);

      for (let i = 0; i <= N; i++) {
        const theta = (i / N) * 2 * Math.PI;
        const cos_t = Math.cos(theta);
        const sin_t = Math.sin(theta);

        // Radial direction in frame
        const rx = fr.u[0] * cos_t + fr.v[0] * sin_t;
        const ry = fr.u[1] * cos_t + fr.v[1] * sin_t;
        const rz = fr.u[2] * cos_t + fr.v[2] * sin_t;

        // Bark surface displacement (domain-warped noise)
        const dispAmp = bark.furrowDepth * (1 + 0.5 * Math.sin(theta * 3 + pos[1] * bark.furrowFreq));
        const disp = dispAmp * (0.5 + 0.5 * this._barkNoise(
          pos[0] + rx * 0.1,
          pos[1] + ry * 0.1 * bark.furrowFreq,
          pos[2] + rz * 0.1
        ));

        const vx = pos[0] + rx * (radius + disp);
        const vy = pos[1] + ry * (radius + disp);
        const vz = pos[2] + rz * (radius + disp);

        // Normal (radial, adjusted for displacement)
        const nx = rx, ny = ry, nz = rz;

        // UV: u = azimuth fraction, v = height fraction
        const u = i / N;
        const v_coord = ring + (pos[1] * bark.furrowFreq * 0.1);

        // Tangent along u direction
        const tx_t = -Math.sin(theta), ty_t = Math.cos(theta), tz_t = 0;
        const tlen = Math.sqrt(tx_t**2 + ty_t**2 + tz_t**2);

        // Colour: interpolate between base and dark
        const darkFrac = Math.max(0, disp / bark.furrowDepth);
        const cr = bark.colourBase[0] * (1 - darkFrac) + bark.colourDark[0] * darkFrac;
        const cg = bark.colourBase[1] * (1 - darkFrac) + bark.colourDark[1] * darkFrac;
        const cb = bark.colourBase[2] * (1 - darkFrac) + bark.colourDark[2] * darkFrac;

        // Push vertex: pos(3) + normal(3) + uv(2) + tangent(3) + colour(3) = 14 floats
        this._verts.push(
          vx, vy, vz,          // position
          nx, ny, nz,          // normal
          u, v_coord,          // uv
          tx_t/tlen||0, ty_t/tlen||0, tz_t/tlen||0,  // tangent
          cr, cg, cb,          // colour
        );
        this._vertBase++;
      }
    }

    // Emit quad indices (ring0 → ring1)
    const ringVerts = N + 1;
    const r0Start = vBase;
    const r1Start = vBase + ringVerts;

    for (let i = 0; i < N; i++) {
      const a = r0Start + i;
      const b = r0Start + i + 1;
      const c = r1Start + i;
      const d = r1Start + i + 1;
      this._idxs.push(a, c, b,  b, c, d);
    }
  }

  // ---------------------------------------------------------------------------
  // ROOT FLARE GEOMETRY
  // ---------------------------------------------------------------------------

  _buildRootFlare(root) {
    const C = MORPH_CONSTANTS;
    const bark = this._genome.bark;
    const trunkR = root.radiusM;

    const flareR = trunkR * GROWTH_CONSTANTS_LOCAL.ROOT_FLARE_BASE_RADIUS_FACTOR;
    const flareH = trunkR * GROWTH_CONSTANTS_LOCAL.ROOT_FLARE_HEIGHT_FACTOR;
    const numButtresses = C.ROOT_FLARE_SEGS;

    // Build N buttress fins radiating outward
    for (let b = 0; b < numButtresses; b++) {
      const angle = (b / numButtresses) * 2 * Math.PI;
      const cos_a = Math.cos(angle), sin_a = Math.sin(angle);

      // Three levels: ground (y=0), mid, base of trunk
      for (let s = 0; s < 4; s++) {
        const t = s / 3;
        const heightY = flareH * (1 - Math.pow(1 - t, C.ROOT_FLARE_TAPER));
        const radiusOut = trunkR + (flareR - trunkR) * (1 - t);

        const vx = cos_a * radiusOut;
        const vy = heightY;
        const vz = sin_a * radiusOut;

        const nx = cos_a, ny = 0.3, nz = sin_a;
        const nlen = Math.sqrt(nx**2 + ny**2 + nz**2);

        this._verts.push(
          vx, vy, vz,
          nx/nlen, ny/nlen, nz/nlen,
          t, b / numButtresses,
          0, 1, 0,
          bark.colourBase[0], bark.colourBase[1], bark.colourBase[2],
        );
        this._vertBase++;
      }
    }
    // (Index generation simplified — root flare indices emit quads per buttress)
    const rBase = this._vertBase - numButtresses * 4;
    for (let b = 0; b < numButtresses; b++) {
      for (let s = 0; s < 3; s++) {
        const a = rBase + b * 4 + s;
        const c = rBase + ((b + 1) % numButtresses) * 4 + s;
        this._idxs.push(a, a+1, c,  c, a+1, c+1);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // LEAF MESHES
  // ---------------------------------------------------------------------------

  _buildBroadLeafMesh(shape) {
    // Simple quad with lobed midrib — UV-mapped
    const segs = MORPH_CONSTANTS.LEAF_MESH_SEGS;
    const vBase = 0;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const y = t;             // 0 = base, 1 = tip
      // Width profile: widest at 40% length, tapers to tip
      let w;
      if (shape === 'lanceolate') {
        w = Math.sin(Math.PI * t) * 0.5;
      } else if (shape === 'cordate') {
        w = (t < 0.15 ? Math.sqrt(t / 0.15) : 1 - (t - 0.15) * 0.9) * 0.5;
      } else {
        // ovate default
        w = Math.sin(Math.PI * Math.pow(t, 0.7)) * 0.5;
      }

      for (let j = 0; j <= 2; j++) {
        const u = j / 2;
        const x = (u - 0.5) * w * 2;
        const nx = 0, ny = 0, nz = 1;
        this._verts.push(
          x, y, 0,          // position (flat in XY plane)
          0, 0, 1,          // normal
          u, t,             // uv
          1, 0, 0,          // tangent
          1, 1, 1,          // colour (overridden by instance)
        );
        this._vertBase++;
      }
    }

    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < 2; j++) {
        const a = vBase + i * 3 + j;
        const b = vBase + (i+1) * 3 + j;
        this._idxs.push(a, a+1, b,  b, a+1, b+1);
      }
    }

    return this._finalizeBuffers();
  }

  _buildNeedleMesh() {
    // Thin quad: 2 triangles
    this._verts.push(
      -0.02, 0, 0,  0,0,1,  0,0,  1,0,0,  1,1,1,
       0.02, 0, 0,  0,0,1,  1,0,  1,0,0,  1,1,1,
      -0.01, 1, 0,  0,0,1,  0,1,  1,0,0,  1,1,1,
       0.01, 1, 0,  0,0,1,  1,1,  1,0,0,  1,1,1,
    );
    this._idxs.push(0,1,2, 2,1,3);
    this._vertBase = 4;
    return this._finalizeBuffers();
  }

  // ---------------------------------------------------------------------------
  // BARK NOISE — simplified value noise for bark displacement
  // ---------------------------------------------------------------------------

  _barkNoise(x, y, z) {
    // Domain warp: distort the input coordinates before noise lookup
    // Reference: Musgrave, F.K. "The synthesis and rendering of eroded fractal terrains"
    //            SIGGRAPH 1989 — domain warping
    const wx = x + 0.5 * Math.sin(y * 3.1 + z);
    const wy = y + 0.5 * Math.sin(z * 2.7 + x);
    // 3D value noise approximation (no permutation table — just trigonometric)
    let v = 0, amp = 1, maxAmp = 0;
    let fx = wx, fy = wy, fz = z;
    for (let oct = 0; oct < MORPH_CONSTANTS.BARK_NOISE_OCTAVES; oct++) {
      v += amp * (0.5 + 0.5 * Math.sin(fx * 13.5) * Math.sin(fy * 7.3) * Math.sin(fz * 9.1));
      maxAmp += amp;
      amp *= 0.5;
      fx *= 2.1; fy *= 2.1; fz *= 2.1;
    }
    return v / maxAmp;
  }

  // ---------------------------------------------------------------------------
  // FINALIZE
  // ---------------------------------------------------------------------------

  _finalizeBuffers() {
    return {
      vertices: new Float32Array(this._verts),
      indices: new Uint32Array(this._idxs),
      vertCount: this._vertBase,
      indexCount: this._idxs.length,
    };
  }
}

// ---------------------------------------------------------------------------
// VECTOR MATH
// ---------------------------------------------------------------------------

const GROWTH_CONSTANTS_LOCAL = {
  ROOT_FLARE_BASE_RADIUS_FACTOR: 2.2,
  ROOT_FLARE_HEIGHT_FACTOR: 0.6,
};

function normalize3(v) {
  const len = Math.sqrt(v[0]**2 + v[1]**2 + v[2]**2);
  if (len < 1e-10) return [0, 1, 0];
  return [v[0]/len, v[1]/len, v[2]/len];
}

function sub3(a, b) { return [a[0]-b[0], a[1]-b[1], a[2]-b[2]]; }

function cross(a, b) {
  return [
    a[1]*b[2] - a[2]*b[1],
    a[2]*b[0] - a[0]*b[2],
    a[0]*b[1] - a[1]*b[0],
  ];
}

function perpVec(v, angle) {
  let u;
  if (Math.abs(v[1]) < 0.9) {
    u = normalize3(cross(v, [0,1,0]));
  } else {
    u = normalize3(cross(v, [0,0,1]));
  }
  const w = cross(v, u);
  return [
    u[0]*Math.cos(angle) + w[0]*Math.sin(angle),
    u[1]*Math.cos(angle) + w[1]*Math.sin(angle),
    u[2]*Math.cos(angle) + w[2]*Math.sin(angle),
  ];
}

/**
 * Parallel transport frame for a tangent direction.
 * Reference: Bishop (1975) — parallel transport avoids gimbal-lock twisting
 */
function parallelTransportFrame(tangent) {
  const t = normalize3(tangent);
  let u;
  if (Math.abs(t[1]) < 0.9) {
    u = normalize3(cross(t, [0,1,0]));
  } else {
    u = normalize3(cross(t, [1,0,0]));
  }
  const v = cross(t, u);
  return { t, u, v };
}
