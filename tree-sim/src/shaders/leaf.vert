#version 300 es
/**
 * src/shaders/leaf.vert
 *
 * Instanced vertex shader for leaf rendering.
 * Per-instance data: mat4 transform + vec4 colour.
 *
 * Reference: "OpenGL Instancing" — one draw call for all leaves
 */

precision highp float;

// Per-vertex leaf mesh
in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;

// Per-instance data (divisor=1)
in mat4 a_instanceMatrix;  // occupies attribute locations 4–7
in vec4 a_instanceColour;  // attribute location 8

uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec3 u_sunDir;
uniform float u_time;

out vec3 v_worldPos;
out vec3 v_normal;
out vec2 v_uv;
out vec4 v_colour;
out vec4 v_shadowCoord;

uniform mat4 u_lightView;
uniform mat4 u_lightProj;

void main() {
    // Instance transform: position + orientation
    vec4 worldPos4 = a_instanceMatrix * vec4(a_position, 1.0);

    // Subtle per-leaf flutter using vertex position and time
    // Approximates coupled-pendulum oscillation (see ParticleSystem.js)
    float flutter = sin(u_time * 3.14 + worldPos4.x * 12.7 + worldPos4.z * 8.3) * 0.003;
    worldPos4.xyz += vec3(flutter, flutter * 0.5, -flutter);

    v_worldPos = worldPos4.xyz;
    v_normal   = normalize(mat3(a_instanceMatrix) * a_normal);
    v_uv       = a_uv;
    v_colour   = a_instanceColour;

    // Shadow coords
    v_shadowCoord = u_lightProj * u_lightView * worldPos4 * 0.5 + 0.5;

    gl_Position = u_proj * u_view * worldPos4;
}
