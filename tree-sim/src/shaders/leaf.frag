#version 300 es
/**
 * src/shaders/leaf.frag
 *
 * Fragment shader for instanced leaf rendering.
 * Implements:
 *   - Two-sided lighting (leaves lit on both faces)
 *   - Sub-surface scattering approximation (light transmission through leaf)
 *   - PCF soft shadows
 */

precision highp float;

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;
in vec4 v_colour;
in vec4 v_shadowCoord;

uniform sampler2D u_shadowMap;
uniform vec3  u_sunDir;
uniform vec3  u_sunColour;
uniform vec3  u_skyColour;
uniform vec3  u_groundBounce;
uniform float u_leafTransmittance; // fraction of light passing through leaf

out vec4 fragColour;

const vec2 POISSON_DISK[8] = vec2[](
    vec2(-0.94201624, -0.39906216),
    vec2( 0.94558609, -0.07638637),
    vec2(-0.09409687,  0.92938870),
    vec2( 0.34495938,  0.29387760),
    vec2(-0.91588581,  0.45771432),
    vec2(-0.81544232, -0.87912464),
    vec2(-0.38277543,  0.27676845),
    vec2( 0.97484398,  0.75648379)
);

float computeShadow(vec4 shadowCoord) {
    vec3 proj = shadowCoord.xyz / shadowCoord.w;
    if (proj.z > 1.0) return 1.0;
    float shadow = 0.0;
    float texelSize = 1.0 / 2048.0;
    for (int i = 0; i < 8; i++) {
        float depth = texture(u_shadowMap, proj.xy + POISSON_DISK[i] * texelSize).r;
        shadow += (depth < proj.z - 0.003) ? 0.0 : 1.0;
    }
    return shadow / 8.0;
}

void main() {
    // Two-sided: flip normal if back-face
    vec3 N = normalize(v_normal);
    if (!gl_FrontFacing) N = -N;

    vec3 L = normalize(u_sunDir);

    // Forward scatter: leaf transmits some light (back-lighting)
    // Reference: Jensen et al. "A practical model for subsurface light transport"
    //            SIGGRAPH 2001 — simplified for leaves
    float frontDot  = max(0.0, dot(N, L));
    float backDot   = max(0.0, dot(-N, L));   // light through leaf
    float scatter   = backDot * u_leafTransmittance * 0.6;

    float shadow = computeShadow(v_shadowCoord);

    // Sky + bounce ambient
    float upFactor   = max(0.0,  dot(N, vec3(0,1,0)));
    float downFactor = max(0.0, -dot(N, vec3(0,1,0)));
    vec3 ambient = u_skyColour * 0.35 * upFactor + u_groundBounce * 0.12 * downFactor;

    vec3 baseCol = v_colour.rgb;

    vec3 col = baseCol * (ambient + u_sunColour * (frontDot + scatter) * shadow);

    // Subtle specular gloss (leaf wax cuticle)
    // Reference: Knapp, A.K. & Carter, G.A. "Variability in leaf optical properties"
    //            Amer J Bot 85:940 (1998)
    vec3 V = normalize(-v_worldPos);
    vec3 H = normalize(L + V);
    float spec = pow(max(0.0, dot(N, H)), 18.0) * 0.08;
    col += u_sunColour * spec * shadow;

    // Gamma correction
    col = pow(max(col, vec3(0.0)), vec3(1.0/2.2));

    // Alpha: slight fade at leaf edges via UV distance from centre
    float edgeDist = 2.0 * max(abs(v_uv.x - 0.5), 0.0);
    float alpha = v_colour.a * (1.0 - smoothstep(0.7, 1.0, edgeDist));

    fragColour = vec4(col, alpha);
}
