/**
 * src/rendering/ShaderUtils.js
 *
 * WebGL 2.0 shader compilation and program linking utilities.
 * All shader source is passed as strings (loaded via Vite's ?raw import).
 */

/**
 * Compile a single GLSL shader.
 * @param {WebGL2RenderingContext} gl
 * @param {number} type — gl.VERTEX_SHADER or gl.FRAGMENT_SHADER
 * @param {string} src  — GLSL source code
 * @returns {WebGLShader}
 * @throws {Error} on compilation failure with diagnostic info
 */
export function loadShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const typeStr = type === gl.VERTEX_SHADER ? 'VERTEX' : 'FRAGMENT';
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`${typeStr} shader compile error:\n${info}\n\nSource:\n${src}`);
  }
  return shader;
}

/**
 * Link vertex + fragment shaders into a program.
 * @param {WebGL2RenderingContext} gl
 * @param {string} vertSrc
 * @param {string} fragSrc
 * @returns {WebGLProgram}
 */
export function createProgram(gl, vertSrc, fragSrc) {
  const vert = loadShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = loadShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link error:\n${info}`);
  }
  return prog;
}

/**
 * Create a framebuffer with a colour texture attachment and optional depth.
 * @param {WebGL2RenderingContext} gl
 * @param {number} width
 * @param {number} height
 * @param {Object} [opts]
 * @param {number} [opts.colourFormat=gl.RGBA8]
 * @param {boolean} [opts.depth=true]
 * @param {boolean} [opts.depthTexture=false] — if true, creates a depth texture (for shadow maps)
 * @returns {{ fbo, colour, depth, width, height }}
 */
export function createFramebuffer(gl, width, height, opts = {}) {
  const {
    colourFormat = gl.RGBA8,
    depth = true,
    depthTexture = false,
    colourOnly = false,
  } = opts;

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

  let colourTex = null;
  if (!colourOnly) {
    colourTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, colourTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, colourFormat, width, height, 0,
      colourFormat === gl.RGBA8 ? gl.RGBA : gl.RED,
      gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D, colourTex, 0);
  }

  let depthObj = null;
  if (depth) {
    if (depthTexture) {
      depthObj = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, depthObj);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, width, height, 0,
        gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT,
        gl.TEXTURE_2D, depthObj, 0);
    } else {
      depthObj = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthObj);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT,
        gl.RENDERBUFFER, depthObj);
    }
  }

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`Framebuffer incomplete: 0x${status.toString(16)}`);
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);

  return { fbo, colour: colourTex, depth: depthObj, width, height };
}

/**
 * Resize a framebuffer to new dimensions.
 * Destroys and recreates textures/renderbuffers.
 */
export function resizeFramebuffer(gl, fb, newWidth, newHeight, opts = {}) {
  // Delete old resources
  if (fb.colour) gl.deleteTexture(fb.colour);
  if (fb.depth)  {
    if (opts.depthTexture) gl.deleteTexture(fb.depth);
    else gl.deleteRenderbuffer(fb.depth);
  }
  gl.deleteFramebuffer(fb.fbo);

  // Recreate
  const newFb = createFramebuffer(gl, newWidth, newHeight, opts);
  Object.assign(fb, newFb);
}

/**
 * Create a fullscreen quad VAO for post-processing passes.
 * @param {WebGL2RenderingContext} gl
 * @returns {{ vao, vbo }}
 */
export function createFullscreenQuad(gl) {
  const verts = new Float32Array([
    -1, -1,   1, -1,   -1,  1,
     1, -1,   1,  1,   -1,  1,
  ]);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);

  return { vao, vbo };
}

/**
 * Upload a mat4 (16-element Float32Array or Array) to a uniform location.
 * @param {WebGL2RenderingContext} gl
 * @param {WebGLUniformLocation} loc
 * @param {Float32Array|number[]} mat
 */
export function uniformMat4(gl, loc, mat) {
  gl.uniformMatrix4fv(loc, false, mat instanceof Float32Array ? mat : new Float32Array(mat));
}

/**
 * Create a simple 1×1 white texture (useful as placeholder).
 * @param {WebGL2RenderingContext} gl
 * @returns {WebGLTexture}
 */
export function createWhiteTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array([255, 255, 255, 255]));
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}
