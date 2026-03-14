#version 300 es
precision highp float;
in vec3  v_colour;
in float v_settled;
in vec2  v_localPos;
out vec4 fragColour;
uniform vec3 u_sunDir;
void main() {
    // Elliptical leaf shape mask
    vec2 c = v_localPos - vec2(0.5, 0.5);
    float dist = c.x*c.x*4.0 + c.y*c.y;
    if (dist > 0.25) discard;
    float alpha = smoothstep(0.25, 0.22, dist);
    // Darker when settled (weathered)
    vec3 col = v_settled > 0.5 ? v_colour * 0.7 : v_colour;
    fragColour = vec4(col, alpha * (v_settled > 0.5 ? 0.8 : 1.0));
}
