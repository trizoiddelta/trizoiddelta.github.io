#version 300 es
/**
 * src/shaders/sky.vert + sky.frag (combined as separate files for clarity;
 * this file contains the fragment shader)
 *
 * Physically plausible atmospheric scattering approximation.
 * Implements a simplified Rayleigh + Mie scattering model.
 *
 * Reference:
 *   - Preetham, A.J. et al. "A Practical Analytic Model for Daylight"
 *     SIGGRAPH 1999 — Perez sky model
 *   - Nishita, T. et al. "Display of the Earth Taking into Account Atmospheric
 *     Scattering" SIGGRAPH 1993 — multi-scattering reference
 *   - Simplified GPU version: Schlichting, J.
 *     "Simulating the Colors of the Sky" Scratchapixel (2015)
 */

precision highp float;

in vec3 v_rayDir;
out vec4 fragColour;

uniform vec3  u_sunDir;    // normalized, points toward sun
uniform float u_sunPower;  // irradiance scale [0..1]
uniform float u_timeOfDay; // [0..1], 0=midnight, 0.5=noon
uniform vec3  u_sunColour; // tinted sun colour

// Rayleigh scattering coefficients at sea level
// Reference: Bucholtz, A. "Rayleigh-scattering calculations for the terrestrial atmosphere"
//            Applied Optics 34:2765 (1995)
const vec3 BETA_RAYLEIGH = vec3(5.5e-6, 13.0e-6, 22.4e-6); // m^-1 for R,G,B
const float H_R = 7994.0;   // Rayleigh scale height, m

// Mie scattering (aerosols/haze)
const float BETA_MIE = 21e-6;  // m^-1 (visibility ~30km)
const float H_M = 1200.0;      // Mie scale height, m
const float G_MIE = 0.76;      // asymmetry parameter

float phaseRayleigh(float cosTheta) {
    return (3.0 / (16.0 * 3.14159)) * (1.0 + cosTheta * cosTheta);
}

float phaseMie(float cosTheta) {
    float g = G_MIE;
    float g2 = g * g;
    return (3.0 / (8.0 * 3.14159)) *
           ((1.0 - g2) * (1.0 + cosTheta * cosTheta)) /
           ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5));
}

void main() {
    vec3 dir = normalize(v_rayDir);

    // Clip below horizon
    if (dir.y < -0.05) {
        fragColour = vec4(0.12, 0.08, 0.05, 1.0); // ground colour
        return;
    }

    vec3 sunDir = normalize(u_sunDir);
    float cosTheta = dot(dir, sunDir);

    // Atmospheric optical depth (simplified — single scattering)
    float heightAtten = exp(-max(0.0, dir.y) * 4.0);

    // Rayleigh: blue sky
    vec3 rayleigh = BETA_RAYLEIGH * phaseRayleigh(cosTheta) * 50.0;
    rayleigh *= (1.0 + heightAtten * 0.5);

    // Mie: sun halo
    float miePhase = phaseMie(cosTheta);
    vec3 mie = vec3(BETA_MIE) * miePhase * 5.0;

    // Sun disk
    float sunDisk = smoothstep(0.9997, 0.9999, cosTheta) * u_sunPower * 5.0;

    // Combine
    vec3 sky = (rayleigh + mie) * u_sunColour * u_sunPower;
    sky += u_sunColour * sunDisk;

    // Horizon glow
    float horizonFactor = exp(-abs(dir.y) * 3.0);
    sky += vec3(0.9, 0.5, 0.2) * horizonFactor * 0.3 * u_sunPower;

    // Prevent negative values and apply tone mapping
    sky = max(sky, vec3(0.0));
    sky = sky / (sky + 1.0); // Reinhard tone mapping

    fragColour = vec4(pow(sky, vec3(1.0/2.2)), 1.0);
}
