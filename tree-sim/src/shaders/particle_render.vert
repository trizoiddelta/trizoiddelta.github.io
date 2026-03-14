#version 300 es
/**
 * src/shaders/particle_render.vert
 * Renders fallen/falling leaf particles.
 */
precision highp float;

in vec3  a_pos;
in vec4  a_orient;
in vec3  a_colour;
in float a_shapeIdx;
in float a_settled;

uniform mat4 u_view;
uniform mat4 u_proj;
uniform float u_leafSize;

out vec3 v_colour;
out float v_settled;
out vec2 v_localPos;

// Apply quaternion rotation to a vector
vec3 qrot(vec4 q, vec3 v) {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

void main() {
    // Billboard quad: expand in screen space using instance index
    int corner = gl_VertexID % 4;
    vec2 corners[4];
    corners[0] = vec2(-0.5, 0.0);
    corners[1] = vec2( 0.5, 0.0);
    corners[2] = vec2(-0.5, 1.0);
    corners[3] = vec2( 0.5, 1.0);

    vec2 lp = corners[corner];
    v_localPos = lp;

    // Rotate the leaf quad by its orientation quaternion
    vec3 offset = qrot(a_orient, vec3(lp, 0.0) * u_leafSize);

    v_colour  = a_colour;
    v_settled = a_settled;

    gl_Position = u_proj * u_view * vec4(a_pos + offset, 1.0);
}
