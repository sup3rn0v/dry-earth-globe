import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

// ---- Things worth changing -------------------------------------------------
const SAND = "#efb77f";      // the one colour of the whole globe
const OUTLINE = "#0000ee";   // country outlines: the blue of an unvisited link
const DAYLIGHT = 46;         // how far the lit side of the globe reaches round (degrees past the middle of the view)
const SUN_FROM = 28;         // degrees the light is raised above a pure left-hand light
const MORNING_SUN = 5;       // height of the sun above the ground, in degrees, that brings out the relief...
const MORNING_SUN_CLOSE = 9;  // ...and at the closest zoom, where the finer slopes are steeper
const START = { lat: 47, lon: 14 };   // the opening view, and where "Reset view" returns: over Europe
const CLOSEST = 1.225;       // nearest the viewer can come, in globe radii from the centre
// ----------------------------------------------------------------------------
// Heights are never stretched: every metre is drawn as a metre against this radius.
const RADIUS_M = 6371000;

// The heights come as a globe of six square faces (BASE points across each), and two finer levels cut
// into pieces of PAGE x PAGE points, four to a file, that are fetched only for the part of the globe in view.
const QUICK = 512, BASE = 1536, PAGE = 768;
const LEVELS = [{ n: 3072, across: 4 }, { n: 6144, across: 8 }];

const canvas = document.getElementById("globe");
const note = document.getElementById("note");
let caption = "";                         // the resting line at the bottom, once everything has loaded
const fail = (text) => { note.textContent = text; note.className = "bad"; };
const solved = () => { if (note.className === "bad") note.className = "off"; };
const touch = matchMedia("(pointer:coarse)").matches;
const calm = matchMedia("(prefers-reduced-motion:reduce)").matches;

const FULLSCREEN = "out vec2 q; void main(){ q = position.xy; gl_Position = vec4(position.xy, 0., 1.); }";

// Turns one height image into slope (rgb, true metres per metre) and height (a, in km).
const SLOPES = `
precision highp float; precision highp sampler2D;
uniform sampler2D tile; uniform float size; uniform vec2 origin; uniform ivec2 corner; uniform vec3 S, T, M; out vec4 o;
float h(ivec2 p){ vec3 c = texelFetch(tile, p, 0).rgb; return (c.r * 65280. + c.g * 255.) * 2. - 11000.; }
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy) + 1 + corner;
  float a = h(p+ivec2(-1,-1)), b = h(p+ivec2(0,-1)), c = h(p+ivec2(1,-1)),
        d = h(p+ivec2(-1, 0)), e = h(p),             f = h(p+ivec2(1, 0)),
        g = h(p+ivec2(-1, 1)), i = h(p+ivec2(0, 1)), j = h(p+ivec2(1, 1));
  float ds = ((c - a) + 4. * (f - d) + (j - g)) / 12. * size / 2.;
  float dt = ((g - a) + 4. * (i - b) + (j - c)) / 12. * size / 2.;
  vec2 st = (gl_FragCoord.xy + origin) * 2. / size - 1.;
  float r = length(vec3(st, 1.));
  o = vec4((S * ds + T * dt - M * dot(st, vec2(ds, dt))) * r / ${RADIUS_M}., e / 1000.);
}`;

const GLOBE_V = `
precision highp float; precision highp samplerCube;
uniform samplerCube ground; out vec3 dir;
void main(){
  dir = normalize(position);
  float km = textureLod(ground, dir, 0.).a;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(dir * (1. + km / 6371.), 1.);
}`;

const GLOBE_F = `
precision highp float; precision highp int; precision highp samplerCube; precision highp sampler2DArray; precision highp sampler2D;
uniform samplerCube ground; uniform sampler2DArray pages; uniform sampler2D table;
uniform vec3 sun, side, sand; uniform float texel, exposure, morning, fineFrom;
in vec3 dir; out vec4 o;

float hash(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z);
}
// Sand grain: the same everywhere, and unaware of height or place.
float grain(vec3 d, float px){
  float l = log2(1. / (px * 2.5)), a = floor(l), t = l - a;
  return mix(noise(d * exp2(a) + 7.), noise(d * exp2(a + 1.) + 7.), t) - .5;
}
vec4 piece(vec2 uv, float across, float slot){
  vec2 f = uv * across; f -= min(floor(f), across - 1.);
  return textureLod(pages, vec3((f * ${PAGE}. + 1.) / ${PAGE + 2}., slot - 1.), 0.);
}
// Lays the finer pieces that have arrived over the base globe, as far as this viewing size can show them.
// "reach" receives the spacing of the heights actually used.
vec4 refine(vec4 g, vec3 d, float px, out float reach){
  reach = texel;
  vec3 a = abs(d); int face; vec2 st;
  if (a.x >= a.y && a.x >= a.z) { face = d.x > 0. ? 0 : 1; st = vec2(d.x > 0. ? -d.z : d.z, -d.y) / a.x; }
  else if (a.y >= a.z) { face = d.y > 0. ? 2 : 3; st = vec2(d.x, d.y > 0. ? d.z : -d.z) / a.y; }
  else { face = d.z > 0. ? 4 : 5; st = vec2(d.z > 0. ? d.x : -d.x, -d.y) / a.z; }
  float shrink = pow(1. + dot(st, st), -.75);          // points crowd together towards the edges of a face
  float finer = log2(px / (2. / ${LEVELS[0].n}. * shrink));
  if (finer > 1.5) return g;
  vec2 uv = clamp(st * .5 + .5, 0., 1.);
  ivec2 c = ivec2(min(uv * 8., 7.));
  vec4 t = texelFetch(table, ivec2(c.x, face * 8 + c.y), 0) * 255.;
  if (t.b > .5) { float w = clamp(1.5 - finer, 0., 1.) * t.a / 255.; g = mix(g, piece(uv, 4., t.b), w); reach = mix(reach, texel * .5, w); }
  if (t.r > .5) { float w = clamp((fineFrom - finer - 1.) / .6, 0., 1.) * t.g / 255.; if (w > 0.) { g = mix(g, piece(uv, 8., t.r), w); reach = mix(reach, texel * .25, w); } }
  return g;
}
// Walks from the ground towards the sun and asks whether real terrain stands in the way.
float shade(vec3 d, vec3 sun, float km, float px, float reach){
  if (dot(d, sun) < -.06) return 0.;
  vec3 from = d * (1. + km / 6371.);
  float near = max(reach, px), s = near * 1.5, open = 1., unused;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  s *= 1. + .12 * jitter;
  for (int i = 0; i < 44; i++) {
    vec3 p = from + sun * s; float r = length(p), ray = (r - 1.) * 6371.;
    if (ray > 8.5) break;
    float size = max(s * .06, near);
    float ground_km = refine(textureLod(ground, p, max(log2(size / texel), 0.)), p, size, unused).a;
    open = min(open, .5 + .5 * (ray - ground_km) / 6371. / s / .00465);   // .00465 = the sun's real half-width
    if (open <= 0.) return 0.;
    s *= 1.13;
  }
  return smoothstep(0., 1., open);
}
void main(){
  vec3 d = normalize(dir), dx = dFdx(d), dy = dFdy(d);
  float px = max(length(dx), length(dy)), reach;
  vec4 g = refine(texture(ground, d, -.5), d, sqrt(length(cross(dx, dy))), reach);
  vec3 n = normalize(d - g.xyz);
  // One sun for the whole planet would show real, unstretched relief only along the edge of night.
  // So, as in photo maps of the Moon, every place is lit as on its own early morning: the light comes
  // from the same side everywhere, but never stands higher than the morning sun. Heights are untouched.
  float alt = asin(clamp(dot(d, sun), -1., 1.));
  float low = min(alt, morning);
  vec3 toLight = normalize(side - d * dot(d, side)), here = toLight * cos(low) + d * sin(low);
  float flatLight = max(sin(low), 0.);
  // Light thrown back by the surrounding sand, so that shaded slopes keep their shape.
  float bounced = .17 * flatLight * (1. + 1.8 * dot(n, toLight));
  float relief = (max(dot(n, here), 0.) * shade(d, here, g.a, px, reach) + bounced) / (1.17 * flatLight + .012);
  float light = exposure * relief * pow(max(sin(alt), 0.) + .004, .62) + .004;   // the last bit keeps the night side just visible
  vec3 c = sand * light * (1. + .10 * grain(d, px));
  c = c / (1. + .28 * c);
  c = mix(c * 12.92, 1.055 * pow(max(c, 0.), vec3(1. / 2.4)) - .055, step(.0031308, c));
  o = vec4(c + (hash(vec3(gl_FragCoord.xy, 1.)) - .5) / 255., 1.);
}`;

// Country outlines: each short stretch is a thin strip, a fixed number of pixels wide, laid on the ground.
const LINE_V = `
precision highp float; precision highp samplerCube;
uniform samplerCube ground; uniform vec2 screen; uniform float width;
in vec3 a, b; out vec3 dir; out float across;
vec4 place(vec3 d){ return projectionMatrix * modelViewMatrix * vec4(d * (1. + textureLod(ground, d, 0.).a / 6371.), 1.); }
void main(){
  vec4 p = place(a), q = place(b);
  vec2 along = (q.xy / q.w - p.xy / p.w) * screen; float l = length(along); along = l > 1e-4 ? along / l : vec2(1., 0.);
  vec4 c = position.x < .5 ? p : q;
  dir = position.x < .5 ? a : b;
  across = position.y * (width + 1.);
  vec2 shift = vec2(-along.y, along.x) * across + along * (position.x - .5) * width * .8;
  gl_Position = vec4(c.xy + shift / screen * c.w, 0., c.w);
}`;
const LINE_F = `
precision highp float;
uniform vec3 viewer, sun, ink, inkAtNight; uniform float width; in vec3 dir; in float across; out vec4 o;
void main(){
  vec3 d = normalize(dir);
  float seen = smoothstep(1., 1.03, dot(d, viewer));            // nothing from beyond the horizon
  float a = seen * clamp(width - abs(across) + .5, 0., 1.);
  if (a <= 0.) discard;
  o = vec4(mix(inkAtNight, ink, smoothstep(0., .22, dot(d, sun))), a);
}`;

// The six faces of the cube the heights were cut from: right, down and outward directions.
const FACES = [
  [[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]],
  [[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, -1, 0]],
  [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]],
].map((f) => f.map((v) => new THREE.Vector3(...v)));
const onFace = (f, s, t) => FACES[f][2].clone().addScaledVector(FACES[f][0], s).addScaledVector(FACES[f][1], t).normalize();
const onGlobe = (lat, lon) => new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - lat), THREE.MathUtils.degToRad(lon));

async function start() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  if (!renderer.extensions.has("EXT_color_buffer_float") && !renderer.extensions.has("EXT_color_buffer_half_float")) {
    throw new Error("This device's graphics cannot draw the globe.");
  }
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0);
  const camera = new THREE.PerspectiveCamera(26, 1, 0.01, 30);

  // Room for the finer pieces: about 5 MB of graphics memory each, on top of 150 MB for the base globe.
  const SLOTS = touch || (navigator.deviceMemory ?? 8) < 8 ? 28 : 80;
  const pages = new THREE.WebGLArrayRenderTarget(PAGE + 2, PAGE + 2, SLOTS, { depthBuffer: false });
  Object.assign(pages.texture, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace,
    generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  // For each of the 8 x 8 cells of each face: which slot holds its finest piece, how far it has faded in,
  // and the same for the level above.
  const table = new THREE.DataTexture(new Uint8Array(8 * 48 * 4), 8, 48);

  const uniforms = {
    ground: { value: null }, pages: { value: pages.texture }, table: { value: table }, texel: { value: 0 }, fineFrom: { value: 0.6 },
    sun: { value: new THREE.Vector3() }, side: { value: new THREE.Vector3() },
    exposure: { value: 1.35 }, morning: { value: 0 }, sand: { value: new THREE.Color(SAND) },
  };
  const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 720, 360), new THREE.ShaderMaterial({
    uniforms, vertexShader: GLOBE_V, fragmentShader: GLOBE_F, glslVersion: THREE.GLSL3,
  }));
  globe.visible = false;
  scene.add(globe);

  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = !calm;
  controls.dampingFactor = 0.07;
  controls.minDistance = CLOSEST;

  // The light is fixed to the viewer: it stays on the same side however the globe is turned.
  const fromLeft = (past) => {
    const a = THREE.MathUtils.degToRad(past), up = THREE.MathUtils.degToRad(SUN_FROM);
    return new THREE.Vector3(-Math.cos(up) * Math.cos(a), Math.sin(up) * Math.cos(a), Math.sin(a));
  };
  const sunFromViewer = fromLeft(DAYLIGHT), sideFromViewer = fromLeft(-8);

  // The globe takes a few hundred MB of graphics memory. Give it back at once on leaving, or a few quick
  // reloads would pile up and run out.
  let leaving = false;
  addEventListener("pagehide", () => { leaving = true; renderer.dispose(); renderer.forceContextLoss(); });
  addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });
  canvas.addEventListener("webglcontextlost", () => {
    if (leaving) return;
    canvas.style.display = "none";
    fail("The graphics card ran out of memory. Reload the page to try again.");
  });

  // ---- Drawing, only when something changed ----
  let queued = false, flight = null, fitted = 0;
  const draw = (now) => {
    queued = false;
    if (flight) flight(now);
    const height = camera.position.length() - 1;
    controls.rotateSpeed = height * (0.1 + 0.16 * Math.min(1, height / 3.5));   // slower as the ground comes nearer
    controls.zoomSpeed = 1.25 * height / (height + 1);                           // and so does the zoom
    const near = 1 - THREE.MathUtils.smoothstep(height, CLOSEST - 1, 1.8);
    uniforms.morning.value = THREE.MathUtils.degToRad(MORNING_SUN + (MORNING_SUN_CLOSE - MORNING_SUN) * near);
    const moving = controls.update();
    uniforms.sun.value.copy(sunFromViewer).applyQuaternion(camera.quaternion);
    uniforms.side.value.copy(sideFromViewer).applyQuaternion(camera.quaternion);
    const fading = pieces.update(now);
    outlines.update();
    renderer.render(scene, camera);
    if (moving || fading || flight) redraw();
  };
  const redraw = () => { if (!queued && !leaving) { queued = true; requestAnimationFrame(draw); } };
  const touched = () => { if (note.className !== "bad") note.className = "off"; };
  controls.addEventListener("change", redraw);
  controls.addEventListener("start", () => { flight = null; controls.enableDamping = !calm; touched(); redraw(); });

  const fit = () => {
    const w = innerWidth, h = innerHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
    const distance = 1.09 / Math.sin(half);
    controls.maxDistance = distance * 1.6;
    // Keep the zoom the viewer chose; only the resting distance follows the window.
    const height = fitted ? (camera.position.length() - 1) * (distance - 1) / (fitted - 1) : distance - 1;
    camera.position.setLength(1 + Math.max(height, CLOSEST - 1));
    fitted = distance;
    redraw();
  };

  canvas.addEventListener("keydown", (e) => {
    const s = new THREE.Spherical().setFromVector3(camera.position), step = 0.09 * Math.min(1, (s.radius - 1) * 0.28);
    if (e.key === "ArrowLeft") s.theta -= step;
    else if (e.key === "ArrowRight") s.theta += step;
    else if (e.key === "ArrowUp") s.phi -= step;
    else if (e.key === "ArrowDown") s.phi += step;
    else if (e.key === "+" || e.key === "=") s.radius = 1 + (s.radius - 1) / 1.15;
    else if (e.key === "-") s.radius = 1 + (s.radius - 1) * 1.15;
    else return;
    e.preventDefault();
    flight = null;
    s.radius = Math.min(controls.maxDistance, Math.max(controls.minDistance, s.radius));
    camera.position.setFromSpherical(s.makeSafe());
    touched();
    redraw();
  });

  // ---- Reset: fly back to the opening view ----
  document.getElementById("reset").addEventListener("click", () => {
    if (note.className !== "bad") {       // the bottom line comes back too, unless a warning is showing
      if (caption) note.textContent = caption;
      note.className = "";
    }
    const from = new THREE.Spherical().setFromVector3(camera.position);
    const to = new THREE.Spherical().setFromVector3(onGlobe(START.lat, START.lon).multiplyScalar(fitted));
    const turn = ((to.theta - from.theta + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;   // the short way round
    const begun = performance.now(), lasts = calm ? 0 : 900;
    controls.enableDamping = false;       // drops whatever spin was left from the last drag
    flight = (now) => {
      const t = lasts ? Math.min(1, Math.max(0, now - begun) / lasts) : 1, k = t * t * (3 - 2 * t);
      camera.position.setFromSphericalCoords(1 + (from.radius - 1) * ((to.radius - 1) / (from.radius - 1)) ** k,
        from.phi + (to.phi - from.phi) * k, from.theta + turn * k);
      if (t === 1) { flight = null; controls.enableDamping = !calm; }
    };
    redraw();
  });

  // ---- Heights ----
  const bench = new THREE.Scene(), eye = new THREE.Camera();
  const cutter = new THREE.ShaderMaterial({
    uniforms: { tile: { value: null }, size: { value: 0 }, origin: { value: new THREE.Vector2() }, corner: { value: new THREE.Vector2() }, S: { value: null }, T: { value: null }, M: { value: null } },
    vertexShader: FULLSCREEN, fragmentShader: SLOPES, glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
  });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cutter);
  sheet.frustumCulled = false;
  bench.add(sheet);

  const fetchHeights = async (name, progress) => {
    const r = await fetch(`heights/${name}.webp`);
    if (!r.ok) throw new Error(`Height piece ${name} did not load (${r.status}).`);
    const parts = [], reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); progress?.(value.length);
    }
    return createImageBitmap(new Blob(parts, { type: "image/webp" }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  };
  const upload = (image, wide) => {
    if (image.width !== wide) throw new Error("A height piece has the wrong size.");
    return Object.assign(new THREE.Texture(image), { flipY: false, generateMipmaps: false, minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter, colorSpace: THREE.NoColorSpace, needsUpdate: true });
  };
  const discard = (texture) => { texture.dispose(); texture.image.close(); };
  const cut = (texture, target, layer, face, size, x = 0, y = 0, cornerX = 0, cornerY = 0) => {
    const u = cutter.uniforms;
    u.tile.value = texture; u.size.value = size; u.origin.value.set(x, y); u.corner.value.set(cornerX, cornerY);
    [u.S.value, u.T.value, u.M.value] = FACES[face];
    renderer.setRenderTarget(target, layer);
    renderer.render(bench, eye);
    renderer.setRenderTarget(null);
  };

  let current = null;
  const loadGlobe = async (size, progress) => {
    const images = await Promise.all(FACES.map((_, i) => fetchHeights(`${size}-${i}`, progress)));
    if (leaving) return;
    const target = new THREE.WebGLCubeRenderTarget(size, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.NoColorSpace, depthBuffer: false,
      generateMipmaps: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    });
    images.forEach((image, i) => {
      target.texture.generateMipmaps = i === 5;
      const texture = upload(image, size + 2);
      cut(texture, target, i, i, size);
      discard(texture);
    });
    current?.dispose();
    current = target;
    uniforms.ground.value = target.texture;
    uniforms.texel.value = 2 / size;
    globe.visible = true;
    redraw();
  };

  // The finer pieces: decide which ones the view needs, fetch the most central first, and let each fade in.
  const pieces = (() => {
    const all = LEVELS.flatMap(({ n, across }, level) => FACES.flatMap((_, face) =>
      Array.from({ length: across * across }, (_, k) => {
        const i = k % across, j = Math.floor(k / across), at = (v) => (v / across) * 2 - 1;
        const middle = onFace(face, at(i + .5), at(j + .5));
        const s = at(i + .5), t = at(j + .5);
        return { level, face, i, j, n, across, middle, file: `${n}-${face}-${i >> 1}-${j >> 1}`,
          radius: Math.max(...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => onFace(face, at(i + a), at(j + b)).distanceTo(middle))),
          texel: 2 / n * (1 + s * s + t * t) ** -.75, slot: -1, state: "away", since: 0, wanted: 0, fade: 0, retry: 0 };
      })));
    const slots = Array(SLOTS).fill(null), frustum = new THREE.Frustum(), m = new THREE.Matrix4(), v = new THREE.Vector3();
    let ready = false, loading = 0, round = 0, lastView = "", changed = false, queue = [];

    const write = (p) => {
      const step = 8 / p.across, on = p.slot >= 0 && p.state === "here";
      for (let y = 0; y < step; y++) for (let x = 0; x < step; x++) {
        const o = ((p.face * 8 + p.j * step + y) * 8 + p.i * step + x) * 4 + (p.level ? 0 : 2);
        table.image.data[o] = on ? p.slot + 1 : 0;
        table.image.data[o + 1] = on ? Math.round(p.fade * 255) : 0;
      }
      changed = true;
    };
    const choose = () => {
      const eyeAt = camera.position, far = eyeAt.length(), rim = Math.acos(1 / far);
      frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const perPixel = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / renderer.domElement.height;
      const seen = [], ball = new THREE.Sphere();
      for (const p of all) {
        const away = Math.acos(Math.min(1, p.middle.dot(eyeAt) / far));
        if (away - p.radius > rim || !frustum.intersectsSphere(ball.set(p.middle, p.radius))) continue;
        v.copy(eyeAt).sub(p.middle);
        const distance = v.length(), tilt = Math.max(.08, v.dot(p.middle) / distance);
        const finer = Math.log2(Math.max(distance - p.radius, far - 1) * perPixel / Math.sqrt(tilt) / p.texel);
        seen.push([p, finer, away]);
      }
      // If the view would need more of the finest pieces than there is room for, bring that level in later,
      // everywhere at once, so no piece stands out from its neighbours.
      let from = .6, list;
      do { list = seen.filter(([p, finer]) => finer < (p.level ? from : 1.5)); from -= .2; } while (list.length > SLOTS && from > -4);
      uniforms.fineFrom.value = from + .2;
      list.sort((a, b) => a[0].level - b[0].level || a[2] - b[2]);
      round++;
      queue = list.slice(0, SLOTS).map(([p]) => { p.wanted = round; return p; }).filter((p) => p.state === "away");
    };
    const room = () => {
      let k = slots.indexOf(null);
      if (k >= 0) return k;
      let best = -1;
      slots.forEach((p, i) => { if (p.state === "here" && p.wanted !== round && (best < 0 || p.wanted < slots[best].wanted)) best = i; });
      if (best >= 0) { const p = slots[best]; p.state = "away"; write(p); p.slot = -1; }
      return best;
    };
    const next = () => {
      while (ready && !leaving && loading < 6 && queue.length) {
        const file = queue[0].file, group = [];
        for (const p of queue) {
          if (p.file !== file || p.state !== "away" || p.retry > performance.now()) continue;
          const k = room();
          if (k < 0) break;
          slots[k] = p; p.slot = k; p.state = "coming"; group.push(p);
        }
        queue = queue.filter((p) => p.file !== file);
        if (!group.length) continue;
        loading++;
        fetchHeights(file).then((image) => {
          if (leaving) return;
          const texture = upload(image, (PAGE + 4) * 2);
          for (const p of group) {
            cut(texture, pages, p.slot, p.face, p.n, p.i * PAGE - 1, p.j * PAGE - 1, (p.i & 1) * (PAGE + 4), (p.j & 1) * (PAGE + 4));
            p.retry = 0; p.state = "here"; p.fade = calm ? 1 : 0; p.since = performance.now();
            write(p);
          }
          discard(texture);
          if (!all.some((p) => p.retry)) solved();
        }).catch((e) => {
          if (leaving) return;
          console.error(e);
          for (const p of group) { slots[p.slot] = null; p.slot = -1; p.state = "away"; p.retry = performance.now() + 15000; }
          fail("Some of the finer detail did not load, so parts of the globe look smoother than they are.");
        }).finally(() => { loading--; next(); redraw(); });
      }
    };
    return {
      all, slots,
      busy: () => loading + queue.length,
      open: () => { ready = true; lastView = ""; redraw(); },
      update: (now) => {
        if (!ready) return false;
        camera.updateMatrixWorld();
        const view = [...camera.position.toArray(), camera.aspect, renderer.domElement.height].join();
        if (view !== lastView) { lastView = view; choose(); next(); }
        let fading = false;
        for (const p of slots) if (p?.state === "here" && p.fade < 1) {
          p.fade = Math.min(1, Math.max(0, now - p.since) / 350); write(p); fading ||= p.fade < 1;
        }
        if (changed) { table.needsUpdate = true; changed = false; }
        return fading;
      },
    };
  })();

  // ---- Country outlines ----
  const outlines = (() => {
    const button = document.getElementById("borders");
    const ink = {
      ground: uniforms.ground, sun: uniforms.sun, viewer: { value: camera.position }, screen: { value: new THREE.Vector2() }, width: { value: 1 },
      ink: { value: new THREE.Color().setStyle(OUTLINE, THREE.LinearSRGBColorSpace) }, inkAtNight: { value: new THREE.Color().setStyle("#5f7dff", THREE.LinearSRGBColorSpace) },
    };
    const material = new THREE.ShaderMaterial({ uniforms: ink, vertexShader: LINE_V, fragmentShader: LINE_F, glslVersion: THREE.GLSL3,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    let on = false, lines = null;
    const build = (rows) => {
      const at = [];
      for (const [, ...c] of rows) {
        let x = c[0] / 1000, y = c[1] / 1000, p = onGlobe(y, x);
        for (let k = 2; k < c.length; k += 2) {
          const dx = c[k] / 1000, dy = c[k + 1] / 1000, steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / .5) || 1;
          for (let s = 1; s <= steps; s++) {        // long straight borders follow their line of latitude
            const q = onGlobe(y + dy * s / steps, x + dx * s / steps);
            at.push(p.x, p.y, p.z, q.x, q.y, q.z); p = q;
          }
          x += dx; y += dy;
        }
      }
      const g = new THREE.InstancedBufferGeometry(), both = new THREE.InstancedInterleavedBuffer(new Float32Array(at), 6);
      g.setAttribute("position", new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      g.setAttribute("a", new THREE.InterleavedBufferAttribute(both, 3, 0));
      g.setAttribute("b", new THREE.InterleavedBufferAttribute(both, 3, 3));
      const mesh = new THREE.Mesh(g, material);
      mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 1;
      scene.add(mesh);
      return mesh;
    };
    const load = async () => {
      const r = await fetch("borders.json");
      if (!r.ok) throw new Error(`borders.json: ${r.status}`);
      const rows = await r.json();
      return { far: build(rows.filter((w) => w[0] === "far")), near: build(rows.filter((w) => w[0] === "near")) };
    };
    button.addEventListener("click", async () => {
      on = !on;
      button.setAttribute("aria-pressed", on);
      if (on && !lines) {
        lines = load();
        try { lines = await lines; solved(); } catch (e) {
          console.error(e);
          lines = null; on = false; button.setAttribute("aria-pressed", false);
          fail("The country outlines did not load. Press the button to try again.");
        }
      }
      redraw();
    });
    button.disabled = false;
    return {
      update: () => {
        if (!lines?.far) return;
        const height = camera.position.length() - 1, km = height * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 6371 / innerHeight;
        lines.far.visible = on && km > 5;
        lines.near.visible = on && km <= 5;
        const ratio = renderer.getPixelRatio();
        ink.screen.value.set(renderer.domElement.width / 2, renderer.domElement.height / 2);
        ink.width.value = ratio * (.45 + .35 * Math.min(1, Math.max(0, (12 - km) / 10)));   // half the width, in pixels
      },
    };
  })();

  camera.position.copy(onGlobe(START.lat, START.lon));
  fit();
  addEventListener("resize", fit);

  // A small set first, so the globe appears at once, then the full base globe, then the finer pieces.
  await loadGlobe(QUICK);
  if (leaving) return;
  try {
    let got = 0;
    await loadGlobe(BASE, (b) => { got += b; if (note.className !== "off") note.textContent = `Sharpening… ${(got / 1e6).toFixed(0)} of 10 MB`; });
    caption = `Drag to turn, ${touch ? "pinch" : "scroll"} to zoom. Real heights, not stretched: NOAA ETOPO 2022. By\u00a0Rodrigo\u00a0Estrada\u00a0Gil,\u00a02026.`;
    if (note.className !== "bad") note.textContent = caption;
    pieces.open();
  } catch (e) {
    console.error(e);
    fail("The detailed heights did not load, so this is the coarse version. Reload the page to try again.");
  }
}

start().catch((e) => { console.error(e); fail(`The globe could not be drawn. ${e.message}`); });
