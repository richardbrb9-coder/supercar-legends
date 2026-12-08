// Supercar Legends: the graphics uplift. It dresses up the cars the builder already makes in code (so the sliders, paints
// and finishes all still work).
//  - EVERY car gets the cheap parts: a photo studio with strip lights to reflect in the garage, a shadow of its own shape
//    on the ground (garage and races), and a soft glow round its lamps that grows at night and under braking.
//  - The Italian V8, seen close up (the garage, and your own car in a race), gets the rest as well: shaded paint with
//    pressed-in panel lines, tinted glass, carbon weave, mesh grilles, rounder tyres and finer wheels, clear lamp covers.
// Everything is drawn in code (small canvas pictures and a few lines of shader), so there is nothing extra to download
// but this file.
import * as THREE from './lib/three.module.min.js';

// ---------------------------------------------------------------------------------------------------------------------
//  PAINT: shading where less light gets in (under the car, inside the wheel arches, low on the sills), and panel lines
//  that are really pressed into the surface, so the reflections bend over them
// ---------------------------------------------------------------------------------------------------------------------
// axles: [front x, rear x]; wheelY: how high the wheel centres are; archR: the radius of the wheel arches; ride: ride height
export function paintShading(mat, { axles, wheelY, archR, ride }, bump = null) {
    mat.clearcoatRoughness = Math.min(mat.clearcoatRoughness, 0.035);
    mat.envMapIntensity = 1.12;
    mat.onBeforeCompile = sh => {
        sh.uniforms.upAxle = { value: new THREE.Vector2(axles[0], axles[1]) };
        sh.uniforms.upWheel = { value: new THREE.Vector3(wheelY, archR, ride) };
        if (bump) sh.uniforms.upBump = { value: bump };
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vUpP; varying vec3 vUpN;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUpP = position; vUpN = normal;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
varying vec3 vUpP; varying vec3 vUpN; uniform vec2 upAxle; uniform vec3 upWheel;`)
            .replace('#include <normalmap_pars_fragment>', `#include <normalmap_pars_fragment>
#ifdef UP_BUMP
uniform sampler2D upBump;
// how steeply the pressed-in panel lines slope here (it fades away where the picture is seen very small, or stretched)
vec2 upSlope() {
    vec2 dx = dFdx( vMapUv ), dy = dFdy( vMapUv ); float h = texture2D( upBump, vMapUv ).r;
    float k = 1.0 - smoothstep( 0.0025, 0.008, max( length( dx ), length( dy ) ) );
    return 0.0018 * k * vec2( texture2D( upBump, vMapUv + dx ).r - h, texture2D( upBump, vMapUv + dy ).r - h );
}
vec3 upBend( vec3 pos, vec3 nrm, vec2 dH, float face ) {
    vec3 sx = normalize( dFdx( pos ) ), sy = normalize( dFdy( pos ) ), r1 = cross( sy, nrm ), r2 = cross( nrm, sx );
    float det = dot( sx, r1 ) * face;
    vec3 grad = sign( det ) * ( dH.x / max( 1e-6, length( dFdx( pos ) ) ) * r1 + dH.y / max( 1e-6, length( dFdy( pos ) ) ) * r2 );
    return normalize( abs( det ) * nrm - grad );
}
#endif`)
            // the pressed-in panel lines bend the light on the paint (whatever its finish) ...
            .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifdef UP_BUMP
    vec2 upDH = upSlope();
    normal = upBend( - vViewPosition, normal, upDH, faceDirection );
#endif`)
            // ... and the reflections in the clear coat on top
            .replace('#include <clearcoat_normal_fragment_maps>', `#include <clearcoat_normal_fragment_maps>
#if defined( UP_BUMP ) && defined( USE_CLEARCOAT )
    clearcoatNormal = upBend( - vViewPosition, clearcoatNormal, upDH, faceDirection );
#endif`)
            .replace('#include <opaque_fragment>', `{
    float upDown = smoothstep( 0.5, 0.95, vUpN.y * UP_FLIP );
    float upD = min( length( vec2( vUpP.x - upAxle.x, vUpP.y - upWheel.x ) ), length( vec2( vUpP.x - upAxle.y, vUpP.y - upWheel.x ) ) ) - upWheel.y;
    float upLip = ( 1.0 - smoothstep( 0.0, 0.06, upD ) ) * 0.22;
    float upLow = ( 1.0 - smoothstep( upWheel.z - 0.01, upWheel.z + 0.11, vUpP.y ) ) * 0.3;
    outgoingLight *= 1.0 - max( upDown * 0.82, max( upLip, upLow ) );
}
#include <opaque_fragment>`);
        // (the body's own points face inwards, so 'down' is the other way round)
        sh.fragmentShader = sh.fragmentShader.replace('UP_FLIP', '1.0');
        if (bump) sh.fragmentShader = '#define UP_BUMP\n' + sh.fragmentShader;
    };
    mat.customProgramCacheKey = () => 'upPaint' + (bump ? 'B' : '');
    if (bump) mat.userData.upBump = bump;
    return mat;
}
// The picture that says how deep the panel lines are: the car's own panel lines drawn again in black on white, softened a
// little so that each gap has sloping edges. draw(ctx): draws the lines (the same code that draws them on the paint)
export function panelBump(draw) {
    const W = 1024, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    draw(x, W, H);
    // (soften: where the browser can blur a canvas, the picture is drawn over itself slightly blurred)
    try { if ('filter' in x) { const b = document.createElement('canvas'); b.width = W; b.height = H; const bx = b.getContext('2d'); bx.filter = 'blur(1.6px)'; bx.drawImage(c, 0, 0); x.setTransform(1, 0, 0, 1, 0, 0); x.drawImage(b, 0, 0); } } catch (e) { /* left sharp */ }
    const t = new THREE.CanvasTexture(c); t.anisotropy = 4; t.userData.own = true;
    return t;
}

// ---------------------------------------------------------------------------------------------------------------------
//  GLASS: darker and more mirror-like the more side-on you look at it, as real glass is
// ---------------------------------------------------------------------------------------------------------------------
export function glassShading(mat) {
    mat.envMapIntensity = 1.5;
    mat.onBeforeCompile = sh => {
        sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `if ( diffuseColor.a < 0.97 ) {
    float upF = pow( 1.0 - saturate( abs( dot( normalize( vViewPosition ), normal ) ) ), 3.0 );
    diffuseColor.a = mix( min( 0.97, diffuseColor.a + 0.12 ), 0.98, upF );
}
#include <opaque_fragment>`);
    };
    mat.customProgramCacheKey = () => 'upGlass';
    return mat;
}
// a clear, shiny cover (over the lamps): it adds only its reflections to the picture, so the lamp under it is not dimmed
export function coverMaterial() {
    return new THREE.MeshPhysicalMaterial({ color: 0x000000, roughness: 0.03, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, envMapIntensity: 0.45 });
}

// ---------------------------------------------------------------------------------------------------------------------
//  CARBON FIBRE and GRILLE MESH: patterns worked out by the graphics chip from where each point is on the car,
//  so no picture is needed and the pattern stays the same size whatever shape the part is
// ---------------------------------------------------------------------------------------------------------------------
const PLANE = `vec3 upA = abs( vUpN ); vec2 upUV = upA.y > upA.x && upA.y > upA.z ? vUpP.xz : ( upA.x > upA.z ? vUpP.zy : vUpP.xy );`;
function withPosition(mat, key, colour, rough) {
    mat.onBeforeCompile = sh => {
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vUpP; varying vec3 vUpN;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUpP = position; vUpN = normal;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vUpP; varying vec3 vUpN;')
            .replace('#include <color_fragment>', '#include <color_fragment>\n' + colour)
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + rough);
    };
    mat.customProgramCacheKey = () => key;
    return mat;
}
// a 2-by-2 twill weave: bands of thread that run across and down in turn, in diagonal steps
export function weaveMaterial() {
    return withPosition(new THREE.MeshPhysicalMaterial({ color: 0x121417, metalness: 0.3, roughness: 0.45, clearcoat: 0.35, clearcoatRoughness: 0.16, side: THREE.DoubleSide }), 'upWeave', `float upTow = 0.0; float upFade = 0.0;
{
    ${PLANE}
    upUV *= 190.0;
    vec2 upC = floor( upUV ), upFr = fract( upUV );
    upTow = mod( upC.x - upC.y, 4.0 ) < 2.0 ? 1.0 : 0.0;
    float upT = upTow > 0.5 ? upFr.x : upFr.y;
    upFade = clamp( 1.2 - length( fwidth( upUV ) ) * 0.9, 0.0, 1.0 );
    diffuseColor.rgb *= mix( 1.0, mix( 0.55, 1.6, upTow ) * ( 0.6 + 0.4 * sin( upT * 3.14159 ) ), upFade );
}`, `roughnessFactor = mix( roughnessFactor, mix( 0.6, 0.3, upTow ), upFade );`);
}
// a black honeycomb mesh, for the floors of the air intakes
export function meshMaterial() {
    return withPosition(new THREE.MeshStandardMaterial({ color: 0x30343b, metalness: 0.55, roughness: 0.42, side: THREE.DoubleSide }), 'upMesh', `{
    ${PLANE}
    upUV *= 62.0;
    vec2 upR = vec2( 1.0, 1.7320508 ), upH = upR * 0.5;
    vec2 upA2 = mod( upUV, upR ) - upH, upB2 = mod( upUV - upH, upR ) - upH;
    vec2 upG = dot( upA2, upA2 ) < dot( upB2, upB2 ) ? upA2 : upB2;
    float upEdge = 0.5 - max( abs( upG.x ), dot( abs( upG ), normalize( upR ) ) );
    float upFade = clamp( 1.2 - length( fwidth( upUV ) ) * 1.1, 0.0, 1.0 );
    float upHole = smoothstep( 0.05, 0.12, upEdge );
    diffuseColor.rgb *= mix( 0.42, 1.0 - upHole * 0.97, upFade );
}`, '');
}

// ---------------------------------------------------------------------------------------------------------------------
//  WHEELS: a low tyre with flat sidewalls, moulded lettering and a cut tread; spokes with bevelled edges that dish in
//  towards the hub; a stepped rim; a brake calliper that curves round the disc, and a dark centre to the disc
// ---------------------------------------------------------------------------------------------------------------------
let TYRE_MAPS = null;
// The lettering is made up (the app's own name and a made-up model name): no real tyre maker's name or logo.
function tyreMaps() {
    if (TYRE_MAPS) return TYRE_MAPS;
    // across the picture = once round the tyre; down = outer sidewall (top 30%), tread (middle 40%), inner sidewall
    const W = 2048, H = 256, mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
    const col = mk(), bump = mk(), x = col.getContext('2d'), b = bump.getContext('2d'), S0 = H * 0.3, S1 = H * 0.7;
    x.fillStyle = '#1d1e21'; x.fillRect(0, 0, W, H); b.fillStyle = '#808080'; b.fillRect(0, 0, W, H);
    // the tread: a touch lighter where it is worn, three grooves round the tyre and slanting cuts either side
    x.fillStyle = '#232427'; x.fillRect(0, S0, W, S1 - S0);
    const groove = (c, colour) => { c.fillStyle = colour; for (const f of [0.3, 0.5, 0.7]) c.fillRect(0, S0 + (S1 - S0) * f - 3.5, W, 7);
        c.strokeStyle = colour; c.lineWidth = 3.2; c.lineCap = 'butt';
        for (let i = 0; i < W; i += 23) { c.beginPath(); c.moveTo(i, S0 + 2); c.lineTo(i + 15, S0 + (S1 - S0) * 0.27); c.moveTo(i + 15, S1 - (S1 - S0) * 0.27); c.lineTo(i, S1 - 2); c.stroke();
            c.beginPath(); c.moveTo(i + 6, S0 + (S1 - S0) * 0.34); c.lineTo(i + 14, S0 + (S1 - S0) * 0.46); c.moveTo(i + 14, S0 + (S1 - S0) * 0.54); c.lineTo(i + 6, S0 + (S1 - S0) * 0.66); c.stroke(); } };
    groove(x, '#08080a'); groove(b, '#000000');
    // the sidewalls: fine ribs near the rim and the shoulder, and raised lettering between them
    for (const [y0, flip] of [[0, false], [S1, true]]) {
        const h = S0, rib = (c, colour, f, t) => { c.fillStyle = colour; c.fillRect(0, y0 + h * f, W, t); };
        for (const f of [0.1, 0.16, 0.84, 0.9]) { rib(x, '#2e3035', f, 2); rib(b, '#b4b4b4', f, 3); }
        for (const [c, colour] of [[x, '#34363b'], [b, '#ffffff']]) {
            c.save(); c.translate(0, y0 + h * 0.5); c.scale(flip ? -2.6 : 2.6, flip ? -1 : 1);
            c.fillStyle = colour; c.textBaseline = 'middle'; c.textAlign = 'center';
            for (let k = 0; k < 2; k++) {
                const cx = (flip ? -1 : 1) * (W / 2.6) * (k + 0.5) / 2;
                c.font = '900 22px Orbitron, "Arial Black", Arial, sans-serif'; c.fillText('SUPERCAR LEGENDS', cx - 62 * (flip ? -1 : 1), 1);
                c.font = '700 14px "Exo 2", Arial, sans-serif'; c.fillText('SL-R  TRACK  305/30 ZR20', cx + 118 * (flip ? -1 : 1), 2);
            }
            c.restore();
        }
    }
    const t = new THREE.CanvasTexture(col); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 8;
    const tb = new THREE.CanvasTexture(bump); tb.wrapS = THREE.RepeatWrapping; tb.anisotropy = 8;
    return (TYRE_MAPS = { map: t, bump: tb });
}
// (the pictures are shared by every uplifted car, so they are marked 'shared' and never thrown away with one car)
export function tyreMaterial() {
    const m = tyreMaps();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: m.map, bumpMap: m.bump, bumpScale: 0.006, roughness: 0.74, metalness: 0, side: THREE.DoubleSide });
    mat.userData.sharedMaps = true;
    return mat;
}
// The tyre's shape: bead, flat sidewall, rounded shoulder, flat tread, and the same again down the other side.
// The picture is pinned to it by zone, so the lettering always lands on the sidewall.
export function tyreGeometry(R, rimR, tw, seg = 40) {
    const half = [[0, 0.8, 0], [0.07, 0.93, 0], [0.26, 1, 0], [0.6, 1, 0], [0.8, 0.975, 0], [0.92, 0.9, 0], [0.985, 0.76, 1], [1, 0.56, 1], [1, 0.28, 1], [1, 0, 1]];
    const pts = [...half.map(([h, k, z]) => [h, k, z ? 1 : 2]), ...half.slice(0, -1).reverse().map(([h, k, z]) => [h, -k, z ? 1 : 0])];   // (+z, the outer sidewall, first)
    const prof = pts.map(([h, k]) => new THREE.Vector2(rimR + (R - rimR) * h, (tw / 2) * k));
    const g = new THREE.LatheGeometry(prof, seg), uv = g.attributes.uv, n = prof.length;
    // v: 1 to 0.7 down the outer sidewall, 0.7 to 0.3 across the tread, 0.3 to 0 down the inner sidewall, each by distance
    const zone = pts.map(p => p[2]), len = [0]; for (let i = 1; i < n; i++) len.push(len[i - 1] + prof[i].distanceTo(prof[i - 1]));
    const first = z => zone.indexOf(z), last = z => zone.lastIndexOf(z), a0 = len[last(2)], a1 = len[first(0)], vs = len.map((l, i) => i <= last(2) ? 1 - 0.3 * l / a0 : i >= first(0) ? 0.3 * (1 - (l - a1) / (len[n - 1] - a1)) : 0.7 - 0.4 * (l - a0) / (a1 - a0));
    for (let i = 0; i < uv.count; i++) uv.setY(i, vs[i % n]);
    return g;
}
// Spokes with bevelled edges and a groove down the middle, rising from a sunken hub out to the rim. n: how many.
export function spokesGeometry(n, rimR, wide) {
    const pos = [], T = 5, r0 = rimR * 0.15, r1 = rimR * 0.955;
    const ring = t => { const y = lerp(r0, r1, t), hw = rimR * wide * lerp(1, 0.62, Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.5)) * (1 + 0.5 * Math.pow(t, 6)), zt = -0.012 + 0.032 * Math.pow(t, 1.7), zb = zt - 0.034;
        const c = Math.min(hw * 0.34, 0.0075), gw = n > 6 ? 0 : hw * 0.26, gd = n > 6 ? 0 : 0.011;
        return [[-hw, zb], [-hw, zt - c * 1.3], [-hw + c, zt], [-gw, zt], [0, zt - gd], [gw, zt], [hw - c, zt], [hw, zt - c * 1.3], [hw, zb]].map(([x, z]) => [x, y, z]); };
    for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), put = ([x, y, z]) => pos.push(x * ca - y * sa, x * sa + y * ca, z);
        for (let k = 0; k < T; k++) { const A = ring(k / T), B = ring((k + 1) / T);
            for (let j = 0; j < A.length - 1; j++) { put(A[j]); put(B[j]); put(A[j + 1]); put(A[j + 1]); put(B[j]); put(B[j + 1]); } }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    return g;
}
// the rim's stepped inner edge: a lip, a short slope and the deep barrel behind it
export function rimStepGeometry(rimR, tw, seg = 40) {
    const g = new THREE.LatheGeometry([[1, 0.47], [0.975, 0.478], [0.95, 0.465], [0.925, 0.4], [0.905, 0.28], [0.9, 0.05]].map(([r, z]) => new THREE.Vector2(r * rimR, z * tw)), seg);
    g.rotateX(Math.PI / 2);
    return g;
}
// a brake calliper that curves round the top of the disc (a piece of a ring, with softened edges)
export function caliperGeometry(rimR) {
    const sh = new THREE.Shape(), a0 = Math.PI / 2 - 0.62, a1 = Math.PI / 2 + 0.62, ro = rimR * 0.875, ri = rimR * 0.5;
    sh.absarc(0, 0, ro, a0, a1, false); sh.absarc(0, 0, ri, a1, a0, true); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 1, curveSegments: 8 });
    g.translate(0, 0, -0.035); g.deleteAttribute('uv');
    return g;
}

// ---------------------------------------------------------------------------------------------------------------------
//  LIGHTS: a soft glow round the tail lamps that grows when the car brakes and in the dark (and a fainter one at the front)
// ---------------------------------------------------------------------------------------------------------------------
let GLOW_TEX = null;
function glowTexture() {
    if (GLOW_TEX) return GLOW_TEX;
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.5)'); g.addColorStop(0.6, 'rgba(255,255,255,0.12)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
    return (GLOW_TEX = new THREE.CanvasTexture(c));
}
// spots: [x, y, z, size, facing (1 = forwards, -1 = backwards)]. lamp: the lamp material whose brightness the glow follows.
// base: that material's usual daytime brightness. The glow is one extra thing to draw for all its spots together.
export function lampGlow(spots, colour, lamp, base, strength = 1) {
    const pos = [], uv = [], idx = [];
    spots.forEach(([x, y, z, s, dir], i) => { const h = s / 2, o = i * 4;
        pos.push(x, y - h, z - h, x, y - h, z + h, x, y + h, z + h, x, y + h, z - h); uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        dir > 0 ? idx.push(o, o + 2, o + 1, o, o + 3, o + 2) : idx.push(o, o + 1, o + 2, o, o + 2, o + 3); });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({ map: glowTexture(), color: colour, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false });
    mat.userData.sharedMaps = true;
    const m = new THREE.Mesh(g, mat); m.userData.keep = true; m.renderOrder = 3;
    // (it reads the lamp's own brightness each time it is drawn, so braking and night-time need no extra code anywhere else)
    m.onBeforeRender = () => { const k = lamp.emissiveIntensity / base, night = mat.userData.night ? 0.5 : 0; mat.opacity = Math.min(1, Math.max(0, (k - 1) * 1.1 + 0.16 + night)) * strength; };
    return m;
}
// Any car: find its lamps (every part made of the head lamp or tail lamp material) and give each one a glow. The lamps are
// found by where their points are, so this works for every body style, every slider setting and the lighter race builds,
// with nothing to keep in step by hand. Head lamps count only at the front of the car and tail lamps only at the back
// (some tails have a white strip in them). A car that already has its own glows (the Italian V8 close up) is left alone.
export function autoGlows(car, mats) {
    if (mats.upGlowHead || mats.upGlowTail) return;
    car.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(car.matrixWorld).invert(), m4 = new THREE.Matrix4(), v = new THREE.Vector3(), CELL = 0.2;
    for (const [lamp, dir, colour, strength, name] of [[mats.head, 1, 0xcfe0ff, 0.55, 'upGlowHead'], [mats.tail, -1, 0xff2a14, 1, 'upGlowTail']]) {
        if (!lamp) continue;
        // each lamp part, cut into pieces no bigger than a cell: [x (its front, or its back), lowest y, highest y, lowest z, highest z]
        let pieces = [];
        car.traverse(o => { if (!o.isMesh || o.material !== lamp) return;
            m4.multiplyMatrices(inv, o.matrixWorld); const pa = o.geometry.attributes.position, cells = new Map();
            for (let i = 0; i < pa.count; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(m4); if (v.x * dir < 0.3) continue;
                const k = Math.round(v.z / CELL) * 1000 + Math.round(v.y / CELL), b = cells.get(k);
                if (!b) cells.set(k, [v.x, v.y, v.y, v.z, v.z]);
                else { b[0] = dir > 0 ? Math.max(b[0], v.x) : Math.min(b[0], v.x); b[1] = Math.min(b[1], v.y); b[2] = Math.max(b[2], v.y); b[3] = Math.min(b[3], v.z); b[4] = Math.max(b[4], v.z); } }
            pieces.push(...cells.values()); });
        // pieces of the same lamp (close together) become one
        const out = [];
        for (const b of pieces) { const cy = (b[1] + b[2]) / 2, cz = (b[3] + b[4]) / 2;
            const near = out.find(c => Math.hypot((c[1] + c[2]) / 2 - cy, (c[3] + c[4]) / 2 - cz) < 0.15 && Math.max(c[2], b[2]) - Math.min(c[1], b[1]) < 0.34 && Math.max(c[4], b[4]) - Math.min(c[3], b[3]) < 0.34);
            if (!near) { out.push(b.slice()); continue; }
            near[0] = dir > 0 ? Math.max(near[0], b[0]) : Math.min(near[0], b[0]); near[1] = Math.min(near[1], b[1]); near[2] = Math.max(near[2], b[2]); near[3] = Math.min(near[3], b[3]); near[4] = Math.max(near[4], b[4]); }
        if (!out.length) continue;
        out.sort((a, b) => (b[2] - b[1]) * (b[4] - b[3]) - (a[2] - a[1]) * (a[4] - a[3]));
        const spots = out.slice(0, 18).map(b => [b[0] + dir * 0.014, (b[1] + b[2]) / 2, (b[3] + b[4]) / 2, Math.min(0.44, Math.max(0.2, Math.max(b[2] - b[1], Math.min(b[4] - b[3], 0.1)) * 2 + 0.16)), dir]);
        const glow = lampGlow(spots, colour, lamp, lamp.emissiveIntensity, strength); mats[name] = glow.material; car.add(glow);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
//  THE SHADOW UNDER THE CAR in a race: the car's own shape (a soft pool, darker under the middle and where each tyre
//  touches) instead of a round blob. g: { L, W, tyres: [[x, z, width], ...] } as the car reports it
// ---------------------------------------------------------------------------------------------------------------------
export function contactShadow(g) {
    const PAD = 0.9, w = g.L + PAD * 2, h = g.W + PAD * 2, K = 40, c = document.createElement('canvas'); c.width = Math.round(w * K); c.height = Math.round(h * K);
    const x = c.getContext('2d'), FAR = 3000;
    const soft = (cx, cz, len, wid, blur, alpha, round) => { x.shadowColor = `rgba(0,0,0,${alpha})`; x.shadowBlur = blur * K; x.shadowOffsetX = FAR; x.fillStyle = '#000';
        x.beginPath(); x[x.roundRect ? 'roundRect' : 'rect']((cx + w / 2 - len / 2) * K - FAR, (cz + h / 2 - wid / 2) * K, len * K, wid * K, round * K); x.fill(); };
    soft(0, 0, g.L * 1.02, g.W * 1.04, 0.34, 0.5, 0.5);
    soft(0, 0, g.L * 0.94, g.W * 0.95, 0.14, 0.7, 0.3);
    soft(0, 0, g.L * 0.78, g.W * 0.66, 0.1, 0.75, 0.2);
    for (const [tx, tz, tw] of g.tyres) soft(tx, tz, 0.32, tw * 0.95, 0.05, 0.85, 0.06);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.075;
    m.material.polygonOffset = true; m.material.polygonOffsetFactor = -2; m.material.polygonOffsetUnits = -2;
    return m;
}

// ---------------------------------------------------------------------------------------------------------------------
//  THE GARAGE'S REFLECTIONS: a photo studio to reflect in the paint, with long strip lights overhead (they run the
//  length of the car, so they draw bright lines along its shoulders and roof) and a soft wall of light on each side
// ---------------------------------------------------------------------------------------------------------------------
export function studioEnvironment(renderer) {
    const sc = new THREE.Scene(), add = (w, h, d, x, y, z, c, k = 1) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); sc.add(m); return m; };
    add(30, 14, 30, 0, 6, 0, 0x14161b).material.side = THREE.BackSide;
    add(30, 0.1, 30, 0, -1, 0, 0x2c2f36);
    for (const z of [-2.6, 0, 2.6]) add(11, 0.05, 0.6, 0, 6.5, z, 0xffffff, z ? 7 : 8);
    for (const z of [-8, 8]) add(14, 3.2, 0.1, 0, 2.6, z, 0xf2f6ff, 2.4);
    for (const x of [-11, 11]) add(0.1, 2.6, 7, x, 2.4, 0, 0xfff4e6, 1.6);
    add(3, 0.05, 3, -6, 6.5, -6, 0xffffff, 5); add(3, 0.05, 3, 6, 6.5, 6, 0xffffff, 5);
    const pm = new THREE.PMREMGenerator(renderer), tex = pm.fromScene(sc, 0.012).texture;
    pm.dispose(); sc.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    return tex;
}
const lerp = (a, b, t) => a + (b - a) * t;
