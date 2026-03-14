/**
 * src/rendering/MatMath.js
 *
 * Minimal column-major mat4 and vec3 math utilities.
 * No external dependencies. All functions return new Float32Arrays.
 *
 * Convention: column-major, same as WebGL / GLSL.
 * mat[0..3]  = column 0, mat[4..7] = column 1, etc.
 */

// ---------------------------------------------------------------------------
// MAT4
// ---------------------------------------------------------------------------

export const mat4 = {

  identity() {
    return new Float32Array([
      1,0,0,0,
      0,1,0,0,
      0,0,1,0,
      0,0,0,1,
    ]);
  },

  /**
   * Perspective projection matrix.
   * @param {number} fovY  — vertical field of view, radians
   * @param {number} aspect — width / height
   * @param {number} near
   * @param {number} far
   */
  perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2);
    const rangeInv = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (near + far) * rangeInv, -1,
      0, 0, near * far * rangeInv * 2, 0,
    ]);
  },

  /**
   * Orthographic projection.
   */
  ortho(left, right, bottom, top, near, far) {
    const w = right - left, h = top - bottom, d = far - near;
    return new Float32Array([
      2/w, 0, 0, 0,
      0, 2/h, 0, 0,
      0, 0, -2/d, 0,
      -(right+left)/w, -(top+bottom)/h, -(far+near)/d, 1,
    ]);
  },

  /**
   * Look-at view matrix.
   */
  lookAt(eye, center, up) {
    const ex = eye[0], ey = eye[1], ez = eye[2];
    const cx = center[0], cy = center[1], cz = center[2];
    const ux = up[0], uy = up[1], uz = up[2];

    let fx = cx - ex, fy = cy - ey, fz = cz - ez;
    let fl = Math.sqrt(fx*fx + fy*fy + fz*fz);
    if (fl < 1e-10) return mat4.identity();
    fx /= fl; fy /= fl; fz /= fl;

    let sx = fy*uz - fz*uy, sy = fz*ux - fx*uz, sz = fx*uy - fy*ux;
    let sl = Math.sqrt(sx*sx + sy*sy + sz*sz);
    if (sl < 1e-10) { sx = 1; sy = 0; sz = 0; } else { sx /= sl; sy /= sl; sz /= sl; }

    const ux2 = sy*fz - sz*fy, uy2 = sz*fx - sx*fz, uz2 = sx*fy - sy*fx;

    return new Float32Array([
      sx,  ux2, -fx, 0,
      sy,  uy2, -fy, 0,
      sz,  uz2, -fz, 0,
      -(sx*ex + sy*ey + sz*ez),
      -(ux2*ex + uy2*ey + uz2*ez),
      fx*ex + fy*ey + fz*ez,
      1,
    ]);
  },

  /**
   * Multiply two mat4s. Returns a × b.
   */
  multiply(a, b) {
    const out = new Float32Array(16);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        let s = 0;
        for (let k = 0; k < 4; k++) {
          s += a[row + k * 4] * b[k + col * 4];
        }
        out[row + col * 4] = s;
      }
    }
    return out;
  },

  /**
   * Invert a mat4.
   * Reference: Laplace expansion method (standard computer graphics impl).
   */
  invert(m) {
    const inv = new Float32Array(16);
    inv[ 0] =  m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
    inv[ 4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
    inv[ 8] =  m[4]*m[ 9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[ 9];
    inv[12] = -m[4]*m[ 9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[ 9];
    inv[ 1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
    inv[ 5] =  m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
    inv[ 9] = -m[0]*m[ 9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[ 9];
    inv[13] =  m[0]*m[ 9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[ 9];
    inv[ 2] =  m[1]*m[ 6]*m[15] - m[1]*m[ 7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[ 7] - m[13]*m[3]*m[ 6];
    inv[ 6] = -m[0]*m[ 6]*m[15] + m[0]*m[ 7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[ 7] + m[12]*m[3]*m[ 6];
    inv[10] =  m[0]*m[ 5]*m[15] - m[0]*m[ 7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[ 7] - m[12]*m[3]*m[ 5];
    inv[14] = -m[0]*m[ 5]*m[14] + m[0]*m[ 6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[ 6] + m[12]*m[2]*m[ 5];
    inv[ 3] = -m[1]*m[ 6]*m[11] + m[1]*m[ 7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[ 9]*m[2]*m[ 7] + m[ 9]*m[3]*m[ 6];
    inv[ 7] =  m[0]*m[ 6]*m[11] - m[0]*m[ 7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[ 8]*m[2]*m[ 7] - m[ 8]*m[3]*m[ 6];
    inv[11] = -m[0]*m[ 5]*m[11] + m[0]*m[ 7]*m[ 9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[ 9] - m[ 8]*m[1]*m[ 7] + m[ 8]*m[3]*m[ 5];
    inv[15] =  m[0]*m[ 5]*m[10] - m[0]*m[ 6]*m[ 9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[ 9] + m[ 8]*m[1]*m[ 6] - m[ 8]*m[2]*m[ 5];

    let det = m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12];
    if (Math.abs(det) < 1e-10) return mat4.identity();
    det = 1 / det;
    for (let i = 0; i < 16; i++) inv[i] *= det;
    return inv;
  },

  /** Transpose a mat4. */
  transpose(m) {
    return new Float32Array([
      m[0], m[4], m[8],  m[12],
      m[1], m[5], m[9],  m[13],
      m[2], m[6], m[10], m[14],
      m[3], m[7], m[11], m[15],
    ]);
  },

  /** Translation matrix. */
  translation(tx, ty, tz) {
    const m = mat4.identity();
    m[12] = tx; m[13] = ty; m[14] = tz;
    return m;
  },

  /** Uniform scale matrix. */
  scale(s) {
    return new Float32Array([s,0,0,0, 0,s,0,0, 0,0,s,0, 0,0,0,1]);
  },
};

// ---------------------------------------------------------------------------
// VEC3
// ---------------------------------------------------------------------------

export const vec3 = {
  add(a, b)    { return [a[0]+b[0], a[1]+b[1], a[2]+b[2]]; },
  sub(a, b)    { return [a[0]-b[0], a[1]-b[1], a[2]-b[2]]; },
  scale(v, s)  { return [v[0]*s, v[1]*s, v[2]*s]; },
  dot(a, b)    { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]; },
  cross(a, b)  { return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; },
  length(v)    { return Math.sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2]); },
  normalize(v) {
    const l = vec3.length(v);
    return l < 1e-10 ? [0,1,0] : [v[0]/l, v[1]/l, v[2]/l];
  },
  toFloat32(v) { return new Float32Array(v); },
};
