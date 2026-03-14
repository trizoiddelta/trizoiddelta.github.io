#version 300 es
precision highp float;

in vec2 a_position;
uniform mat4 u_invViewProj;
out vec3 v_rayDir;

void main() {
    // Fullscreen quad — reconstruct ray direction from clip space
    vec4 clipPos = vec4(a_position, 0.999, 1.0);
    vec4 worldPos = u_invViewProj * clipPos;
    v_rayDir = worldPos.xyz / worldPos.w;
    gl_Position = vec4(a_position, 0.999, 1.0);
}
