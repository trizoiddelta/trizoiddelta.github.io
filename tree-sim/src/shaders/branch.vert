#version 300 es
/**
 * src/shaders/branch.vert
 *
 * Vertex shader for branch and trunk geometry.
 * Supports:
 *   - Standard MVP transform
 *   - Shadow map depth output (mode=1)
 *   - Cross-section clip plane
 *   - Growth ring visualization via v_height
 */

precision highp float;

// Vertex attributes (interleaved — see VERTEX_LAYOUT in MorphologyBuilder.js)
in vec3 a_position;
in vec3 a_normal;
in vec2 a_uv;
in vec3 a_tangent;
in vec3 a_colour;

// Uniforms
uniform mat4 u_model;
uniform mat4 u_view;
uniform mat4 u_proj;
uniform mat4 u_lightView;
uniform mat4 u_lightProj;
uniform vec3 u_clipPlaneNormal;
uniform float u_clipPlaneD;
uniform int  u_mode;   // 0=colour, 1=shadow, 2=crosssection

// Output to fragment shader
out vec3  v_worldPos;
out vec3  v_normal;
out vec2  v_uv;
out vec3  v_colour;
out vec4  v_shadowCoord;
out float v_height;      // world-space Y, used for growth ring colourization
out float v_clipDist;

void main() {
    vec4 worldPos4 = u_model * vec4(a_position, 1.0);
    v_worldPos  = worldPos4.xyz;
    v_normal    = normalize(mat3(u_model) * a_normal);
    v_uv        = a_uv;
    v_colour    = a_colour;
    v_height    = worldPos4.y;

    // Shadow map coordinates
    vec4 lightSpace = u_lightProj * u_lightView * worldPos4;
    v_shadowCoord = lightSpace * 0.5 + 0.5;

    // Clip plane (for cross-section mode)
    v_clipDist = dot(v_worldPos, u_clipPlaneNormal) + u_clipPlaneD;

    gl_Position = u_proj * u_view * worldPos4;
}
