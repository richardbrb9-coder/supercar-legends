// Supercar Legends: the 3D garage builder. Loaded only when the Build screen first opens.
import * as THREE from './lib/three.module.min.js';
import { OrbitControls } from './lib/addons/OrbitControls.js';
import { RoomEnvironment } from './lib/addons/RoomEnvironment.js';
import { PRESETS, PAINTS, FINISHES, RIMS, RIM_COLOURS, WINGS, ENGINES, DEFAULT, LIVERIES, TEAM_LIVERIES, UNLOCKS, loadDesign, saveDesign as saveDesignTo, createCar, carStats,
    medalPoints, lockFor, loadSavedCars, storeSavedCars, encodeDesign, decodeDesign, applyPreset, tidyDesign, clearPaintPool } from './carmodel.js';
import { isFormula } from './formula.js';
import { isOffroad, OFFROAD_LIMITS } from './offroad.js';
import { GarageStage } from './garagelights.js';
import { studioEnvironment } from './uplift.js';

// =====================================================================
//  SCENE
// =====================================================================
let renderer, scene, camera, controls, car = null, ground, floor, contact = null, stage = null, lastT = 0, raf = null, started = false, mats, lightsMode = 'studio';
let design = loadDesign();
const saveDesign = () => saveDesignTo(design);
const stats = () => carStats(design);
let sharpTimer = null;
// draft: a quicker build with a smaller paint picture, used while a slider is being dragged; the sharp one follows when it stops
function buildCar(draft = false) {
    if (car) { scene.remove(car.group); car.dispose(); }
    car = createCar(design, { draft: draft === true, ...(window.__buildOpts || {}) }); mats = car.mats;   // (__buildOpts: testing only, to look at the race builds of a car)
    clearTimeout(sharpTimer); if (car.draft) sharpTimer = setTimeout(() => buildCar(false), 450);
    setContactShadow(car.ground);
    // (the graphics uplift experiment: an uplifted car reflects a photo studio with strip lights; every other car, the usual room)
    if (roomEnv) { const env = car.uplift ? (upEnv || (upEnv = studioEnvironment(renderer))) : roomEnv; if (stage && stage.mode) stage.baseEnv = env; else scene.environment = env; }
    setLights(lightsMode);
    scene.add(car.group);
    measureCar(); fitCamera();
}
// A soft shadow on the floor under a car that asks for one (the 60s GT), so it sits on the ground instead of floating:
// a wide pale one round the whole car, a darker one under the body and a small dark patch where each tyre touches.
// It is a small picture drawn once each time the car changes, so it costs nothing to turn. Studio, Day and Night only:
// Showroom draws its own shadow and Spotlight has a mirror floor. g: { L, W, tyres: [[x, z, width], ...] }, or nothing for no shadow
let contactKey = '', roomEnv = null, upEnv = null;
function setContactShadow(g) {
    const key = g ? JSON.stringify(g) : '';
    if (key === contactKey) return;
    contactKey = key;
    if (contact) { scene.remove(contact); contact.geometry.dispose(); contact.material.map.dispose(); contact.material.dispose(); contact = null; }
    if (!g) return;
    const PAD = 1.3, w = g.L + PAD * 2, h = g.W + PAD * 2, K = 64, c = document.createElement('canvas'); c.width = Math.round(w * K); c.height = Math.round(h * K);
    const x = c.getContext('2d'), FAR = 4000;
    // (a blurred shape, the way that works in every browser: the shape itself is drawn far off the picture and only its soft shadow lands on it)
    const soft = (cx, cz, len, wid, blur, alpha, round) => { x.shadowColor = `rgba(0,0,0,${alpha})`; x.shadowBlur = blur * K; x.shadowOffsetX = FAR; x.fillStyle = '#000';
        x.beginPath(); x[x.roundRect ? 'roundRect' : 'rect']((cx + w / 2 - len / 2) * K - FAR, (cz + h / 2 - wid / 2) * K, len * K, wid * K, round * K); x.fill(); };   // (square corners on an old browser: the blur hides them)
    soft(0, 0, g.L * 1.06, g.W * 1.1, 0.42, 0.55, 0.5);       // wide and pale, reaching out past the body
    soft(0, 0, g.L * 0.96, g.W * 0.98, 0.16, 0.7, 0.3);       // dark right up to the body's edge, then fading fast
    soft(0, 0, g.L * 0.8, g.W * 0.7, 0.12, 0.8, 0.2);         // darkest under the middle
    for (const [tx, tz, tw] of g.tyres) soft(tx, tz, 0.3, tw * 0.9, 0.05, 0.85, 0.06);   // where each tyre touches
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    contact = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
    contact.rotation.x = -Math.PI / 2; contact.position.y = 0.004; contact.renderOrder = 1; scene.add(contact);
}
// How far back the camera must be for the whole car to stay in view as it turns. On a wide screen the usual distance already
// does it; on an upright phone the view is narrow and the ends of the car were cut off, so there the camera moves back.
// It is worked out from the car's real size and how wide the view is: every corner of the car has to fit at every turn.
const BASE_DIST = Math.hypot(5.0, 1.9 - 0.6, 5.3);   // the usual starting distance
let autoDist = BASE_DIST, carHalf = [2.4, 1.0];
function measureCar() {
    const b = new THREE.Box3().setFromObject(car.group);
    if (isFinite(b.min.x)) carHalf = [Math.max(-b.min.x, b.max.x), Math.max(-b.min.z, b.max.z)];
}
function fitDistance() {
    const T = Math.tan(camera.fov * Math.PI / 360) * camera.aspect, [hl, hw] = carHalf; let need = 0;
    for (let i = 0; i <= 24; i++) { const a = i / 24 * Math.PI / 2, c = Math.cos(a), s = Math.sin(a);
        // (a corner's distance to the side of the view's centre line, and how much nearer the camera it is than the middle of the car)
        for (const z of [hw, -hw]) need = Math.max(need, Math.abs(hl * c - z * s) / T + (hl * s + z * c)); }
    return Math.max(BASE_DIST, need * 1.03);
}
function fitCamera() {
    if (!camera || !controls) return;
    const want = fitDistance(), off = camera.position.clone().sub(controls.target), cur = off.length();
    controls.maxDistance = Math.max(14, want * 1.3);
    // (only if the camera is still where it was last put: once someone has zoomed for themselves, it is left alone)
    if (Math.abs(cur - autoDist) < autoDist * 0.02 && Math.abs(want - cur) > 0.01) camera.position.copy(controls.target).addScaledVector(off, want / cur);
    autoDist = want;
}
const hemi = new THREE.HemisphereLight(0xdde6ff, 0x1a1c20, 0.6);
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
const accent = new THREE.PointLight(0xE10600, 0, 12);
// (two spare lights, off in Studio, Day and Night: Spotlight and Showroom borrow them, so the number of lights never changes)
const spare = [new THREE.DirectionalLight(0xffffff, 0), new THREE.DirectionalLight(0xffffff, 0)];

function groundTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 512;
    const x = c.getContext('2d'), g = x.createRadialGradient(256, 256, 20, 256, 256, 256);
    g.addColorStop(0, 'rgba(0,0,0,.85)'); g.addColorStop(0.45, 'rgba(0,0,0,.45)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, 512, 512);
    return new THREE.CanvasTexture(c);
}
function setLights(mode) {
    lightsMode = mode;
    // (Spotlight and Showroom bring their own room, floor and lights: see garagelights.js)
    const bg = { studio: 0x15171c, day: 0x8fa3b8, night: 0x05070d, spotlight: 0x000000, showroom: 0xf4f5f6 }[mode];
    scene.background = new THREE.Color(bg);
    hemi.intensity = { studio: 0.6, day: 1.4, night: 0.15, spotlight: 0, showroom: 0 }[mode];
    sun.intensity = { studio: 1.6, day: 2.6, night: 0.3, spotlight: 0, showroom: 0 }[mode];
    accent.intensity = mode === 'night' ? 6 : 0;
    scene.environmentIntensity = { studio: 1, day: 1.2, night: 0.35, spotlight: 0.8, showroom: 1 }[mode];
    const dark = mode === 'night' || mode === 'spotlight';
    if (mats) { mats.head.emissiveIntensity = dark ? 3 : 1.2; mats.tail.emissiveIntensity = dark ? 3 : 1.4; }
    if (contact) contact.visible = mode !== 'spotlight' && mode !== 'showroom';
    if (!stage) stage = new GarageStage(renderer, scene, { hemi, sun, spare });
    stage.set(mode, car, [ground, floor]);
}

function init(container) {
    const canvas = document.createElement('canvas');
    try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    } catch (e) { return false; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.innerHTML = ''; container.appendChild(canvas);
    scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = roomEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    camera.position.set(5.0, 1.9, 5.3);
    controls = new OrbitControls(camera, canvas);
    controls.target.set(0, 0.6, 0); controls.enableDamping = true; controls.enablePan = false;
    controls.minDistance = 4.5; controls.maxDistance = 14; controls.maxPolarAngle = Math.PI * 0.49;
    controls.autoRotate = true; controls.autoRotateSpeed = 0.8;
    controls.addEventListener('start', () => { controls.autoRotate = false; syncTurntableButton(); });
    sun.position.set(4, 8, 5); accent.position.set(-3, 1.5, -3);
    scene.add(hemi, sun, accent, ...spare);
    ground = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), new THREE.MeshBasicMaterial({ map: groundTexture(), transparent: true, depthWrite: false }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = 0.002; scene.add(ground);
    floor = new THREE.Mesh(new THREE.CircleGeometry(9, 48), new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.55, metalness: 0.2 }));
    floor.rotation.x = -Math.PI / 2; scene.add(floor);
    buildCar(); resize();
    new ResizeObserver(resize).observe(container);
    return true;
}
function resize() {
    if (!renderer) return;
    const el = renderer.domElement.parentElement, w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    fitCamera();
}
function frame() {
    raf = requestAnimationFrame(frame);
    const now = performance.now(), dt = Math.min(0.1, (now - lastT) / 1000 || 0); lastT = now;
    controls.update(); if (stage) stage.update(camera, controls.target, dt);
    renderer.render(scene, camera);
}

// =====================================================================
//  CONTROLS PANEL
// =====================================================================
let panelTab = 'body', shareCode = '';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND = { rim: 'rim', rimcol: 'rimColour', finish: 'finish', wing: 'wing', livery: 'livery' };
const swatch = (val, cur, attr, col = val) => {
    const lock = KIND[attr] && lockFor(KIND[attr], val, design);
    return `<button class="swatch ${val === cur ? 'active' : ''} ${lock ? 'locked' : ''}" data-${attr}="${val}" style="--sw:${col}" aria-label="${val}${lock ? ' (locked)' : ''}"></button>`;
};
const choice = (obj, cur, attr) => Object.entries(obj).map(([k, v]) => {
    const lock = KIND[attr] && lockFor(KIND[attr], k, design);
    return `<button class="opt ${k === cur ? 'active' : ''} ${lock ? 'locked' : ''}" data-${attr}="${k}">${lock ? '🔒 ' : ''}${typeof v === 'string' ? v : v.label}</button>`;
}).join('');
const slider = (key, label, min, max, step) => `<label class="slider"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${design[key]}" data-slider="${key}"></label>`;
const COLOURS = ['#F4F6F8', '#0B0C0F', '#E10600', '#FFB300', '#C6FF00', '#00B8D9', '#1E3A8A', '#FF6D00', '#7E57C2', '#9AA3AF'];
function renderPanel() {
    const tabs = { body: 'Body', wheels: 'Wheels', paint: 'Paint', livery: 'Livery', aero: 'Aero', engine: 'Engine', cars: 'My cars' };
    const f1 = isFormula(design);     // (the Formula racer has its own short list of sliders, and its wings are built in)
    const box = isOffroad(design), OL = OFFROAD_LIMITS;     // (the Off-roader has its own sliders too, and off-road extras instead of racing ones)
    let html = `<div class="b-tabs">${Object.entries(tabs).map(([k, v]) => `<button class="b-tab ${k === panelTab ? 'active' : ''}" data-btab="${k}">${v}</button>`).join('')}</div><div class="b-body">`;
    if (panelTab === 'body') html += `<p class="b-label">Body style</p><div class="opts">${choice(PRESETS, design.preset, 'preset')}</div>
        ${f1 ? `${slider('L', 'Length', 5.2, 5.6, 0.05)}${slider('W', 'Width', 1.9, 2.1, 0.01)}${slider('nose', 'Nose height', 0.3, 0.42, 0.01)}${slider('ride', 'Ride height', 0.06, 0.1, 0.005)}`
        : box ? `${slider('L', 'Length', OL.L[0], OL.L[1], 0.05)}${slider('W', 'Width', OL.W[0], OL.W[1], 0.01)}${slider('roof', 'Roof height', OL.roof[0], OL.roof[1], 0.01)}${slider('ride', 'Ride height', OL.ride[0], OL.ride[1], 0.005)}`
        : `${slider('L', 'Length', 4.0, 5.2, 0.05)}${slider('W', 'Width', 1.7, 2.1, 0.01)}${slider('roof', 'Roof height', 1.0, 1.35, 0.01)}
        ${slider('nose', 'Nose height', 0.38, 0.72, 0.01)}${slider('tail', 'Tail height', 0.6, 1.05, 0.01)}${slider('ride', 'Ride height', 0.06, 0.2, 0.005)}`}`;
    if (panelTab === 'wheels') html += `<p class="b-label">Rim design</p><div class="opts">${choice(RIMS, design.rim, 'rim')}</div>
        <p class="b-label">Rim colour</p><div class="swatches">${Object.entries(RIM_COLOURS).map(([k, v]) => swatch(k, design.rimColour, 'rimcol', v === 'chrome' ? 'linear-gradient(135deg,#fff,#7c8591,#fff)' : v)).join('')}</div>
        <p class="b-label">${f1 ? 'Tyre stripe, helmet and brake callipers' : 'Brake callipers'}</p><div class="swatches">${['#FFB300', '#E10600', '#00B8D9', '#C6FF00', '#16181C', '#F4F6F8'].map(c => swatch(c, design.caliper, 'caliper')).join('')}</div>
        ${box ? slider('wheel', 'Wheel size', OL.wheel[0], OL.wheel[1], 0.005) : slider('wheel', 'Wheel size', f1 ? 0.34 : 0.31, 0.38, 0.005)}`;
    if (panelTab === 'paint') html += `<p class="b-label">Colour</p><div class="swatches">${PAINTS.map(c => swatch(c, design.paint, 'paint')).join('')}
        <label class="swatch custom" style="--sw:${design.paint}" title="Pick any colour"><input type="color" value="${design.paint}" data-paintpick="paint"></label></div>
        <p class="b-label">Finish</p><div class="opts">${choice(FINISHES, design.finish, 'finish')}</div>`;
    if (panelTab === 'livery') html += `<p class="b-label">Stripes and graphics</p><div class="opts">${choice(LIVERIES, design.livery || 'none', 'livery')}</div>
        <p class="b-label">Motorsport team (with sponsors)</p><div class="opts">${choice(TEAM_LIVERIES, design.livery || 'none', 'livery')}</div>
        <p class="b-label">Stripe colour</p><div class="swatches">${COLOURS.map(c => swatch(c, design.stripeColour, 'stripe')).join('')}</div>
        <p class="b-label">Two-tone paint</p><div class="opts"><button class="opt ${design.twoTone ? 'active' : ''}" data-toggle="twoTone">${design.twoTone ? 'On' : 'Off'}</button></div>
        ${design.twoTone ? `<div class="swatches" style="margin-top:8px">${COLOURS.map(c => swatch(c, design.paint2, 'paint2')).join('')}</div>` : ''}
        <label class="field"><span>Race number</span><input type="text" inputmode="numeric" maxlength="2" value="${esc(design.number)}" data-text="number" placeholder="e.g. 7"></label>
        <label class="field"><span>Your name or tag</span><input type="text" maxlength="14" value="${esc(design.tag)}" data-text="tag" placeholder="e.g. MAX"></label>`;
    if (panelTab === 'aero' && f1) html += `<p class="b-label">Wings</p><p class="small">A Formula racer is built around its wings, so they are all fitted already: a front wing made of four curved blades, a rear wing with a flap, a beam wing and a diffuser under the tail. Together they press the car onto the road, which is why it corners and brakes so well.</p>`;
    else if (panelTab === 'aero' && box) html += `<p class="b-label">Roof spoiler</p><div class="opts">${choice(WINGS, design.wing, 'wing')}</div>
        <p class="small">A racing wing would look silly on a tall off-roader, so each choice fits a spoiler on the back edge of the roof instead.</p>
        <p class="b-label">Extras</p><div class="opts"><button class="opt ${design.splitter ? 'active' : ''}" data-toggle="splitter">Bull bar</button><button class="opt ${design.skirts ? 'active' : ''}" data-toggle="skirts">Side steps</button><button class="opt ${design.rallyLights ? 'active' : ''}" data-toggle="rallyLights">Roof lights</button></div>`;
    else if (panelTab === 'aero') html += `<p class="b-label">Rear wing</p><div class="opts">${choice(WINGS, design.wing, 'wing')}</div>
        <p class="b-label">Extras</p><div class="opts"><button class="opt ${design.splitter ? 'active' : ''}" data-toggle="splitter">Front splitter</button><button class="opt ${design.skirts ? 'active' : ''}" data-toggle="skirts">Side skirts</button><button class="opt ${design.rallyLights ? 'active' : ''}" data-toggle="rallyLights">Rally lights</button></div>`;
    if (panelTab === 'engine') html += `<p class="b-label">Engine</p><div class="opts">${choice(f1 ? ENGINES : Object.fromEntries(Object.entries(ENGINES).filter(([k]) => k !== 'v6h')), design.engine, 'engine')}</div><p class="small">${ENGINES[design.engine].note}. Tap again to hear it.</p>`;
    if (panelTab === 'cars') {
        const saved = loadSavedCars(), pts = medalPoints(), next = UNLOCKS.find(u => u.pts > pts);
        html += `<label class="field"><span>Car name</span><input type="text" maxlength="24" value="${esc(design.name)}" data-text="name"></label>
            <div class="opts"><button class="opt" data-cars="save">💾 Save</button><button class="opt" data-cars="saveNew">Save as a new car</button><button class="opt" data-cars="new">Start a new car</button></div>
            <p class="b-label">My cars (${saved.length})</p>
            <div class="saved-list">${saved.length ? saved.map(c => `<div class="saved-car ${c.id === design._id ? 'current' : ''}"><span class="sw-dot" style="--sw:${esc(c.design.paint)}"></span><b>${esc(c.design.name || 'My Supercar')}</b>
                <button class="opt" data-cars="load" data-id="${c.id}">Load</button><button class="opt" data-cars="delete" data-id="${c.id}" aria-label="Delete">✕</button></div>`).join('') : '<p class="small">No saved cars yet. Tap Save to keep this one.</p>'}</div>
            <p class="b-label">Share code</p>
            <p class="small">Send this code to a friend so they can load your design. It only contains the car's settings.</p>
            <div class="opts"><button class="opt" data-cars="code">Make share code</button></div>
            ${shareCode ? `<div class="code-row"><input type="text" readonly value="${esc(shareCode)}" id="share-code-out"><button class="opt" data-cars="copy">Copy</button></div>` : ''}
            <div class="code-row"><input type="text" placeholder="Paste a friend's code (starts SL)" id="share-code-in"><button class="opt" data-cars="loadCode">Load</button></div>
            <p class="b-label">Unlocks</p><p class="small">You have ${pts} medal point${pts === 1 ? '' : 's'} from racing.${next ? ` Next: <b>${next.label}</b> at ${next.pts} points.` : ' Everything is unlocked!'}</p>
            <ul class="unlock-list">${UNLOCKS.map(u => `<li class="${pts >= u.pts ? 'got' : ''}">${pts >= u.pts ? '✓' : '🔒'} ${u.label} <span>${u.pts} pts</span></li>`).join('')}</ul>`;
    }
    html += `</div>`;
    document.getElementById('build-panel').innerHTML = html;
    renderStats();
}
function renderStats() {
    const s = stats(), units = window.getUnits ? window.getUnits() : 'mph';
    const spd = units === 'mph' ? `${s.mph} mph` : `${Math.round(s.mph * 1.609)} km/h`;
    const bar = (label, val, pct) => `<div class="stat"><span class="s-label">${label}</span><span class="s-bar"><i style="width:${Math.max(4, Math.min(100, pct))}%"></i></span><span class="s-val">${val}</span></div>`;
    document.getElementById('build-stats').innerHTML =
        bar('Power', `${s.bhp.toLocaleString('en-GB')} bhp`, Math.sqrt(s.bhp / 2000) * 100) +
        bar('Top speed', spd, (s.mph - 90) / 2.2) +
        bar('0–62', `${s.z62.toFixed(1)} s`, (11 - s.z62) / 9.2 * 100) +
        bar('Weight', `${s.kg.toLocaleString('en-GB')} kg`, s.kg / 24) +
        bar('Handling', s.handling, s.handling) +
        bar('Braking', s.braking, s.braking);
}
let rebuildTimer = null;
function changed(rebuild = true, draft = false) {
    saveDesign(); renderStats();
    if (!rebuild) return;
    clearTimeout(rebuildTimer); rebuildTimer = setTimeout(() => buildCar(draft), 30);
}
function engineSound() {
    const e = ENGINES[design.engine], ctx = window.getAudio && window.getAudio(); if (!ctx) return;
    if (!e.sound) { // electric whine
        const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
        o.type = 'sine'; o.frequency.setValueAtTime(300, t); o.frequency.exponentialRampToValueAtTime(1800, t + 0.9);
        g.gain.setValueAtTime(0.08, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1); o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 1.05);
        return;
    }
    const t = ctx.currentTime, base = e.sound;
    [[1, 'sawtooth', 0.09], [2, 'square', 0.025], [0.5, 'sawtooth', 0.05]].forEach(([mult, type, vol]) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
        o.type = type; f.type = 'lowpass'; f.frequency.value = 1400;
        o.frequency.setValueAtTime(base * 0.4 * mult, t); o.frequency.exponentialRampToValueAtTime(base * 2.4 * mult, t + 0.45);
        o.frequency.exponentialRampToValueAtTime(base * 0.5 * mult, t + 1.1);
        g.gain.setValueAtTime(vol, t); g.gain.setValueAtTime(vol, t + 0.5); g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
        o.connect(f); f.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 1.25);
    });
}
function lockedToast(kind, value) {
    const u = lockFor(kind, value, design);
    if (!u) return false;
    const need = u.pts - medalPoints();
    window.toast && window.toast(`🔒 ${u.label}: win ${need} more medal point${need > 1 ? 's' : ''} in Race to unlock it`, 2600);
    return true;
}
function setDesign(d) { design = tidyDesign({ ...DEFAULT, ...d }); saveDesign(); renderPanel(); buildCar(); }
function onCars(action, id) {
    const saved = loadSavedCars();
    const toast = (m, ms) => window.toast && window.toast(m, ms);
    if (action === 'save' || action === 'saveNew') {
        const copy = { ...design }; delete copy._id;
        let slot = action === 'save' && saved.find(c => c.id === design._id);
        if (!slot) {
            if (saved.length >= 12) { toast('You can keep 12 cars. Delete one first.'); return; }
            slot = { id: 'c' + Date.now().toString(36) }; saved.push(slot); design._id = slot.id;
        }
        slot.design = copy; storeSavedCars(saved); saveDesign(); toast(`Saved "${design.name || 'My Supercar'}"`);
    }
    if (action === 'new') { setDesign({ ...DEFAULT, name: 'New Supercar' }); toast('A fresh car. Remember to save it!'); return; }
    if (action === 'load') { const c = saved.find(x => x.id === id); if (c) { setDesign({ ...c.design, _id: c.id }); toast(`Loaded "${c.design.name}"`); } return; }
    if (action === 'delete') { const c = saved.find(x => x.id === id); if (c && confirm(`Delete "${c.design.name}"?`)) { storeSavedCars(saved.filter(x => x.id !== id)); if (design._id === id) delete design._id; } }
    if (action === 'code') { shareCode = encodeDesign(design); }
    if (action === 'copy') {
        const el = document.getElementById('share-code-out');
        (navigator.clipboard ? navigator.clipboard.writeText(shareCode) : Promise.reject()).then(() => toast('Code copied')).catch(() => { el.select(); toast('Select the code and copy it'); });
        return;
    }
    if (action === 'loadCode') {
        const d = decodeDesign(document.getElementById('share-code-in').value);
        if (!d) { toast("That code doesn't look right. It should start with SL followed by a number", 2600); return; }
        setDesign(d); toast(`Loaded "${d.name}". Tap Save to keep it.`, 2600); return;
    }
    renderPanel();
}
function onPanelClick(e) {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset;
    if (d.btab) { panelTab = d.btab; renderPanel(); return; }
    if (d.cars) { onCars(d.cars, d.id); return; }
    if (d.preset) { applyPreset(design, d.preset); renderPanel(); changed(); return; }
    if (d.rim) { if (lockedToast('rim', d.rim)) return; design.rim = d.rim; }
    else if (d.rimcol) { if (lockedToast('rimColour', d.rimcol)) return; design.rimColour = d.rimcol; }
    else if (d.caliper) design.caliper = d.caliper;
    else if (d.paint) design.paint = d.paint;
    else if (d.finish) { if (lockedToast('finish', d.finish)) return; design.finish = d.finish; }
    else if (d.wing) { if (lockedToast('wing', d.wing)) return; design.wing = d.wing; }
    else if (d.livery) { if (lockedToast('livery', d.livery)) return; design.livery = d.livery; }
    else if (d.stripe) design.stripeColour = d.stripe;
    else if (d.paint2) design.paint2 = d.paint2;
    else if (d.toggle) design[d.toggle] = !design[d.toggle];
    else if (d.engine) { design.engine = d.engine; engineSound(); }
    else return;
    renderPanel(); changed(!d.engine);
}
let textTimer = null;
function onPanelInput(e) {
    const t = e.target;
    if (t.dataset.slider) { design[t.dataset.slider] = parseFloat(t.value); design.preset = 'custom'; changed(true, true); }
    if (t.dataset.paintpick !== undefined) { design.paint = t.value; t.parentElement.style.setProperty('--sw', t.value); changed(); }
    if (t.dataset.text) {
        let v = t.value;
        if (t.dataset.text === 'number') { v = v.replace(/[^0-9]/g, '').slice(0, 2); if (v !== t.value) t.value = v; }
        design[t.dataset.text] = v;
        clearTimeout(textTimer); textTimer = setTimeout(() => changed(t.dataset.text !== 'name'), 350);
    }
}
function syncTurntableButton() {
    const b = document.getElementById('build-turntable'); if (b) b.classList.toggle('active', controls.autoRotate);
}
function photo() {
    if (stage) stage.update(camera, controls.target, 0);
    renderer.render(scene, camera);
    const a = document.createElement('a');
    a.download = `${(design.name || 'my-supercar').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
    a.href = renderer.domElement.toDataURL('image/png');
    a.click();
}

// =====================================================================
//  ENTER / LEAVE (called from app.js)
// =====================================================================
export function enter() {
    const stage = document.getElementById('build-stage');
    if (!started) {
        started = true;
        if (!init(stage)) {
            stage.innerHTML = `<div class="b-nogl"><h2>3D isn't available here</h2><p>This device or browser can't show 3D graphics, so the builder can't open. Everything else in the app still works.</p></div>`;
            return;
        }
        document.getElementById('build-panel').addEventListener('click', onPanelClick);
        document.getElementById('build-panel').addEventListener('input', onPanelInput);
        document.getElementById('build-tools').addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return;
            if (b.dataset.light) { setLights(b.dataset.light); document.querySelectorAll('[data-light]').forEach(x => x.classList.toggle('active', x === b)); }
            if (b.id === 'build-turntable') { controls.autoRotate = !controls.autoRotate; syncTurntableButton(); }
            if (b.id === 'build-photo') photo();
            if (b.id === 'build-reset') { design = { ...DEFAULT }; saveDesign(); renderPanel(); autoDist = camera.position.distanceTo(controls.target); buildCar(); }   // (and the camera goes back to fit the car, even after a zoom)
        });
        renderPanel(); syncTurntableButton();
    }
    resize();
    if (!raf && renderer) frame();
}
export function leave() { if (raf) { cancelAnimationFrame(raf); raf = null; } clearPaintPool(); }   // (and give back the spare paint canvases)
export function refreshUnits() { if (started) renderStats(); }
// Put the camera at a fixed angle (used for photo angles and testing)
// (zoom, targetY, targetX: testing only, for close-up photos of small details. dist left empty: the distance the camera is at now)
export function setView(azimuthDeg, elevationDeg = 14, dist = 9, zoom, targetY = 0.6, targetX = 0) {
    if (!controls) return;
    controls.autoRotate = false; syncTurntableButton();
    if (dist == null) dist = camera.position.distanceTo(controls.target);
    const az = azimuthDeg * Math.PI / 180, el = elevationDeg * Math.PI / 180;
    camera.position.set(targetX + Math.cos(az) * Math.cos(el) * dist, 0.6 + Math.sin(el) * dist, Math.sin(az) * Math.cos(el) * dist);
    controls.target.set(targetX, targetY, 0); controls.update();
    if (zoom) { camera.zoom = zoom; camera.updateProjectionMatrix(); }   // (left alone in normal use)
}
// Testing only: how long one garage picture takes to draw (waiting for the graphics chip to finish), and what is held in memory
export function measure(n = 60) {
    const gl = renderer.getContext(), px = new Uint8Array(4), times = [];
    for (let i = 0; i < n; i++) {
        const t = performance.now();
        if (stage) stage.update(camera, controls.target, 0.016);
        renderer.render(scene, camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const i = renderer.info;
    return { dist: +camera.position.distanceTo(controls.target).toFixed(2), fit: +fitDistance().toFixed(2), aspect: +camera.aspect.toFixed(2), half: carHalf.map(v => +v.toFixed(2)), median: +times[n >> 1].toFixed(2), worst: +times[n - 1].toFixed(2), calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs.length,
        mirror: stage && stage.refl ? { on: stage.refl.on, ready: stage.refl.ready, slow: stage.refl.slow } : null };
}
