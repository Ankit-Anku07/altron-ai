// Zoro themes: animated backgrounds behind the whole app.
// The Aurora, Galaxy and Iridescence shaders are from React Bits by David Haz
// (https://github.com/DavidHDev/react-bits), used under its MIT + Commons Clause licence
// (see vendor/react-bits.LICENSE): ported here from React to plain WebGL2 as part of this app.
(function () {
  const AURORA_FS = "#version 300 es\nprecision highp float;\nprecision highp int;\nuniform vec2 uResolution;\nuniform float uTime;\nuniform vec3 uStops[5];\nuniform int uStopCount;\nuniform float uAmplitude;\nuniform float uBlend;\nuniform float uHeight;\nuniform float uScale;\nuniform float uGlow;\nuniform float uBrightness;\nuniform int uLayers;\nuniform float uFlip;\nuniform vec3 uPointer;\nuniform float uReveal;\nuniform float uOpacity;\nuniform float uLightMode;\nout vec4 outColor;\n\nvec3 permute(vec3 x) {\n  return mod(((x * 34.0) + 1.0) * x, 289.0);\n}\n\nfloat snoise(vec2 v) {\n  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);\n  vec2 i = floor(v + dot(v, C.yy));\n  vec2 x0 = v - i + dot(i, C.xx);\n  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);\n  vec4 x12 = x0.xyxy + C.xxzz;\n  x12.xy -= i1;\n  i = mod(i, 289.0);\n  vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));\n  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);\n  m = m * m;\n  m = m * m;\n  vec3 x = 2.0 * fract(p * C.www) - 1.0;\n  vec3 h = abs(x) - 0.5;\n  vec3 ox = floor(x + 0.5);\n  vec3 a0 = x - ox;\n  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);\n  vec3 g;\n  g.x = a0.x * x0.x + h.x * x0.y;\n  g.yz = a0.yz * x12.xz + h.yz * x12.yw;\n  return 130.0 * dot(m, g);\n}\n\nfloat smootherstep(float edge0, float edge1, float x) {\n  float t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);\n  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);\n}\n\nvec3 oklabToLinear(vec3 c) {\n  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;\n  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;\n  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;\n  l = l * l * l;\n  m = m * m * m;\n  s = s * s * s;\n  return vec3(\n    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,\n    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,\n    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s\n  );\n}\n\nvec3 toSrgb(vec3 c) {\n  c = clamp(c, 0.0, 1.0);\n  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));\n}\n\nvec3 ramp(float t) {\n  float x = clamp(t, 0.0, 1.0) * float(uStopCount - 1);\n  int i = int(min(floor(x), float(uStopCount - 2)));\n  float f = x - float(i);\n  f = f * f * (3.0 - 2.0 * f);\n  vec3 lch = mix(uStops[i], uStops[i + 1], f);\n  lch.x = mix(lch.x, min(lch.x, 0.7), uLightMode);\n  return toSrgb(oklabToLinear(vec3(lch.x, lch.y * cos(lch.z), lch.y * sin(lch.z))));\n}\n\nfloat hash(vec2 p) {\n  p = fract(p * vec2(123.34, 456.21));\n  p += dot(p, p + 45.32);\n  return fract(p.x * p.y);\n}\n\nvoid main() {\n  vec2 frag = gl_FragCoord.xy;\n  float y = 1.0 - frag.y / uResolution.y;\n  y = mix(y, 1.0 - y, uFlip);\n  float u = frag.x / uResolution.x;\n  float X = (frag.x - uResolution.x * 0.5) / uResolution.y;\n  float t = uTime;\n  float reach = uPointer.z * exp(-pow((X - uPointer.x) / 0.38, 2.0));\n\n  vec3 glow = vec3(0.0);\n  float cover = 0.0;\n  for (int k = 0; k < 3; k++) {\n    if (k >= uLayers) break;\n    float layer = float(k);\n    float seed = layer * 13.7;\n    float pace = t * (1.0 - layer * 0.18);\n    float warp = snoise(vec2(X * 0.45 * uScale + pace * 0.02 + seed, pace * 0.05 + seed));\n    float wave = snoise(vec2(X * 0.75 * uScale + warp * 0.35 - pace * 0.03 + seed, pace * 0.07 - seed)) * 0.72\n      + snoise(vec2(X * 1.6 * uScale + warp * 0.5 + pace * 0.04 - seed, pace * 0.1 + seed * 0.5)) * 0.28;\n    float hem = uHeight + layer * 0.07 + wave * 0.15 * uAmplitude;\n    hem += reach * 0.08 * (layer < 0.5 ? 1.0 : 0.4);\n    hem = mix(-0.25, hem, uReveal);\n\n    float soft = (0.04 + uBlend * 0.16) * (1.0 + layer * 0.9);\n    float rise = hem - y;\n    float low = -soft - uGlow * 0.14;\n    float high = 0.26 + soft * 0.6;\n    float body = pow(smootherstep(low, high, rise), 1.5 + uGlow * 0.6);\n    float lobes = 0.86 + 0.14 * snoise(vec2(X * 0.9 * uScale - pace * 0.025 + seed, y * 0.3 + pace * 0.04));\n    float alpha = body * lobes * (layer < 0.5 ? 1.0 : 0.32 / layer);\n    alpha = clamp(alpha * (1.0 + reach * 0.25 * smootherstep(0.9, 0.0, abs(y - hem))), 0.0, 1.0);\n\n    vec3 tint = ramp(u + 0.05 * sin(pace * 0.08 + layer * 2.3) + layer * 0.1 + max(rise, 0.0) * 0.05);\n    glow = 1.0 - (1.0 - glow) * (1.0 - tint * alpha);\n    cover = 1.0 - (1.0 - cover) * (1.0 - alpha);\n  }\n\n  float fade = smootherstep(0.0, 0.7, uReveal) * uOpacity;\n  float strength = clamp(uBrightness, 0.0, 2.0);\n  glow *= fade * min(strength, 1.0);\n  cover *= fade * min(strength, 1.0);\n  glow = 1.0 - pow(1.0 - glow, vec3(max(strength, 1.0)));\n  float dither = (hash(frag) - 0.5) / 255.0;\n\n  if (uLightMode > 0.5) {\n    vec3 tint = cover > 0.0001 ? glow / cover : vec3(0.0);\n    cover *= smootherstep(0.0, 0.25, cover);\n    float alpha = cover * 0.7;\n    outColor = vec4(tint * alpha + dither, clamp(alpha + dither, 0.0, 1.0));\n    return;\n  }\n  outColor = vec4(glow + dither, clamp(cover + dither, 0.0, 1.0));\n}";
  const GALAXY_FS = "#version 300 es\nprecision highp float;\nprecision highp int;\nuniform float uTime;\nuniform vec2 uResolution;\nuniform vec2 uFocal;\nuniform vec2 uRotation;\nuniform float uGloss;\nuniform float uDepth;\nuniform float uDensity;\nuniform float uHueShift;\nuniform float uSpeed;\nuniform vec2 uMouse;\nuniform float uStarGlow;\nuniform float uFlareGain;\nuniform float uSquash;\nuniform float uSaturation;\nuniform float uMouseRepulsion;\nuniform float uTwinkleIntensity;\nuniform float uRotationAngle;\nuniform float uRepulsionStrength;\nuniform float uMouseActiveFactor;\nuniform float uAutoCenterRepulsion;\nuniform int uLayers;\nuniform vec3 uColors[4];\nuniform int uColorCount;\nuniform float uWarp;\nuniform float uReveal;\nuniform float uMode;\nuniform vec3 uBackground;\nuniform float uOpacity;\nout vec4 outColor;\n\n#define STAR_COLOR_CUTOFF 0.2\n#define MAT45 mat2(0.7071, -0.7071, 0.7071, 0.7071)\n#define PERIOD 3.0\n\nfloat Hash21(vec2 p) {\n  p = fract(p * vec2(123.34, 456.21));\n  p += dot(p, p + 45.32);\n  return fract(p.x * p.y);\n}\n\nfloat tri(float x) {\n  return abs(fract(x) * 2.0 - 1.0);\n}\n\nfloat tris(float x) {\n  float t = fract(x);\n  return 1.0 - smoothstep(0.0, 1.0, abs(2.0 * t - 1.0));\n}\n\nfloat trisn(float x) {\n  float t = fract(x);\n  return 2.0 * (1.0 - smoothstep(0.0, 1.0, abs(2.0 * t - 1.0))) - 1.0;\n}\n\nvec3 hsv2rgb(vec3 c) {\n  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);\n  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);\n  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);\n}\n\nfloat Star(vec2 uv, float flare, vec2 radial, float invReach) {\n#ifdef WARP\n  float along = dot(uv, radial);\n  float d = sqrt(max(dot(uv, uv) - uSquash * along * along, 0.0));\n#else\n  float d = length(uv);\n#endif\n  float m = uStarGlow / d;\n  float rays = smoothstep(0.0, 1.0, 1.0 - abs(uv.x * uv.y * 1000.0));\n  m += rays * flare * uFlareGain;\n  uv *= MAT45;\n  rays = smoothstep(0.0, 1.0, 1.0 - abs(uv.x * uv.y * 1000.0));\n  m += rays * 0.3 * flare * uFlareGain;\n  m *= smoothstep(1.0, 0.2, d * invReach);\n#ifdef WARP\n  m *= mix(1.0, smoothstep(1.0, 0.55, length(uv) * invReach), min(uWarp * 4.0, 1.0));\n#endif\n  return m;\n}\n\nvec3 StarLayer(vec2 uv, vec2 radial, vec2 repelAt, float pushCells, float spread) {\n  vec3 col = vec3(0.0);\n  vec2 gv = fract(uv) - 0.5;\n  vec2 id = floor(uv);\n  for (int y = -1; y <= 1; y++) {\n    for (int x = -1; x <= 1; x++) {\n      vec2 offset = vec2(float(x), float(y));\n      vec2 si = id + offset;\n      float seed = Hash21(si);\n      float size = fract(seed * 345.32);\n      float glossLocal = tri(uGloss / (PERIOD * seed + 1.0));\n      float flareSize = smoothstep(0.9, 1.0, size) * glossLocal;\n\n#ifdef PALETTE\n      float pick = Hash21(si + 7.0) * float(uColorCount);\n      vec3 base = uColors[int(min(floor(pick), float(uColorCount - 1)))];\n#else\n      float red = smoothstep(STAR_COLOR_CUTOFF, 1.0, Hash21(si + 1.0)) + STAR_COLOR_CUTOFF;\n      float blu = smoothstep(STAR_COLOR_CUTOFF, 1.0, Hash21(si + 3.0)) + STAR_COLOR_CUTOFF;\n      float grn = min(red, blu) * seed;\n      vec3 base = vec3(red, grn, blu);\n      float hue = atan(base.g - base.r, base.b - base.r) / (2.0 * 3.14159) + 0.5;\n      hue = fract(hue + uHueShift / 360.0);\n      float sat = length(base - vec3(dot(base, vec3(0.299, 0.587, 0.114)))) * uSaturation;\n      float val = max(max(base.r, base.g), base.b);\n      base = hsv2rgb(vec3(hue, sat, val));\n#endif\n\n      vec2 pad = vec2(tris(seed * 34.0 + uTime * uSpeed / 10.0), tris(seed * 38.0 + uTime * uSpeed / 30.0)) - 0.5;\n      vec2 shift = vec2(0.0);\n      float invReach = 1.0;\n#ifdef REPEL\n      vec2 away = si + 0.5 + pad - repelAt;\n      float dist = length(away);\n      float q = dist * spread;\n      float cells = pushCells * exp(-q * q);\n      float moved = cells * inversesqrt(1.0 + cells * cells * 2.78);\n      shift = away * (moved / max(dist, 0.0001));\n      invReach = 1.0 / (1.0 - moved);\n#endif\n      float star = Star(gv - offset - pad - shift, flareSize, radial, invReach);\n      float twinkle = trisn(uTime * uSpeed + seed * 6.2831) * 0.5 + 1.0;\n      twinkle = mix(1.0, twinkle, uTwinkleIntensity);\n      col += star * twinkle * size * base;\n    }\n  }\n  return col;\n}\n\nvoid main() {\n  vec2 focalPx = uFocal * uResolution;\n  vec2 uv = (gl_FragCoord.xy - focalPx) / uResolution.y;\n  vec2 mouseNorm = uMouse - vec2(0.5);\n\n  vec2 repelAt = vec2(0.0);\n  float strength = 0.0;\n  float push = 0.0;\n  if (uAutoCenterRepulsion > 0.0) {\n    strength = uAutoCenterRepulsion;\n    push = strength * 0.05;\n  } else if (uMouseRepulsion > 0.5) {\n    repelAt = (uMouse * uResolution - focalPx) / uResolution.y;\n    strength = max(uRepulsionStrength, 0.0);\n    push = strength * 0.05 * uMouseActiveFactor;\n  } else {\n    uv += mouseNorm * 0.1 * uMouseActiveFactor;\n  }\n  float radius = 0.16 + 0.04 * strength;\n\n  vec2 radial = length(uv) > 0.0001 ? normalize(uv) : vec2(1.0, 0.0);\n  float angle = uRotationAngle;\n  uv = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * uv;\n  uv = mat2(uRotation.x, -uRotation.y, uRotation.y, uRotation.x) * uv;\n  radial = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * radial;\n  radial = mat2(uRotation.x, -uRotation.y, uRotation.y, uRotation.x) * radial;\n  repelAt = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * repelAt;\n  repelAt = mat2(uRotation.x, -uRotation.y, uRotation.y, uRotation.x) * repelAt;\n\n  vec3 col = vec3(0.0);\n  float layers = float(uLayers);\n  for (int k = 0; k < 8; k++) {\n    if (k >= uLayers) break;\n    float i = float(k) / layers;\n    float depth = fract(i + uDepth);\n    float scale = mix(20.0 * uDensity, 0.5 * uDensity, depth);\n    float fade = depth * smoothstep(1.0, 0.9, depth);\n    vec2 offset = vec2(i * 453.32);\n    col += StarLayer(uv * scale + offset, radial, repelAt * scale + offset, push * scale, 1.0 / (scale * radius)) * fade;\n  }\n  col *= uReveal;\n\n  if (uMode > 1.5) {\n    vec3 lit = col * smoothstep(0.0, 0.3, length(col));\n    float energy = max(max(lit.r, lit.g), lit.b);\n    vec3 tint = lit / max(energy, 0.0001);\n    vec3 ink = tint * (0.16 / max(dot(tint, vec3(0.2126, 0.7152, 0.0722)), 0.16));\n    float coverage = pow(min(energy * 1.3, 1.0), 1.3) * 0.92 * uOpacity;\n    outColor = uMode > 2.5 ? vec4(ink * coverage, coverage) : vec4(mix(uBackground, ink, coverage), 1.0);\n  } else if (uMode > 0.5) {\n    float alpha = min(smoothstep(0.0, 0.3, length(col)), 1.0) * uOpacity;\n    outColor = vec4(col * alpha, alpha);\n  } else {\n    outColor = vec4(mix(uBackground, col, uOpacity), 1.0);\n  }\n}";
  const IRID_FS = "#version 300 es\nprecision highp float;\nuniform vec2 uResolution;\nuniform float uTime;\nuniform vec3 uColor;\nuniform vec2 uMouse;\nuniform float uAmplitude;\nuniform float uScale;\nuniform float uRotation;\nuniform int uDetail;\nuniform float uWarp;\nuniform float uHue;\nuniform float uSaturation;\nuniform float uBrightness;\nuniform float uContrast;\nuniform float uGrain;\nuniform float uSeed;\nuniform float uFade;\nuniform float uOpacity;\nuniform sampler2D uField;\nuniform float uStir;\nuniform vec3 uPointer;\nuniform float uSheen;\nuniform vec4 uSwirls[6];\nin vec2 vUv;\nout vec4 outColor;\n\nvec3 hueRotate(vec3 c, float angle) {\n  const vec3 k = vec3(0.57735027);\n  float ca = cos(angle);\n  return c * ca + cross(k, c) * sin(angle) + k * dot(k, c) * (1.0 - ca);\n}\n\nfloat smootherstep(float edge, float x) {\n  float t = clamp(x / edge, 0.0, 1.0);\n  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);\n}\n\nfloat hash(vec2 p) {\n  p = fract(p * vec2(443.897, 441.423));\n  p += dot(p, p.yx + 19.19);\n  return fract((p.x + p.y) * p.x);\n}\n\nvoid main() {\n  float mr = min(uResolution.x, uResolution.y);\n  vec2 aspect = uResolution / mr;\n  vec2 st = vUv - texture(uField, vUv).rg * uStir;\n\n  for (int k = 0; k < 6; k++) {\n    vec4 swirl = uSwirls[k];\n    if (swirl.w == 0.0) continue;\n    vec2 delta = (st - swirl.xy) * aspect;\n    float angle = swirl.w * exp(-dot(delta, delta) / (swirl.z * swirl.z));\n    float ca = cos(angle);\n    float sa = sin(angle);\n    st = swirl.xy + vec2(ca * delta.x - sa * delta.y, sa * delta.x + ca * delta.y) / aspect;\n  }\n\n  vec2 uv = (st * 2.0 - 1.0) * aspect;\n  float c = cos(uRotation);\n  float s = sin(uRotation);\n  uv = mat2(c, -s, s, c) * uv / uScale;\n  uv += (uMouse - vec2(0.5)) * uAmplitude;\n\n  float d = -uTime * 0.5;\n  float a = 0.0;\n  for (int i = 0; i < 24; i++) {\n    if (i >= uDetail) break;\n    float fi = float(i);\n    a += cos(fi - d - a * uv.x * uWarp);\n    d += sin(uv.y * fi + a);\n  }\n  d += uTime * 0.5;\n  vec3 col = vec3(cos(uv * vec2(d, a)) * 0.6 + 0.4, cos(a + d) * 0.5 + 0.5);\n  col = cos(col * cos(vec3(d, a, 2.5)) * 0.5 + 0.5) * uColor;\n\n  vec2 toPointer = (vUv - uPointer.xy) * aspect;\n  col += col * uPointer.z * uSheen * 0.8 * exp(-dot(toPointer, toPointer) / 0.09);\n\n  col = hueRotate(col, uHue);\n  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));\n  col = mix(vec3(luma), col, uSaturation);\n  col = (col - 0.5) * uContrast + 0.5;\n  col *= uBrightness;\n  col += (hash(gl_FragCoord.xy + uSeed) - 0.5) * uGrain * 0.12;\n  col = clamp(col, 0.0, 1.0);\n\n  float alpha = uOpacity;\n  if (uFade > 0.0) {\n    vec2 px = vUv * uResolution;\n    float edge = uFade * mr * 0.5;\n    alpha *= smootherstep(edge, px.x) * smootherstep(edge, uResolution.x - px.x);\n    alpha *= smootherstep(edge, px.y) * smootherstep(edge, uResolution.y - px.y);\n  }\n  outColor = vec4(col * alpha, alpha);\n}";
  const IRID_VS = "#version 300 es\nin vec2 aPosition;\nout vec2 vUv;\nvoid main() {\n  vUv = aPosition * 0.5 + 0.5;\n  gl_Position = vec4(aPosition, 0.0, 1.0);\n}";
  const AURORA_VS = "#version 300 es\nin vec2 aPosition;\nvoid main() {\n  gl_Position = vec4(aPosition, 0.0, 1.0);\n}";
  const GALAXY_VS = "#version 300 es\nin vec2 aPosition;\nvoid main() {\n  gl_Position = vec4(aPosition, 0.0, 1.0);\n}";
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const toOklch = (rgb) => {
    const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const lab = [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
                 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
    return [lab[0], Math.hypot(lab[1], lab[2]), Math.atan2(lab[2], lab[1])];
  };
  const unwrapHues = (stops) => {
    const known = stops.findIndex((st) => st[1] > 0.02);
    let prev = known === -1 ? 0 : stops[known][2];
    return stops.map((st) => { let h = st[1] > 0.02 ? st[2] : prev; while (h - prev > Math.PI) h -= Math.PI * 2; while (h - prev < -Math.PI) h += Math.PI * 2; prev = h; return [st[0], st[1], h]; });
  };
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgbOf = (css) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = "#000"; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); const d = probe.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255]; };
  const cssVar = (n, fb) => (getComputedStyle(document.body).getPropertyValue(n).trim() || fb);

  // Each theme: its shaders, and a step(dt) that sets uniforms. Colours follow the current personality's accents.
  const THEMES = {
    aurora: { vs: AURORA_VS, fs: AURORA_FS, init: (st) => { st.clock = 0; st.px = 0; st.py = 0.5; st.reach = 0; st.reveal = 0; },
      step(gl, u, st, dt, ptr, W, H) {
        st.clock += dt * 0.9;
        st.reveal = Math.min(1, st.reveal + dt / 2.4);
        const f = 1 - Math.exp(-dt / 0.6);
        if (ptr.inside) { st.px += ((ptr.x - W / 2) / H - st.px) * f; st.py += (ptr.y / H - st.py) * f; }
        st.reach += ((ptr.inside ? 1 : 0) - st.reach) * (1 - Math.exp(-dt / (ptr.inside ? 0.9 : 1.4)));
        const stops = [cssVar("--accent", "#5eead4"), cssVar("--accent-2", "#818cf8"), cssVar("--accent", "#5eead4")];
        const pal = new Float32Array(15); unwrapHues(stops.map((c) => toOklch(rgbOf(c)))).forEach((s, i) => pal.set(s, i * 3));
        gl.uniform2f(u.uResolution, W, H); gl.uniform1f(u.uTime, st.clock);
        gl.uniform3fv(u.uStops, pal); gl.uniform1i(u.uStopCount, 3);
        gl.uniform1f(u.uAmplitude, 1.1); gl.uniform1f(u.uBlend, 0.6); gl.uniform1f(u.uHeight, 0.42); gl.uniform1f(u.uScale, 1);
        gl.uniform1f(u.uGlow, 0.7); gl.uniform1f(u.uBrightness, 0.85); gl.uniform1i(u.uLayers, 3); gl.uniform1f(u.uFlip, 0);
        gl.uniform3f(u.uPointer, st.px, st.py, st.reach); gl.uniform1f(u.uReveal, 1 - Math.pow(1 - st.reveal, 3));
        gl.uniform1f(u.uOpacity, 0.75); gl.uniform1f(u.uLightMode, 0);
      } },
    galaxy: { vs: GALAXY_VS, fs: GALAXY_FS, init: (st) => { Object.assign(st, { time: 0, gloss: 0, depth: 0, angle: 0, mx: 0.5, my: 0.5, active: 0, reveal: 0 }); },
      step(gl, u, st, dt, ptr, W, H) {
        const flight = 0.5 / 10;
        st.time += dt; st.gloss += dt * flight; st.depth += dt * flight; st.angle += dt * 0.05;
        st.reveal = Math.min(1, st.reveal + dt / 2.4);
        const f = 1 - Math.exp(-dt / 0.325);
        if (ptr.inside) { st.mx += (ptr.x / W - st.mx) * f; st.my += (1 - ptr.y / H - st.my) * f; }
        st.active += ((ptr.inside ? 1 : 0) - st.active) * f;
        const fade = Math.min(1, st.reveal / 0.35), hue = { companion: 300, venom: 80 }[document.body.dataset.persona] ?? 140;
        gl.uniform1f(u.uTime, st.time); gl.uniform2f(u.uResolution, W, H); gl.uniform2f(u.uFocal, 0.5, 0.5); gl.uniform2f(u.uRotation, 1, 0);
        gl.uniform1f(u.uGloss, st.gloss); gl.uniform1f(u.uDepth, st.depth); gl.uniform1f(u.uDensity, 1); gl.uniform1f(u.uHueShift, hue);
        gl.uniform1f(u.uSpeed, 1); gl.uniform2f(u.uMouse, st.mx, st.my); gl.uniform1f(u.uStarGlow, 0.05 * 0.3);
        gl.uniform1f(u.uFlareGain, 0.3); gl.uniform1f(u.uSquash, 0); gl.uniform1f(u.uSaturation, 0.35); gl.uniform1f(u.uMouseRepulsion, 0);
        gl.uniform1f(u.uTwinkleIntensity, 0.3); gl.uniform1f(u.uRotationAngle, st.angle); gl.uniform1f(u.uRepulsionStrength, 0);
        gl.uniform1f(u.uMouseActiveFactor, st.active); gl.uniform1f(u.uAutoCenterRepulsion, 0); gl.uniform1i(u.uLayers, 4);
        gl.uniform3fv(u.uColors, new Float32Array(12)); gl.uniform1i(u.uColorCount, 0); gl.uniform1f(u.uWarp, 0);
        gl.uniform1f(u.uReveal, fade * fade * (3 - 2 * fade)); gl.uniform1f(u.uMode, 1); gl.uniform3f(u.uBackground, 0, 0, 0); gl.uniform1f(u.uOpacity, 1);
      } },
    liquid: { vs: IRID_VS, fs: IRID_FS, init: (st) => { st.phase = 0; st.mouse = [0.5, 0.5]; st.presence = 0; },
      step(gl, u, st, dt, ptr, W, H) {
        st.phase += dt * 0.45;
        const f = 1 - Math.exp(-dt / 0.6), tx = ptr.inside ? ptr.x / W : 0.5, ty = ptr.inside ? 1 - ptr.y / H : 0.5;
        st.mouse[0] += (tx - st.mouse[0]) * f; st.mouse[1] += (ty - st.mouse[1]) * f;
        st.presence += ((ptr.inside ? 1 : 0) - st.presence) * (1 - Math.exp(-dt * 4));
        const c = rgbOf(cssVar("--accent-2", "#818cf8"));
        gl.uniform2f(u.uResolution, W, H); gl.uniform1f(u.uTime, st.phase); gl.uniform3f(u.uColor, 0.25 + c[0] * 0.35, 0.25 + c[1] * 0.35, 0.3 + c[2] * 0.4);
        gl.uniform2f(u.uMouse, st.mouse[0], st.mouse[1]); gl.uniform1f(u.uAmplitude, 0.1); gl.uniform1f(u.uScale, 1); gl.uniform1f(u.uRotation, 0);
        gl.uniform1i(u.uDetail, 8); gl.uniform1f(u.uWarp, 1); gl.uniform1f(u.uHue, 0); gl.uniform1f(u.uSaturation, 1);
        gl.uniform1f(u.uBrightness, 0.75); gl.uniform1f(u.uContrast, 1.1); gl.uniform1f(u.uGrain, 0); gl.uniform1f(u.uSeed, 0);
        gl.uniform1f(u.uFade, 0); gl.uniform1f(u.uOpacity, 0.55); gl.uniform1i(u.uField, 0); gl.uniform1f(u.uStir, 0);
        gl.uniform3f(u.uPointer, st.mouse[0], st.mouse[1], 0); gl.uniform1f(u.uSheen, 0.3); gl.uniform4fv(u.uSwirls, new Float32Array(24));
      } },
  };

  let canvas = null, gl = null, prog = null, theme = null, raf = 0, last = 0, st = {}, vao = null, fieldTex = null;
  const ptr = { x: 0, y: 0, inside: false };
  addEventListener("pointermove", (e) => { ptr.x = e.clientX; ptr.y = e.clientY; ptr.inside = true; }, { passive: true });
  document.addEventListener("pointerleave", () => { ptr.inside = false; });
  const SCALE = 0.6;   // render below screen resolution: soft backgrounds don't need more, and it saves battery

  function compile(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn("theme shader:", gl.getShaderInfoLog(s)); return null; } return s; }
  function build(t) {
    const v = compile(gl.VERTEX_SHADER, t.vs), f = compile(gl.FRAGMENT_SHADER, t.fs); if (!v || !f) return null;
    const p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.bindAttribLocation(p, 0, "aPosition"); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn("theme link:", gl.getProgramInfoLog(p)); return null; }
    const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace("[0]", "")] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }
  function size() { if (!canvas) return; const w = Math.max(1, Math.round(innerWidth * SCALE)), h = Math.max(1, Math.round(innerHeight * SCALE)); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } }
  function frame(now) {
    raf = 0;
    if (!theme || document.hidden) return;
    if (last && now - last < 32) { raf = requestAnimationFrame(frame); return; }   // about 30 fps
    const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 30; last = now;
    size();
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.p); gl.bindVertexArray(vao); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    const sp = { x: ptr.x * SCALE, y: ptr.y * SCALE, inside: ptr.inside };
    theme.step(gl, prog.u, st, dt, sp, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    raf = requestAnimationFrame(frame);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && theme && !raf) { last = 0; raf = requestAnimationFrame(frame); } });

  // name: "classic" (the soft blurred glow) or a key of THEMES. Returns false if WebGL2 isn't available.
  window.setZoroTheme = function (name) {
    document.body.dataset.theme = name;
    cancelAnimationFrame(raf); raf = 0; last = 0; theme = null;
    if (!THEMES[name]) { if (canvas) canvas.hidden = true; return true; }
    if (!canvas) {
      canvas = document.createElement("canvas"); canvas.className = "theme-bg"; canvas.setAttribute("aria-hidden", "true");
      document.body.prepend(canvas);
      gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!gl) { canvas.remove(); canvas = null; document.body.dataset.theme = "classic"; return false; }
      vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      fieldTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, fieldTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    }
    const t = THEMES[name], built = t._built || (t._built = build(t));
    if (!built) { canvas.hidden = true; document.body.dataset.theme = "classic"; return false; }
    prog = built; theme = t; st = {}; t.init(st); canvas.hidden = false; size();
    raf = requestAnimationFrame(frame);
    return true;
  };
  window.ZORO_THEMES = ["classic", ...Object.keys(THEMES)];
})();
