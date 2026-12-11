// End-to-end software test of dist/PilotageNav.html in headless Chromium:
// the embedded WASM runs against tests/harness.js (SDK host emulator) and the
// package's real companion UI. Usage: node tests/nav-e2e.mjs [html] [shotsDir]
import { createRequire } from 'module';
import { readFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const html = path.resolve(process.argv[2] || path.join(here, '..', 'dist', 'PilotageNav.html'));
const shots = path.resolve(process.argv[3] || path.join(here, '..', 'dist', 'nav-screens'));
mkdirSync(shots, { recursive: true });
let passed = 0, failed = 0;
const check = (n, ok, d) => { if (ok) { passed++; console.log('  ok   ' + n); } else { failed++; console.log('  FAIL ' + n + (d ? ' :: ' + d : '')); } };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('dialog', d => d.accept());
await page.route(/^https?:/, r => r.abort()); // offline: no map tiles / Overpass
await page.addInitScript({ content: readFileSync(path.join(here, 'harness.js'), 'utf8') });
await page.addInitScript(() => { Object.defineProperty(navigator, 'geolocation', { value: { watchPosition: () => 1 } }); });
await page.goto('file://' + html);
await page.evaluate(() => window.__glasses.boot());
const G = (fn, a) => page.evaluate(fn, a);
const tick = async (n = 10) => { for (let i = 0; i < n; i++) { await G(() => window.__glasses.tick(2)); await page.waitForTimeout(5); } };
const ev = async e => { await G(e => window.__glasses.event(e), e); await tick(4); };
const texts = () => G(() => window.__glasses.texts());
const has = async s => (await texts()).some(t => t.includes(s));
const all = async () => (await texts()).join(' | ');
async function shot(name) {
  await G(() => { let c = document.getElementById('__g'); if (!c) { c = document.createElement('canvas'); c.id = '__g'; c.width = 640; c.height = 480; c.style.cssText = 'position:fixed;left:0;top:0;z-index:99'; document.body.appendChild(c); } c.style.display = 'block'; window.__glasses.draw(c); });
  await page.setViewportSize({ width: 640, height: 480 });
  await page.screenshot({ path: path.join(shots, name + '.png'), clip: { x: 0, y: 0, width: 640, height: 480 } });
  await G(() => { document.getElementById('__g').style.display = 'none'; });
  await page.setViewportSize({ width: 390, height: 844 });
}
// metres -> lat/lon around a reference point off Rio de Janeiro
const LAT0 = -22.95, LON0 = -43.15;
const ll = (x, y) => ({ lat: LAT0 + y / 110574, lon: LON0 + x / (111320 * Math.cos(LAT0 * Math.PI / 180)) });
const fixAt = (x, y, cog, sog) => G(([p, c, s]) => window.PNAV.onFix(p.lat, p.lon, c, s), [ll(x, y), cog, sog]);

console.log('Pilotage Nav e2e: ' + html);
await tick(20);
check('WASM memory is exactly one 64 KiB page', await G(() => window.__glasses.memPages) === 1);
check('glasses said hello through the ordered channel', await G(() => window.__glasses.fromApp.some(m => m.t === 'hello')));
check('glasses ask for a route when there is none', await has('Adicione waypoints no telefone'), await all());
check('realtime controls carry glasses heading', await G(() => window.__glasses.lastControl && typeof window.__glasses.lastControl.h === 'number'));

// Route: WP1 at origin, WP2 1 km north, WP3 1 km east of WP2; one port buoy.
for (const [x, y] of [[0, 0], [0, 1000], [1000, 1000]]) await G(p => window.PNAV.addWp(p.lat, p.lon), ll(x, y));
await G(p => window.PNAV.addBuoy(p.lat, p.lon, 1), ll(40, 500));
await G(p => window.PNAV.addBuoy(p.lat, p.lon, 3), ll(-300, 1200));
await tick(30);
const geo = await G(() => window.__glasses.toAppLog.filter(m => m.t === 'geo').at(-1));
check('geometry sent in local metres', geo && geo.w.split('|').length === 3 && geo.w.startsWith('0,0,WP1') && /1000,1000,WP3/.test(geo.w), JSON.stringify(geo));
await fixAt(0, -500, 0, 6);
await page.click('#navbtn');
await tick(30);
check('phone shows desired course 000° and 500 m', (await page.textContent('#d-brg')).startsWith('000') && (await page.textContent('#d-dist')).includes('500 m'));
check('map view: desired course and distance on glasses', await has('RUMO') && (await texts()).includes('000') && await has('500 m'), await all());
check('map view: speed in knots', await has('6,0 nós'));
const map = await G(() => window.__glasses.frames.at(-1));
check('route legs, waypoints and buoys drawn', map.filter(p => p.k === 'line').length >= 3 && map.some(p => p.k === 'rect' && p.w === 12) && map.some(p => p.k === 'circle' && p.r === 9));
await shot('01-map-headup');

// Heading-up map: looking east puts north on the left of the map
await G(() => { window.__glasses.yaw = 9000; }); await tick(6);
const n = await G(() => window.__glasses.frames.at(-1).find(p => p.k === 'text' && p.s === 'N'));
check('map rotates with the head (N on the left when looking east)', n && n.x < 200, JSON.stringify(n));
await shot('02-map-looking-east');
await G(() => { window.__glasses.yaw = 0; }); await tick(4);

// Steer view
await ev(2);
check('steer view: on course', await has('RUMO DESEJADO') && await has('NO RUMO'), await all());
await fixAt(0, -480, 20, 6); await tick(10);
check('steer view: correction to port when COG is right of desired', await has('20 para BOMBORDO'), await all());
await fixAt(100, -400, 340, 6); await tick(10);
check('XTE shown on starboard side', (await texts()).some(t => /XTE \d+ m BE/.test(t)), await all());
check('steer view: correction to starboard', (await texts()).some(t => /para BORESTE/.test(t)), await all());
await shot('03-steer');

// Buoy proximity alert
await fixAt(10, 495, 0, 6); await tick(10);
check('buoy alert with type, distance and bearing', (await texts()).some(t => t.startsWith('BOIA Bombordo') && /3\d m/.test(t)), await all());
check('alert cue requested', await G(() => (window.__glasses.cues || 0) >= 1));
await shot('04-buoy-alert');

// Arrival at WP1 -> phone advances, glasses announce
await fixAt(0, -10, 0, 6); await tick(10);
check('phone advanced to WP2', await G(() => window.PNAV.state().nav.active === 1));
check('glasses banner: waypoint reached', await has('Waypoint 1 alcan'), await all());

// Menu: next waypoint, then MOB
await ev(9);
check('long press opens menu', await has('Homem ao mar (MOB)') && await has('Calibrar proa'), await all());
await shot('05-menu');
await ev(0); await tick(20);
check('menu "next waypoint" reached phone', await G(() => window.PNAV.state().nav.active === 2));
await ev(9); for (let i = 0; i < 3; i++) await ev(2); await ev(0); await tick(30);
const st = await G(() => window.PNAV.state());
check('MOB creates active MOB waypoint at boat position', st.S.wps[st.nav.active].name === 'MOB');
check('glasses received MOB in route', await G(() => window.__glasses.toAppLog.filter(m => m.t === 'geo').at(-1).w.includes('MOB')));

// Heading calibration from COG while under way
await fixAt(0, 0, 90, 6); await G(() => { window.__glasses.yaw = 1500; }); await tick(6);
await ev(9); for (let i = 0; i < 4; i++) await ev(2); await ev(0); await tick(6);
check('calibration banner', await has('Proa calibrada'), await all());
check('calibrated heading reported to phone (090)', await G(() => Math.abs(window.__glasses.lastControl.h - 900) <= 10), JSON.stringify(await G(() => window.__glasses.lastControl)));

// Simulator
await page.click('#navbtn'); await page.click('#navbtn'); // restart route from WP1
await page.click('#simbtn');
await page.waitForTimeout(2600); await tick(40);
check('simulation moves the boat', await G(() => !!window.PNAV.state().fix) && await has('SIMULA'), await all());
await ev(1); await tick(4);
await shot('06-map-sim');
await page.click('#simbtn');

await page.click('#center'); await page.evaluate(() => window.scrollTo(0, 0));
await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true });
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
