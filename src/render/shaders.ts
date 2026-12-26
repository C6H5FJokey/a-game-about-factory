export const TERRAIN_VS = `#version 300 es
layout(location=0) in vec2 pos;
out vec2 v_ndc;
void main() {
  v_ndc = pos;
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

export const TERRAIN_FS = `#version 300 es
precision highp float;

in vec2 v_ndc;
uniform vec2 u_camera;
uniform vec2 u_viewport;
uniform float u_zoom;
uniform vec2 u_worldSize;
uniform float u_time;
uniform float u_beamX;
uniform float u_beamHalf;
uniform float u_beamIntensity;
uniform float u_regionsMask;
uniform sampler2D u_mapTex;

out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  v += 0.55 * noise(p);
  v += 0.30 * noise(p * 2.13 + 7.4);
  v += 0.15 * noise(p * 4.31 + 19.2);
  return v;
}

vec4 sampleCell(vec2 tile) {
  vec2 uv = (tile + 0.5) / u_worldSize;
  return texture(u_mapTex, uv);
}

void main() {
  vec2 screenPx = vec2(v_ndc.x, -v_ndc.y) * u_viewport * 0.5;
  vec2 world = u_camera + screenPx / u_zoom;

  if (world.x < 0.0 || world.y < 0.0 || world.x >= u_worldSize.x || world.y >= u_worldSize.y) {
    float stars = step(0.9965, hash21(floor(world * 1.7)));
    vec3 abyss = vec3(0.018, 0.028, 0.052) + stars * vec3(0.35, 0.52, 0.72) * (0.6 + 0.4 * sin(u_time * 1.5 + world.x));
    outColor = vec4(abyss, 1.0);
    return;
  }

  vec2 tile = floor(world);
  vec2 frac = fract(world);
  vec4 cell = sampleCell(tile);
  int terrain = int(floor(cell.r * 255.0 + 0.5));
  int ore = int(floor(cell.g * 255.0 + 0.5));
  int region = int(floor(cell.b * 255.0 + 0.5));

  float n = fbm(world * 0.24);
  float micro = noise(world * 2.2);

  // Base Polar Basalt Tundra
  vec3 col = mix(vec3(0.043, 0.071, 0.125), vec3(0.076, 0.118, 0.194), n);
  col += (micro - 0.5) * 0.014;

  // Subtle glowing topographic contour lines
  float contour = smoothstep(0.024, 0.0, abs(fract(n * 4.5) - 0.5));
  col += contour * vec3(0.07, 0.13, 0.22) * smoothstep(6.0, 18.0, u_zoom);

  if (terrain == 1) {
    float depth = fbm(world * 0.45 + vec2(0.0, u_time * 0.03));
    col = mix(vec3(0.014, 0.024, 0.052), vec3(0.032, 0.055, 0.108), depth);
    float edge = 0.0;
    if (abs(sampleCell(tile + vec2(-1.0, 0.0)).r - 1.0/255.0) > 0.002) edge = max(edge, smoothstep(0.28, 0.0, frac.x));
    if (abs(sampleCell(tile + vec2(1.0, 0.0)).r - 1.0/255.0) > 0.002) edge = max(edge, smoothstep(0.72, 1.0, frac.x));
    col += edge * vec3(0.16, 0.56, 0.84) * 0.72;
  } else if (terrain == 2) {
    float ridgeN = fbm(world * 0.65);
    col = mix(vec3(0.11, 0.15, 0.23), vec3(0.19, 0.25, 0.35), ridgeN);
    float bevel = smoothstep(0.0, 0.18, frac.x) * smoothstep(0.0, 0.18, frac.y);
    col *= (0.84 + 0.22 * bevel);
  } else if (terrain == 3) {
    col = mix(vec3(0.07, 0.105, 0.175), vec3(0.10, 0.15, 0.23), n);
  } else if (terrain == 4) {
    col = vec3(0.10, 0.14, 0.21);
    float border = max(step(0.92, abs(frac.x - 0.5) * 2.0), step(0.92, abs(frac.y - 0.5) * 2.0));
    col = mix(col, vec3(0.86, 0.62, 0.22), border * 0.35);
  } else if (terrain == 5) {
    float stripe = smoothstep(0.08, 0.0, abs(fract((world.x + world.y) * 0.5) - 0.5) - 0.44);
    col = mix(col, vec3(0.065, 0.135, 0.21), 0.45);
    col += stripe * vec3(0.12, 0.56, 0.74) * 0.20;
  }

  if (terrain == 0 || terrain == 5) {
    vec2 gDist = min(frac, 1.0 - frac);
    float lineW = max(0.018, 1.0 / max(u_zoom, 1.0));
    float fine = (1.0 - smoothstep(0.0, lineW * 1.15, min(gDist.x, gDist.y))) * smoothstep(11.0, 26.0, u_zoom);
    vec2 mFrac = fract(world * 0.25);
    vec2 mDist = min(mFrac, 1.0 - mFrac);
    float major = (1.0 - smoothstep(0.0, lineW * 0.38, min(mDist.x, mDist.y))) * smoothstep(6.0, 14.0, u_zoom);
    col += vec3(0.18, 0.30, 0.46) * (fine * 0.11 + major * 0.15);
  }

  if (ore > 0) {
    vec3 oreCol = vec3(0.85, 0.48, 0.34);
    if (ore == 2) oreCol = vec3(0.24, 0.82, 0.58);
    if (ore == 3) oreCol = vec3(0.38, 0.72, 1.00);
    if (ore == 4) oreCol = vec3(0.42, 0.48, 0.58);
    float pulse = 0.85 + 0.15 * sin(u_time * 1.8 + tile.x * 0.7 + tile.y * 0.5);
    float radial = smoothstep(0.75, 0.05, length(frac - 0.5));
    col = mix(col, oreCol * 0.42, radial * 0.55 * pulse);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec2 center = vec2(hash21(tile + fi * 13.7), hash21(tile + fi * 29.3 + 5.1)) * 0.58 + 0.21;
      vec2 d = abs(frac - center);
      float shard = smoothstep(0.15, 0.03, d.x + d.y * 1.15);
      col = mix(col, oreCol * (1.05 + 0.2 * fi * 0.1), shard * 0.78);
    }
  }

  if (u_beamIntensity > 0.001 && u_beamX >= -20.0) {
    float dist = abs(world.x - u_beamX);
    float swath = clamp(1.0 - dist / max(u_beamHalf, 1.0), 0.0, 1.0);
    float warm = swath * swath * (3.0 - 2.0 * swath) * u_beamIntensity;
    float core = exp(-dist * dist / (u_beamHalf * u_beamHalf * 0.18)) * u_beamIntensity;
    vec3 sunlit = col * vec3(1.55, 1.28, 0.92) + vec3(0.24, 0.155, 0.045) * warm + vec3(0.32, 0.22, 0.07) * core;
    col = mix(col, sunlit, clamp(warm * 1.25, 0.0, 1.0));
  }

  float maskVal = floor(u_regionsMask + 0.5);
  bool unlocked = true;
  if (region == 1 && mod(floor(maskVal / 2.0), 2.0) < 0.5) unlocked = false;
  if (region == 2 && mod(floor(maskVal / 4.0), 2.0) < 0.5) unlocked = false;
  if (!unlocked) {
    float mist = fbm(world * 0.12 + vec2(u_time * 0.05, -u_time * 0.03));
    col = mix(col * 0.38, vec3(0.025, 0.045, 0.095), 0.58 + 0.18 * mist);
  }

  float borderDist = min(min(world.x, u_worldSize.x - world.x), min(world.y, u_worldSize.y - world.y));
  col *= smoothstep(0.0, 1.5, borderDist) * 0.25 + 0.75;

  outColor = vec4(col, 1.0);
}`;

export const INSTANCED_VS = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec4 bounds;  // cx, cy, w, h
layout(location=2) in vec4 color;   // r, g, b, a
layout(location=3) in vec4 extra;   // shape, angle, animPhase, param
uniform vec2 u_camera;
uniform vec2 u_viewport;
uniform float u_zoom;
out vec2 v_uv;
out vec2 v_local;
out vec4 v_color;
out vec4 v_extra;
void main() {
  float c = cos(extra.y), s = sin(extra.y);
  vec2 local = bounds.zw * corner;
  vec2 world = bounds.xy + mat2(c, s, -s, c) * local;
  vec2 screen = (world - u_camera) * u_zoom * 2.0 / u_viewport;
  gl_Position = vec4(screen.x, -screen.y, 0.0, 1.0);
  v_uv = corner * 2.0;
  v_local = local;
  v_color = color;
  v_extra = extra;
}`;

export const INSTANCED_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_local;
in vec4 v_color;
in vec4 v_extra;
out vec4 outColor;

const float PI = 3.14159265359;

vec3 beltSurfaceColor(float s, float absV, float phase, vec3 railRgb) {
  // Rail edges at |v| in [0.74, 1.0]
  float rail = smoothstep(0.70, 0.78, absV);
  // Subtle rail groove highlight
  float innerGroove = smoothstep(0.58, 0.68, absV) * (1.0 - rail);
  // Forward-pointing '>' chevron: center (absV=0) leads (+s), edges sweep back (-s)
  // Exactly 2.0 cycles per 1.0 tile so adjacent tiles stitch with ZERO seam!
  float chevArg = (s + absV * 0.20) * 2.0 - phase;
  float dist = abs(fract(chevArg) - 0.5);
  float chevron = smoothstep(0.18, 0.05, dist) * (1.0 - smoothstep(0.60, 0.72, absV));
  vec3 bed = vec3(0.055, 0.095, 0.155) + innerGroove * vec3(0.03, 0.05, 0.08);
  vec3 surface = mix(bed, railRgb * 0.90, chevron * 0.92);
  return mix(surface, railRgb, rail);
}

void main() {
  int shape = int(v_extra.x + 0.5);
  float phase = v_extra.z;
  float param = v_extra.w;
  vec2 q = abs(v_uv);
  vec3 rgb = v_color.rgb;
  float alpha = v_color.a;

  if (shape == 2 && param > 0.5) {
    float r = length(v_uv);
    float g = exp(-r * r * (2.6 + param));
    float edge = 1.0 - smoothstep(0.75, 1.0, r);
    outColor = vec4(rgb, alpha * g * edge);
    return;
  }

  if (shape == 6) {
    // Seamless Straight Conveyor Belt (v_local.x in tile units, param = center offset from tile center)
    float d = max(q.x, q.y) - 1.0;
    float a = 1.0 - smoothstep(-max(fwidth(d), 0.02), 0.0, d);
    float s = v_local.x + param + 0.5;
    vec3 col = beltSurfaceColor(s, q.y, phase, rgb);
    outColor = vec4(col, alpha * a);
    return;
  }

  if (shape == 8) {
    // Seamless 90-degree Curved Conveyor Belt (1x1 tile, local coords in [-0.5, +0.5])
    // param >= 0: CW right turn (entry West -0.5,0 -> exit South 0,+0.5, pivot at -0.5,+0.5)
    // param <  0: CCW left turn (mirrored across Y: entry West -0.5,0 -> exit North 0,-0.5)
    vec2 p = v_local;
    if (param < 0.0) p.y = -p.y;
    vec2 dp = p - vec2(-0.5, 0.5); // at entry (-0.5,0): (0,-0.5); at exit (0,0.5): (0.5,0)
    float r = length(dp);
    float halfW = 0.34;
    float d = abs(r - 0.5) - halfW;
    // Clip cleanly to the 1x1 tile box
    float boxD = max(abs(p.x), abs(p.y)) - 0.502;
    d = max(d, boxD);
    float a = 1.0 - smoothstep(-max(fwidth(d), 0.015), 0.0, d);
    if (a <= 0.001) discard;
    float theta = atan(dp.x, -dp.y); // 0 at entry edge, PI/2 at exit edge
    float s = theta / (PI * 0.5);
    float absV = abs(r - 0.5) / halfW;
    vec3 col = beltSurfaceColor(s, absV, phase, rgb);
    outColor = vec4(col, alpha * a);
    return;
  }

  if (shape == 7) {
    float r = length(v_uv);
    float thickness = max(0.08, param);
    float d = abs(r - (1.0 - thickness * 0.5)) - thickness * 0.5;
    float a = 1.0 - smoothstep(-max(fwidth(d), 0.02), 0.0, d);
    outColor = vec4(rgb, alpha * a);
    return;
  }

  float d = max(q.x, q.y) - 1.0;
  if (shape == 1) {
    d = max(length(max(q - 0.74, 0.0)) - 0.26, d);
    float hi = smoothstep(0.0, -0.9, v_uv.y) * 0.09;
    rgb += vec3(hi);
  } else if (shape == 2) {
    d = length(v_uv) - 1.0;
  } else if (shape == 3) {
    d = q.x + q.y - 1.0;
  } else if (shape == 4) {
    d = max(q.x * 0.55 + q.y, q.x) - 0.95;
  } else if (shape == 5) {
    d = max(abs(v_uv.y) * 1.0 + v_uv.x * 0.55 - 0.55, -v_uv.x - 0.74);
  }
  float a = 1.0 - smoothstep(-max(fwidth(d), 0.02), 0.0, d);
  outColor = vec4(rgb, alpha * a);
}`;
