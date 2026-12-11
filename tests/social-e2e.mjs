// End-to-end software test of dist/SocialMemory.html (emulated Mira host + real companion).
import { createRequire } from 'module';
import { readFileSync, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const html = path.resolve(process.argv[2] || path.join(here, '..', 'dist', 'SocialMemory.html'));
const shots = path.resolve(process.argv[3] || path.join(here, '..', 'dist', 'social-screens'));
mkdirSync(shots, { recursive: true });
let passed = 0, failed = 0;
const check = (n, ok, d) => { ok ? passed++ : failed++; console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok || !d ? '' : ' :: ' + d)); };

// Microphone / dictation APIs of the real phone host, and seeded memories.
const setup = `(function(){var C=window.miraCompanion,G=window.__glasses;G.mic={starts:0,stops:0,dict:0};
C.startCapture=function(){G.mic.starts++;return Promise.resolve({sampleRate:16000,channels:1,format:'s16le'});};
C.stopCapture=function(){G.mic.stops++;return Promise.resolve({ok:true});};
C.startDictation=function(o){G.mic.dict++;G.mic.opts=o;return Promise.resolve();};
C.stopDictation=function(){return Promise.resolve({text:''});};
var on=C.onFromApp,hs=[];C.onFromApp=function(h){hs.push(h);var off=on(h);return function(){hs=hs.filter(function(x){return x!==h;});off();};};
G.__emit=function(m){hs.forEach(function(h){h(m);});};
var D=86400000,iso=function(t){var d=new Date(t);return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);},now=Date.now();
var bd=new Date(now+5*D);
var m=function(id,kind,text,when){return {id:id,kind:kind,text:text,when:when||'',at:now-1000};};
G.store['social-memory-v2']=JSON.stringify({settings:{mode:'off',apiKey:''},aiCache:{},people:[
 {id:'pa',name:'Ana',birthday:'1990-'+('0'+(bd.getMonth()+1)).slice(-2)+'-'+('0'+bd.getDate()).slice(-2),meetings:[now-40*D],created:1,memories:[
  m('m1','evento','viajar para Lisboa',iso(now-18*D)),m('m2','momento','fomos ao show do Coldplay juntos',iso(now-200*D)),
  m('m3','gosto','café especial'),m('m4','perguntar','se ela conseguiu o apartamento novo'),m('m5','nota','tem um cachorro chamado Thor')]},
 {id:'pb',name:'Bruno',birthday:'',meetings:[now-3*D],created:2,memories:[m('m6','evento','correr a maratona do Rio',iso(now+9*D)),m('m7','gosto','churrasco e futebol')]}
]});})();`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.addInitScript({ content: readFileSync(path.join(here, 'harness.js'), 'utf8') + '\n' + setup });
await page.goto('file://' + html);
const G = (f, a) => page.evaluate(f, a);
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await G(() => window.__glasses.tick(2)); };
const settle = async () => { for (let i = 0; i < 6; i++) { await tick(15); await page.waitForTimeout(30); } };
const ev = async e => { await G(e => window.__glasses.event(e), e); await settle(); };
const hold = async () => { await tick(700); await ev(9); };
const texts = () => G(() => window.__glasses.texts());
const all = async () => (await texts()).join(' | ');
const has = async s => (await texts()).some(t => t.includes(s));
const lastDeck = () => G(() => window.__glasses.toAppLog.filter(m => m.type === 'deck').slice(-1)[0]);
async function shot(name) {
  await G(() => { let c = document.getElementById('__g'); if (!c) { c = document.createElement('canvas'); c.id = '__g'; c.width = 640; c.height = 480; c.style.cssText = 'position:fixed;left:0;top:0;z-index:99'; document.body.appendChild(c); } c.style.display = 'block'; window.__glasses.draw(c); });
  await page.setViewportSize({ width: 640, height: 480 });
  await page.screenshot({ path: path.join(shots, name + '.png'), clip: { x: 0, y: 0, width: 640, height: 480 } });
  await G(() => { document.getElementById('__g').style.display = 'none'; });
  await page.setViewportSize({ width: 390, height: 844 });
}

console.log('Social Memory e2e: ' + html);
await G(() => window.__glasses.boot());
await settle();
check('one 64 KiB memory page', await G(() => window.__glasses.memPages) === 1);
check('opening asks who you are meeting', await has('Com quem você vai se reunir?'));
check('people listed, most recently seen first', (await texts()).indexOf('Bruno') >= 0 && (await texts()).indexOf('Bruno') < (await texts()).indexOf('Ana'), await all());
check('Começar button shown', await has('Começar'));
await shot('01-who');

// Começar with nobody selected.
await ev(1);
check('swipe back wraps to Começar', await G(() => !!window.__glasses.cursor) && (await has('Começar')));
await ev(0);
check('asks to choose someone first', await has('Marque pelo menos uma pessoa'));
await ev(2); await ev(2); // -> row 1: Ana
await ev(0);
check('tap marks Ana; Começar counts 1', await has('Começar (1)'));
await ev(2); await ev(0); // Começar
await settle();
check('glasses sent start with Ana', await G(() => window.__glasses.fromApp.some(m => m.type === 'start' && m.sel === '1')));
check('deck title is Ana', await has('Ana') && !(await has('Com quem')));
const d1 = await lastDeck();
check('first card: birthday in a few days', /aniversário de Ana/i.test(d1.c0), d1.c0);
check('recent trip phrased naturally', Object.keys(d1).some(k => /^c\d/.test(k) && d1[k] === 'Ana ia viajar para Lisboa há 3 semanas. Pergunte como foi!'), JSON.stringify(d1));
check('pending question phrased naturally', Object.values(d1).includes('Pergunte a Ana se ela conseguiu o apartamento novo.'));
check('shared moment recalled', Object.values(d1).some(v => typeof v === 'string' && v.startsWith('Lembra de quando fomos ao show do Coldplay juntos?')));
check('last meeting context', Object.values(d1).some(v => typeof v === 'string' && v.includes('se viram pela última vez')));
check('deck fits the bridge limit', new TextEncoder().encode(JSON.stringify(d1)).length < 3500);
check('counter 1/N', await has('1/' + d1.n));
await shot('02-birthday');
await ev(2);
await shot('03-reminder');
check('swipe shows next reminder', await has('2/' + d1.n));
await ev(0);
check('tap also advances', await has('3/' + d1.n));

// Voice note on the Anotar card (last).
await ev(1); await ev(1); await ev(1);
check('last card is Anotar', await has('Anotar') && await has('Guardar uma lembrança sobre Ana'), await all());
await ev(0); await page.waitForTimeout(50); await settle();
check('tap starts capture + dictation', await G(() => window.__glasses.mic.starts === 1 && window.__glasses.mic.dict === 1));
check('recording shown on glasses', await has('Gravando'));
await G(() => window.__glasses.__emit({ type: 'dictation', text: 'ela adotou um gato chamado Mingau', confirmedText: 'ela adotou um gato', final: false, captureID: window.SocialMemory.state.captureID }));
await settle();
check('live transcript on glasses', await has('Mingau'));
await shot('04-recording');
await ev(0); await page.waitForTimeout(80); await settle();
check('second tap stops capture', await G(() => window.__glasses.mic.stops >= 1));
check('memory saved for Ana', await G(() => window.SocialMemory.db().people.find(p => p.id === 'pa').memories.some(m => m.text.includes('Mingau'))));
check('saved confirmation on glasses', await has('Lembrança salva para Ana'));
check('persisted in Mira store', await G(() => (window.__glasses.store['social-memory-v2'] || '').includes('Mingau')));
check('meeting recorded today', await G(() => new Date(window.SocialMemory.db().people.find(p => p.id === 'pa').meetings.slice(-1)[0]).toDateString() === new Date().toDateString()));

// Hold: back to "who".
await hold(); await settle();
check('hold returns to who are you meeting', await has('Com quem você vai se reunir?'));

// Two people.
await ev(0);            // row 0: now Ana (seen today) is first
await ev(2); await ev(0); // Bruno
await ev(2); await ev(0); // Começar
await settle();
check('title for two people', await has('Ana e Bruno'), await all());
const d2 = await lastDeck();
check('cards labelled with the person', Object.values(d2).some(v => typeof v === 'string' && v.startsWith('Bruno - ')) && Object.values(d2).some(v => typeof v === 'string' && v.startsWith('Ana - ')));
check('upcoming event for Bruno', Object.values(d2).some(v => typeof v === 'string' && /Bruno vai correr a maratona do Rio/.test(v)));
check('one Anotar card per person', Object.keys(d2).filter(k => /^a\d/.test(k) && d2[k] >= 0).length === 2);
await shot('05-two-people');

// Re-opening the app always asks again.
await G(() => window.__glasses.boot()); await settle();
check('re-open asks who again', await has('Com quem você vai se reunir?'));

// Optional AI with a fake API.
await G(() => {
  window.__calls = [];
  window.fetch = async (url, opts) => { window.__calls.push({ url, opts });
    const out = { cards: [{ who: 'Ana', label: 'Pergunte', text: 'E Lisboa? A Ana voltou faz umas três semanas, pergunte o que ela mais curtiu.' }, { who: 'Ana', label: 'Lembre-se', text: 'O Thor, cachorro dela, é sempre um bom assunto.' }, { who: 'Inventado', label: 'Assunto', text: 'x' }] };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn' }), { status: 200 }); };
  const d = window.SocialMemory.db(); d.settings.mode = 'key'; d.settings.apiKey = 'sk-ant-test-1234';
});
await ev(2); await ev(0); // Ana is row 1 now? find her
let t = await texts();
await G(() => { const s = window.SocialMemory.state; window.__glasses.__emit({ type: 'start', rev: s.pickRev, sel: String(s.pickList.findIndex(p => p.id === 'pa')) }); });
await page.waitForTimeout(100); await settle();
check('AI called with Opus 5.5, JSON schema, fallbacks', await G(() => { const c = window.__calls[0]; if (!c) return false; const b = JSON.parse(c.opts.body);
  return c.url === 'https://api.anthropic.com/v1/messages' && b.model === 'claude-opus-5-5' && b.output_config.format.type === 'json_schema' && b.fallbacks === 'default'; }));
check('memories sent, key only in header', await G(() => { const c = window.__calls[0]; return c.opts.body.includes('viajar para Lisboa') && !c.opts.body.includes('sk-ant-test') && c.opts.headers['x-api-key'] === 'sk-ant-test-1234'; }));
check('AI reminder shown on glasses', await has('E Lisboa?'), await all());
check('cards for unknown names dropped', !(await G(() => window.SocialMemory.state.cards.some(c => c.text === 'x'))));
await shot('06-ai');
await hold(); await settle();
await G(() => { const s = window.SocialMemory.state; window.__glasses.__emit({ type: 'start', rev: s.pickRev, sel: String(s.pickList.findIndex(p => p.id === 'pa')) }); });
await page.waitForTimeout(50); await settle();
check('AI result cached for the day', await G(() => window.__calls.length === 1));

// Disconnect.
await G(() => { window.__glasses.ble = false; }); await tick(60);
check('no-phone status on glasses', await has('sem iPhone'));
await G(() => { window.__glasses.ble = true; }); await tick(60);

// Phone: open Ana's page to show the preview of each memory.
await page.click('[data-open="pa"]'); await page.waitForTimeout(50);
check('phone shows how each memory reads on the glasses', (await page.textContent('#p-mems')).includes('Pergunte a Ana se ela conseguiu o apartamento novo.'));
await page.setViewportSize({ width: 390, height: 1500 });
await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true });
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
