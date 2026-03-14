#version 300 es
/**
 * src/shaders/ssao.frag
 *
 * Screen-Space Ambient Occlusion — 8-sample hemisphere kernel.
 *
 * Reference:
 *   - Shanmugam, P. & Arikan, O. "Hardware Accelerated Ambient Occlusion
 *     Techniques on GPUs" I3D 2007
 *   - Filion, D. & McNaughton, R. "Effects & Techniques" SIGGRAPH 2008
 */

precision highp float;

in vec2 v_uv;
out float fragColour;

uniform sampler2D u_depthMap;
uniform sampler2D u_normalMap;
uniform mat4 u_proj;
uniform mat4 u_invProj;
uniform float u_radius;   // SSAO sampling radius in view space
uniform float u_bias;     // depth bias to prevent self-occlusion
uniform vec3 u_kernel[8]; // hemisphere sample kernel

vec3 reconstructViewPos(vec2 uv, float depth) {
    vec4 clipPos = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 viewPos = u_invProj * clipPos;
    return viewPos.xyz / viewPos.w;
}

void main() {
    vec2 uv = v_uv;
    float depth = texture(u_depthMap, uv).r;
    if (depth >= 0.9999) { fragColour = 1.0; return; } // sky

    vec3 fragPos = reconstructViewPos(uv, depth);
    vec3 normal  = normalize(texture(u_normalMap, uv).xyz * 2.0 - 1.0);

    // Build TBN for kernel orientation
    vec3 randomVec = normalize(vec3(sin(uv * 17.3), cos(uv.x * 9.1)));
    vec3 tangent   = normalize(randomVec - normal * dot(randomVec, normal));
    vec3 bitangent = cross(normal, tangent);
    mat3 TBN       = mat3(tangent, bitangent, normal);

    float occlusion = 0.0;
    for (int i = 0; i < 8; i++) {
        vec3 sample = TBN * u_kernel[i];
        sample = fragPos + sample * u_radius;

        // Project to screen UV
        vec4 offset = u_proj * vec4(sample, 1.0);
        offset.xyz /= offset.w;
        vec2 sampleUV = offset.xy * 0.5 + 0.5;

        float sampleDepth = texture(u_depthMap, sampleUV).r;
        vec3 samplePos    = reconstructViewPos(sampleUV, sampleDepth);

        float rangeCheck = smoothstep(0.0, 1.0, u_radius / abs(fragPos.z - samplePos.z));
        occlusion += (samplePos.z >= sample.z + u_bias ? 0.0 : 1.0) * rangeCheck;
    }

    occlusion = 1.0 - (occlusion / 8.0);
    // Blur pass is separate — this outputs raw occlusion
    fragColour = occlusion;
}
