#version 300 es
/**
 * src/shaders/particle_update.vert
 *
 * Transform feedback shader for GPU-accelerated falling leaf simulation.
 * Updates particle physics each frame — no CPU roundtrip required.
 *
 * Leaf aerodynamics modeled as coupled-pendulum on thin plate:
 * Reference:
 *   - Pesavento, U. & Wang, Z.J. "Falling paper: Navier-Stokes solutions,
 *     model of fluid forces, and center of mass elevation" PRL 93:144501 (2004)
 *   - Andersen, A. et al. "Analysis of transitions between fluttering, tumbling,
 *     and steady descent of falling cards" J Fluid Mech 541:91 (2005)
 */

precision highp float;

// Per-particle inputs
in vec3  a_pos;
in vec3  a_vel;
in vec3  a_angVel;     // angular velocity (quaternion derivative)
in vec4  a_orient;     // quaternion orientation
in float a_shapeIdx;   // leaf shape index [0..4]
in vec3  a_colour;     // RGB
in float a_age;        // seconds since birth
in float a_settled;    // 0=falling, 1=settled on ground

// Transform feedback outputs (same names, tf binding handles rerouting)
out vec3  tf_pos;
out vec3  tf_vel;
out vec3  tf_angVel;
out vec4  tf_orient;
out float tf_shapeIdx;
out vec3  tf_colour;
out float tf_age;
out float tf_settled;

// Uniforms
uniform float u_dt;
uniform vec3  u_wind;        // wind velocity vector
uniform float u_gravity;     // gravitational acceleration (9.81 m/s²)
uniform float u_groundY;     // ground plane Y coordinate

// ---------------------------------------------------------------------------
// QUATERNION MATH
// ---------------------------------------------------------------------------

vec4 qmul(vec4 q1, vec4 q2) {
    return vec4(
        q1.w*q2.x + q1.x*q2.w + q1.y*q2.z - q1.z*q2.y,
        q1.w*q2.y - q1.x*q2.z + q1.y*q2.w + q1.z*q2.x,
        q1.w*q2.z + q1.x*q2.y - q1.y*q2.x + q1.z*q2.w,
        q1.w*q2.w - q1.x*q2.x - q1.y*q2.y - q1.z*q2.z
    );
}

vec4 qnorm(vec4 q) {
    return q / max(1e-6, length(q));
}

void main() {
    if (a_settled > 0.5) {
        // Already on ground — no update
        tf_pos      = a_pos;
        tf_vel      = vec3(0.0);
        tf_angVel   = vec3(0.0);
        tf_orient   = a_orient;
        tf_shapeIdx = a_shapeIdx;
        tf_colour   = a_colour;
        tf_age      = a_age + u_dt;
        tf_settled  = 1.0;
        return;
    }

    // -----------------------------------------------------------------------
    // AERODYNAMIC FORCES ON THIN PLATE (simplified Pesavento & Wang 2004)
    // -----------------------------------------------------------------------

    // Leaf normal vector from orientation quaternion
    vec3 leafUp = vec3(
        2.0*(a_orient.x*a_orient.z + a_orient.w*a_orient.y),
        2.0*(a_orient.y*a_orient.z - a_orient.w*a_orient.x),
        1.0 - 2.0*(a_orient.x*a_orient.x + a_orient.y*a_orient.y)
    );

    // Relative velocity (leaf vs wind)
    vec3 relVel = a_vel - u_wind;
    float speed = length(relVel);

    // Drag: proportional to projected area (sin of angle of attack)
    float aoa = abs(dot(normalize(relVel + vec3(0,1e-4,0)), leafUp)); // angle of attack sin
    float Cd = 1.2 + 0.8 * aoa;  // drag coefficient
    float leafArea = 0.003;       // m² (typical leaf)
    float rho_air = 1.225;        // kg/m³ air density at sea level
    vec3 drag = -normalize(relVel + vec3(0,1e-6,0)) * 0.5 * rho_air * Cd * leafArea * speed * speed;

    // Lift: perpendicular to relative velocity, along leaf normal
    float Cl = 0.9 * sin(2.0 * aoa * 3.14159);
    vec3 liftDir = normalize(cross(cross(relVel, leafUp), relVel) + vec3(0,1e-6,0));
    vec3 lift = liftDir * 0.5 * rho_air * Cl * leafArea * speed * speed;

    // Gravity
    vec3 gravity = vec3(0, -u_gravity * 0.003, 0); // leaf mass ≈ 0.3g

    // Total force → acceleration
    vec3 accel = (drag + lift + gravity) / 0.003; // F = ma, m = 0.003kg

    // Flutter: rotational coupling (thin plate oscillation)
    // Simplified: angular velocity driven by angle of attack
    vec3 torque = cross(leafUp, relVel) * 0.8 * (1.0 - aoa);
    vec3 newAngVel = a_angVel * 0.98 + torque * u_dt; // damping 0.02/frame

    // Integrate position and velocity (semi-implicit Euler)
    vec3 newVel = a_vel + accel * u_dt;
    newVel *= 0.995; // tiny drag damping
    vec3 newPos = a_pos + newVel * u_dt;

    // Integrate orientation from angular velocity
    vec4 omegaQ = vec4(newAngVel * 0.5, 0.0);
    vec4 newOrient = qnorm(a_orient + qmul(omegaQ, a_orient) * u_dt);

    // Ground collision
    float settled = 0.0;
    if (newPos.y <= u_groundY) {
        newPos.y = u_groundY;
        newVel = vec3(0.0);
        newAngVel = vec3(0.0);
        settled = 1.0;
    }

    tf_pos      = newPos;
    tf_vel      = newVel;
    tf_angVel   = newAngVel;
    tf_orient   = newOrient;
    tf_shapeIdx = a_shapeIdx;
    tf_colour   = a_colour;
    tf_age      = a_age + u_dt;
    tf_settled  = settled;
}
