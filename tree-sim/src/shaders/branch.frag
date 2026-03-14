#version 300 es
/**
 * src/shaders/branch.frag
 *
 * Fragment shader for branch geometry.
 * Features:
 *   - PCF soft shadow mapping (8-sample kernel)
 *   - SSAO application
 *   - Physically plausible Blinn-Phong BRDF
 *   - Growth ring visualization mode
 */

precision highp float;

// Inputs
in vec3  v_worldPos;
in vec3  v_normal;
in vec2  v_uv;
in vec3  v_colour;
in vec4  v_shadowCoord;
in float v_height;
in float v_clipDist;

// Uniforms
uniform sampler2D u_shadowMap;
uniform sampler2D u_ssaoMap;
uniform sampler2D u_screenSize;  // just needs dimensions
uniform vec3  u_sunDir;          // normalized world-space sun direction
uniform vec3  u_sunColour;       // sun light colour (linear)
uniform vec3  u_skyColour;       // sky ambient colour (linear)
uniform vec3  u_groundBounce;    // ground bounce light colour
uniform float u_time;
uniform int   u_mode;
uniform float u_crossSectionY;  // height at which to clip for cross-section
uniform float u_maxYear;        // number of years (for ring spacing)
uniform ivec2 u_resolution;
uniform sampler2D u_ringStressMap; // 1D texture: ring N → stress colour

out vec4 fragColour;

// ---------------------------------------------------------------------------
// PCF Shadow — 8-sample Poisson disk kernel
// Reference: Isidoro, J. "Shadow Mapping: GPU-Based Tips and Techniques" GDC 2006
// ---------------------------------------------------------------------------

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

float computeShadow(vec4 shadowCoord, float bias) {
    vec3 proj = shadowCoord.xyz / shadowCoord.w;
    if (proj.z > 1.0) return 1.0;  // outside far plane = lit

    float shadow = 0.0;
    float texelSize = 1.0 / 2048.0;  // shadow map resolution
    for (int i = 0; i < 8; i++) {
        float depth = texture(u_shadowMap, proj.xy + POISSON_DISK[i] * texelSize).r;
        shadow += (depth < proj.z - bias) ? 0.0 : 1.0;
    }
    return shadow / 8.0;
}

// ---------------------------------------------------------------------------
// GROWTH RING VISUALIZATION
// Based on: Schweingruber, F.H. "Tree Rings" Reidel (1988) — ring structure
// ---------------------------------------------------------------------------

vec3 growthRingColour(float height, float maxYear) {
    // Estimate ring number from height (trunk only — height ≈ ring spacing)
    // Ring width ∝ annual growth; stress years → narrow dark rings
    float ringIndex = height * 8.0;  // approximate rings per metre
    float ringFrac = fract(ringIndex);

    // Early wood (lighter) vs late wood (darker)
    // Reference: Vaganov et al. "Influence of snowfall and melt timing on tree growth"
    //            Nature 400:149 (1999)
    float latewood = smoothstep(0.6, 0.9, ringFrac);
    vec3 earlywood = vec3(0.62, 0.42, 0.28);
    vec3 latewood_c = vec3(0.28, 0.17, 0.10);

    return mix(earlywood, latewood_c, latewood);
}

// ---------------------------------------------------------------------------
// MAIN
// ---------------------------------------------------------------------------

void main() {
    // Cross-section clip
    if (u_mode == 2 && v_clipDist < 0.0) discard;

    vec3 N = normalize(v_normal);
    vec3 L = normalize(u_sunDir);
    vec3 V = normalize(-v_worldPos);  // approximate view direction
    vec3 H = normalize(L + V);        // half vector for Blinn-Phong

    // Bias to prevent shadow acne
    float cosTheta = max(0.0, dot(N, L));
    float bias = max(0.005, 0.01 * (1.0 - cosTheta));

    float shadow = computeShadow(v_shadowCoord, bias);

    // SSAO
    vec2 screenUV = gl_FragCoord.xy / vec2(u_resolution);
    float ao = texture(u_ssaoMap, screenUV).r;

    // Base colour
    vec3 baseColour = v_colour;

    // Growth ring override in cross-section mode
    if (u_mode == 2) {
        baseColour = growthRingColour(v_height, u_maxYear);
    }

    // Blinn-Phong BRDF
    // Reference: Blinn, J.F. "Models of light reflection for computer synthesized pictures"
    //            SIGGRAPH 1977
    float diffuse  = max(0.0, dot(N, L));
    float specular = pow(max(0.0, dot(N, H)), 32.0) * 0.15;

    // Upper hemisphere ambient (sky) + lower hemisphere bounce
    float upFactor   = max(0.0,  dot(N, vec3(0,1,0)));
    float downFactor = max(0.0, -dot(N, vec3(0,1,0)));

    vec3 ambient = u_skyColour * upFactor * 0.4 + u_groundBounce * downFactor * 0.15;
    ambient *= ao;

    vec3 col = baseColour * (ambient + u_sunColour * diffuse * shadow)
             + u_sunColour * specular * shadow;

    // Gamma — working in linear space, output sRGB
    col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

    fragColour = vec4(col, 1.0);
}
