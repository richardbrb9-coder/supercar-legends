// Supercar Legends: racing. Loaded only when the Race screen first opens.
// Arcade driving, not a simulator. Your car is the one you designed in the Build screen.
import * as THREE from './lib/three.module.min.js';
import * as SC from './scenery.js';
import { Effects } from './effects.js';
import { Damage, fxRandom } from './damage.js';
import { buildCockpit } from './cockpit.js';
import { fitSuspension, updateSuspension, jolt } from './suspension.js';
import { ReflectionProbe, reflectiveMaterials } from './reflections.js';
import { contactShadow } from './uplift.js';
import { roadMarks, kerbs, kerbHeight, barriers } from './trackdetail.js';
import { RaceSound } from './soundfx.js';
import { Weather, WEATHERS, weatherLook } from './weather.js';
import { Post } from './post.js';
import { createCar, carStats, loadDesign, PRESETS, PAINTS, ENGINES, RIMS, DEFAULT, UNLOCKS, medalPoints, applyPreset, wheelRadius } from './carmodel.js';

// =====================================================================
//  THE TRACK (a closed spline; everything else is built along it)
// =====================================================================
const TRACKS = [
    { id: 'coast', name: 'Coastline Circuit', theme: 'coast', laps: 3, width: 14, runoff: 7,
      about: 'A flowing circuit by the sea, with a hairpin and quick bends.',
      points: [[0, 0], [260, 0], [410, 18], [470, 90], [452, 172], [372, 204], [312, 262], [330, 340], [270, 404], [158, 388],
               [96, 306], [26, 326], [-58, 384], [-152, 344], [-176, 244], [-116, 172], [-156, 92], [-112, 18]] },
    { id: 'city', name: 'City Streets', theme: 'city', laps: 3, width: 12, runoff: 2.5,
      about: 'Tight right-angle corners between tall buildings, with walls close to the road. Brake early!',
      points: [[0, 0], [180, 0], [200, 8], [210, 30], [210, 140], [220, 160], [240, 170], [330, 170], [350, 180], [358, 200],
               [358, 300], [350, 320], [330, 328], [60, 328], [40, 320], [32, 300], [32, 230], [24, 210], [4, 202], [-60, 202],
               [-80, 194], [-88, 174], [-88, 30], [-80, 8], [-60, 0]] },
    { id: 'lemans', name: 'Le Mans Sprint', theme: 'forest', laps: 2, width: 15, runoff: 9,
      about: 'Inspired by the famous 24-hour race: a very long straight with a chicane, then fast sweeping bends through the forest.',
      points: [[0, 0], [400, 0], [430, -12], [470, -12], [500, 0], [900, 0], [960, 10], [985, 40], [975, 80], [940, 100], [900, 110],
               [880, 130], [890, 160], [930, 175], [960, 200], [965, 260], [930, 300], [860, 320], [700, 330], [560, 320], [520, 300],
               [500, 270], [460, 250], [300, 250], [200, 270], [120, 300], [40, 300], [-30, 270], [-70, 210], [-70, 120], [-50, 50], [-30, 15]] }
];
let TRACK = TRACKS[0];
let N = 1400;                          // samples along the track (about one every 1.4 m)
let HW = TRACK.width / 2, RUNOFF = TRACK.runoff;   // half-width of the road; space before the barriers
let samples = null, trackLen = 0;
function buildSamples() {
    HW = TRACK.width / 2; RUNOFF = TRACK.runoff;
    const curve = new THREE.CatmullRomCurve3(TRACK.points.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
    trackLen = curve.getLength();
    N = Math.max(1000, Math.round(trackLen / 1.4));
    const pts = curve.getSpacedPoints(N);
    pts.pop();
    samples = pts.map((p, i) => {
        const nx = pts[(i + 1) % N], pv = pts[(i - 1 + N) % N];
        const t = new THREE.Vector3().subVectors(nx, pv).normalize();
        return { p, t, n: new THREE.Vector3(t.z, 0, -t.x), heading: Math.atan2(-t.z, t.x), d: i * trackLen / N };
    });
    // signed curvature (left turns positive) and the speed a car can take each point at
    samples.forEach((s, i) => {
        const a = samples[(i - 6 + N) % N].heading, b = samples[(i + 6) % N].heading;
        let dh = b - a; while (dh > Math.PI) dh -= Math.PI * 2; while (dh < -Math.PI) dh += Math.PI * 2;
        s.k = dh / (12 * trackLen / N);
    });
    // smooth the curvature so the AI's racing line is gentle
    const k2 = samples.map((s, i) => { let sum = 0; for (let j = -10; j <= 10; j++) sum += samples[(i + j + N) % N].k; return sum / 21; });
    samples.forEach((s, i) => { s.ks = k2[i]; s.line = Math.sign(k2[i]) * Math.min(HW * 0.6, Math.abs(k2[i]) * 900); });
}
const sampleAt = d => samples[((Math.floor(d / trackLen * N) % N) + N) % N];
// A smooth point along the track: blends between the two nearest samples so cars glide instead of stepping
const wrapAngle = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
// the racing line's distance from the middle of the road at distance d
function lineAt(d) {
    const f = ((d / trackLen * N) % N + N) % N, i = Math.floor(f), t = f - i;
    return samples[i].line + (samples[(i + 1) % N].line - samples[i].line) * t;
}
function pathAt(d, extraOffset = 0, lineScale = 0.9) {
    const f = ((d / trackLen * N) % N + N) % N, i = Math.floor(f), t = f - i;
    const a = samples[i], b = samples[(i + 1) % N];
    const nx = a.n.x + (b.n.x - a.n.x) * t, nz = a.n.z + (b.n.z - a.n.z) * t;
    const off = (a.line + (b.line - a.line) * t) * lineScale + extraOffset;
    return { x: a.p.x + (b.p.x - a.p.x) * t + nx * off, z: a.p.z + (b.p.z - a.p.z) * t + nz * off,
             heading: a.heading + wrapAngle(b.heading - a.heading) * t };
}

function ribbon(offA, offB, yA, yB, mat, vScale = 0.1, colorFn = null) {
    const pos = [], uv = [], col = [], idx = [];
    for (let i = 0; i <= N; i++) {
        const s = samples[i % N], d = i * trackLen / N;
        const a = s.p.clone().addScaledVector(s.n, offA), b = s.p.clone().addScaledVector(s.n, offB);
        pos.push(a.x, yA, a.z, b.x, yB, b.z);
        uv.push(0, d * vScale, 1, d * vScale);
        if (colorFn) { const c = colorFn(i % N); col.push(...c, ...c); }
        if (i < N) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (colorFn) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return new THREE.Mesh(g, mat);
}
function buildTrack(scene) {
    const group = new THREE.Group(), city = TRACK.theme === 'city';
    const xs = samples.map(s => s.p.x), zs = samples.map(s => s.p.z);
    const bounds = { minX: Math.min(...xs) - 160, maxX: Math.max(...xs) + 160, minZ: Math.min(...zs) - 160, maxZ: Math.max(...zs) + 160 };
    // ground: grass, or pavement in the city
    const gw = bounds.maxX - bounds.minX + 800, gd = bounds.maxZ - bounds.minZ + 800;
    if (city) {   // pavement; the other circuits get their ground from scenery.js
        const grass = new THREE.Mesh(new THREE.PlaneGeometry(gw, gd), SC.photoMat('concrete_pavement', gw / 4, gd / 4, 0xc9c9c9));
        grass.rotation.x = -Math.PI / 2; grass.position.set((bounds.minX + bounds.maxX) / 2, -0.02, (bounds.minZ + bounds.maxZ) / 2); grass.receiveShadow = true; group.add(grass);
    }
    // road (the texture's v runs along the track)
    const road = ribbon(HW, -HW, 0.02, 0.02, SC.photoMat('asphalt_02', TRACK.width / 6, 16 / 6, 0xb8bcc4, 0.85), 1 / 16);
    road.receiveShadow = true;
    // white lines along both edges of the road
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.7 });
    group.add(ribbon(HW - 0.15, HW - 0.45, 0.03, 0.03, edgeMat), ribbon(-HW + 0.45, -HW + 0.15, 0.03, 0.03, edgeMat));
    group.add(road);
    // a dashed white line down the middle, splitting the road into two lanes
    {
        const pos = [], idx = [], dash = 4, gap = 5, hw = 0.13;
        for (let d = 0; d < trackLen - dash; d += dash + gap) {
            for (let k = 0; k <= 4; k++) {
                const p = pathAt(d + dash * k / 4, 0, 0), nx = Math.sin(p.heading), nz = Math.cos(p.heading);
                pos.push(p.x + nx * hw, 0.035, p.z + nz * hw, p.x - nx * hw, 0.035, p.z - nz * hw);
            }
            const b = pos.length / 3 - 10;
            for (let k = 0; k < 4; k++) { const a = b + k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
        }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xf2f2f2, side: THREE.DoubleSide })));
    }
    // kerbs on the corners: red and white blocks
    const kerbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 });
    const kerbCol = i => Math.abs(samples[i].ks) < 0.004 ? (city ? [0.07, 0.078, 0.095] : [0.047, 0.196, 0.043]) : (Math.floor(i / 6) % 2 ? [0.92, 0.92, 0.92] : [0.86, 0.04, 0.02]);
    // (on the straights the strip is grass; it keeps a snowy version of its colours for when it snows)
    const snowCol = i => Math.abs(samples[i].ks) < 0.004 ? (city ? [0.62, 0.64, 0.68] : [0.86, 0.89, 0.93]) : kerbCol(i);
    for (const k of [ribbon(HW + 1.3, HW, 0.03, 0.03, kerbMat, 0.1, kerbCol), ribbon(-HW, -HW - 1.3, 0.03, 0.03, kerbMat, 0.1, kerbCol)]) {
        const c = k.geometry.attributes.color, alt = new Float32Array(c.array.length);
        for (let i = 0; i <= N; i++) { const v = snowCol(i % N); alt.set([...v, ...v], i * 6); }
        k.userData.cols = { normal: c.array.slice(), snow: alt }; group.add(k);
    }
    // raised red and white kerbs on the corners, and the rubber and tyre marks on the road (the same every time for a track)
    { let seed = [...TRACK.id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0; const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
      group.add(kerbs({ samples, N, HW, trackLen }), roadMarks({ samples, N, HW, trackLen, rand })); }
    // barriers: steel crash barriers (concrete blocks in the city) and a catch fence (see trackdetail.js)
    group.add(barriers({ samples, N, trackLen, HW, RUNOFF, city }));
    // F1-style grid boxes: a white bar in front of each starting spot with short legs back along each side
    {
        const pos = [], idx = [];
        const quad = (d0, d1, l0, l1) => {
            const a = pathAt(d0, l0, 0), b = pathAt(d0, l1, 0), c = pathAt(d1, l0, 0), e = pathAt(d1, l1, 0), k = pos.length / 3;
            pos.push(a.x, 0.036, a.z, b.x, 0.036, b.z, c.x, 0.036, c.z, e.x, 0.036, e.z); idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        };
        for (const [back, side] of GRID) {
            const front = trackLen + back + 2.7;
            quad(front - 0.25, front, side - 1.25, side + 1.25);                 // the bar across the front
            quad(front - 1.6, front - 0.25, side - 1.25, side - 1.05);           // the legs
            quad(front - 1.6, front - 0.25, side + 1.05, side + 1.25);
        }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
        group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xf2f2f2, side: THREE.DoubleSide })));
    }
    // start/finish line: chequered strip
    const cc = document.createElement('canvas'); cc.width = 64; cc.height = 8; const cx = cc.getContext('2d');
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { cx.fillStyle = (i + j) % 2 ? '#111' : '#fff'; cx.fillRect(i * 4, j * 4, 4, 4); }
    const ct = new THREE.CanvasTexture(cc); ct.magFilter = THREE.NearestFilter;
    const s0 = samples[0];
    const line = new THREE.Mesh(new THREE.PlaneGeometry(TRACK.width, 2), new THREE.MeshBasicMaterial({ map: ct }));
    line.rotation.x = -Math.PI / 2; line.rotation.z = s0.heading + Math.PI / 2; line.position.set(s0.p.x, 0.04, s0.p.z); group.add(line);
    // start gantry with five lights
    const gantry = new THREE.Group(), steel = new THREE.MeshStandardMaterial({ color: 0x2a2f39, metalness: 0.6, roughness: 0.4 });
    for (const side of [1, -1]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 7, 0.6), steel); post.position.set(0, 3.5, side * (HW + 1.5)); gantry.add(post); }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1, 1.4, TRACK.width + 3.6), steel); beam.position.y = 7; gantry.add(beam);
    const lightMats = [];
    for (let i = 0; i < 5; i++) {
        const m = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff1a10, emissiveIntensity: 0 }); lightMats.push(m);
        const l = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 8), m); l.position.set(-0.55, 7, (i - 2) * 1.3); gantry.add(l);
    }
    gantry.position.set(s0.p.x, 0, s0.p.z); gantry.rotation.y = s0.heading; group.add(gantry);
    const nearTrack = (x, z) => { let near = Infinity; for (let i = 0; i < N; i += 5) near = Math.min(near, (samples[i].p.x - x) ** 2 + (samples[i].p.z - z) ** 2); return Math.sqrt(near); };
    if (city) buildCity(group, nearTrack);
    // scenery for this circuit (scenery.js): ground, hills, trees, stands, signs and more
    const ctx = { group, samples, N, trackLen, HW, RUNOFF, pathAt, nearTrack, bounds, theme: TRACK.theme, quality: SC.QUALITY[quality] };
    SC.tyreMarks(ctx);
    const extra = SC.decorate(ctx);
    group.traverse(o => { if (o.isMesh && !o.receiveShadow && o.material && !o.material.transparent) o.receiveShadow = true; });
    scene.add(group);
    return { lightMats, group, update: extra.update || (() => {}) };
}

// =====================================================================
//  CARS
// =====================================================================
const G = 9.81;
function perf(stats, factor = 1) {
    const vmax = stats.mph * 0.44704 * factor;
    const a0 = 27.78 / stats.z62 / (1 - 0.5 * 27.78 / (stats.mph * 0.44704)) * factor;
    return { vmax, a0, grip: G * (0.95 + stats.handling / 100 * 0.55) * factor, brake: 8 + stats.braking / 100 * 6 };
}
function blobShadow() {
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
    const g = x.createRadialGradient(64, 64, 8, 64, 64, 64); g.addColorStop(0, 'rgba(0,0,0,.6)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(6, 3.2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.075;   // (just above the kerb tops)
    m.material.polygonOffset = true; m.material.polygonOffsetFactor = -2; m.material.polygonOffsetUnits = -2;
    return m;
}
// throw away a car's contact shadow (each car has its own little picture for it)
function dropBlob(m) { m.geometry.dispose(); m.material.map.dispose(); m.material.dispose(); }
function makeRacer(design, factor, isPlayer) {
    const model = createCar(design, { merge: true, lite: !isPlayer }), stats = carStats(design);   // rivals use the lighter build
    // (every car gets a shadow of its own shape, and its lamps glow more at night: see uplift.js)
    const holder = new THREE.Group(), blob = model.ground ? contactShadow(model.ground) : blobShadow(); holder.add(model.group, blob);
    for (const k of ['upGlowHead', 'upGlowTail']) if (model.mats[k]) model.mats[k].userData.night = timeOfDay === 'night';
    model.group.traverse(o => { if (o.isMesh) o.castShadow = o.material !== model.mats.spinBlur && !['upGlowHead', 'upGlowTail', 'upCover'].some(k => model.mats[k] === o.material); });
    // a soft contact shadow right under the car (with the sun's shadows on, a lighter one, so the car sits on the road)
    blob.material.opacity = renderer && renderer.shadowMap.enabled ? 0.55 : 1;
    const racer = { design, model, holder, blob, stats, perf: perf(stats, factor), isPlayer, x: 0, z: 0, heading: 0, v: 0, steer: 0, d: 0, idx: 0, lap: 0,
             lapStart: 0, lastLat: 0, finished: null, best: null, half: false, wheelSpin: 0, lineOffset: 0, lat: 0, latV: 0,
             laps: [], lineStart: 0, hitAt: -9 };   // (laps: every lap time; lineStart: when it first crossed the line after the start; hitAt: its last bump)
    fitSuspension(racer, isPlayer && quality !== 'low');     // the body rides on springs; your own car shows its suspension parts
    return racer;
}
// Rival cars are designed in code from the builder presets, so they're original designs too
// team colours for rivals: [paint, stripes, second colour]
const TEAM_COLOURS = [['#F4F6F8', '#FF6D00', '#00B8D9'], ['#1E3A8A', '#FFB300', '#F4F6F8'], ['#00A86B', '#F4F6F8', '#1B1F26'],
    ['#E10600', '#F4F6F8', '#1B1F26'], ['#FFB300', '#1B1F26', '#E10600'], ['#1B1F26', '#C6FF00', '#9AA3AF'], ['#7E57C2', '#F4F6F8', '#00B8D9']];
const RIVAL_NUMBERS = [4, 24, 7, 11, 33, 18, 5];
// =====================================================================
//  CHAMPIONSHIP: three races, the same rival teams, F1-style points, a trophy for the winner
// =====================================================================
const CHAMP_TRACKS = ['coast', 'city', 'lemans'];
const CHAMP_POINTS = [10, 8, 6, 5, 4, 3, 2, 1];
const TEAM_NAMES = ['Team Apex', 'Nitro Racing', 'Velocity GP', 'Bolt Motorsport', 'Rocket Racing', 'Comet Speed', 'Peak Performance'];
let champ = null;   // { round, designs, points: [you, rival 0, rival 1, ...], last: [results of the last race] }
function startChampionship() {
    champ = { round: 0, designs: Array.from({ length: fieldSize }, (_, i) => rivalDesign(i)), points: new Array(fieldSize + 1).fill(0), last: null };
    mode = 'race'; loadTrack(CHAMP_TRACKS[0]); showStage();
}
function champNames() { return ['You', ...champ.designs.map((_, i) => TEAM_NAMES[i % TEAM_NAMES.length])]; }
function standingsTable(highlight) {
    const names = champNames(), order = names.map((n, i) => i).sort((a, b) => champ.points[b] - champ.points[a] || a - b);
    return `<table class="champ-table"><thead><tr><th></th><th>Driver</th><th>Last race</th><th>Points</th></tr></thead><tbody>${order.map((i, k) => {
        const last = champ.last && champ.last.find(x => x.idx === i);
        const col = i === 0 ? player.design.paint : champ.designs[i - 1].paint;
        return `<tr class="${i === 0 ? 'me' : ''}"><td>${k + 1}</td><td><span class="champ-dot" style="background:${col}"></span>${escapeHtml(names[i])}</td><td>${last ? `P${last.pos} +${last.pts}` : ''}</td><td><b>${champ.points[i]}</b></td></tr>`;
    }).join('')}</tbody></table>`;
}
// points for everyone, from the finishing order (see classify: rivals still racing when you finish are run on to the line)
function champScore() {
    champ.last = race.results.map((row, k) => { const idx = row.k, pts = CHAMP_POINTS[k] || 0; champ.points[idx] += pts; return { idx, pos: k + 1, pts }; });
    champ.round++;
}
function champResultHtml(pos) {
    const done = champ.round >= CHAMP_TRACKS.length, names = champNames();
    const leader = champ.points.indexOf(Math.max(...champ.points)), you = [...champ.points].sort((a, b) => b - a).indexOf(champ.points[0]) + 1;
    let kicker = `Championship · race ${champ.round} of ${CHAMP_TRACKS.length} · ${difficulty}`, title = `You finished ${ordinal(pos)}`, extra = '';
    const nextTrack = TRACKS.find(t => t.id === CHAMP_TRACKS[champ.round]);
    let actions = `<button class="big-btn" data-race="champ-next">Next race: ${nextTrack ? nextTrack.name : ''}</button><button class="act-btn" data-race="replay">🎬 Watch replay</button><button class="act-btn ghost" data-race="champ-quit">Leave championship</button>`;
    if (done) {
        const won = leader === 0 && champ.points.filter(p => p === champ.points[0]).length === 1 || you === 1;
        if (won) { const t = store('raceTrophies', {}); t[difficulty] = (t[difficulty] || 0) + 1; storeSet('raceTrophies', t); }
        kicker = `Championship · final standings · ${difficulty}`; title = won ? '🏆 You are the champion!' : `You finished ${ordinal(you)} overall`;
        extra = won ? '<p class="rr-medal">Champion\'s trophy</p>' : `<p class="small">${escapeHtml(names[leader])} won it this time. Try again?</p>`;
        actions = `<button class="big-btn" data-race="champ-again">New championship</button><button class="act-btn" data-race="replay">🎬 Watch replay</button><button class="act-btn ghost" data-race="champ-quit">Menu</button>`;
        window.playSound && window.playSound(won ? 'win' : 'lose');
    }
    race.sheet = { kicker, title, extra: done ? extra : `<p class="small">You are ${ordinal(you)} in the championship with ${champ.points[0]} point${champ.points[0] === 1 ? '' : 's'}.</p>`, actions, more: '🏆 Standings' };
    return `<div class="rr-box champ-box"><span class="kicker">${kicker}</span><h2>${title}</h2>${extra}${standingsTable()}<div class="rr-actions">${actions}${PODIUM_BTN}</div></div>`;
}
const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th');
function rivalDesign(i) {
    const keys = Object.keys(PRESETS).filter(k => k !== 'formula'), preset = keys[(i * 2 + 1 + Math.floor(Math.random() * 2)) % keys.length];
    const paint = PAINTS.filter(c => c !== loadDesign().paint)[(i * 3 + Math.floor(Math.random() * 3)) % 10];
    const engines = Object.keys(ENGINES).filter(k => k !== 'v6h'), rims = Object.keys(RIMS);   // (the Formula racer and its engine are yours alone: the rivals keep to the road-going styles)
    const d = applyPreset({ ...DEFAULT }, preset);
    // each rival runs a motorsport team paint job in its own team colours, with its own race number
    const team = TEAM_COLOURS[i % TEAM_COLOURS.length];
    return { ...d, paint: team[0], stripeColour: team[1], paint2: team[2], livery: ['rally', 'endurance', 'gt'][i % 3], number: String(RIVAL_NUMBERS[i % RIVAL_NUMBERS.length]),
             finish: ['gloss', 'metallic', 'gloss'][i % 3], engine: engines[(i + 1) % engines.length],
             rim: rims[(i * 2) % rims.length], rimColour: ['silver', 'black', 'gold'][i % 3], wing: ['gt', 'ducktail', 'swan'][i % 3] };
}

// =====================================================================
//  STATE
// =====================================================================
let renderer, scene, camera, raf = null, started = false, lastT = 0;
let sky = null, sun = null, hemi = null, efx = null, dmg = null, headlight = null, carGlow = null, look = null, elapsed = 0, puffT = 0;
let timeOfDay = store('raceTime', 'day');
let weatherKind = Object.keys(WEATHERS).includes(store('raceWeather', 'sunny')) ? store('raceWeather', 'sunny') : 'sunny', weather = null;
// graphics quality: 'auto' picks a level and steps down if the frame rate drops
let qualitySetting = store('raceQuality', 'auto'), quality = qualitySetting === 'auto' ? SC.guessQuality() : qualitySetting;
let world = null, player = null, rivals = [], ghost = null, mode = 'race', difficulty = 'medium';
let fieldSize = [3, 5, 7].includes(store('raceField', 5)) ? store('raceField', 5) : 5;   // how many rivals (3, 5 or 7)
let race = null;                                  // { phase: 'grid'|'lights'|'go'|'done', t, lightsT, results }
const input = { left: false, right: false, gas: false, brake: false, tilt: 0 };
// camera views: 0 chase, 1 close chase, 2 bonnet, 3 cockpit (from the driver's seat)
const CAM_NAMES = ['Chase camera', 'Close chase camera', 'Bonnet camera', 'Cockpit view'];
let camMode = [0, 1, 2, 3].includes(store('raceCam', 0)) ? store('raceCam', 0) : 0, help = store('raceHelp', true);
function nextCamera() {
    if (race && (race.replay || race.podium || race.cut)) return;
    if (race && race.grid) { const m = (race.grid.saveCam + 1) % 4; race.grid.saveCam = m; storeSet('raceCam', m); endGridCam(); flash(CAM_NAMES[m], 1100); return; }   // (during the grid flyover: straight to the new view)
    camMode = (camMode + 1) % 4; storeSet('raceCam', camMode); applyCameraView(); flash(CAM_NAMES[camMode], 1100);
}
// show the cockpit (and hide the car's own cabin shell) only in the cockpit view
function applyCameraView() {
    if (!player) return;
    const inside = camMode === 3;
    player.model.group.traverse(o => { if (o.isMesh && (o.material === player.model.mats.cabin || o.material === player.model.mats.interior || o.material.userData.cabinPart)) o.visible = !inside; });   // (and the seats, driver, wiper and door mirrors, which the cockpit model replaces)
    camera.near = camMode === 2 || (inside && player.cockpit && player.cockpit.openTop) ? 0.06 : 0.5; camera.updateProjectionMatrix();   // (an open cockpit shows the car's own nose and halo close up)
    const st = document.getElementById('race-stage'); if (st) st.classList.toggle('in-cockpit', inside);   // the dash has its own speedometer
}
// The cockpit is drawn in a second pass over the outside world, so the car's own body (whose top runs under the cabin)
// can never poke through the dashboard. It has its own copies of the lights, kept in step with the sun and sky.
let cockpitScene = null, ckHemi = null, ckSun = null;
let post = null; const postSize = new THREE.Vector2();
// the cockpit mirrors: a small, low-detail picture looking backwards, refreshed every third frame (cheap on tablets)
let mirrorRT = null, mirrorCam = null, mirrorTick = 0;
function drawMirror() {
    if (mirrorTick++ % 3) return;
    if (!mirrorRT) {
        mirrorRT = new THREE.WebGLRenderTarget(256, 96); mirrorRT.texture.colorSpace = THREE.SRGBColorSpace;
        mirrorRT.texture.repeat.x = -1; mirrorRT.texture.offset.x = 1;                 // a mirror swaps left and right
        mirrorCam = new THREE.PerspectiveCamera(32, 256 / 96, 0.5, 600);
    }
    // (from just above the driver's head, looking level, so it sees over your own tail to the cars behind)
    const r = player, eye = r.cockpit.eye.clone().add(r.cockpit.mirrorFrom || new THREE.Vector3(-0.2, 0.22, 0)); r.holder.updateMatrixWorld(); r.holder.localToWorld(eye);
    const back = new THREE.Vector3(r.cockpit.eye.x - 12, r.cockpit.eye.y + 0.05, r.cockpit.eye.z); r.holder.localToWorld(back);
    mirrorCam.position.copy(eye); mirrorCam.lookAt(back);
    const was = renderer.getRenderTarget(), sh = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(mirrorRT); renderer.render(scene, mirrorCam); renderer.setRenderTarget(was); renderer.shadowMap.autoUpdate = sh;
    r.cockpit.setMirror(mirrorRT.texture);
}
// Live reflections (Medium and High graphics): the cars' paint, glass and chrome reflect the real surroundings.
// Low graphics, or a device that can't, keeps the simple sky-and-ground reflections.
let probe = null; const probes = {};   // (one probe kept per size and quality: three.js never frees the blurred copy it makes of a live reflection, so a probe thrown away would leave that behind on the graphics chip)
function updateReflections() {
    const want = quality !== 'low' && !window.__noProbe && player;
    if (want && probe === null) { try { const sharp = player.model.uplift ? 2 : 1, key = quality + sharp; probe = probes[key] || (probes[key] = new ReflectionProbe(renderer, (quality === 'high' ? 128 : 48) * sharp, quality === 'high' ? 1 : 3)); probe.ready = false; } catch (e) { probe = false; } }
    const tex = want && probe ? probe.texture : null;
    for (const r of [player, ...rivals]) {
        if (!r) continue;
        if (r.envTex !== tex) { r.envTex = tex; for (const m of reflectiveMaterials(r.model)) { m.envMap = tex; m.needsUpdate = true; } }
        // (the real surroundings are darker than the old plain sky, so a little brighter; each material keeps its own
        // strength from carmodel.js, e.g. the darker see-through glass, as a multiplier)
        if (tex) for (const m of reflectiveMaterials(r.model)) { if (m.userData.envBase === undefined) m.userData.envBase = m.envMapIntensity; m.envMapIntensity = scene.environmentIntensity * 1.35 * m.userData.envBase; }
    }
    if (tex) probe.update(scene, race.podium && !race.replay ? podium.group.position : player.holder.position, [player.holder, weather && weather.group].filter(Boolean), sky);
}
// where the sun is in the picture, and how strongly its lens flare shows (sunny days and sunsets only)
const sunTmp = new THREE.Vector3(), sunUV = new THREE.Vector2(), SUN_SUNSET = new THREE.Color(1, 0.62, 0.32), SUN_DAY = new THREE.Color(1, 0.93, 0.8);
function sunOnScreen() {
    if (!sun || !sun.userData.dir || weatherKind !== 'sunny' || timeOfDay === 'night') return null;
    sunTmp.copy(sun.userData.dir).multiplyScalar(1000).add(camera.position).project(camera);
    if (sunTmp.z > 1 || Math.abs(sunTmp.x) > 1.3 || Math.abs(sunTmp.y) > 1.3) return null;
    const edge = Math.max(Math.abs(sunTmp.x), Math.abs(sunTmp.y)), vis = Math.max(0, Math.min(1, (1.3 - edge) / 0.4)) * (timeOfDay === 'sunset' ? 1 : 0.8);
    sunUV.set(sunTmp.x * 0.5 + 0.5, sunTmp.y * 0.5 + 0.5);
    return { uv: sunUV, vis, colour: timeOfDay === 'sunset' ? SUN_SUNSET : SUN_DAY };
}
function drawFrame() {
    if (window.__noDraw) return;              // (testing only: races run without the picture, to save time)
    // Medium and High graphics: the picture goes through the film-camera effects (glow, motion blur, grade); Low draws directly
    const usePost = quality !== 'low' && !window.__noPost;
    if (race) updateReflections();
    if (camMode === 3 && player && player.cockpit && quality !== 'low' && !(race && race.replay)) drawMirror();
    if (usePost) {
        if (!post) { try { post = new Post(renderer); } catch (e) { post = false; } }
        if (post) { renderer.getDrawingBufferSize(postSize); post.setSize(postSize.x, postSize.y); post.begin(); }
    }
    if (dmg) dmg.face(camera);                // (the puffs of dust and smoke turn to face the camera)
    drawScenes();
    if (usePost && post) {
        const glow = (timeOfDay === 'night' ? 0.85 : timeOfDay === 'sunset' ? 0.65 : 0.45) * (quality === 'high' ? 1 : 0.8);
        // (no motion blur from the driver's seat: the dashboard and the drops on the glass stay sharp)
        post.finish(player && camMode !== 3 && !(race && (race.replay || race.grid || race.cut)) ? Math.abs(player.v) / player.perf.vmax : 0, glow, camMode === 3 ? { camera } : { camera, sun: sunOnScreen(), focus: race && race.replay && player ? camera.position.distanceTo(player.holder.position) : 0 });   // (not from the cockpit: its second pass replaces the depth picture)
    }
}
function drawScenes() {
    renderer.render(scene, camera);
    if (camMode !== 3 || !player || !player.cockpit) return;
    if (!cockpitScene) {
        cockpitScene = new THREE.Scene(); ckHemi = new THREE.HemisphereLight(); ckSun = new THREE.DirectionalLight(); cockpitScene.add(ckHemi, ckSun, ckSun.target);
    }
    const ck = player.cockpit.group;
    if (ck.parent !== cockpitScene) { cockpitScene.add(ck); ck.matrixAutoUpdate = false; }
    ck.visible = true; ck.matrix.copy((camShake && player.susp ? player.susp.sprung : player.model.group).matrixWorld); ck.matrixWorldNeedsUpdate = true;   // (the dash rides with the camera: on the body's springs, or with "Camera shake: Off" fixed to the car itself)
    ckHemi.color.copy(hemi.color); ckHemi.groundColor.set(0x2a2b2e); ckHemi.intensity = hemi.intensity;
    ckSun.color.copy(sun.color); ckSun.intensity = sun.intensity * 0.6;
    ckSun.position.copy(camera.position).addScaledVector(sun.userData.dir || new THREE.Vector3(0.5, 0.8, 0.3), 50); ckSun.target.position.copy(camera.position);
    cockpitScene.environment = scene.environment; cockpitScene.environmentIntensity = scene.environmentIntensity;
    const near = camera.near; camera.near = 0.04; camera.updateProjectionMatrix();
    renderer.autoClear = false; renderer.clearDepth(); renderer.render(cockpitScene, camera); renderer.autoClear = true;
    camera.near = near; camera.updateProjectionMatrix();
}
// the gear and engine speed the sounds and dials share (six imaginary gears)
function gearState(r) {
    const v = Math.abs(r.v), vmax = r.perf.vmax, gearW = vmax / 6, gear = Math.min(5, Math.floor(v / gearW));
    return { gear: gear + 1, inGear: gear === 5 ? Math.min(1, (v - gearW * 5) / gearW) : (v % gearW) / gearW };
}
const DIFF = { easy: 0.8, medium: 0.88, hard: 0.96 };
const GRID = Array.from({ length: 8 }, (_, k) => [-12 - k * 8, k % 2 ? -3.5 : 3.5]);   // [metres behind the line, metres from the middle of the road]
const FIELD_SIZES = [3, 5, 7];
const fmtTime = t => t == null ? '–' : `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
function store(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch (e) { return fallback; } }
function storeSet(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }

function setupRace() {
    endGridCam(true); endCut(false);          // (a race left in the middle of its opening or closing shot)
    // remove old cars
    leavePodium();
    [player, ...rivals, ghost].forEach(r => { if (r) { scene.remove(r.holder); dmg.unfit(r); r.model.dispose(); dropBlob(r.blob); if (r.cockpit) { if (r.cockpit.group.parent) r.cockpit.group.parent.remove(r.cockpit.group); r.cockpit.dispose(); } } });
    rivals = []; ghost = null;
    player = makeRacer(loadDesign(), 1, true);
    scene.add(player.holder);
    player.cockpit = buildCockpit(player.design, window.getUnits ? window.getUnits() : 'mph');   // drawn by drawFrame, in its own pass
    applyCameraView();
    // grid: two staggered columns behind the start line, F1 style; you start at the back in a race
    const slots = GRID;
    const place = (r, [back, side]) => {
        const s = sampleAt(trackLen + back);
        r.x = s.p.x + s.n.x * side; r.z = s.p.z + s.n.z * side; r.heading = s.heading; r.d = back; r.lap = -1; r.half = true;
        r.idx = ((Math.floor(((back % trackLen) + trackLen) / trackLen * N) % N) + N) % N; r.v = 0;
        r.lat = side; r.latV = 0;                       // rivals start in their own grid box and ease across to the racing line
    };
    if (mode === 'race') {
        // the rivals spread from quickest (at the front) to slowest, and you start at the back
        for (let i = 0; i < (champ ? champ.designs.length : fieldSize); i++) {
            const r = makeRacer(champ ? champ.designs[i] : rivalDesign(i), DIFF[difficulty] * (1 - i * 0.06 / fieldSize), false);
            r.lineOffset = ((i % 3) - 1) * 1.6;
            rivals.push(r); scene.add(r.holder); place(r, slots[i]);
        }
        place(player, slots[champ ? champ.designs.length : fieldSize]);
    } else {
        place(player, [-12, 0]);
        const g = store('ghost_' + TRACK.id, null);
        if (g && g.frames && g.frames.length) {
            ghost = makeRacer(g.design || loadDesign(), 1, false);
            ghost.frames = g.frames; ghost.time = g.time;
            ghost.model.group.traverse(o => { if (['spinBlur', 'upGlowHead', 'upGlowTail'].some(k => o.material === ghost.model.mats[k])) { o.visible = false; return; } if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.35; o.material.depthWrite = false; } });
            ghost.holder.visible = false; scene.add(ghost.holder);
        }
    }
    if (efx) efx.clear();
    // crash damage (looks only): every car starts each race, and each championship round, as good as new
    dmg.clearPieces();
    for (const r of [player, ...rivals]) dmg.fit(r);
    try { for (const o of dmg.warmUp(player)) { const was = o.visible; o.visible = true; renderer.compile(o, camera, scene); o.visible = was; } } catch (e) { /* made ready at the first bump instead */ }
    race = { phase: 'lights', t: 0, lightsT: 0, raceTime: 0, results: null, recording: [], lapTimes: [], tape: [], hits: [] };
    updateCars(0); placeCamera(true);
    startGridCam();                            // races open with a flight along the grid (see THE GRID FLYOVER)
    hud();
}

// =====================================================================
//  DRIVING
// =====================================================================
function nearestIndex(r) {
    let best = r.idx, bd = Infinity;
    for (let j = -40; j <= 40; j++) {
        const i = (r.idx + j + N) % N, s = samples[i], dx = r.x - s.p.x, dz = r.z - s.p.z, dd = dx * dx + dz * dz;
        if (dd < bd) { bd = dd; best = i; }
    }
    return best;
}
const raceLaps = () => window.__laps || TRACK.laps;   // (__laps: testing only, a shorter race)
function lapCrossing(r, prevIdx) {
    if (prevIdx > N * 0.4 && prevIdx < N * 0.6) r.half = true;
    if (prevIdx > N * 0.9 && r.idx < N * 0.1) {
        if (r.half) {
            r.lap++; r.half = false;
            const now = race.raceTime, lapTime = r.lap >= 1 ? now - r.lapStart : null;
            if (lapTime == null) r.lineStart = now; else r.laps.push(lapTime);     // every car's lap times are kept, for the podium
            if (lapTime != null && (r.best == null || lapTime < r.best)) r.best = lapTime;
            if (r.isPlayer) onPlayerLap(lapTime);
            r.lapStart = now;
            if (mode === 'race' && r.lap >= raceLaps() && r.finished == null) { r.finished = now; if (r.isPlayer) finishRace(); }
        }
    }
    if (prevIdx < N * 0.1 && r.idx > N * 0.9) r.half = false;   // reversing over the line doesn't count
}
function drivePlayer(dt) {
    const r = player, P = r.perf, go = race.phase === 'go' || race.phase === 'done';
    // steering: keys/buttons or tilt
    let steerIn = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    if (Math.abs(input.tilt) > 0.05) steerIn = Math.max(-1, Math.min(1, input.tilt));
    let gas = input.gas, brake = input.brake;
    if (window.__kidbot) {                    // test driver: flat out, steers late with a slow reaction, never brakes
        const tgt = sampleAt(samples[r.idx].d + 10);
        let want = Math.atan2(-(tgt.p.z - r.z), tgt.p.x - r.x) - r.heading; while (want > Math.PI) want -= Math.PI * 2; while (want < -Math.PI) want += Math.PI * 2;
        r.botSteer = r.botSteer ?? 0; r.botT = (r.botT ?? 0) + dt;
        if (r.botT > 0.25) { r.botT = 0; r.botSteer = Math.abs(want) > 0.06 ? Math.sign(want) : 0; }
        steerIn = r.botSteer; gas = true; brake = false;
    }
    if (window.__autopilot) {                 // test driver: follow the racing line like a rival
        const here = samples[r.idx].d, tgt = sampleAt(here + 14 + r.v * 0.3), off = window.__autoKerb && Math.abs(tgt.ks) >= 0.004 ? Math.sign(tgt.ks) * (HW - 0.2) : tgt.line * 0.9;   // (__autoKerb: testing only, it clips the kerbs on the inside of every corner)
        const tx = tgt.p.x + tgt.n.x * off, tz = tgt.p.z + tgt.n.z * off;
        let want = Math.atan2(-(tz - r.z), tx - r.x) - r.heading; while (want > Math.PI) want -= Math.PI * 2; while (want < -Math.PI) want += Math.PI * 2;
        steerIn = Math.max(-1, Math.min(1, want * 3));
        let target = P.vmax;
        for (let ahead = 0; ahead <= 160; ahead += 8) { const k = Math.abs(sampleAt(here + ahead).ks); const vc = k > 1e-4 ? Math.sqrt(P.grip * 0.85 / k) : P.vmax; target = Math.min(target, Math.sqrt(vc * vc + 2 * P.brake * 0.7 * ahead)); }
        if (typeof window.__autopilot === 'number') target *= window.__autopilot;   // (testing only: a slower driver, going at a share of the speed it could)
        gas = r.v < target; brake = r.v > target + 2;
    }
    const s = samples[r.idx], lat = (r.x - s.p.x) * s.n.x + (r.z - s.p.z) * s.n.z;
    const playerGrip = P.grip * 1.3;                        // arcade grip: more forgiving than the rivals
    if (help && !window.__autopilot && go) {
        // driving help 1: ease off before a corner you're going too fast for
        const here = samples[r.idx].d; let target = P.vmax;
        for (let ahead = 0; ahead <= 120; ahead += 8) { const k = Math.abs(sampleAt(here + ahead).ks); const vc = k > 1e-4 ? Math.sqrt(playerGrip * 0.9 / k) : P.vmax; target = Math.min(target, Math.sqrt(vc * vc + 2 * P.brake * 0.8 * ahead)); }
        if (r.v > target + 1) { gas = false; r.v -= P.brake * 0.6 * dt; }
        // driving help 2: a gentle nudge back towards the road near the edge
        const edge = HW - 1.5;
        if (Math.abs(lat) > edge) steerIn -= Math.sign(lat) * 0.45 * Math.min(1, (Math.abs(lat) - edge) / 3);
        steerIn = Math.max(-1, Math.min(1, steerIn));
    }
    const maxSteer = 0.62 / (1 + r.v / 30);
    r.steer += (steerIn * maxSteer - r.steer) * Math.min(1, dt * 16);   // steering responds quickly
    // grass slows you down (but not too much)
    const onGrass = Math.abs(lat) > HW + 1.3;
    r.onGrass = onGrass;
    // slipstream: tucked in close behind another car, the air is easier to push through
    r.slip = false;
    if (go && r.v > 20) for (const o of rivals) {
        const dx = o.x - r.x, dz = o.z - r.z, fx2 = Math.cos(r.heading), fz2 = -Math.sin(r.heading);
        const ahead = dx * fx2 + dz * fz2, side = Math.abs(-dx * fz2 + dz * fx2);
        if (ahead > 3 && ahead < 22 && side < 2.6) { r.slip = true; break; }
    }
    if (go) { r.driveTime = (r.driveTime || 0) + dt; if (onGrass) r.grassTime = (r.grassTime || 0) + dt; }
    const vmax = onGrass ? Math.min(P.vmax, 30) : P.vmax;
    r.throttle = go && gas;                                  // (for the sounds: pops when you lift off, the turbo)
    let a = 0;
    const vTop = r.slip ? vmax * 1.05 : vmax;
    if (go && gas) a += P.a0 * Math.max(0.12, 1 - r.v / vTop) * (r.slip ? 1.15 : 1);
    if (brake) a -= r.v > 0.5 ? P.brake : 3;           // brake, then gently reverse
    a -= 0.25 + r.v * r.v * 0.0004 + (onGrass ? r.v * 0.06 : 0);  // rolling and air drag
    if (!gas && !brake && Math.abs(r.v) < 0.3) r.v = 0;
    r.v = go ? Math.max(-6, r.v + a * dt) : 0;
    if (r.v > vmax && onGrass) r.v -= (r.v - vmax) * Math.min(1, dt * 2);
    // turning, limited by grip: too fast into a corner and the car slides wide
    const wb = r.design.L * 0.6;
    let yawRate = r.v * Math.tan(r.steer) / wb;
    const latAcc = Math.abs(yawRate * r.v), grip = playerGrip * (onGrass ? 0.7 : 1);
    if (latAcc > grip) { yawRate *= grip / latAcc; r.v -= (latAcc - grip) * 0.08 * dt * Math.sign(r.v); r.sliding = true; } else r.sliding = false;
    r.heading += yawRate * dt;
    r.x += Math.cos(r.heading) * r.v * dt; r.z -= Math.sin(r.heading) * r.v * dt;
    // barriers
    const prevIdx = r.idx; r.idx = nearestIndex(r);
    const s2 = samples[r.idx], lat2 = (r.x - s2.p.x) * s2.n.x + (r.z - s2.p.z) * s2.n.z, wall = HW + RUNOFF - 1.1;
    if (Math.abs(lat2) > wall) {
        const push = Math.abs(lat2) - wall;
        r.x -= s2.n.x * push * Math.sign(lat2); r.z -= s2.n.z * push * Math.sign(lat2);
        let rel = r.heading - s2.heading; while (rel > Math.PI) rel -= Math.PI * 2; while (rel < -Math.PI) rel += Math.PI * 2;
        if (Math.abs(rel) < Math.PI / 2) r.heading -= rel * 0.6; else r.heading -= (rel - Math.sign(rel) * Math.PI) * 0.6;
        if (r.v > 8) {
            bump(0.35); jolt(r, Math.min(0.6, r.v / 60));
            const sg = Math.sign(lat2);   // sparks where the car scrapes the barrier
            efx.sparksAt(r.x + s2.n.x * sg * 1.0, 0.4, r.z + s2.n.z * sg * 1.0, Math.cos(r.heading), -Math.sin(r.heading), Math.min(40, 8 + r.v));
            efx.bump(Math.min(0.8, r.v / 60));
            carHit(r, s2.n.x * sg, s2.n.z * sg, Math.min(0.7, r.v / 60), null, r.v < 30, Math.min(1, Math.abs(Math.sin(rel)) * r.v / 12));   // a scuff from the barrier (a hard hit can leave a dent; driving INTO it, a puff of dust and perhaps a bent wheel)
        }
        r.v *= 0.82;
    }
    r.lastLat = lat2;
    if (go) lapCrossing(r, prevIdx);
}
function driveRival(r, dt) {
    const go = race.phase === 'go' || race.phase === 'done';
    const P = r.perf;
    // look ahead and slow down in time for the next corner
    let target = P.vmax;
    for (let ahead = 0; ahead <= 160; ahead += 8) {
        const s = sampleAt(r.d + ahead), k = Math.abs(s.ks);
        const vc = k > 1e-4 ? Math.sqrt(P.grip * 0.92 / k) : P.vmax;
        target = Math.min(target, Math.sqrt(vc * vc + 2 * P.brake * 0.8 * ahead));
    }
    // SHUNT bumps (see BUMPS BETWEEN CARS): now that cars push each other about, a rival looks where it is going.
    // A slower car ahead in its way: it goes round, and if there is no time for that it lifts until there is. A car right
    // alongside: it leaves that car its room instead of turning in on it. (With Classic bumps none of this runs.)
    let dodge = null, room = null;
    if (go && shunting() && !window.__noDodge) {   // (__noDodge: testing only, rivals that look at nobody)
        let nearest = 1e9;
        for (const o of race.ff ? rivals : field()) {   // (ff: the rivals finishing their race out of sight, see classify)
            if (o === r) continue;
            const od = o.isPlayer ? samples[o.idx].d : o.d, ol = o.isPlayer ? o.lastLat : o.lat, len = pairLen(r, o);
            let gap = (((od - r.d) % trackLen) + trackLen) % trackLen; if (gap > trackLen / 2) gap -= trackLen;
            // (alongside: overlapping in length, and already clear to one side. A car on its tail is not alongside: it holds its line)
            if (Math.abs(gap) < len + 0.7) { const off = Math.abs(ol - r.lat); if (Math.abs(gap) < len - 0.5 && off > 1.7 && off < 4.6) (room || (room = [])).push(ol); continue; }
            // (it looks about two seconds ahead at the speed it is catching the car: time enough to move across, even for a car going much slower on a long straight)
            if (gap < 0 || gap > nearest || gap > 14 + (r.v - o.v) * 2.2 || Math.abs(ol - r.lat) > 2.4 || o.v > r.v - 0.5) continue;
            nearest = gap; dodge = ol;
            // (it never waits for ever: held nearly at a standstill behind a car for a few seconds, it stops waiting and
            // squeezes by, with a nudge if it must. A car parked on the road must not hold the whole field up.)
            if (gap < len + 2.3 + (r.v - o.v) * 0.45 && !(r.waited > 2.5)) { target = Math.min(target, Math.max(0, o.v) + Math.max(-4, (gap - len - 1.8) * 1.5)); if (r.v < 4) r.waited = (r.waited || 0) + dt; }
        }
        if (r.v > 9) r.waited = 0;
    }
    let a = 0;
    if (go) a = r.v < target ? P.a0 * Math.max(0.12, 1 - r.v / P.vmax) : -P.brake * Math.min(1, (r.v - target) / 3);
    a -= 0.25;
    r.v = Math.max(0, r.v + a * dt);
    r.d += r.v * dt;
    // follow the racing line like a real driver: the car can only move sideways gradually (faster when going faster),
    // easing in and out of each move, so it never darts across the road
    let latTarget = Math.max(-HW + 1.3, Math.min(HW - 1.3, lineAt(r.d + r.v * 0.4) * 0.9 + r.lineOffset));
    if (dodge != null && Math.abs(latTarget - dodge) < 2.9) { let side = r.lat >= dodge ? 1 : -1; if (Math.abs(dodge + side * 2.9) > HW - 1.2) side = -side; latTarget = Math.max(-HW + 1.2, Math.min(HW - 1.2, dodge + side * 2.9)); }
    if (room) { for (const ol of room) latTarget = ol > r.lat ? Math.min(latTarget, ol - 2.1) : Math.max(latTarget, ol + 2.1); latTarget = Math.max(-HW + 1, Math.min(HW - 1, latTarget)); }   // (a car alongside keeps its room, as far as the road allows)
    const maxLatV = Math.min(4.5, r.v * 0.09), wantV = Math.max(-maxLatV, Math.min(maxLatV, (latTarget - r.lat) * 1.2));
    r.latV += Math.max(-5 * dt, Math.min(5 * dt, wantV - r.latV));
    r.lat += r.latV * dt;
    const here = pathAt(r.d, r.lat, 0), ahead = pathAt(r.d + 3, r.lat + r.latV * 3 / Math.max(4, r.v), 0);
    r.x = here.x; r.z = here.z;
    const want = Math.atan2(-(ahead.z - here.z), ahead.x - here.x);
    const dh = wrapAngle(want - r.heading);
    r.heading += dh * Math.min(1, dt * 12);
    r.steer += (Math.max(-0.4, Math.min(0.4, dh * 6 + wrapAngle(pathAt(r.d + 10, r.lat, 0).heading - want) * 2)) - r.steer) * Math.min(1, dt * 6);
    const prevIdx = r.idx; r.idx = ((Math.floor(r.d / trackLen * N) % N) + N) % N;
    if (go) lapCrossing(r, prevIdx);
}
// Crash damage, which only changes how the cars look (see damage.js). (nx, nz) points from this car towards what it hit.
// Bumps are spaced out, so two cars rubbing along each other pick up a scuff now and then, not one every moment.
// knock: how hard the knock really was (0 to 1), for the puff of dust and the bent wheel; between two cars it is the same as sev.
function carHit(r, nx, nz, sev, colour, light, knock = sev) {
    if (!r.damage || race.ff || race.raceTime - r.hitAt < (sev < 0.35 ? 2.5 : 0.45)) return;
    r.hitAt = race.raceTime;
    const c = Math.cos(r.heading), s = Math.sin(r.heading);
    const ev = dmg.hit(r, nx * c - nz * s, nx * s + nz * c, sev, colour, light, knock);
    if (ev) { ev.t = race.raceTime; ev.k = r.isPlayer ? 0 : rivals.indexOf(r) + 1; race.hits.push(ev); }   // (kept for the replay)
}
function crash(a, b, nx, nz, dv) {
    const sev = Math.max(0.2, Math.min(1, dv / 12));
    carHit(a, nx, nz, sev, b.design.paint, false); carHit(b, -nx, -nz, sev, a.design.paint, false);
}
// =====================================================================
//  BUMPS BETWEEN CARS. There are two ways, chosen in the Race menu ("Bumps", kept as raceBumps):
//
//  SHUNT (the usual): cars push each other about, like real ones. Each car is a box the size of the car. When two
//  touch, the speed they are closing at is shared out between them along the line of the bump (equal weights, with a
//  little bounce). So: hit from behind, you lurch forward and the car that hit you is slowed; run into the back of a
//  car and you are slowed while it is shoved on; a car coming across into your side pushes you across the road, with
//  a small twitch of the nose that straightens itself (hardly any on Easy, a mild wobble on Hard). Any overlap is
//  taken out at once (the car that drove into the other is the one put back), so no car can drive through another or
//  get stuck inside it. How much speed a bump can GIVE a car is capped (SHUNT.lurch forwards, SHUNT.shove sideways),
//  and the allowance takes a second or two to come back: so it is a shove and never a launch, and leaning on a car
//  does not bulldoze it along. Cars stay on the ground and inside the walls. The rivals look where they are going
//  (see driveRival): they go round a slower car instead of ramming it, leave a car alongside its room, and drift back
//  to their line after a push. Only the cars' speed and place change, and only at the moment of a bump: grip, top
//  speed, steering and braking are never touched. The scuffs, dents and loose parts (damage.js) come from these bumps
//  just as they do from the Classic ones.
//
//  CLASSIC: exactly as the game was before (classicBumps below, not a line of it changed): cars are round, you are
//  pushed out of a rival's way and lose a little speed, and the rivals pass through each other.
//
//  (Brought over from the sister game, Formula for Victory.)
// =====================================================================
// len, wid: how close two cars' middles can come, nose to tail and side by side, as a share of the two cars' own length
// and width (a touch under, so wheels can just overlap). bounce: how springy a bump is. lurch, shove: the most speed (m/s)
// a car can be given, forwards and sideways; again: seconds for that allowance to come back (so leaning on a car does not
// keep shoving it). scrub: how much of the sideways speed you drive into a car with comes off your own speed. slide:
// seconds for a sideways push to die away. stuck: seconds a rival can be held still against other cars before it passes
// through the other rivals (see shuntBumps). spring, damp, kick: the twitch of the nose after a side bump, by level of
// rivals (damp: higher settles at once; kick: how big).
const SHUNT = { len: 0.93, wid: 0.97, bounce: 0.3, lurch: 9, shove: 3.4, again: 1.5, scrub: 0.5, slide: 0.3, spring: 60, stuck: 2.5, damp: { easy: 16, medium: 11, hard: 6.5 }, kick: { easy: 0.3, medium: 0.55, hard: 0.95 } };
let bumps = store('raceBumps', 'shunt') === 'classic' ? 'classic' : 'shunt';
const shunting = () => (window.__bumps || bumps) === 'shunt';   // (__bumps: testing only)
const field = () => race.field || (race.field = [player, ...rivals]);   // (every car in the race, you first)
const pairLen = (a, b) => (a.design.L + b.design.L) / 2 * SHUNT.len, pairWid = (a, b) => (a.design.W + b.design.W) / 2 * SHUNT.wid;
// keep cars from driving through each other (h: the length of this step of the driving, in seconds)
function collisions(h = 0.01) { if (shunting()) shuntBumps(h); else classicBumps(); }
// what a car carries for the bumps: which way it points, a sideways push that is dying away (yours only: a rival's
// goes into its own sideways speed), the twitch of the nose, how much speed it has just been given, and when it last
// made a noise
const shuntOf = c => c.sh || (c.sh = { fx: 1, fz: 0, pvx: 0, pvz: 0, tw: 0, twV: 0, got: 0, gotSide: 0, fxAt: -9, still: false, hit: false, touch: 0, touching: false, ghost: false });
// A bump changes car c's speed by j metres a second in the direction (ux, uz). vu is how fast the car was already going
// that way (negative: it was driving INTO the bump). Stopping a car driving into a bump is never capped: that is what
// keeps cars out of each other. What is left over is speed the car is GIVEN, and that is capped (SHUNT.lurch nose to
// tail, SHUNT.shove side to side). Along the car the change goes into its speed; across the car it is a sideways push.
function shuntPush(c, ux, uz, j, nose, vu) {
    const S = c.sh; if (S.still || !(j > 0)) return;
    const own = Math.min(j, Math.max(0, -vu)), key = nose ? 'got' : 'gotSide', given = Math.min(j - own, Math.max(0, (nose ? SHUNT.lurch : SHUNT.shove) - S[key]));
    S[key] += given; j = own + given;
    const jl = j * (ux * S.fx + uz * S.fz), jx = j * ux - jl * S.fx, jz = j * uz - jl * S.fz;
    c.v = Math.max(c.isPlayer ? -6 : 0, c.v + jl - (nose ? 0 : Math.min(1.5, own * SHUNT.scrub) * Math.sign(c.v)));   // (driving into the side of a car scrubs off some of your own speed)
    if (c.isPlayer) { S.pvx += jx; S.pvz += jz; }
    else { const n = samples[c.idx].n; c.latV = Math.max(-6, Math.min(6, c.latV + jx * n.x + jz * n.z)); }
}
// move car c by (mx, mz) metres (a rival runs on its line round the lap, so its place along and across the road moves too)
function shuntMove(c, mx, mz) {
    c.x += mx; c.z += mz;
    if (!c.isPlayer) { const S = c.sh, n = samples[c.idx].n; c.d += mx * S.fx + mz * S.fz; c.lat += mx * n.x + mz * n.z; S.hit = true; }
}
function shuntBumps(h) {
    const all = race.ff ? rivals : field(), go = race.phase === 'go' || race.phase === 'done', ease = Math.max(0, 1 - h / SHUNT.again), st = race.shunt || (race.shunt = { n: 0, deep: 0, hold: 0, hardest: 0, mine: 0 });
    for (const c of all) {
        const S = shuntOf(c); S.fx = Math.cos(c.heading); S.fz = -Math.sin(c.heading); S.hit = false; S.touching = false;
        S.still = !go;
        S.got *= ease; S.gotSide *= ease;
        // (a rival held nearly still against other cars for SHUNT.stuck seconds stops being bumped by the other rivals,
        // and passes through them until it is going again: at the city's square corners a knot of rivals could
        // otherwise hold each other still for good. A car parked on the road must not hold the whole field up.)
        if (!c.isPlayer) { if (S.touch > SHUNT.stuck && c.v < 4) S.ghost = true; else if (S.ghost && c.v > 9) S.ghost = false; }
    }
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < all.length; i++) for (let k = i + 1; k < all.length; k++) {
        const a = all[i], b = all[k], dx = b.x - a.x, dz = b.z - a.z;
        if (dx * dx + dz * dz > 36) continue;   // (far apart)
        const A = a.sh, B = b.sh;
        if (!a.isPlayer && !b.isPlayer && (A.ghost || B.ghost)) continue;   // (a rival that has been stuck: see above)
        // the way the pair is going (if they point opposite ways, the first car's way), and the way across it
        let fx = A.fx + B.fx, fz = A.fz + B.fz; const fl = Math.hypot(fx, fz); if (fl < 0.5) { fx = A.fx; fz = A.fz; } else { fx /= fl; fz /= fl; }
        const along = dx * fx + dz * fz, across = dz * fx - dx * fz, pl = pairLen(a, b) - Math.abs(along), pw = pairWid(a, b) - Math.abs(across);
        if (pl <= 0 || pw <= 0) continue;
        // nose to tail, or side to side? Whichever overlap is the smaller is the way out. (nx, nz): from a towards b.
        const nose = pl < pw, sg = (nose ? along : across) >= 0 ? 1 : -1, nx = (nose ? fx : -fz) * sg, nz = (nose ? fz : fx) * sg, pen = nose ? pl : pw;
        const wa = A.still ? 0 : 1, wb = B.still ? 0 : 1, w = wa + wb; if (!w) continue;
        A.touching = B.touching = true;
        // how fast each is going along that line (its speed along itself, plus its sideways speed), and so how fast they are closing
        const an = a.isPlayer ? null : samples[a.idx].n, bn = b.isPlayer ? null : samples[b.idx].n;
        const avx = A.fx * a.v + (an ? an.x * a.latV : A.pvx), avz = A.fz * a.v + (an ? an.z * a.latV : A.pvz), bvx = B.fx * b.v + (bn ? bn.x * b.latV : B.pvx), bvz = B.fz * b.v + (bn ? bn.z * b.latV : B.pvz);
        const aIn = avx * nx + avz * nz, bIn = -(bvx * nx + bvz * nz), closing = aIn + bIn, dv = Math.abs(a.v - b.v);
        // Taking the overlap out: the car that drove into the other is the one put back (both, in the share they drove
        // in; half each if neither did). So you cannot bulldoze a car along or aside just by leaning on it: it has to
        // be given speed by a bump, and that is capped.
        const ia = Math.max(0, aIn) * wa, ib = Math.max(0, bIn) * wb, sa = ia + ib > 0.05 ? ia / (ia + ib) : wa / w;
        shuntMove(a, -nx * pen * sa, -nz * pen * sa); shuntMove(b, nx * pen * (1 - sa), nz * pen * (1 - sa));
        if (pass) continue;   // (the second look only takes out any overlap the first one made with a third car)
        st.deep = Math.max(st.deep, pen);
        if (closing > 0) {
            const j = (1 + (closing > 1.5 ? SHUNT.bounce : 0)) * closing / w;   // (equal weights: half each. A car that can't be moved gives it all back)
            shuntPush(a, -nx, -nz, j * wa, nose, -aIn); shuntPush(b, nx, nz, j * wb, nose, -bIn);
            // a side bump twitches the nose away from where it was hit (it straightens by itself: see below)
            if (!nose && closing > 0.8) {
                const size = Math.min(1, closing / 3) * Math.min(1, Math.abs(along) / 1.5) * SHUNT.kick[difficulty], turn = (along >= 0 ? 1 : -1) * sg;
                if (a.isPlayer) A.twV += turn * size; else if (wa) a.heading += turn * size * 0.03;
                if (b.isPlayer) B.twV += turn * size; else if (wb) b.heading += turn * size * 0.03;
            }
        }
        if (race.ff) continue;   // (out of sight: nothing to see or hear, and no marks)
        // what you see and hear (looks only): a thump, a shake, the bodies jolt on their springs, sparks from a hard one;
        // and the marks it leaves (damage.js), counted the way the Classic bumps count them
        const human = a.isPlayer || b.isPlayer, now = race.raceTime;
        if (closing > 1.2 && now - Math.max(A.fxAt, B.fxAt) > 0.22) {
            A.fxAt = B.fxAt = now; st.n++; st.hardest = Math.max(st.hardest, closing); if (human) st.mine++;
            const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2, far = Math.hypot(cx - player.x, cz - player.z);
            if (far < 60) { bump(Math.max(0.12, Math.min(0.5, closing / 22)) / (1 + far / 12)); jolt(a, Math.min(0.4, 0.1 + closing / 30)); jolt(b, Math.min(0.4, 0.1 + closing / 30)); }
            if (human) { efx.bump(Math.min(0.55, 0.12 + closing / 28)); if (closing > 4) efx.sparksAt(cx, 0.5, cz, -nx, -nz, 14); }
        }
        if (human) crash(a, b, nx, nz, Math.max(closing, dv));
        else if (closing > 0.5) crash(a, b, nx, nz, Math.min(5, Math.max(closing, dv * 0.5)));   // (rivals never mark each other hard enough to lose a part)
    }
    for (const c of all) {
        const S = c.sh;
        S.touch = S.touching ? S.touch + h : 0; if (S.touch > st.hold) st.hold = S.touch;   // (for testing: the longest any car has been held against another)
        if (c.isPlayer) {
            if (!go) { S.pvx = S.pvz = S.tw = S.twV = 0; continue; }
            // the sideways push carries the car across the road and dies away; the twitch of the nose swings back and settles
            if (S.pvx || S.pvz) { c.x += S.pvx * h; c.z += S.pvz * h; const k = Math.max(0, 1 - h / SHUNT.slide); S.pvx *= k; S.pvz *= k; if (Math.abs(S.pvx) + Math.abs(S.pvz) < 0.01) S.pvx = S.pvz = 0; }
            if (S.tw || S.twV) {
                S.twV += (-SHUNT.spring * S.tw - SHUNT.damp[difficulty] * S.twV) * h; const turn = S.twV * h; S.tw += turn; c.heading += turn;
                if (Math.abs(S.tw) < 1e-4 && Math.abs(S.twV) < 1e-3) { c.heading -= S.tw; S.tw = S.twV = 0; }
            }
        } else if (S.hit) {   // a rival that was pushed: never through a wall
            const lim = HW + RUNOFF - 1.15;
            if (c.lat > lim) { c.lat = lim; if (c.latV > 0) c.latV = 0; } else if (c.lat < -lim) { c.lat = -lim; if (c.latV < 0) c.latV = 0; }
        }
    }
}
// The Classic bumps: the game as it was before the shunts. Kept whole, so "Classic" in the menu is exactly the old game.
function classicBumps() {
    const all = race.ff ? rivals : [player, ...rivals];   // (ff: the rivals finishing their race quickly, see classify)
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j], dx = b.x - a.x, dz = b.z - a.z, dist = Math.hypot(dx, dz), min = 2.6;
        if (dist < min && dist > 0.01) {
            const push = (min - dist) / 2, nx = dx / dist, nz = dz / dist;
            if (a.isPlayer) { a.x -= nx * push * 2; a.z -= nz * push * 2; a.v *= 0.97; if (Math.abs(a.v - b.v) > 4) { bump(0.2); jolt(a, 0.25); efx.sparksAt((a.x + b.x) / 2, 0.5, (a.z + b.z) / 2, -nx, -nz, 14); } crash(a, b, nx, nz, Math.abs(a.v - b.v)); }
            else if (b.isPlayer) { b.x += nx * push * 2; b.z += nz * push * 2; b.v *= 0.97; crash(a, b, nx, nz, Math.abs(a.v - b.v)); }
            else { a.v *= 0.995; if (dist < 2.1) crash(a, b, nx, nz, Math.min(5, Math.abs(a.v - b.v) * 0.5)); }   // (rivals only mark each other when really close, and never hard enough to lose a part)
        }
    }
}
function progressOf(r) { return r.lap * trackLen + samples[r.idx].d; }
function positionOf(r) {
    if (mode !== 'race') return 1;
    const all = [player, ...rivals].sort((a, b) => (a.finished ?? Infinity) - (b.finished ?? Infinity) || progressOf(b) - progressOf(a));
    return all.indexOf(r) + 1;
}
function updateCars(dt) {
    for (const r of [player, ...rivals]) {
        r.holder.position.set(r.x, 0, r.z);
        r.holder.rotation.y = r.heading;
        r.wheelSpin += r.v * dt / wheelRadius(r.design);
        for (const w of r.model.wheels) {
            const { front, side } = w.userData;
            w.userData.spin.rotation.z = side > 0 ? -r.wheelSpin : r.wheelSpin;
            w.rotation.y = (side < 0 ? Math.PI : 0) + (front ? r.steer : 0);
        }
        if (r.susp && r.susp.wobOn) for (let i = 0; i < r.model.wheels.length; i++) r.model.wheels[i].rotation.y += r.susp.toe[i];   // (a bent wheel wags as it turns)
        updateSuspension(r, dt, race && race.replay ? null : roadHeight);   // (replays: the body still leans and dips, without road bumps)
        lockSmoke(r, dt);
    }
}
// TYRE SMOKE FROM A LOCKED WHEEL (looks only: the brakes and the grip are never touched). Now and then, when a car brakes
// as hard as it can from speed, one front tyre (the inside one, if it is turning) smokes for a moment. Worked out from how
// the car is seen to slow, so it is the same for you, the rivals and a replay. Not in the wet or the snow, not on the
// grass, not on Low graphics, and only for cars near the camera. Its dice are its own (see damage.js).
const LOCK = { speed: 26, rest: 2.5, every: 0.04, near: 85 * 85 };
function lockSmoke(r, dt) {
    const s = r.susp; if (!s || !dmg.level || !(dt > 0)) return;
    const from = -Math.max(9, r.perf.brake * 0.95);   // (this car's own hardest braking)
    const hard = s.accel < from && r.v > LOCK.speed && !r.onGrass && weatherKind === 'sunny';
    s.lockRest = Math.max(0, (s.lockRest || 0) - dt);
    if (hard && !s.lockWas && !s.lockRest) {
        s.lockRest = LOCK.rest;
        const dx = r.x - camera.position.x, dz = r.z - camera.position.z;
        if (fxRandom() < (r.isPlayer ? Math.max(0.2, Math.min(0.5, (r.v - 20) / 80)) : 0.2) && (r.isPlayer || dx * dx + dz * dz < LOCK.near)) {
            s.lockT = 0.26 + fxRandom() * 0.2; s.lockE = 0;
            s.lockSide = Math.abs(r.steer) > 0.02 ? Math.sign(r.steer) : fxRandom() < 0.5 ? 1 : -1;   // (r.steer: positive is left; the wheel on the inside of the turn carries least weight)
        }
    }
    s.lockWas = hard;
    if (!(s.lockT > 0)) return;
    if (s.accel > -6 || r.v < 10) { s.lockT = 0; return; }
    s.lockT -= dt; s.lockE += dt;
    if (s.lockE < LOCK.every) return;
    s.lockE = 0;
    const c = Math.cos(r.heading), sn = Math.sin(r.heading);
    for (const w of r.model.wheels) {
        if (!w.userData.front || w.userData.side * s.lockSide > 0) continue;   // (side: +1 is the car's right)
        const lx = w.position.x - 0.25, lz = w.userData.side * Math.abs(w.position.z);
        dmg.puff(r.x + lx * c + lz * sn, 0.22, r.z - lx * sn + lz * c, c * r.v * 0.45, -sn * r.v * 0.45, 0.5, 0.4, 0.7);
    }
}
// How high the ground is under a wheel: flat road with the faintest ripple, ridged kerbs on the corners, bumpy grass
function roadHeight(wx, wz, r) {
    const s = samples[r.idx], dx = wx - s.p.x, dz = wz - s.p.z, lat = Math.abs(dx * s.n.x + dz * s.n.z), d = s.d + dx * s.t.x + dz * s.t.z;
    if (lat < HW) return 0.003 + 0.003 * Math.sin(d * 0.9) * Math.sin(lat * 0.7 + d * 0.37);
    if (lat < HW + 1.3) {
        if (Math.abs(s.ks) < 0.004) return 0;
        return kerbHeight(lat - HW, d);   // the kerb's sloped edge and ridged top: a quick rumble
    }
    return 0.008 + 0.008 * (Math.sin(d * 1.7 + lat * 2.3) * 0.6 + Math.sin(d * 4.1 - lat * 1.1) * 0.4);   // grass: a gentle jiggle
}

// =====================================================================
//  LAPS, GHOST AND RESULTS
// =====================================================================
function onPlayerLap(lapTime) {
    // lapTime is null when crossing the line for the first time, which starts lap 1
    if (lapTime == null) { if (mode === 'trial') { race.recording = []; setupGhostFromStore(); } return; }
    race.lapTimes.push(lapTime);
    const key = 'raceBest_' + TRACK.id, best = store(key, null);
    let msg = `Lap ${fmtTime(lapTime)}`;
    if (best == null || lapTime < best) { storeSet(key, lapTime); msg += ' · New best lap!'; window.playSound && window.playSound('win'); }
    if (mode === 'trial') {
        const g = store('ghost_' + TRACK.id, null);
        if (!g || lapTime < g.time) storeSet('ghost_' + TRACK.id, { time: lapTime, frames: race.recording, design: player.design });
        race.recording = [];
        // replay the best ghost from the start of the next lap
        setupGhostFromStore();
    }
    flash(msg);
}
function setupGhostFromStore() {
    const g = store('ghost_' + TRACK.id, null); if (!g) return;
    if (!ghost) {
        ghost = makeRacer(g.design || loadDesign(), 1, false);
        ghost.model.group.traverse(o => { if (['spinBlur', 'upGlowHead', 'upGlowTail'].some(k => o.material === ghost.model.mats[k])) { o.visible = false; return; } if (o.material) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.35; o.material.depthWrite = false; } });
        scene.add(ghost.holder);
    }
    ghost.frames = g.frames; ghost.time = g.time; ghost.lapT0 = race.raceTime;
}
function updateGhost() {
    if (!ghost || !ghost.frames) return;
    if (ghost.lapT0 == null) { ghost.holder.visible = false; return; }
    const t = race.raceTime - ghost.lapT0, i = Math.floor(t / 0.05);
    if (i >= ghost.frames.length) { ghost.holder.visible = false; return; }
    const [x, z, h] = ghost.frames[i];
    ghost.holder.visible = true; ghost.holder.position.set(x, 0, z); ghost.holder.rotation.y = h;
}
// The finishing order of the whole field, worked out the moment you cross the line. Rivals who are still racing are
// driven on to the finish straight away, at high speed and out of sight, by the very same driving code (in the same
// small time steps) that was racing them a moment ago. So every time on the podium is a real one, never a guess. The
// cars you can see are then put back exactly where they were, and carry on round the track as before.
function classify() {
    const before = [player, ...rivals].map(progressOf);
    const keep = rivals.map(r => ({ x: r.x, z: r.z, heading: r.heading, v: r.v, steer: r.steer, d: r.d, idx: r.idx, lap: r.lap, lapStart: r.lapStart, finished: r.finished,
        best: r.best, half: r.half, lat: r.lat, latV: r.latV, lineStart: r.lineStart, nLaps: r.laps.length, waited: r.waited, sh: r.sh ? { ...r.sh } : undefined }));
    const t0 = race.raceTime, clock = performance.now(); race.ff = true;
    for (let i = 0; i < 40000; i++) {                           // (at most 400 more seconds of racing)
        let racing = false; for (const r of rivals) if (r.finished == null) { racing = true; break; }
        if (!racing) break;
        for (const r of rivals) driveRival(r, 0.01);
        collisions(0.01); race.raceTime += 0.01;
    }
    const rows = [player, ...rivals].map((c, k) => ({ k, c, name: k === 0 ? 'You' : TEAM_NAMES[(k - 1) % TEAM_NAMES.length], colour: c.design.paint, total: c.finished,
        // lap 1 is timed from the green light (like a real race), so the laps add up to the race time
        laps: c.finished == null ? [] : c.laps.slice(0, raceLaps()).map((t, i) => i === 0 ? t + c.lineStart : t), best: c.best, far: progressOf(c) }));
    rows.sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity) || before[b.k] - before[a.k] || b.far - a.far);
    rivals.forEach((r, i) => { const { nLaps, ...was } = keep[i]; Object.assign(r, was); r.laps.length = nLaps; });
    race.raceTime = t0; race.ff = false; race.ffMs = performance.now() - clock;   // (how long the working-out took: for testing)
    return rows;
}
const PODIUM_BTN = '<button class="act-btn ghost pod-only" data-race="podium">🏁 Podium</button>';
function finishRace() {
    race.phase = 'done'; race.tapeEnd = race.raceTime + 3;     // keep filming for a few seconds after the line
    race.podiumAt = race.t + 3;                                // ... and then the top three go up on the podium
    clearTimeout(flashTimer); document.getElementById('race-flash').classList.remove('show');
    race.results = classify();
    const pos = race.results.findIndex(row => row.k === 0) + 1;
    // a win: the trackside camera by the line shows you crossing it (it has usually begun a moment before the line: see
    // winCut). The results wait, and the podium follows as soon as the shot is over. Any other place: no shot.
    if (pos === 1 && !race.cut) startCut();
    if (race.cut) { if (pos === 1) { race.cut.end = race.cut.t + CUT_AFTER; race.podiumAt = race.t + CUT_AFTER; race.tapeEnd = race.raceTime + CUT_AFTER; } else endCut(false); }
    const medal = ['🥇 Gold', '🥈 Silver', '🥉 Bronze'][pos - 1] || 'No medal this time';
    const medals = store('raceMedals', {}); const prev = medals[TRACK.id + '_' + difficulty];
    const before = medalPoints();
    if (pos <= 3 && (!prev || pos < prev)) { medals[TRACK.id + '_' + difficulty] = pos; storeSet('raceMedals', medals); }
    const after = medalPoints(), unlocked = UNLOCKS.filter(u => u.pts > before && u.pts <= after);
    const next = UNLOCKS.find(u => u.pts > after);
    window.playSound && window.playSound(pos === 1 ? 'win' : 'lose');
    const el = document.getElementById('race-result'); el.className = 'race-panel';
    const unlockHtml = unlocked.map(u => `<p class="rr-unlock">🔓 Unlocked in Build: <b>${u.label}</b></p>`).join('');
    const actions = '<button class="big-btn" data-race="again">Race again</button><button class="act-btn" data-race="replay">🎬 Watch replay</button><button class="act-btn ghost" data-race="menu">Menu</button>';
    race.sheet = { kicker: `${TRACK.name} · ${difficulty}`, title: pos === 1 ? 'You win!' : `You finished ${ordinal(pos)}`, extra: (pos <= 3 ? `<p class="rr-medal">${medal}</p>` : '') + unlockHtml, actions, more: '📋 Results' };
    el.innerHTML = `<div class="rr-box"><span class="kicker">${TRACK.name} · ${difficulty}</span>
        <h2>${pos === 1 ? 'You win!' : `You finished ${ordinal(pos)}`}</h2>
        <p class="rr-medal">${medal}</p>
        <p>Race time <b>${fmtTime(player.finished)}</b> · Best lap <b>${fmtTime(player.best)}</b></p>
        ${after > before ? `<p class="rr-unlock">+${after - before} medal point${after - before > 1 ? 's' : ''} (${after} in total)</p>` : ''}
        ${unlockHtml}
        ${next ? `<p class="small">Next unlock at ${next.pts} points: ${next.label}</p>` : ''}
        <div class="rr-actions">${actions}${PODIUM_BTN}</div></div>`;
    if (champ) { champScore(); const unlocks = race.sheet.extra.replace(/<p class="rr-medal">.*?<\/p>/, ''); el.innerHTML = champResultHtml(pos); race.sheet.extra += unlocks; }
    el.hidden = !!race.cut;   // (a winner's results come up with the podium, when the trackside shot is over)
}

// =====================================================================
//  THE PODIUM: a few seconds after you finish, the top three cars go up on the steps by the start line, with their
//  lap times underneath. The cars are the real race cars, bumps and scrapes and all.
// =====================================================================
// each step: [place, metres to the side of the middle of the road, height, how far the car is turned in towards the middle]
const STEPS = [[1, 0, 0.9, 0], [2, 3.7, 0.6, 0.26], [3, -3.7, 0.35, -0.26]], STEP_LEN = 5.9, STEP_W = 3.6, PODIUM_D = 12;
let podium = null;
function buildPodium() {
    const group = new THREE.Group(), block = new THREE.MeshStandardMaterial({ color: 0x232831, roughness: 0.55, metalness: 0.3 }), edge = new THREE.MeshStandardMaterial({ color: 0xE10600, roughness: 0.5 });
    const top = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.8 });
    for (const [n, z, h] of STEPS) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(STEP_LEN, h, STEP_W), block); b.position.set(0, h / 2, z); b.castShadow = b.receiveShadow = true; group.add(b);
        const lid = new THREE.Mesh(new THREE.BoxGeometry(STEP_LEN + 0.06, 0.05, STEP_W + 0.06), top); lid.position.set(0, h - 0.02, z); lid.receiveShadow = true; group.add(lid);
        const trim = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, STEP_W + 0.08), edge); trim.position.set(STEP_LEN / 2 + 0.02, h - 0.03, z); group.add(trim);
        // the big number on the front of the step
        const tex = canvasTex(128, 128, x => { x.clearRect(0, 0, 128, 128); x.font = '900 104px Orbitron, Arial Black, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = ['#FFB300', '#C9CED6', '#C98A4B'][n - 1]; x.fillText(String(n), 64, 70); });
        const size = Math.min(0.8, h - 0.1), num = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
        num.rotation.y = Math.PI / 2; num.position.set(STEP_LEN / 2 + 0.012, (h - 0.06) / 2, z); group.add(num);
    }
    group.visible = false; scene.add(group);
    return { group };
}
// put the three cars on their steps, and everyone else out of sight
function podiumScene() {
    if (!podium) podium = buildPodium();
    const P = race.podium, at = pathAt(PODIUM_D, 0, 0), c = Math.cos(at.heading), sn = Math.sin(at.heading);
    podium.group.position.set(at.x, 0, at.z); podium.group.rotation.y = at.heading; podium.group.visible = true;
    P.x = at.x; P.z = at.z; P.heading = at.heading;
    for (const r of [player, ...rivals]) { r.holder.visible = false; r.v = 0; }
    P.top.forEach((row, i) => {
        const r = row.c, [, z, h, turn] = STEPS[i];
        r.x = at.x + z * sn; r.z = at.z + z * c; r.heading = at.heading + turn; r.v = 0; r.steer = turn ? Math.sign(turn) * 0.3 : 0.22;
        r.holder.visible = true; r.holder.position.set(r.x, h, r.z); r.holder.rotation.y = r.heading;
        if (r.susp) { r.susp.lastV = 0; r.susp.lastH = r.heading; }
        for (const w of r.model.wheels) w.rotation.y = (w.userData.side < 0 ? Math.PI : 0) + (w.userData.front ? r.steer : 0);
    });
    if (headlight && headlight.visible) {   // at night: the headlight and the lamp glow light the podium instead
        headlight.position.set(at.x + c * 13, 6, at.z - sn * 13); headlight.target.position.set(at.x, 0.8, at.z); headlight.target.updateMatrixWorld();
        carGlow.position.set(at.x + c * 2, 5, at.z - sn * 2);
    }
    document.getElementById('race-stage').classList.add('podium-on');
    document.getElementById('race-hud').innerHTML = ''; lastHud = '';
}
function lapRows(row) {
    return `<table class="pod-laps">${row.laps.map((t, i) => `<tr><td>Lap ${i + 1}</td><td>${fmtTime(t)}</td></tr>`).join('')}<tr class="tot"><td>Total</td><td>${fmtTime(row.total)}</td></tr></table>`;
}
function startPodium() {
    const rows = race.results, top = rows.slice(0, 3).filter(row => row.total != null), you = rows.findIndex(row => row.k === 0);
    endCut(false);                             // (the winner's trackside shot ends here)
    race.podiumAt = null;
    race.podium = { t: 0, top, saveCam: camMode, party: you < 3 && !matchMedia('(prefers-reduced-motion: reduce)').matches };
    camMode = 0; applyCameraView();
    stopEngine(); if (efx) efx.clear(); dmg.clearPieces();
    podiumScene();
    // the sheet under the cars: who came where, each lap and the race time. Second, first, third, the same way round as the steps.
    const card = i => { const row = top[i]; if (!row) return '<div></div>';
        return `<div class="pod-card p${i + 1} ${row.k === 0 ? 'me' : ''}" style="--c:${row.colour}"><div class="pod-pos">${ordinal(i + 1)}</div><div class="pod-name"><span class="champ-dot" style="background:${row.colour}"></span>${escapeHtml(row.name)}</div>${lapRows(row)}</div>`; };
    const mine = rows[you], S = race.sheet;
    const own = you >= 3 ? `<div class="pod-you"><b>You · ${ordinal(you + 1)}</b>${mine.laps.map((t, i) => `<span>Lap ${i + 1} <b>${fmtTime(t)}</b></span>`).join('')}<span>Total <b>${fmtTime(mine.total)}</b></span></div>` : '';
    const el = document.getElementById('race-result'), sheet = document.createElement('div'); sheet.className = 'pod-sheet';
    sheet.innerHTML = `<div class="pod-head"><span class="kicker">${S.kicker}</span><h2>${S.title}</h2>${S.extra}</div>
        <div class="pod-cards">${card(1)}${card(0)}${card(2)}</div>${own}
        <p class="pod-note">Lap 1 is timed from the green light.</p>
        <div class="rr-actions">${S.actions}<button class="act-btn ghost" data-race="results">${S.more}</button></div>`;
    el.appendChild(sheet); el.classList.add('has-podium', 'podium'); el.hidden = false;
}
// leave the podium for good (a new race, or back to the menu)
function leavePodium() {
    if (podium) podium.group.visible = false;
    if (camera) camera.clearViewOffset();
    const st = document.getElementById('race-stage'); if (st) st.classList.remove('podium-on');
    if (race && race.podium) { camMode = race.podium.saveCam; race.podium = null; }
}
// confetti for a podium finish: a few dozen bits of coloured paper on the flat layer over the 3D view, for a few seconds
const CONFETTI = 70, confetti = new Float32Array(CONFETTI * 5), CONFETTI_COLOURS = ['#E10600', '#FFB300', '#00E5FF', '#C6FF00', '#F4F6F8'];
function drawConfetti(P, dt) {
    const cv = efx.overlay, x = efx.ctx2d, w = cv.clientWidth, h = cv.clientHeight;
    if (!P.party || P.t > 7) { if (P.party) { P.party = false; x.clearRect(0, 0, cv.width, cv.height); } return; }
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    if (!P.thrown) { P.thrown = true; for (let i = 0; i < CONFETTI; i++) confetti.set([Math.random() * w, -Math.random() * h * 0.9, (Math.random() - 0.5) * 60, 90 + Math.random() * 130, Math.random() * 6], i * 5); }
    x.clearRect(0, 0, w, h); x.globalAlpha = Math.min(1, (7 - P.t) / 1.5);
    for (let i = 0; i < CONFETTI; i++) {
        const k = i * 5; confetti[k] += (confetti[k + 2] + Math.sin(P.t * 3 + i) * 30) * dt; confetti[k + 1] += confetti[k + 3] * dt; confetti[k + 4] += dt * 7;
        x.fillStyle = CONFETTI_COLOURS[i % 5]; x.fillRect(confetti[k], confetti[k + 1], 9, 5 * Math.abs(Math.cos(confetti[k + 4])) + 2);
    }
    x.globalAlpha = 1;
}
const podiumLook = new THREE.Vector3();
function podiumFrame(dt) {
    const P = race.podium; P.t += dt;
    for (const row of P.top) updateSuspension(row.c, dt, null);
    // the camera: in front of the cars, drifting slowly from side to side, and far enough back to fit all three in.
    // The picture is slid up the screen, so the cars sit above the sheet of lap times.
    const fov = camera.aspect < 1 ? 58 : 44, tanV = Math.tan(fov * Math.PI / 360), ease = 1 - Math.pow(1 - Math.min(1, P.t / 2.2), 3);
    const short = renderer.domElement.clientHeight < 500 && camera.aspect > 1.2;   // a phone on its side: the heading sits beside the cars, so they move over to the right
    // (an upright phone is narrow, so the cars are framed tightly there: the outer corners of steps 2 and 3 may be cut off, the cars never are)
    const far = Math.max((camera.aspect < 1 ? 5.1 : 5.9) / (tanV * camera.aspect * (short ? 0.72 : 1)), 3.1 / tanV), dist = far * (1.35 - 0.35 * ease) + STEP_LEN / 2;
    const a = Math.sin(P.t * 0.32) * Math.min(0.34, Math.asin(Math.min(1, (HW - 2.5) / (far * 1.35 + STEP_LEN / 2)))), c = Math.cos(P.heading + a), sn = Math.sin(P.heading + a);   // (the camera stays over the road, inside the barriers)
    camera.fov = fov; camera.position.set(P.x + c * dist, 2.0 + (1 - ease) * 2.5, P.z - sn * dist);
    camera.lookAt(podiumLook.set(P.x, 0.9, P.z));
    camera.setViewOffset(camera.aspect * 1000, 1000, short ? -140 * camera.aspect : 0, camera.aspect < 1 ? 120 : short ? 190 : 150, camera.aspect * 1000, 1000);
    camPos.copy(camera.position); camLook.copy(podiumLook);
    followSun(P.x, P.z); world.update(dt);
    if (weather) weather.update(dt, camera.position, 0, 0);
    efx.update(dt); drawConfetti(P, dt);
    drawFrame();
}

// =====================================================================
//  REPLAYS: the race played back through TV cameras
// =====================================================================
// Shots: a fixed trackside camera that pans and zooms as the cars pass, a helicopter view from high above, a low camera
// on the car, one looking back from in front of it, and one travelling alongside. The director cuts between them.
const SHOTS = ['heli', 'trackside', 'low', 'trackside', 'front', 'side', 'trackside', 'heli', 'trackside'];
let tvCams = null;
function buildTvCams() {
    // trackside cameras every 110 m, on alternating sides, on poles behind the barriers
    tvCams = [];
    for (let d = 40, k = 0; d < trackLen; d += 110, k++) {
        const side = k % 2 ? 1 : -1, p = pathAt(d, side * (HW + RUNOFF + 1.5), 0);   // just behind the barrier
        tvCams.push({ d, pos: new THREE.Vector3(p.x, 4.8 + (k % 3) * 1.6, p.z) });   // (above the catch fence)
    }
    // keep only the cameras that can actually see the road coming towards them (not hidden behind stands, buildings or trees)
    const ray = new THREE.Raycaster(), dir = new THREE.Vector3(), objs = world.group.children;
    tvCams = tvCams.filter(c => {
        let clear = 0;
        for (let a = 20; a <= 80; a += 15) {
            const q = pathAt(c.d - a, 0, 0), to = new THREE.Vector3(q.x, 0.8, q.z), dist = c.pos.distanceTo(to);
            ray.set(c.pos, dir.subVectors(to, c.pos).normalize()); ray.far = dist - 1;
            if (!ray.intersectObjects(objs, true).some(h => !h.object.userData.seeThrough)) clear++;   // (the wire catch fence doesn't block the view)
        }
        return clear >= 4;
    });
}
function startReplay() {
    if (!race || !race.tape || race.tape.length < 20) return;
    if (!tvCams) buildTvCams();
    race.replay = { t: 0, shot: -1, shotT: 0, cam: null, saveCam: camMode, hit: 0 };
    camMode = 0; applyCameraView();
    if (race.podiumAt != null) race.podiumAt = 0;                    // (the podium then follows straight after the replay)
    if (race.podium) { podium.group.visible = false; camera.clearViewOffset(); document.getElementById('race-stage').classList.remove('podium-on'); }
    for (const c of [player, ...rivals]) { c.holder.visible = true; dmg.reset(c); }   // the cars start the replay undamaged: each bump comes back at its moment
    dmg.clearPieces();
    document.getElementById('race-result').hidden = true;
    let bar = document.getElementById('race-replay');
    if (!bar) { bar = document.createElement('div'); bar.id = 'race-replay'; bar.className = 'race-replay'; document.getElementById('race-canvas-wrap').appendChild(bar); }
    bar.innerHTML = `<span class="rp-badge">● REPLAY</span><span class="rp-shot" id="rp-shot"></span><button class="opt" data-race="replay-exit">✕ Close replay</button>`;
    bar.hidden = false; document.getElementById('race-stage').classList.add('replaying');
    stopEngine();
    if (efx) efx.clear();
    nextShot(race.replay);
}
function stopReplay() {
    if (!race || !race.replay) return;
    replayHits(Infinity, false); dmg.clearPieces();                  // all the race's damage is back on the cars
    camMode = race.replay.saveCam; race.replay = null; applyCameraView();
    if (race.podium) { efx.clear(); podiumScene(); }
    const bar = document.getElementById('race-replay'); if (bar) bar.hidden = true;
    document.getElementById('race-stage').classList.remove('replaying');
}
// where the cars were at replay time t (smoothly between the tape's samples)
function replayPose(t) {
    const tape = race.tape, f = Math.min(tape.length - 1.001, t / 0.1), i = Math.floor(f), u = f - i, A = tape[i], B = tape[i + 1];
    [player, ...rivals].forEach((c, k) => {
        const a = A[k], b = B[k]; if (!a || !b) return;
        c.x = a[0] + (b[0] - a[0]) * u; c.z = a[1] + (b[1] - a[1]) * u; c.heading = a[2] + wrapAngle(b[2] - a[2]) * u;
        c.steer = a[3] + (b[3] - a[3]) * u; c.v = a[4] + (b[4] - a[4]) * u;
    });
}
// bring back the bumps that had happened by replay time t (the tape starts a tenth of a second into the race)
function replayHits(t, pieces) {
    const R = race.replay, all = [player, ...rivals];
    while (R.hit < race.hits.length && race.hits[R.hit].t - 0.1 <= t) { const ev = race.hits[R.hit++]; if (all[ev.k]) dmg.apply(all[ev.k], ev, pieces); }
}
function replayFrame(dt) {
    const R = race.replay, len = (race.tape.length - 1) * 0.1;
    R.t += dt; if (R.t >= len) { R.t = 0; R.cam = null; R.hit = 0; for (const c of [player, ...rivals]) dmg.reset(c); dmg.clearPieces(); }       // loops round to the start
    replayPose(R.t); replayHits(R.t, true); updateCars(dt);
    // the director: cut to the next shot every few seconds (a trackside shot lasts until the cars have passed)
    R.shotT += dt;
    const shot = SHOTS[R.shot % SHOTS.length], r = player;
    const pd = ((pathAtNearest(r)) % trackLen + trackLen) % trackLen;
    if (shot === 'trackside') {
        if (!R.cam) { R.cam = tvCams.reduce((best, c) => { const ahead = ((c.d - pd) % trackLen + trackLen) % trackLen; return ahead > 20 && ahead < 90 && ahead < (best ? best.ahead : 1e9) ? { c, ahead } : best; }, null); }
        const past = R.cam ? ((pd - R.cam.c.d) % trackLen + trackLen) % trackLen : 0;
        if (!R.cam || (past < trackLen / 2 && past > 45) || R.shotT > 9) nextShot(R);
    } else if (R.shotT > 5.5) nextShot(R);
    placeReplayCamera(SHOTS[R.shot % SHOTS.length], R, dt);
    [player, ...rivals].forEach(c => { c.sliding = false; c.onGrass = false; });
    followSun(); world.update(dt); updateEffects(dt); drawMap();
    document.getElementById('race-hud').innerHTML = '';
    drawFrame();
}
function nextShot(R) { R.shot++; R.shotT = 0; R.cam = null; R.side = Math.random() < 0.5 ? 1 : -1; const el = document.getElementById('rp-shot'); if (el) el.textContent = { trackside: 'Trackside camera', heli: 'Helicopter', low: 'On-board camera', front: 'Front camera', side: 'Tracking camera' }[SHOTS[R.shot % SHOTS.length]]; }
// where along the track a car is (searching the whole track, since a replay can jump anywhere)
function pathAtNearest(r) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < N; i += 2) { const p = samples[i].p, dx = r.x - p.x, dz = r.z - p.z, dd = dx * dx + dz * dz; if (dd < bd) { bd = dd; best = i; } }
    return samples[best].d;
}
function placeReplayCamera(shot, R, dt) {
    const r = player, fx = Math.cos(r.heading), fz = -Math.sin(r.heading), car = new THREE.Vector3(r.x, 0.7, r.z);
    let pos, look = car.clone(), fov = 50;
    if (shot === 'trackside' && R.cam) { pos = R.cam.c.pos.clone(); const dist = pos.distanceTo(car); fov = Math.max(9, Math.min(45, Math.atan(5.5 / dist) * 2 * 180 / Math.PI)); }
    else if (shot === 'heli') { const a = R.shotT * 0.12; pos = new THREE.Vector3(r.x - fx * 26 + Math.sin(a) * 12, 24, r.z - fz * 26 + Math.cos(a) * 12); fov = 42; look.addScaledVector(new THREE.Vector3(fx, 0, fz), 10); }
    else if (shot === 'low') { pos = new THREE.Vector3(r.x - fx * 6.5 + fz * 1.4, 0.8, r.z - fz * 6.5 - fx * 1.4); look = new THREE.Vector3(r.x + fx * 5, 0.7, r.z + fz * 5); fov = 58; }
    else if (shot === 'front') { pos = new THREE.Vector3(r.x + fx * 15 + fz * 2, 1.7, r.z + fz * 15 - fx * 2); fov = 40; }
    else { const sd = R.side || 1; pos = new THREE.Vector3(r.x - fz * sd * 6 + fx * 1.5, 1.3, r.z + fx * sd * 6 + fz * 1.5); fov = 55; }
    if (!R.camPos || R.shotT < 0.02) { R.camPos = pos.clone(); R.camLook = look.clone(); }
    const k = shot === 'trackside' ? 1 : Math.min(1, dt * 5);
    R.camPos.lerp(pos, k); R.camLook.lerp(look, shot === 'trackside' ? Math.min(1, dt * 8) : Math.min(1, dt * 10));
    camera.position.copy(R.camPos); camera.lookAt(R.camLook); camera.fov = fov; camera.updateProjectionMatrix();
    camPos.copy(camera.position); camLook.copy(R.camLook);
}

// =====================================================================
//  CAMERA, HUD, MINIMAP, SOUND
// =====================================================================
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
// "Camera shake" in the Race menu (kept as raceShake). Off stills every shake of the picture (bumps, kerbs, top speed)
// and fixes the bonnet and cockpit cameras to the car itself instead of its springs.
let camShake = store('raceShake', true) !== false;
// a light shake of the camera while your car is on a kerb (metres, up and down: a couple of centimetres at most)
function kerbRattle(r) { const k = camShake && r.susp ? r.susp.rattle : 0; return k ? Math.sin(elapsed * 83) * k * 0.02 + Math.sin(elapsed * 131 + 1) * k * 0.008 : 0; }
// where the chase cameras sit behind the car, how high, and how far ahead they look (0: chase, otherwise the close one)
const chaseSpot = m => m === 0 ? (TRACK.theme === 'city' ? [6.8, 4.2, 6] : [8.5, 3.4, 6]) : [5.2, 2.0, 8];
function placeCamera(snap = false, dt = 0.016) {
    const r = player, fx = Math.cos(r.heading), fz = -Math.sin(r.heading);
    const [back, up, ahead] = chaseSpot(camMode);
    const want = new THREE.Vector3(r.x - fx * back, up, r.z - fz * back);
    const look = new THREE.Vector3(r.x + fx * ahead, 0.9, r.z + fz * ahead);
    if (snap) { camPos.copy(want); camLook.copy(look); }
    else { const k = Math.min(1, dt * 6); camPos.lerp(want, k); camLook.lerp(look, Math.min(1, dt * 10)); }
    if (camMode >= 2 && !window.__camAt && !window.__aerial && !window.__camRel && !window.__camSun) {
        // bonnet and cockpit: fixed to the car, looking down the road (the cockpit view glances a little into corners)
        const ck = r.cockpit, eye = (camMode === 3 ? ck.eye : ck.bonnet).clone();
        const turn = camMode === 3 ? r.steer * 0.35 : 0;
        const ahead = new THREE.Vector3(eye.x + Math.cos(turn) * 10, eye.y - (ck.drop ? ck.drop[camMode - 2] : camMode === 3 ? 0.75 : r.design.cabin[0] < 0.33 ? 1.9 : 1.25), eye.z - Math.sin(turn) * 10);   // (low bonnets: look a little more down, so the bonnet shows)
        // the camera rides with the body (like a camera fixed inside a real car), so the dash and bonnet stay still in view
        // ("Camera shake: Off" fixes it to the car itself instead, so it never dips, leans or bounces)
        r.holder.updateMatrixWorld(); const onBody = camShake && r.susp ? r.susp.sprung : r.holder; onBody.localToWorld(eye); onBody.localToWorld(ahead);
        camera.position.copy(eye);
        if (efx) { const [sx, sy] = efx.shakeOffset(r.v / r.perf.vmax, elapsed); camera.position.y += sy * 0.25 + kerbRattle(r) * 0.35; ahead.x += sx * 0.5; }
        camera.lookAt(ahead);
        camera.fov = (camMode === 3 ? 66 : 62) + Math.min(10, Math.max(0, r.v - 30) * 0.18); camera.updateProjectionMatrix();
        if (camMode === 3) { const gs = gearState(r), u = window.getUnits ? window.getUnits() : 'mph'; ck.update({ steer: r.steer, speed: Math.abs(r.v) * (u === 'mph' ? 2.23694 : 3.6), mps: Math.abs(r.v), rpm: 0.18 + gs.inGear * 0.78, gear: gs.gear, weather: weatherKind }, dt); }
        camPos.copy(camera.position); camLook.copy(ahead);
        return;
    }
    if (window.__camAt) { const c = window.__camAt, a = pathAt(c.d, c.lat, 0), b = pathAt(c.d2, c.lat2, 0); camPos.set(a.x, c.h, a.z); camLook.set(b.x, c.h2, b.z); }   // testing only
    else if (window.__camRel) { const [cx, cy, cz, lx = 0, ly = 0.4, lz = 0] = window.__camRel, c = Math.cos(r.heading), sn = Math.sin(r.heading); camPos.set(r.x + cx * c + cz * sn, cy, r.z - cx * sn + cz * c); camLook.set(r.x + lx * c + lz * sn, ly, r.z - lx * sn + lz * c); }   // testing only: a camera fixed beside the car
    else if (window.__camSun) { const d = sun.userData.dir; camPos.set(r.x - Math.cos(r.heading) * 7, 2.2, r.z + Math.sin(r.heading) * 7); camLook.set(camPos.x + d.x * 50 + window.__camSun * 20, camPos.y + d.y * 50 - 12, camPos.z + d.z * 50); }   // testing only: look towards the sun
    else if (window.__aerial) { camPos.set(r.x + window.__aerial * 0.6, window.__aerial, r.z + window.__aerial * 0.6); camLook.set(r.x, 0, r.z); }   // testing only
    camera.position.copy(camPos);
    if (efx) { const [sx, sy] = efx.shakeOffset(r.v / r.perf.vmax, elapsed); camera.position.x += sx; camera.position.y += sy + kerbRattle(r); }
    camera.lookAt(camLook);
    camera.fov = 60 + Math.min(14, Math.max(0, r.v - 30) * 0.25) + (r.slip ? 3 : 0); camera.updateProjectionMatrix();
}
let mapCtx = null, mapScale = 1, mapOff = [0, 0];
function drawMapBase() {
    const c = document.getElementById('race-map'); mapCtx = c.getContext('2d');
    const xs = samples.map(s => s.p.x), zs = samples.map(s => s.p.z);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    mapScale = Math.min((c.width - 20) / (maxX - minX), (c.height - 20) / (maxZ - minZ));
    mapOff = [10 - minX * mapScale + (c.width - 20 - (maxX - minX) * mapScale) / 2, 10 - minZ * mapScale + (c.height - 20 - (maxZ - minZ) * mapScale) / 2];
}
function drawMap() {
    const c = mapCtx.canvas, x = mapCtx;
    x.clearRect(0, 0, c.width, c.height);
    x.lineWidth = 6; x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineJoin = 'round'; x.beginPath();
    samples.forEach((s, i) => { const px = s.p.x * mapScale + mapOff[0], pz = s.p.z * mapScale + mapOff[1]; i ? x.lineTo(px, pz) : x.moveTo(px, pz); });
    x.closePath(); x.stroke();
    const dot = (r, col, size) => { x.fillStyle = col; x.beginPath(); x.arc(r.x * mapScale + mapOff[0], r.z * mapScale + mapOff[1], size, 0, Math.PI * 2); x.fill(); };
    rivals.forEach(r => dot(r, r.design.paint, 5));
    if (ghost && ghost.holder.visible) dot({ x: ghost.holder.position.x, z: ghost.holder.position.z }, 'rgba(0,229,255,.8)', 5);
    dot(player, '#fff', 7); dot(player, '#E10600', 5);
}
let lastHud = '';
function hud() {
    const units = window.getUnits ? window.getUnits() : 'mph';
    const spd = Math.abs(player.v) * (units === 'mph' ? 2.23694 : 3.6);
    const lapShown = Math.max(1, Math.min(TRACK.laps, player.lap + 1));
    const left = mode === 'race'
        ? `<div class="hud-pos"><b>P${positionOf(player)}</b><span>/${rivals.length + 1}</span></div><div class="hud-lap">LAP ${lapShown}/${TRACK.laps}</div>`
        : `<div class="hud-pos"><b>TIME</b></div><div class="hud-lap">TRIAL · LAP ${Math.max(1, player.lap + 1)}</div>`;
    const lapNow = race.phase === 'go' && player.lap >= 0 ? race.raceTime - player.lapStart : 0;
    const right = `<div class="hud-time">${fmtTime(lapNow)}</div><div class="hud-best">Best ${fmtTime(store('raceBest_' + TRACK.id, null))}</div>`;
    const html = `<div class="hud-left">${left}</div><div class="hud-right">${right}</div><div class="hud-speed"><b>${Math.round(spd)}</b><span>${units === 'mph' ? 'MPH' : 'KM/H'}</span></div>`;
    if (html !== lastHud) { document.getElementById('race-hud').innerHTML = html; lastHud = html; }
}
let flashTimer = null;
// The big start countdown, near the top of the screen so it never covers your car. Each number arrives large and
// shrinks away; each one is a little smaller than the one before. A beep for each number, a higher one for GO.
function countdown(text, step) {
    let el = document.getElementById('race-count');
    if (!el) { el = document.createElement('div'); el.id = 'race-count'; el.className = 'race-count'; document.getElementById('race-flash').after(el); }
    el.textContent = text; el.classList.toggle('go', step === 4);
    el.style.setProperty('--start', [2.6, 2.2, 1.8, 1.9][step - 1]);
    el.classList.remove('run'); void el.offsetWidth; el.classList.add('run');      // restart the animation
    beep(step === 4 ? 880 : 440, step === 4 ? 0.45 : 0.22);
}
function beep(freq, len) {
    const ctx = window.getAudio && window.getAudio(); if (!ctx || !soundOn) return;
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.type = 'square'; o.frequency.value = freq; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + len + 0.05);
}
function flash(text, ms = 1800) {
    const el = document.getElementById('race-flash'); el.textContent = text; el.classList.add('show');
    clearTimeout(flashTimer); flashTimer = setTimeout(() => el.classList.remove('show'), ms);
}
let lastBump = 0;
function bump(vol) {
    const now = performance.now(); if (now - lastBump < 300) return; lastBump = now;
    const ctx = window.getAudio && window.getAudio(); if (!ctx || !soundOn) return;
    const len = Math.floor(ctx.sampleRate * 0.25), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = buf; g.gain.value = vol * 0.5;
    src.connect(g); g.connect(ctx.destination); src.start();
}
// Engine sound: real engine recordings (Wikimedia Commons, see Credits) looped and sped up and down with the revs through
// six imaginary gears. A low loop for the engine's own note fades into a high-revs loop near the top of each gear. Electric
// cars, and any device that can't load the recordings, use the made-up tones instead. Tyres squeal when you slide.
let engine = null, soundOn = store('raceSound', true), engineOn = store('raceEngine', true);   // (Sound is everything; Engine is just the engine)
const SOUND_FILES = { v8: 'sounds/v8_loop.wav', v12: 'sounds/v12_loop.wav', high: 'sounds/high_loop.wav', roar: 'sounds/roar.wav' };
const soundBufs = {}; let soundsLoading = null;
function loadSounds(ctx) {
    if (soundsLoading) return soundsLoading;
    soundsLoading = Promise.all(Object.entries(SOUND_FILES).map(([k, url]) => fetch(url).then(r => r.arrayBuffer()).then(b => new Promise((res, rej) => ctx.decodeAudioData(b, res, rej))).then(buf => { soundBufs[k] = buf; }).catch(() => {})));
    return soundsLoading;
}
function loopSource(ctx, buf, dest, extra) { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; const g = ctx.createGain(); g.gain.value = 0; s.connect(g); g.connect(dest); if (extra) g.connect(extra); s.start(0, Math.random() * buf.duration); return { s, g }; }
function startEngine() {
    const ctx = window.getAudio && window.getAudio(); if (!ctx || engine || !soundOn) return;
    const ev = player.stats.engine.sound === 0, kind = player.design.engine;
    // everything goes through a gentle compressor, so the engine can be loud without crackling
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.connect(ctx.destination);
    // inside the cockpit the sound is muffled, as if heard through the car's body
    const muffle = ctx.createBiquadFilter(); muffle.type = 'lowpass'; muffle.frequency.value = 20000; muffle.connect(comp);
    const master = ctx.createGain(); master.gain.value = 1.6; master.connect(muffle);
    // small speakers (laptops, tablets) can't play the deep engine note, so a copy of it with only the higher tones
    // ('presence') is added on top: the same engine, but you can hear it on any speaker
    const presence = ctx.createBiquadFilter(); presence.type = 'highpass'; presence.frequency.value = 380; const pg = ctx.createGain(); pg.gain.value = 1.8;
    presence.connect(pg); pg.connect(master);
    engine = { ctx, ev, master, kind, presence, muffle };
    // gear changes, pops and crackles, turbo, wind, kerbs, the rivals' engines, the city echo (see soundfx.js)
    try { engine.fx = new RaceSound(ctx, master, { city: TRACK.theme === 'city', turbo: kind === 'v8' || kind === 'hybrid', ev, post: muffle, presence }); } catch (e) { engine.fx = null; }
    // the made-up tones (used for electric cars, and until the recordings have loaded)
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o1.type = ev ? 'sine' : 'sawtooth'; o2.type = ev ? 'triangle' : 'square';
    f.type = 'lowpass'; f.frequency.value = ev ? 3000 : 900; g.gain.value = 0.0;
    o1.connect(f); o2.connect(f); f.connect(g); g.connect(master); o1.start(); o2.start();
    Object.assign(engine, { o1, o2, g });
    // tyre squeal: filtered noise, silent until you slide
    const len = ctx.sampleRate, nb = ctx.createBuffer(1, len, ctx.sampleRate), nd = nb.getChannelData(0); for (let i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;
    const ns = ctx.createBufferSource(); ns.buffer = nb; ns.loop = true; const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1700; nf.Q.value = 6;
    const ng = ctx.createGain(); ng.gain.value = 0; ns.connect(nf); nf.connect(ng); ng.connect(master); ns.start();
    engine.squeal = ng;
    if (!ev) loadSounds(ctx).then(() => {
        if (!engine || engine.ctx !== ctx || !soundBufs.v8 || !soundBufs.high) return;
        engine.low = loopSource(ctx, kind === 'v12' || kind === 'v10' || kind === 'v6h' ? soundBufs.v12 || soundBufs.v8 : soundBufs.v8, master, engine.presence);
        engine.high = loopSource(ctx, soundBufs.high, master, engine.presence);
        engine.real = true;
        if (engine.fx) engine.fx.useEngineRecording(soundBufs.v8);
    });
    if (weather) weather.startSound(ctx, soundOn);
}
// the roar as the lights go out
function startRoar() {
    if (!engine || !soundBufs.roar || engine.ev || !engineOn) return;
    const ctx = engine.ctx, s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = soundBufs.roar; g.gain.value = 0.32; s.playbackRate.value = engine.kind === 'v8' ? 0.85 : 1;
    s.connect(g); g.connect(engine.master); s.start();
}
function updateEngine() {
    if (!engine) return;
    const v = Math.abs(player.v), vmax = player.perf.vmax, t = engine.ctx.currentTime;
    const gs = gearState(player), rpm = 0.18 + gs.inGear * 0.78;
    let cut = 1;
    if (engine.fx) {
        const h = player.heading, sn = Math.sin(h), cs = Math.cos(h), pvx = cs * player.v, pvz = -sn * player.v;
        const rv = rivals.map(o => {
            const dx = o.x - player.x, dz = o.z - player.z, dist = Math.hypot(dx, dz) || 0.01, ux = dx / dist, uz = dz / dist;
            const ovx = Math.cos(o.heading) * o.v, ovz = -Math.sin(o.heading) * o.v;
            return { dist, side: (dx * sn + dz * cs) / dist, closing: -((ovx - pvx) * ux + (ovz - pvz) * uz), v: o.v, vmax: o.perf.vmax };
        });
        const onKerb = !!(player.susp && Math.max(...player.susp.bumps) > 0.025);
        cut = engine.fx.update(0, { v: player.v, vmax, gear: gs.gear, rpm, gas: !!player.throttle, onKerb, onGrass: !!player.onGrass, cockpit: camMode === 3, engineOn, soundOn, rivals: rv });
    }
    engine.muffle.frequency.setTargetAtTime(camMode === 3 ? 1900 : 20000, t, 0.1);
    const on = engineOn ? (input.gas ? 1 : 0.55) * cut : 0;
    let f;
    if (engine.ev) f = 200 + v / vmax * 1600;
    else f = (player.stats.engine.sound || 90) * (0.55 + gs.inGear * 1.1 + (gs.gear - 1) * 0.05);
    engine.o1.frequency.setTargetAtTime(f, t, 0.05); engine.o2.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    if (engine.real) {
        // a higher-pitched engine for the V10 and V12, and each gear starts a touch higher than the last
        const base = { v8: 0.82, hybrid: 0.86, v10: 1.0, v12: 1.08, v6h: 1.0 }[engine.kind] || 0.9, rate = base * (0.72 + rpm * 1.15 + (gs.gear - 1) * 0.03);
        engine.low.s.playbackRate.setTargetAtTime(rate, t, 0.04); engine.high.s.playbackRate.setTargetAtTime(0.55 + rpm * 0.75 + (gs.gear - 1) * 0.02, t, 0.04);
        const hi = Math.max(0, (rpm - 0.45) / 0.55);
        engine.low.g.gain.setTargetAtTime((0.24 - hi * 0.1) * on, t, 0.08); engine.high.g.gain.setTargetAtTime(hi * 0.2 * on, t, 0.08);
        engine.g.gain.setTargetAtTime(0.02 * on, t, 0.1);          // a little of the made-up tone adds body
    } else engine.g.gain.setTargetAtTime((input.gas ? 0.07 : 0.035) * (engineOn ? 1 : 0), t, 0.1);
    engine.squeal.gain.setTargetAtTime(player.sliding && v > 12 ? 0.05 : 0, t, 0.06);
}
function stopEngine() {
    if (weather) weather.stopSound();
    if (!engine) return;
    const e = engine, t = e.ctx.currentTime; engine = null;
    if (e.fx) setTimeout(() => e.fx.stop(), 400);
    try { e.master.gain.setTargetAtTime(0, t, 0.05); setTimeout(() => { try { e.master.disconnect(); e.o1.stop(); e.o2.stop(); if (e.low) { e.low.s.stop(); e.high.s.stop(); } } catch (err) { /* already stopped */ } }, 400); } catch (err) { /* already stopped */ }
}

// =====================================================================
//  THE GRID FLYOVER (races only: a short aerial shot of the whole field, just before the lights)
// =====================================================================
// The camera starts high up ahead of pole, looking back at the grid; sweeps low over the lights gantry; glides down the line
// of cars; swings round your own car and settles exactly where your race camera sits. Only then do the lights start.
// Nothing drives while it plays (the race clock, the lights and the tape haven't begun), and a tap or a key skips it.
// The path is laid out along the road itself (metres along it, metres across, metres up), so it bends with the track
// and stays between the walls on every circuit, wherever your car is on the grid.
// (Brought over from the sister game, Formula for Victory.)
const GRID_CAM_TIME = 6, GRID_CAM_GRACE = 0.35;    // seconds: the whole shot; how long before a tap can skip it (so the tap that started the race doesn't)
const gcA = new THREE.Vector3(), gcB = new THREE.Vector3(), gcEnd = new THREE.Vector3(), gcEndLook = new THREE.Vector3();
// a smooth curve through timed points [t, a, b, c] (it passes through every point, and comes gently to rest at the last)
function gridCurve(keys, t, out) {
    let i = 0; while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
    const k0 = keys[i], k1 = keys[i + 1], span = k1[0] - k0[0], u = Math.max(0, Math.min(1, (t - k0[0]) / span)), u2 = u * u, u3 = u2 * u;
    for (let c = 1; c <= 3; c++) {
        const slope = j => j === keys.length - 1 ? 0 : j === 0 ? (keys[1][c] - keys[0][c]) / (keys[1][0] - keys[0][0]) : (keys[j + 1][c] - keys[j - 1][c]) / (keys[j + 1][0] - keys[j - 1][0]);
        out[c - 1] = (2 * u3 - 3 * u2 + 1) * k0[c] + (u3 - 2 * u2 + u) * span * slope(i) + (-2 * u3 + 3 * u2) * k1[c] + (u3 - u2) * span * slope(i + 1);
    }
    return out;
}
const calmMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
function startGridCam() {
    if (mode !== 'race' || calmMotion() || window.__noGridCam) return;    // (a time trial goes straight to the lights; so does a device set to reduce motion. __noGridCam: testing only)
    const pole = Math.max(...rivals.map(r => r.d), player.d), last = Math.min(...rivals.map(r => r.d), player.d), pd = player.d, pl = player.lat;
    const side = pl > 0 ? -1 : 1, mid = (pole + last) / 2;             // the camera comes down the other column from yours
    const reach = Math.min(16, Math.max(0, pole - pd) + 4);            // (from near the front of the grid there is less of it to glide down)
    const L = GRID_CAM_TIME;
    race.phase = 'grid';
    race.grid = {
        t: 0, saveCam: camMode, hold: null,
        // [seconds, metres along the road (0 = the start line), metres across it, metres above it]
        // (it skims over the gantry's beam, whose top is 7.7 m up: passing under it, the dark beam filled the top of the picture)
        cam: [[0, pole + 48, 0, 14.5], [L * 0.25, 0, 0, 9.5], [L * 0.5, pd + reach, side * 1.3, 4.1], [L * 0.65, pd + 2, side * 3.3, 3.5], [L * 0.85, pd - 5.5, pl + side * 5, 3.6], [L, pd - 8.2, pl, 3.1]],
        // (the swing round your car starts a little sooner and looks a little ahead of it, so it turns at most about 90 degrees a second)
        look: [[0, mid + 8, 0, 0.6], [L * 0.25, Math.min(mid, pd + reach + 6), 0, 0.6], [L * 0.5, pd + 3, pl * 0.5, 0.7], [L * 0.65, pd + 0.8, pl, 0.7], [L * 0.85, pd + 1.6, pl, 0.65], [L, pd + 7, pl, 0.8]]
    };
    camMode = 0; applyCameraView();                                    // (seen from outside until it settles, whatever view you chose)
    world.lightMats.forEach(m => { m.emissiveIntensity = 0; });
    let hint = document.getElementById('race-skip'), veil = document.getElementById('race-veil');
    if (!hint) { hint = document.createElement('div'); hint.id = 'race-skip'; hint.className = 'race-skip'; hint.textContent = 'Tap to skip'; document.getElementById('race-flash').after(hint); }
    if (!veil) { veil = document.createElement('div'); veil.id = 'race-veil'; veil.className = 'race-veil'; document.getElementById('race-hud').before(veil); }
    veil.style.transition = 'none'; veil.style.opacity = 0;
    document.getElementById('race-stage').classList.add('grid-cam');
    placeGridCam();
}
// a point on the road's own map (along, across, up) as a place in the world; never through a wall or the ground
function gridPoint(v, out) {
    const lim = HW + RUNOFF - 1.2, p = pathAt(v[0], Math.max(-lim, Math.min(lim, v[1])), 0);
    return out.set(p.x, Math.max(0.7, v[2]), p.z);
}
const gcV = [0, 0, 0];
function placeGridCam() {
    const G = race.grid, t = Math.min(GRID_CAM_TIME, G.hold ?? G.t), r = player;
    // where your race camera will sit (the bonnet and cockpit views are reached from the close chase view, through a quick fade)
    const fx = Math.cos(r.heading), fz = -Math.sin(r.heading), [back, up, ahead] = chaseSpot(G.saveCam === 0 ? 0 : 1);
    gcEnd.set(r.x - fx * back, up, r.z - fz * back); gcEndLook.set(r.x + fx * ahead, 0.9, r.z + fz * ahead);
    gridPoint(gridCurve(G.cam, t, gcV), gcA); gridPoint(gridCurve(G.look, t, gcV), gcB);
    // over the last part the path melts into that exact spot, so there is no jump when the race camera takes over
    let w = Math.max(0, Math.min(1, (t / GRID_CAM_TIME - 0.68) / 0.32)); w = w * w * w * (w * (w * 6 - 15) + 10);
    camPos.copy(gcA).lerp(gcEnd, w); camLook.copy(gcB).lerp(gcEndLook, w);
    camera.position.copy(camPos); camera.lookAt(camLook);
    const open = Math.min(1, t / (GRID_CAM_TIME * 0.5)); camera.fov = 50 + 10 * w + 6 * (1 - open) * (1 - open); camera.updateProjectionMatrix();   // a wide view of the whole grid at first
    const inside = G.saveCam >= 2, veil = document.getElementById('race-veil');
    if (veil) veil.style.opacity = inside ? Math.max(0, Math.min(1, (t - (GRID_CAM_TIME - 0.3)) / 0.26)).toFixed(2) : 0;
}
// the flyover is over (or was skipped): your own camera takes over and the lights begin, exactly as they always have
function endGridCam(leaving = false) {
    if (!race || !race.grid) return;
    const G = race.grid; race.grid = null; camMode = G.saveCam;
    document.getElementById('race-stage').classList.remove('grid-cam');
    const veil = document.getElementById('race-veil');
    if (veil) { veil.style.transition = leaving || +veil.style.opacity === 0 ? 'none' : 'opacity .4s'; void veil.offsetWidth; veil.style.opacity = 0; }
    if (leaving) { applyCameraView(); return; }
    race.phase = 'lights'; race.t = 0;
    applyCameraView(); placeCamera(true);
}
function skipGridCam() { if (race && race.grid && !race.paused && race.grid.t > GRID_CAM_GRACE) endGridCam(); }
function gridFrame(dt) {
    const G = race.grid;
    if (G.hold == null) G.t += Math.max(0, dt);
    updateCars(dt);
    if (G.t >= GRID_CAM_TIME) endGridCam(); else placeGridCam();
    updateEngine();
    followSun(camLook.x, camLook.z);          // (the shadows follow what the camera is looking at, not your car at the back)
    world.update(dt); updateEffects(dt);
    hud(); drawMap();
    drawFrame();
}

// =====================================================================
//  THE WINNER'S SHOT. If you are about to WIN, the picture cuts to a low trackside camera just past the finish line, to
//  show your car flashing under the gantry and across the line. A moment later the podium takes over, with its confetti
//  and lap times, just as it always has (see THE PODIUM). No other finishing place gets the shot, and nor does a device
//  set to reduce motion. It is only a camera: you are still driving the car, and the driving is not changed in any way.
//  (Brought over from the sister game, Formula for Victory.)
// =====================================================================
const CUT_AFTER = 0.8, CUT_BEFORE = 0.7, CUT_LONGEST = 3.2;   // seconds the shot stays after the line; about how long before the line it begins; the longest it can wait for you to reach the line
// Are you about to win? On the last lap, in the lead, and less than a second from the line: the shot begins.
function winCut() {
    const r = player;
    if (mode !== 'race' || race.cut || race.phase !== 'go' || r.finished != null || r.lap !== raceLaps() - 1 || !r.half || r.idx < N * 0.9) return;
    const left = trackLen - samples[r.idx].d;
    if (r.v < 12 || left > Math.max(14, Math.min(80, r.v * CUT_BEFORE))) return;
    const mine = progressOf(r); for (const o of rivals) if (o.finished != null || progressOf(o) >= mine) return;
    startCut();
}
function startCut() {
    if (window.__noCut || calmMotion() || race.replay) return;   // (__noCut: testing only)
    // the camera: just inside the barrier, a little way past the line, low down, on the side away from your car
    const side = player.lastLat > 0 ? -1 : 1, at = pathAt(15, side * (HW + Math.min(RUNOFF, 3.5) - 0.9), 0), s0 = samples[0];
    race.cut = { t: 0, end: null, saveCam: camMode, look: new THREE.Vector3(), pos: new THREE.Vector3(at.x, 1.25, at.z), aim: new THREE.Vector3(s0.p.x, 2.6, s0.p.z) };
    camMode = 0; applyCameraView();                                    // (seen from outside, whatever view you chose)
    cutCamera(0, true);
    document.getElementById('race-stage').classList.add('win-cut');
}
// the shot is over (or the race is being left): your own camera comes back
function endCut(show = true) {
    if (!race || !race.cut) return;
    camMode = race.cut.saveCam; race.cut = null; document.getElementById('race-stage').classList.remove('win-cut');
    if (player) { applyCameraView(); placeCamera(true); }
    if (show && race.phase === 'done' && !race.replay) document.getElementById('race-result').hidden = false;
}
// It looks back up the road, between your car and the gantry over the line, so the car comes into the picture under the
// lights and flashes past.
const cutAim = new THREE.Vector3();
function cutCamera(dt, snap = false) {
    const K = race.cut, r = player, s = samples[0];
    // (how far along the road the car is from the camera: the look only follows it from 40 m away to 2 m short of the
    // camera, so the car leaves the picture at speed instead of spinning the camera round after it)
    const fx = Math.cos(s.heading), fz = -Math.sin(s.heading), along = (r.x - K.pos.x) * fx + (r.z - K.pos.z) * fz, hold = Math.max(-40, Math.min(-2, along)) - along;
    cutAim.set(r.x + fx * hold, 0.7, r.z + fz * hold).lerp(K.aim, camera.aspect < 1 ? 0.6 : 0.42);   // (an upright phone's picture is narrow: it keeps nearer the gantry)
    if (snap) K.look.copy(cutAim); else K.look.lerp(cutAim, Math.min(1, dt * 9));
    camera.position.copy(K.pos); camera.lookAt(K.look); camera.fov = camera.aspect < 1 ? 58 : 44; camera.updateProjectionMatrix();
    camPos.copy(camera.position); camLook.copy(K.look);
}
function cutFrame(dt) {
    const K = race.cut; K.t += dt;
    if (K.end != null ? K.t >= K.end : K.t > CUT_LONGEST) { endCut(); return false; }
    cutCamera(dt); return true;
}

// =====================================================================
//  MAIN LOOP
// =====================================================================
// smoke when sliding, dust on the grass, speed lines, headlights
function updateEffects(dt) {
    elapsed += dt; puffT += dt;
    const r = player, fwdX = Math.cos(r.heading), fwdZ = -Math.sin(r.heading), back = r.design.L * 0.32;
    if (puffT > 0.06 && race.phase !== 'lights') {
        puffT = 0;
        const kind = r.onGrass && r.v > 8 ? 'dust' : r.sliding && r.v > 12 ? 'smoke' : null;
        if (kind) for (const side of [-1, 1]) efx.puff(r.x - fwdX * back + fwdZ * side * 0.8, r.z - fwdZ * back - fwdX * side * 0.8, kind, r.v * fwdX, r.v * fwdZ);
        // spray off the tyres in the rain, a powdery cloud in the snow: behind you and any rival close by
        if (weatherKind !== 'sunny') for (const c of [player, ...rivals]) {
            if (c.v < 12 || Math.hypot(c.x - r.x, c.z - r.z) > 45 || Math.random() > (c === player ? 0.9 : 0.5)) continue;
            const cx = Math.cos(c.heading), cz = -Math.sin(c.heading), cb = c.design.L * 0.45, sd = Math.random() < 0.5 ? -1 : 1;
            efx.puff(c.x - cx * cb + cz * sd * 0.75, c.z - cz * cb - cx * sd * 0.75, weatherKind === 'rain' ? 'spray' : 'powder', c.v * cx, c.v * cz);
        }
    }
    if (weather) weather.update(dt, camera.position, r.v * fwdX, r.v * fwdZ);
    efx.update(dt); dmg.update(dt);
    const shot = !!(race.grid || race.cut);      // (the opening and closing shots are seen from the trackside: no speed lines)
    efx.drawSpeedLines(shot ? 0 : r.v / r.perf.vmax, shot ? false : r.slip, dt);
    efx.lensDrops(dt, weatherKind === 'rain' && camMode < 2);
    if (headlight && headlight.visible) {
        headlight.position.set(r.x + fwdX * 1.8, 1.0, r.z + fwdZ * 1.8);
        headlight.target.position.set(r.x + fwdX * 25, 0, r.z + fwdZ * 25); headlight.target.updateMatrixWorld();
        carGlow.position.set(r.x - fwdX * 2, 4.5, r.z - fwdZ * 2);
    }
    const tag = document.getElementById('race-slip'); if (tag) tag.classList.toggle('show', !!r.slip);
}
// keep the shadow area centred on the player, and the sky around the camera
function followSun(x = player.x, z = player.z) {
    const d = sun.userData.dir;
    sun.position.set(x + d.x * 200, d.y * 200, z + d.z * 200); sun.target.position.set(x, 0, z); sun.target.updateMatrixWorld();
    sky.position.copy(camera.position);
}
// 'auto' quality: if the frame rate stays low for a few seconds, step down a level
let fpsTime = 0, fpsFrames = 0;
function watchFrameRate(dt) {
    if (qualitySetting !== 'auto' || race.phase !== 'go') return;
    fpsTime += dt; fpsFrames++;
    if (fpsTime < 4) return;
    const fps = fpsFrames / fpsTime; fpsTime = 0; fpsFrames = 0;
    if (fps < 42 && quality !== 'low') { applyQuality(quality === 'high' ? 'medium' : 'low'); flash('Graphics set to ' + SC.QUALITY[quality].label + ' for smoother racing', 2200); }
}
function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastT) / 1000 || 0); lastT = now;
    if (!race || race.paused) { if (sky) sky.position.copy(camera.position); drawFrame(); return; }
    if (race.replay) { replayFrame(dt); return; }
    if (race.podium) { podiumFrame(dt); return; }
    if (race.grid) { gridFrame(dt); return; }
    race.t += dt;
    if (race.podiumAt != null && race.t >= race.podiumAt) { startPodium(); podiumFrame(dt); return; }
    if (race.phase === 'lights') {
        // the gantry lights come on one by one while the countdown runs: 3, 2, 1, GO!
        const lit = Math.min(5, Math.floor(race.t / 0.8));
        world.lightMats.forEach((m, i) => { m.emissiveIntensity = i < lit ? 4 : 0; });
        const step = Math.floor(race.t);                    // 1 = "3", 2 = "2", 3 = "1", 4 = GO
        if (step >= 1 && step <= 3 && step !== race.countShown) { race.countShown = step; countdown(String(4 - step), step); }
        if (race.t > 4.0) {
            race.phase = 'go'; world.lightMats.forEach(m => { m.emissiveIntensity = 0; }); countdown('GO!', 4); startRoar();
            player.lapStart = race.raceTime; rivals.forEach(r => { r.lapStart = race.raceTime; });
        }
    }
    // fixed small steps keep the driving stable (the race clock ticks with them, so lap times are right to a hundredth of a second)
    const steps = Math.ceil(dt / 0.01), h = dt / steps, timed = race.phase === 'go' || race.phase === 'done';
    for (let i = 0; i < steps; i++) { if (timed) race.raceTime += h; drivePlayer(h); rivals.forEach(r => driveRival(r, h)); collisions(h); }
    // the replay tape: every car, ten times a second, from the start until a few seconds after you finish
    if ((race.phase === 'go' || race.phase === 'done') && (race.tapeEnd == null || race.raceTime < race.tapeEnd)) {
        race.tapeT = (race.tapeT || 0) + dt;
        if (race.tapeT >= 0.1) { race.tapeT -= 0.1; race.tape.push([player, ...rivals].map(c => [c.x, c.z, c.heading, c.steer, c.v])); }
    }
    if (mode === 'trial' && race.phase === 'go') {
        race.recT = (race.recT || 0) + dt;
        while (race.recT >= 0.05) { race.recording.push([+player.x.toFixed(2), +player.z.toFixed(2), +player.heading.toFixed(3)]); race.recT -= 0.05; }
        updateGhost();
    }
    winCut();
    updateCars(dt);
    if (player.susp.kerbHit > 0) { if (engine && engine.fx && soundOn) engine.fx.thump(player.susp.kerbHit); player.susp.kerbHit = 0; }   // (the soft thump of climbing a kerb)
    if (!race.cut || !cutFrame(dt)) placeCamera(false, dt);
    updateEngine();
    followSun(); world.update(dt); watchFrameRate(dt);
    updateEffects(dt);
    hud(); drawMap();
    drawFrame();
}

// =====================================================================
//  CONTROLS (touch buttons with pointer events, keyboard, optional tilt)
// =====================================================================
function bindControls() {
    document.querySelectorAll('[data-pad]').forEach(btn => {
        const key = btn.dataset.pad;
        const on = e => { e.preventDefault(); btn.setPointerCapture && btn.setPointerCapture(e.pointerId); input[key] = true; btn.classList.add('down'); getAudioStart(); };
        const off = e => { e.preventDefault(); input[key] = false; btn.classList.remove('down'); };
        btn.addEventListener('pointerdown', on); btn.addEventListener('pointerup', off); btn.addEventListener('pointercancel', off); btn.addEventListener('lostpointercapture', off);
        btn.addEventListener('contextmenu', e => e.preventDefault());
    });
    const keys = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake', Space: 'brake' };
    window.addEventListener('keydown', e => { if (!isRacing()) return; if (race && race.grid && !e.repeat && e.code !== 'Escape' && e.code !== 'KeyC') skipGridCam(); if (keys[e.code]) { input[keys[e.code]] = true; e.preventDefault(); getAudioStart(); } if (e.code === 'KeyC') nextCamera(); if (e.code === 'Escape') togglePause(); });
    window.addEventListener('keyup', e => { if (keys[e.code]) input[keys[e.code]] = false; });
    window.addEventListener('blur', () => { Object.keys(input).forEach(k => { if (k !== 'tilt') input[k] = false; }); });
}
function getAudioStart() { if (!engine && race && !race.paused && !race.replay && !race.podium) startEngine(); }   // (not while paused or watching a replay)
let tiltOn = false;
function tiltHandler(e) { if (e.gamma == null) return; const landscape = Math.abs(window.orientation || 0) === 90 || innerWidth > innerHeight; const raw = landscape ? e.beta * (window.orientation === -90 ? -1 : 1) : e.gamma; input.tilt = -Math.max(-1, Math.min(1, raw / 25)); }
async function toggleTilt() {
    if (!tiltOn) {
        try { if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) { const p = await DeviceOrientationEvent.requestPermission(); if (p !== 'granted') return; } } catch (e) { return; }
        window.addEventListener('deviceorientation', tiltHandler); tiltOn = true; flash('Tilt steering on');
    } else { window.removeEventListener('deviceorientation', tiltHandler); input.tilt = 0; tiltOn = false; flash('Tilt steering off'); }
    document.getElementById('race-tilt').classList.toggle('active', tiltOn);
}
const isRacing = () => !document.getElementById('race-stage').hidden;
function togglePause() {
    if (!race || race.phase === 'done') return;
    race.paused = !race.paused;
    document.getElementById('race-pause-panel').hidden = !race.paused;
    if (race.paused) stopEngine(); else startEngine();   // the engine comes back when you carry on racing
}

// =====================================================================
//  MENU AND SCREEN
// =====================================================================
function renderMenu() {
    const d = loadDesign(), s = carStats(d), units = window.getUnits ? window.getUnits() : 'mph';
    const medals = store('raceMedals', {}), best = store('raceBest_' + TRACK.id, null);
    const medalFor = (tid, k) => ({ 1: '🥇', 2: '🥈', 3: '🥉' }[medals[tid + '_' + k]] || '');
    const trackCard = t => {
        const got = Object.keys(DIFF).map(k => medalFor(t.id, k)).join('');
        return `<button class="track-card ${t === TRACK ? 'active' : ''}" data-track="${t.id}"><b>${t.name}</b><span>${t.laps} laps · ${t.theme === 'city' ? 'street circuit' : t.theme === 'forest' ? 'high speed' : 'flowing'}</span><span class="tc-medals">${got || '&nbsp;'}</span></button>`;
    };
    document.getElementById('race-menu').innerHTML = `
        <div class="race-menu-grid">
            <div class="panel">
                <span class="kicker">Your car</span><h2>${escapeHtml(d.name || 'My Supercar')}</h2>
                <p class="small">${escapeHtml((PRESETS[d.preset] || {}).label || 'Custom')} · ${ENGINES[d.engine].label} · ${s.bhp} bhp · ${units === 'mph' ? s.mph + ' mph' : Math.round(s.mph * 1.609) + ' km/h'} · 0–62 in ${s.z62.toFixed(1)} s</p>
                <button class="act-btn ghost" data-screen="build">Change it in Build</button>
                <p class="b-label" style="margin-top:18px">Medal points</p>
                <p class="small">${medalPoints()} points so far. Medals unlock new paint finishes, rims and wings in Build.</p>
            </div>
            <div class="panel">
                <span class="kicker">Choose a track</span>
                <div class="track-cards">${TRACKS.map(trackCard).join('')}</div>
                <h2 style="margin-top:12px">${TRACK.name}</h2>
                <p class="small">${TRACK.about} ${(trackLen / 1000).toFixed(1)} km · ${TRACK.laps} laps · Best lap ${fmtTime(best)}</p>
                <p class="b-label">Rivals</p>
                <div class="opts">${FIELD_SIZES.map(n => `<button class="opt ${n === fieldSize ? 'active' : ''}" data-field="${n}">${n}</button>`).join('')}</div>
                <p class="b-label">Difficulty</p>
                <div class="opts">${Object.keys(DIFF).map(k => `<button class="opt ${k === difficulty ? 'active' : ''}" data-diff="${k}">${k[0].toUpperCase() + k.slice(1)} ${medalFor(TRACK.id, k)}</button>`).join('')}</div>
                <div class="rr-actions"><button class="big-btn" data-race="start-race">Start race</button><button class="act-btn" data-race="start-trial">Time trial (with ghost)</button></div>
                <div class="champ-card"><div><b>🏆 Championship</b><span>Three races (Coastline, City Streets, Le Mans) against the same ${fieldSize} rival teams. Points for every finish: the most points wins the trophy.${(() => { const t = store('raceTrophies', {}); const n = Object.values(t).reduce((a, b) => a + b, 0); return n ? ` <b>Trophies won: ${'🏆'.repeat(Math.min(n, 9))}</b>` : ''; })()}</span></div><button class="big-btn" data-race="start-champ">Start championship</button></div>
            </div>
        </div>
        <div class="panel how"><h3>Time of day</h3><p>Race in daylight, at sunset, or at night with your headlights on.</p>
            <div class="opts">${Object.entries(SC.TIMES).map(([k, v]) => `<button class="opt ${k === timeOfDay ? 'active' : ''}" data-time="${k}">${v}</button>`).join('')}</div></div>
        <div class="panel how"><h3>Weather</h3><p>Sunshine, rain or snow. It changes how the race looks and sounds; the car grips just the same.</p>
            <div class="opts">${Object.entries(WEATHERS).map(([k, v]) => `<button class="opt ${k === weatherKind ? 'active' : ''}" data-weather="${k}">${{ sunny: '☀️', rain: '🌧️', snow: '❄️' }[k]} ${v}</button>`).join('')}</div></div>
        <div class="panel how"><h3>Graphics</h3><p>Higher quality looks better; lower is smoother on older tablets. Auto starts at a sensible level and steps down if racing gets jerky.</p>
            <div class="opts">${['auto', 'low', 'medium', 'high'].map(k => `<button class="opt ${k === qualitySetting ? 'active' : ''}" data-quality="${k}">${k === 'auto' ? `Auto (${SC.QUALITY[quality].label})` : SC.QUALITY[k].label}</button>`).join('')}</div></div>
        <div class="panel how"><h3>Bumps</h3><p><b>Shunt:</b> cars push each other about like real ones, so a bump can shove you forwards or across the road, and the rivals leave each other room. <b>Classic:</b> the gentler bumps the game had before.</p>
            <div class="opts">${[['shunt', 'Shunt'], ['classic', 'Classic']].map(([k, v]) => `<button class="opt ${k === bumps ? 'active' : ''}" data-bumps="${k}">${v}</button>`).join('')}</div></div>
        <div class="panel how"><h3>Camera shake</h3><p>The picture shakes a little on kerbs and bumps, and the view from the car dips and leans with it. Off keeps the picture steady.</p>
            <div class="opts">${[[true, 'On'], [false, 'Off']].map(([k, v]) => `<button class="opt ${k === camShake ? 'active' : ''}" data-shake="${k ? 'on' : 'off'}">${v}</button>`).join('')}</div></div>
        <div class="panel how"><h3>How to drive</h3><p><b>Tablet and phone:</b> hold the arrow buttons on the left to steer, and the pedals on the right to go and brake. You can also turn on tilt steering. <b>Driving help</b> (on at the start) slows you down before tight corners and nudges you back onto the road. <b>Laptop:</b> arrow keys or W A S D, C changes the camera, Esc pauses.</p></div>`;
}
function onMenuClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.diff) { difficulty = b.dataset.diff; renderMenu(); return; }
    if (b.dataset.field) { fieldSize = +b.dataset.field; storeSet('raceField', fieldSize); renderMenu(); return; }
    if (b.dataset.track) { loadTrack(b.dataset.track); renderMenu(); return; }
    if (b.dataset.weather) { weatherKind = b.dataset.weather; storeSet('raceWeather', weatherKind); setAtmosphere(TRACK.theme); renderMenu(); return; }
    if (b.dataset.time) { timeOfDay = b.dataset.time; storeSet('raceTime', timeOfDay); setAtmosphere(TRACK.theme); renderMenu(); return; }
    if (b.dataset.quality) {
        qualitySetting = b.dataset.quality; storeSet('raceQuality', qualitySetting);
        applyQuality(qualitySetting === 'auto' ? SC.guessQuality() : qualitySetting); renderMenu(); return;
    }
    if (b.dataset.bumps) { bumps = b.dataset.bumps === 'classic' ? 'classic' : 'shunt'; storeSet('raceBumps', bumps); renderMenu(); return; }
    if (b.dataset.shake) { camShake = b.dataset.shake !== 'off'; storeSet('raceShake', camShake); efx.still = !camShake; renderMenu(); return; }
    if (b.dataset.race === 'start-champ') { startChampionship(); return; }
    if (b.dataset.race === 'start-race' || b.dataset.race === 'start-trial') { champ = null; mode = b.dataset.race === 'start-race' ? 'race' : 'trial'; showStage(); }
}
function showStage() {
    document.getElementById('race-menu').hidden = true;
    document.getElementById('race-stage').hidden = false;
    document.getElementById('race-result').hidden = true;
    document.getElementById('race-pause-panel').hidden = true;
    document.body.classList.add('racing');
    resize(); setupRace(); startEngine();
}
function showMenu() {
    endGridCam(true); endCut(false);
    stopEngine(); leavePodium(); race = null;
    document.getElementById('race-stage').hidden = true;
    document.getElementById('race-menu').hidden = false;
    document.body.classList.remove('racing');
    renderMenu();
}
function resize() {
    if (!renderer) return;
    const el = document.getElementById('race-canvas-wrap'), w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// =====================================================================
//  CITY DETAILS: buildings with windows, street lamps, traffic lights, signs, zebra crossings
// =====================================================================
function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
// one window bay (4 m wide, 3.5 m tall) that repeats over every wall; the wall is white so each building's colour shows through
function windowTexture() {
    // two matching textures: the wall with windows, and a "glow" map where only the lit windows shine (used at night)
    const lit = Math.random() < 0.3;
    const draw = glow => (x, w, h) => {
        x.fillStyle = glow ? '#000' : '#ffffff'; x.fillRect(0, 0, w, h);
        if (!glow) { x.fillStyle = '#c8c8c8'; x.fillRect(0, h - 8, w, 8); }                 // floor line
        const g = x.createLinearGradient(0, 22, 0, 82);
        g.addColorStop(0, lit ? '#ffe7a3' : glow ? '#000' : '#3c5872'); g.addColorStop(1, lit ? '#f4c86a' : glow ? '#000' : '#1c2b3a');
        x.fillStyle = g; x.fillRect(22, 22, 84, 62);
        if (!glow) { x.fillStyle = '#e8e8e8'; x.fillRect(62, 22, 4, 62); }                   // window frame
    };
    const t = canvasTex(128, 112, draw(false)), e = canvasTex(128, 112, draw(true));
    t.wrapS = t.wrapT = e.wrapS = e.wrapT = THREE.RepeatWrapping;
    t.userData.glow = e;
    return t;
}
function buildCity(group, nearTrack) {
    const BAY_W = 4, BAY_H = 3.5, extras = [];
    const palette = [0x8a8f98, 0x6d7480, 0xb7aa96, 0x9c6b52, 0x5c6f82, 0xc9c4ba, 0x7d5b4a, 0xa49a8a].map(c => new THREE.Color(c));
    const pos = [], nor = [], uv = [], col = [], idx = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), nm = new THREE.Matrix3();
    for (let i = 0; i < N; i += 14) for (const side of [1, -1]) {
        const s = samples[i], w = 14 + Math.random() * 12, dpt = 14 + Math.random() * 10, h = BAY_H * Math.round(4 + Math.random() * 10);
        const off = side * (HW + RUNOFF + 9 + dpt / 2), x = s.p.x + s.n.x * off, z = s.p.z + s.n.z * off;
        if (nearTrack(x, z) < HW + RUNOFF + 8 + dpt / 2) continue;
        const box = new THREE.BoxGeometry(w, h, dpt);
        m.compose(new THREE.Vector3(x, h / 2, z), q.setFromAxisAngle(up, s.heading), new THREE.Vector3(1, 1, 1)); nm.getNormalMatrix(m);
        const P = box.attributes.position, Nn = box.attributes.normal, U = box.attributes.uv, base = pos.length / 3, c = palette[Math.floor(Math.random() * palette.length)];
        for (let v = 0; v < P.count; v++) {
            const p = new THREE.Vector3().fromBufferAttribute(P, v).applyMatrix4(m), n = new THREE.Vector3().fromBufferAttribute(Nn, v).applyMatrix3(nm).normalize();
            pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); col.push(c.r, c.g, c.b);
            const face = Math.floor(v / 4);           // BoxGeometry faces: +x, -x, +y, -y, +z, -z (4 points each)
            if (face === 2 || face === 3) uv.push(0.02, 0.02);                          // roof: plain wall colour
            else uv.push(U.getX(v) * (face < 2 ? dpt : w) / BAY_W, U.getY(v) * h / BAY_H);
        }
        box.index.array.forEach(k => idx.push(base + k));
        box.dispose();
        extras.push({ x, z, w, dpt, h, heading: s.heading, side, c });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
    const wt = windowTexture();
    group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: wt, vertexColors: true, roughness: 0.75, emissive: 0xffd890, emissiveMap: wt.userData.glow, emissiveIntensity: 0.05 })));

    // building details: a shop awning facing the street, a ledge round the roof, rooftop units, and some stepped towers
    const unit = new THREE.BoxGeometry(1, 1, 1), n = extras.length;
    const awnings = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ roughness: 0.8 }), n);
    const ledges = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0xd8d4cc, roughness: 0.9 }), n);
    const acs = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.4, roughness: 0.5 }), n * 3); acs.material.userData.snowRoof = true;
    const tt = windowTexture();
    const towers = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ map: tt, roughness: 0.75, emissive: 0xffd890, emissiveMap: tt.userData.glow, emissiveIntensity: 0.05 }), n);
    const awningCols = [0xc0392b, 0x1e8449, 0x1f4e8c, 0xd68910, 0x6c3483, 0x117a65].map(c => new THREE.Color(c));
    const q2 = new THREE.Quaternion(), M = new THREE.Matrix4(), V = (x, y, z) => new THREE.Vector3(x, y, z);
    let na = 0, nt = 0;
    extras.forEach((b, i) => {
        q2.setFromAxisAngle(up, b.heading);
        const toRoad = V(0, 0, b.side > 0 ? -1 : 1).applyQuaternion(q2);   // the wall facing the street
        const across = V(1, 0, 0).applyQuaternion(q2);
        const front = (b.dpt / 2 + 0.9);
        awnings.setMatrixAt(i, M.compose(V(b.x + toRoad.x * front, 3.4, b.z + toRoad.z * front), q2, V(b.w * 0.85, 0.18, 1.8)));
        awnings.setColorAt(i, awningCols[i % awningCols.length]);
        ledges.setMatrixAt(i, M.compose(V(b.x, b.h + 0.3, b.z), q2, V(b.w + 0.6, 0.6, b.dpt + 0.6)));
        for (let k = 0; k < 3; k++) {
            const ox = (k - 1) * b.w * 0.25, oz = (k % 2 ? 1 : -1) * b.dpt * 0.18;
            acs.setMatrixAt(na++, M.compose(V(b.x + across.x * ox - toRoad.x * oz, b.h + 1.2, b.z + across.z * ox - toRoad.z * oz), q2, V(2.2, 1.4, 1.6)));
        }
        if (i % 4 === 0) {   // a narrower tower on top
            const th = BAY_H * (3 + (i % 3) * 2);
            towers.setMatrixAt(nt, M.compose(V(b.x, b.h + th / 2, b.z), q2, V(b.w * 0.6, th, b.dpt * 0.6)));
            towers.setColorAt(nt++, b.c);
        }
    });
    acs.count = na; towers.count = nt;
    // a layer of snow on every roof and tower top (shown only when it snows)
    const snowCaps = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0xf2f5fa, roughness: 0.95 }), n * 2); let ns = 0;
    extras.forEach((b, i) => {
        q2.setFromAxisAngle(up, b.heading);
        snowCaps.setMatrixAt(ns++, M.compose(V(b.x, b.h + 0.66, b.z), q2, V(b.w + 0.5, 0.14, b.dpt + 0.5)));
        if (i % 4 === 0) { const th = BAY_H * (3 + (i % 3) * 2); snowCaps.setMatrixAt(ns++, M.compose(V(b.x, b.h + th + 0.06, b.z), q2, V(b.w * 0.6 + 0.1, 0.14, b.dpt * 0.6 + 0.1))); }
    });
    snowCaps.count = ns; snowCaps.userData.snowOnly = true; snowCaps.visible = false; group.add(snowCaps);
    // windows on the towers: scale the repeating texture to the tower's size (approximate: one repeat per 4 m by 3.5 m)
    towers.material.map.repeat.set(4, 6); tt.userData.glow.repeat.set(4, 6);
    [awnings, ledges, acs, towers].forEach(o => { o.castShadow = true; o.receiveShadow = true; group.add(o); });

    // pavement props sit between the barrier and the buildings
    const kerbside = HW + RUNOFF + 2.5;
    const steel = new THREE.MeshStandardMaterial({ color: 0x3a3f48, metalness: 0.6, roughness: 0.4 });
    const place = (obj, d, side, back = 0) => {
        const p = pathAt(d, 0, 0), nx = Math.sin(p.heading), nz = Math.cos(p.heading);
        obj.position.set(p.x + nx * side * (kerbside + back), 0, p.z + nz * side * (kerbside + back));
        obj.rotation.y = p.heading + (side > 0 ? 0 : Math.PI);    // so "forward" (local -z) faces the road
        group.add(obj); return obj;
    };
    // corners: where the track turns most sharply
    const corners = [];
    for (let i = 0; i < N; i++) {
        const k = Math.abs(samples[i].ks); if (k < 0.012) continue;
        let peak = true; for (let j = -40; j <= 40 && peak; j++) if (Math.abs(samples[(i + j + N) % N].ks) > k) peak = false;
        if (peak && !corners.some(c => Math.abs(c - i) < 40 || Math.abs(c - i) > N - 40)) corners.push(i);
    }
    // the outside of a corner is the side away from where the curve bends
    const outsideSide = i => Math.sign(samples[i].ks) > 0 ? -1 : 1;
    const insideCheck = (d, side) => { const p = pathAt(d, 0, 0), nx = Math.sin(p.heading), nz = Math.cos(p.heading); return nearTrack(p.x + nx * side * (kerbside + 1), p.z + nz * side * (kerbside + 1)) > HW + RUNOFF + 0.5; };

    // street lamps every 32 m on both sides (instanced: pole, arm, lamp)
    const lampSpots = [];
    for (let d = 16; d < trackLen; d += 32) for (const side of [1, -1]) if (insideCheck(d, side)) lampSpots.push([d, side]);
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.16, 7, 8), steel, lampSpots.length);
    const arms = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.12, 2.2), steel, lampSpots.length);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.18, 0.9), new THREE.MeshStandardMaterial({ color: 0xfff3d0, emissive: 0xffe9b0, emissiveIntensity: 0.8 }), lampSpots.length);
    const tmp = new THREE.Object3D();
    lampSpots.forEach(([d, side], n) => {
        const holder = new THREE.Object3D(); place(holder, d, side); group.remove(holder); holder.updateMatrix();
        const set = (mesh, y, zOff) => { tmp.position.set(0, y, zOff); tmp.rotation.set(0, 0, 0); tmp.updateMatrix(); mesh.setMatrixAt(n, new THREE.Matrix4().multiplyMatrices(holder.matrix, tmp.matrix)); };
        set(poles, 3.5, 0); set(arms, 7, -1.0); set(heads, 6.85, -2.0);
    });
    group.add(poles, arms, heads);

    // traffic lights before each corner, on both sides
    const housing = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.6 });
    const lampMat = { r: new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff2010, emissiveIntensity: 1.6 }),
                      a: new THREE.MeshStandardMaterial({ color: 0x221500, emissive: 0xff9a00, emissiveIntensity: 0.15 }),
                      g: new THREE.MeshStandardMaterial({ color: 0x002200, emissive: 0x20ff60, emissiveIntensity: 0.15 }) };
    corners.forEach((ci, n) => {
        for (const side of [1, -1]) {
            const d = samples[ci].d - 26; if (!insideCheck(d, side)) continue;
            const tl = new THREE.Group();
            const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 4.4, 8), steel); pole.position.y = 2.2; tl.add(pole);
            const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.0, 0.5), housing); box.position.y = 5.2; tl.add(box);
            // alternate colours so the street looks alive
            const on = ['r', 'g', 'a'][(n + (side > 0 ? 0 : 1)) % 3];
            [['r', 5.85], ['a', 5.2], ['g', 4.55]].forEach(([k, y]) => {
                const m2 = k === on ? lampMat[k] : new THREE.MeshStandardMaterial({ color: 0x222428 });
                const l = new THREE.Mesh(new THREE.CircleGeometry(0.24, 16), m2); l.position.set(0, y, -0.26); l.rotation.y = Math.PI; tl.add(l);
            });
            place(tl, d, side, -1.2);
            tl.rotation.y += Math.PI / 2 * side;           // face the oncoming cars
        }
    });
    // chevron boards on the outside of each corner
    const chevTex = canvasTex(256, 64, (x, w, h) => {
        x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h); x.fillStyle = '#111111';
        for (let i = 0; i < 4; i++) { const cx = 30 + i * 62; x.beginPath(); x.moveTo(cx, 6); x.lineTo(cx + 24, 32); x.lineTo(cx, 58); x.lineTo(cx + 14, 58); x.lineTo(cx + 38, 32); x.lineTo(cx + 14, 6); x.fill(); }
    });
    corners.forEach(ci => {
        const side = outsideSide(ci);
        for (const dd of [-10, 0, 10]) {
            const d = samples[ci].d + dd; if (!insideCheck(d, side)) continue;
            const sign = new THREE.Group();
            const board = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.6), new THREE.MeshBasicMaterial({ map: chevTex, side: THREE.DoubleSide }));
            board.position.y = 1.9; if (Math.sign(samples[ci].ks) > 0) board.scale.x = -1; sign.add(board);
            for (const px of [-0.9, 0.9]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.9, 0.08), steel); p.position.set(px, 0.95, 0); sign.add(p); }
            place(sign, d, side, -2.4);
        }
    });
    // road signs on the straights: speed limit, keep left, street name
    const signTex = [
        canvasTex(128, 128, (x) => { x.fillStyle = '#fff'; x.beginPath(); x.arc(64, 64, 60, 0, 7); x.fill(); x.lineWidth = 14; x.strokeStyle = '#d00'; x.beginPath(); x.arc(64, 64, 52, 0, 7); x.stroke(); x.fillStyle = '#111'; x.font = '900 58px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('30', 64, 68); }),
        canvasTex(128, 128, (x) => { x.fillStyle = '#1652b8'; x.beginPath(); x.arc(64, 64, 60, 0, 7); x.fill(); x.strokeStyle = '#fff'; x.lineWidth = 12; x.beginPath(); x.moveTo(84, 36); x.lineTo(46, 84); x.stroke(); x.fillStyle = '#fff'; x.beginPath(); x.moveTo(30, 96); x.lineTo(38, 68); x.lineTo(60, 88); x.fill(); }),
        canvasTex(256, 64, (x, w, h) => { x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.strokeStyle = '#111'; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6); x.fillStyle = '#111'; x.font = '700 30px Arial'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('LEGENDS STREET', w / 2, h / 2 + 2); })
    ];
    let k = 0;
    for (let d = 60; d < trackLen; d += 95) {
        if (corners.some(ci => Math.abs(samples[ci].d - d) < 30)) continue;
        const side = k % 2 ? 1 : -1; if (!insideCheck(d, side)) continue;
        const kind = k++ % 3, sign = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 8), steel); pole.position.y = 1.3; sign.add(pole);
        const face = kind === 2 ? new THREE.PlaneGeometry(2, 0.5) : new THREE.CircleGeometry(0.45, 24);
        const plate = new THREE.Mesh(face, new THREE.MeshBasicMaterial({ map: signTex[kind], side: THREE.DoubleSide })); plate.position.y = 2.75; sign.add(plate);
        place(sign, d, side, -0.6);
        sign.rotation.y += Math.PI / 2 * side;
    }
    // zebra crossings across two straights
    const zebra = canvasTex(256, 64, (x, w, h) => { x.fillStyle = '#34373d'; x.fillRect(0, 0, w, h); x.fillStyle = '#f2f2f2'; for (let i = 0; i < 8; i++) x.fillRect(8 + i * 32, 0, 18, h); });
    for (const frac of [0.3, 0.72]) {
        const d = trackLen * frac; if (corners.some(ci => Math.abs(samples[ci].d - d) < 25)) continue;
        const p = pathAt(d, 0, 0), z = new THREE.Mesh(new THREE.PlaneGeometry(TRACK.width, 3.2), new THREE.MeshStandardMaterial({ map: zebra, roughness: 0.9 }));
        z.rotation.x = -Math.PI / 2; z.rotation.z = p.heading + Math.PI / 2; z.position.set(p.x, 0.033, p.z); group.add(z);
    }
}

function loadTrack(id) {
    const t = TRACKS.find(x => x.id === id) || TRACKS[0];
    if (world && TRACK === t) return;
    if (world) { scene.remove(world.group); world.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => { if (m.map) m.map.dispose(); for (const k of ['alphaMap', 'normalMap']) if (m[k] && m[k].isCanvasTexture) m[k].dispose(); m.dispose(); }); }); }
    TRACK = t; storeSet('raceTrack', t.id);
    buildSamples();
    world = buildTrack(scene);
    setAtmosphere(t.theme);
    drawMapBase();
}
// sky, haze, sun direction and reflections for a circuit's theme
function setAtmosphere(theme) {
    const th = look = weatherLook(SC.lookFor(theme, timeOfDay), weatherKind);
    if (sky) { scene.remove(sky); sky.geometry.dispose(); sky.material.dispose(); }
    sky = SC.makeSky(th); scene.add(sky);
    const haze = SC.horizonColour(th);
    scene.background = haze;
    scene.fog = new THREE.Fog(haze, th.fog[0], th.fog[1]);
    if (!SC.hasPhotoSky(th)) SC.whenSkyLoads(() => { if (TRACK && TRACK.theme === theme && look === th) setAtmosphere(theme); });
    if (scene.environment) scene.environment.dispose();
    scene.environment = SC.makeEnvironment(renderer, th);
    scene.environmentIntensity = th.light.env;
    sun.intensity = th.light.sun; sun.color.set(th.light.sunColor); hemi.intensity = th.light.hemi;
    SC.setTreeLight(th);
    renderer.toneMappingExposure = th.light.exposure;
    if (headlight) headlight.visible = carGlow.visible = timeOfDay === 'night';
    if (dmg) dmg.tone = timeOfDay === 'night' ? 0.5 : timeOfDay === 'sunset' ? 0.8 : 1;   // (dust and smoke are darker in the dark)
    // glowing things (lamps, lit windows, tail lights) glow brighter in the dark
    world.group.traverse(o => { if (o.material) [].concat(o.material).forEach(m => {
        if (!m.emissive) return;
        if (m.userData.baseGlow === undefined) m.userData.baseGlow = m.emissiveIntensity;
        // lit windows only show at sunset and night; other lamps just glow brighter in the dark
        m.emissiveIntensity = m.emissiveMap ? th.glow * 1.4 : m.userData.baseGlow * (1 + th.glow * 2);
    }); });
    sun.userData.dir = new THREE.Vector3(...th.sun).normalize();
    camera.far = th.fog[1] + 900; camera.updateProjectionMatrix();
    applyWeatherToGround(weatherKind);
    if (weather) { weather.set(weatherKind, SC.QUALITY[quality].density, timeOfDay === 'night'); if (engine) weather.startSound(engine.ctx, soundOn); }
}
// rain makes the road dark and shiny and the grass darker; snow covers the grass and sand, and leaves the road pale.
// Each photo material remembers how it started, so going back to sunny puts it back exactly.
function applyWeatherToGround(kind) {
    world.group.traverse(o => { if (o.userData.snowOnly) o.visible = kind === 'snow'; });
    // grandstand, pit and bridge roofs (and the city's rooftop units) are covered in snow
    world.group.traverse(o => { if (o.material) [].concat(o.material).forEach(m => {
        if (!m.userData.snowRoof) return;
        if (m.userData.roofColour === undefined) m.userData.roofColour = m.color.getHex();
        m.color.set(kind === 'snow' ? 0xeef2f7 : m.userData.roofColour);
    }); });
    // tyre marks are fainter on a snowy road (they'd look like heavy black tracks)
    scene.traverse(o => { if (o.material && o.material.userData && o.material.userData.roadMarks) o.material.opacity = kind === 'snow' ? 0.45 : 1; });
    world.group.traverse(o => { if (o.userData.cols) { o.geometry.attributes.color.array.set(kind === 'snow' ? o.userData.cols.snow : o.userData.cols.normal); o.geometry.attributes.color.needsUpdate = true; } });
    world.group.traverse(o => { if (o.material) [].concat(o.material).forEach(m => {
        const b = m.userData.base; if (!b) return;
        const road = m.userData.photo === 'asphalt_02', soft = m.userData.photo === 'leafy_grass' || m.userData.photo === 'coast_sand_01';
        m.map = b.map; m.color.set(b.color); m.roughness = b.rough; m.metalness = 0;
        if (kind === 'rain') {
            if (road) { m.color.multiplyScalar(0.62); m.roughness = 0.18; m.metalness = 0.25; }
            else { m.color.multiplyScalar(0.78); m.roughness = Math.min(b.rough, 0.7); }
        }
        if (kind === 'snow') {
            if (soft) { m.map = null; m.color.set(0xeef2f7); m.roughness = 0.92; }
            else if (road) { m.color.set(0xd6dbe2); m.roughness = 0.6; }
            else { m.color.lerp(new THREE.Color(0xffffff), 0.45); }
        }
        m.needsUpdate = true;
    }); });
}
// apply a quality level: sharpness and shadows
function applyQuality(q) {
    if (probe && q !== quality) probe = null;   // (the one for the new quality is picked next frame, made the first time it is needed)
    quality = q; SC.setDetail(q !== 'low');
    if (dmg) dmg.setLevel(q === 'low' ? 0 : q === 'medium' ? 1 : 2);   // (puffs of dust and smoke: none on Low, fewer on Medium)
    const Q = SC.QUALITY[q];
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Q.pixelRatio));
    const wantShadows = Q.shadows > 0;
    if (renderer.shadowMap.enabled !== wantShadows) { renderer.shadowMap.enabled = wantShadows; scene.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.needsUpdate = true; }); }); }
    sun.castShadow = wantShadows;
    if (wantShadows) {
        if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
        sun.shadow.mapSize.set(Q.shadows, Q.shadows);
        const c = sun.shadow.camera; c.left = c.bottom = -Q.shadowSize; c.right = c.top = Q.shadowSize; c.near = 10; c.far = 400; c.updateProjectionMatrix();
    }
    [player, ...rivals].forEach(r => { if (r) r.blob.material.opacity = wantShadows ? 0.55 : 1; });
    resize();
}
function init() {
    const wrap = document.getElementById('race-canvas-wrap'), canvas = document.createElement('canvas');
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: (window.devicePixelRatio || 1) < 2 }); } catch (e) { return false; }
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05; renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    wrap.prepend(canvas);
    scene = new THREE.Scene();
    hemi = new THREE.HemisphereLight(0xcfe8ff, 0x4a5a3a, 0.7); scene.add(hemi);
    sun = new THREE.DirectionalLight(0xfff0d8, 2.8); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.04;
    scene.add(sun, sun.target);
    camera = new THREE.PerspectiveCamera(60, 1, 0.5, 2600);
    SC.setDetail(quality !== 'low');
    // the speed lines are drawn on a see-through layer over the 3D view
    const overlay = document.createElement('canvas'); overlay.className = 'race-fx';
    canvas.after(overlay);
    efx = new Effects(scene, overlay); weather = new Weather(scene); dmg = new Damage(scene);
    efx.still = !camShake;
    // headlights for night races (one light that follows your car)
    headlight = new THREE.SpotLight(0xfff4e0, 60, 90, 0.45, 0.5, 1.4); headlight.visible = false;
    carGlow = new THREE.PointLight(0xc8d8ff, 18, 14, 1.6); carGlow.visible = false;   // like light from street lamps falling on your car
    scene.add(headlight, headlight.target, carGlow);
    loadTrack(store('raceTrack', 'coast'));
    applyQuality(quality);
    bindControls();
    new ResizeObserver(resize).observe(wrap);
    return true;
}
export function enter() {
    if (!started) {
        started = true;
        if (!init()) { document.getElementById('race-menu').innerHTML = `<div class="b-nogl" style="position:static"><h2>3D isn't available here</h2><p>This device or browser can't show 3D graphics, so racing can't open. Everything else in the app still works.</p></div>`; return; }
        document.getElementById('race-menu').addEventListener('click', onMenuClick);
        document.getElementById('race-stage').addEventListener('pointerdown', e => { if (race && race.grid && !e.target.closest('.race-top, .race-panel')) skipGridCam(); });   // a tap skips the grid flyover
        document.getElementById('race-stage').addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return;
            if (b.dataset.race === 'again') { stopReplay(); showStage(); }
            if (b.dataset.race === 'menu') { stopReplay(); champ = null; showMenu(); }
            if (b.dataset.race === 'replay') startReplay();
            if (b.dataset.race === 'champ-next') { stopReplay(); loadTrack(CHAMP_TRACKS[champ.round]); showStage(); }
            if (b.dataset.race === 'champ-again') { stopReplay(); startChampionship(); }
            if (b.dataset.race === 'champ-quit') { stopReplay(); champ = null; showMenu(); }
            if (b.dataset.race === 'replay-exit') { stopReplay(); document.getElementById('race-result').hidden = false; }
            if (b.dataset.race === 'results') document.getElementById('race-result').classList.remove('podium');   // from the podium to the full results (or standings)
            if (b.dataset.race === 'podium') document.getElementById('race-result').classList.add('podium');       // ... and back
            if (b.dataset.race === 'pause') togglePause();
            if (b.dataset.race === 'resume') togglePause();
            if (b.id === 'race-tilt') toggleTilt();
            if (b.id === 'race-cam') nextCamera();
            if (b.id === 'race-help') { help = !help; storeSet('raceHelp', help); b.classList.toggle('active', help); flash(help ? 'Driving help on' : 'Driving help off'); }
            if (b.id === 'race-engine') { engineOn = !engineOn; storeSet('raceEngine', engineOn); b.classList.toggle('active', engineOn); flash(engineOn ? 'Engine sound on' : 'Engine sound off'); }
            if (b.id === 'race-sound') { soundOn = !soundOn; storeSet('raceSound', soundOn); b.classList.toggle('active', soundOn); soundOn ? startEngine() : stopEngine(); }
        });
        document.getElementById('race-sound').classList.toggle('active', soundOn);
        document.getElementById('race-engine').classList.toggle('active', engineOn);
        document.getElementById('race-help').classList.toggle('active', help);
    }
    if (!renderer) return;
    if (document.getElementById('race-stage').hidden) renderMenu();
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(frame); }
}
export function leave() {
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    stopEngine();
    if (race && race.phase !== 'done') showMenu();
    document.body.classList.remove('racing');
}
// for testing: drive automatically along the racing line
export function autopilot(on) { window.__autopilot = on; }
export function suspDebug() { const s = player && player.susp; return s && { pitch: +s.pitch.toFixed(4), roll: +s.roll.toFixed(4), heave: +s.heave.toFixed(4), heat: +s.heat.toFixed(2), bumps: s.bumps.map(b => +b.toFixed(3)), parts: s.corners.length || (s.links ? s.links.length : 0) }; }
export function debug() { return { mode, phase: race && race.phase, lap: player && player.lap, idx: player && player.idx, v: player && player.v, pos: player && positionOf(player), best: player && player.best, rivals: rivals.map(r => [r.lap, Math.round(r.v)]), rivalLat: rivals.map(r => [+r.lat.toFixed(2), +r.latV.toFixed(2)]), trackLen, ghost: !!(ghost && ghost.holder.visible), slip: player && player.slip, time: timeOfDay, quality, shadows: renderer.shadowMap.enabled, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, grassPct: player ? Math.round(100 * (player.grassTime || 0) / (player.driveTime || 1)) : 0, raceTime: race && race.raceTime }; }
export function setHelp(on) { help = on; }
// testing only: bump car k (0 = you, 1 = the first rival ...) on its 'front', 'rear', 'left' or 'right', as hard as sev (0 to 1)
export function testHit(k = 0, where = 'front', sev = 0.8, colour = '#FFB300') {
    const r = [player, ...rivals][k]; if (!r || !race) return null;
    const [lx, lz] = { front: [1, 0], rear: [-1, 0], right: [0, 1], left: [0, -1] }[where] || [1, 0], c = Math.cos(r.heading), s = Math.sin(r.heading);
    r.hitAt = -9; const n = race.hits.length; carHit(r, lx * c + lz * s, -lx * s + lz * c, sev, colour, false);
    return race.hits.length > n ? { ...race.hits[n], damage: { scuffs: r.damage.scuffs, dents: r.damage.dents, lost: r.damage.lost, chips: r.damage.chips, parts: r.damage.parts.length } } : null;
}
export function results() { return race && race.results && race.results.map(row => ({ k: row.k, name: row.name, total: row.total, laps: row.laps })); }   // testing only
export function damageDebug() { return { hits: race ? race.hits.length : 0, ffMs: race && race.ffMs, replayAt: race && race.replay ? [+race.replay.t.toFixed(1), race.replay.hit] : null, cars: [player, ...rivals].map(r => r.damage ? [r.damage.scuffs, r.damage.dents, r.damage.lost, r.damage.chips] : null) }; }   // testing only
export function testReplay() { if (race && race.tape && race.tape.length >= 20) { startReplay(); return true; } return false; }   // testing only
// testing only: the bumps, the kerbs, the puffs, the bent wheels, the opening and closing shots
export function fxDebug(k = 0) {
    const c = k ? rivals[k - 1] : player, s = c && c.susp;
    return { bumps: shunting() ? 'shunt' : 'classic', shake: camShake, level: dmg.level, puffs: dmg.puffCount(), wob: c ? Array.from(c.wob) : null, rattle: s ? +s.rattle.toFixed(2) : 0, kerbOn: s ? s.kerbOn : 0,
        shunt: race && race.shunt ? { ...race.shunt } : null, grid: race && race.grid ? +race.grid.t.toFixed(2) : null, cut: race && race.cut ? +race.cut.t.toFixed(2) : null, podium: !!(race && race.podium), phase: race && race.phase, cam: camMode, camY: +camera.position.y.toFixed(4), still: efx.still, resultShown: !document.getElementById('race-result').hidden };
}
export function testGridCam(t) { if (!race || !race.grid) return false; race.grid.hold = t; return true; }   // hold the grid flyover at a moment (null lets it run on)
export function testBend(k = 0, i = 0, amount = 1) { const c = k ? rivals[k - 1] : player; if (!c) return null; c.wob[i] = amount; return Array.from(c.wob); }   // bend a wheel (0 front right, 1 front left, 2 rear right, 3 rear left)
export function testState() { return [player, ...rivals].map(c => ({ x: +c.x.toFixed(3), z: +c.z.toFixed(3), v: +c.v.toFixed(3), lap: c.lap, d: c.isPlayer ? null : +c.d.toFixed(2), lat: +(c.isPlayer ? c.lastLat : c.lat).toFixed(2), finished: c.finished, best: c.best })); }
export function testPlace(k, ahead, side = 0, v = null) { const c = rivals[k - 1], s = samples[player.idx]; if (!c) return false; c.d = Math.floor(c.d / trackLen) * trackLen + s.d + ahead; c.lat = player.lastLat + side; c.latV = 0; if (v != null) c.v = v; return true; }   // put rival k just ahead of (or beside) you
