// End-to-end software test of dist/SocialMemory.html (emulated Mira host + real companion).
// Mira's conversation feed (topic 0x0050) and Notes API (listMemos/saveMemo) are emulated:
// the caption badge encoding used here (a private-use glyph before the name) is an
// assumption, since the SDK does not document it.
import { createRequire } from 'module';
import { readFileSync, mkdirSync, rmSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const html = path.resolve(process.argv[2] || path.join(here, '..', 'dist', 'SocialMemory.html'));
const shots = path.resolve(process.argv[3] || path.join(here, '..', 'dist', 'social-screens'));
rmSync(shots, { recursive: true, force: true }); mkdirSync(shots, { recursive: true });
let passed = 0, failed = 0;
const check = (n, ok, d) => { ok ? passed++ : failed++; console.log((ok ? '  ok   ' : '  FAIL ') + n + (ok || !d ? '' : ' :: ' + d)); };
const source = readFileSync(html, 'utf8');
check('no external AI in the package', !/api\.anthropic\.com|api\.openai|x-api-key|sk-ant-/i.test(source));

// Phone host: microphone, dictation, Mira Notes, and a v2 store holding an old AI key.
const setup = `(function(){var C=window.miraCompanion,G=window.__glasses;G.mic={starts:0,stops:0,dict:0};G.fetches=0;window.fetch=function(){G.fetches++;return Promise.reject(new Error('offline'));};
C.startCapture=function(){G.mic.starts++;return Promise.resolve({sampleRate:16000,channels:1,format:'s16le'});};
C.stopCapture=function(){G.mic.stops++;return Promise.resolve({ok:true});};
C.startDictation=function(o){G.mic.dict++;G.mic.opts=o;return Promise.resolve();};
C.stopDictation=function(){return Promise.resolve({text:''});};
var on=C.onFromApp,hs=[];C.onFromApp=function(h){hs.push(h);var off=on(h);return function(){hs=hs.filter(function(x){return x!==h;});off();};};
G.__emit=function(m){hs.forEach(function(h){h(m);});};
var D=86400000,now=Date.now();
G.memos=[{id:'n1',text:'Jantar de sexta\\nA Ana contou que está procurando apartamento em Pinheiros. Foi ótimo.',at:now-10*D,highlight:false},
 {id:'h1',text:'Bruno recomendou o livro Sapiens, disse que mudou a cabeça dele',at:now-30*D,highlight:true},
 {id:'n2',text:'Lista de compras: café, pão',at:now-1*D,highlight:false}];
C.listMemos=function(){return Promise.resolve(G.memos.slice());};
C.saveMemo=function(o){var m={id:'s'+G.memos.length,text:o.text,at:Date.now(),highlight:false};G.memos.push(m);G.saved=o;return Promise.resolve(m);};
var bd=new Date(now+5*D);
G.store['social-memory-v2']=JSON.stringify({settings:{mode:'key',apiKey:'sk-ant-old-1234'},aiCache:{},people:[
 {id:'pa',name:'Ana',birthday:'1990-'+('0'+(bd.getMonth()+1)).slice(-2)+'-'+('0'+bd.getDate()).slice(-2),meetings:[now-40*D],created:1,
  memories:[{id:'m4',kind:'perguntar',text:'se ela conseguiu o apartamento novo',when:'',at:now-1000}]}]});})();`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('dialog', d => d.accept());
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
const vals = d => Object.keys(d).filter(k => /^c\d/.test(k)).map(k => d[k]);
const caption = async (paras, ss) => { await G(([t, ss]) => window.__glasses.pushFields(0x0050, { 0: '\u0001', 9: t, 19: ss }), [paras.join('\n'), ss]); await tick(40); await settle(); };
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
check('glasses subscribe to Mira conversation feed 0x0050 (mode 1)', await G(() => { const s = window.__glasses.subs[0x50]; return !!s && s.mode === 1; }));
check('old AI key removed from storage', await G(() => !(window.__glasses.store['social-memory-v2'] || '').includes('sk-ant')));
check('people migrated to v3', await G(() => (window.__glasses.store['social-memory-v3'] || '').includes('"Ana"')));
check('Mira notes read', (await page.textContent('#d-memos')).includes('3 notas'));
check('opening asks who you are meeting', await has('Com quem você vai se reunir?'));

// Your own name: your voice is never listed.
await page.fill('#me', 'Willian'); await page.dispatchEvent('#me', 'change'); await settle();

// A conversation with Mira's captions on: Bruno is recognized by voice (session A).
const SA = '00e0b2c8ab010000';
await caption(['Eu vou viajar para Lisboa semana que vem com meu irmão Bruno', 'Que legal, conta tudo depois Willian',
  'Fala sem nome reconhecido', 'O trabalho anda corrido mas estou gostando bastante do time novo Bruno', 'e ainda estou fal'], SA);
check('caption forwarded to the phone', await G(() => window.__glasses.fromApp.some(m => m.type === 'cap' && m.t.includes('Lisboa'))));
check('Bruno recognized by voice becomes a person', await G(() => window.SocialMemory.db().people.some(p => p.name === 'Bruno' && p.voice && p.heard.length === 2)));
check('your own voice is not listed', await G(() => !window.SocialMemory.db().people.some(p => p.name === 'Willian')));
check('glasses list updated with Bruno', await has('Bruno') && await has('Ana'), await all());
check('voice people listed first', (await texts()).indexOf('Bruno') < (await texts()).indexOf('Ana'));
check('diagnostics shows the raw caption', (await page.textContent('#d-raw')).includes('Lisboa') && (await page.textContent('#d-parsed')).includes('Bruno'));
const cap1 = await G(() => window.__glasses.fromApp.filter(m => m.type === 'cap').length);
await tick(80); await settle();
check('unchanged captions are not re-sent', await G(() => window.__glasses.fromApp.filter(m => m.type === 'cap').length) === cap1);
await shot('01-who');

// Days later: that conversation is in the past.
await G(() => { const D = 86400000, b = window.SocialMemory.db().people.find(p => p.name === 'Bruno'); b.heard.forEach(h => { h.at -= 5 * D; }); b.meetings = [Date.now() - 5 * D]; window.SocialMemory.state.session = 'new'; });
await G(() => window.__glasses.boot()); await settle();
check('re-open asks who again', await has('Com quem você vai se reunir?'));
await ev(0);                // Bruno (row 0)
await ev(1); await ev(0);   // wrap to Começar
await settle();
check('deck for Bruno', await has('Bruno') && !(await has('Com quem')), await all());
let d = await lastDeck();
check('what Bruno said last time, as a follow-up', vals(d).includes('Há 5 dias, Bruno disse: "Eu vou viajar para Lisboa semana que vem com meu irmão". Pergunte como foi!'), JSON.stringify(vals(d)));
check('other thing he said', vals(d).some(v => v.startsWith('Da última vez (há 5 dias), Bruno comentou: "O trabalho anda corrido')));
check('Mira highlight mentioning Bruno', vals(d).some(v => v.startsWith('Destaque há 4 semanas: "Bruno recomendou o livro Sapiens')), JSON.stringify(vals(d)));
check('unrelated notes ignored', !vals(d).some(v => v.includes('compras')));
check('deck fits the bridge limit', new TextEncoder().encode(JSON.stringify(d)).length < 3500);
await shot('02-reminder');

// Ana starts talking: Mira recognizes her voice and her reminders join the deck.
await ev(2);
const before = await texts();
await caption(['Oi gente, desculpa o atraso Ana', 'ao vivo'], '00f0b2c8ab010000');
d = await lastDeck();
check('Ana joins automatically', await has('Bruno e Ana'), await all());
check('status says Mira recognized Ana', await has('Mira reconheceu a voz de Ana'));
check('current card kept', (await texts()).some(t => t.startsWith('2/')), before.join('|'));
check('Ana: birthday card', vals(d).some(v => /aniversário de Ana/.test(v)));
check('Ana: Mira note sentence with her name', vals(d).includes('Você anotou há 10 dias: "A Ana contou que está procurando apartamento em Pinheiros"'), JSON.stringify(vals(d)));
check('Ana: note kept in the app', vals(d).includes('Pergunte a Ana se ela conseguiu o apartamento novo.'));
check('Ana marked as recognized by voice', await G(() => window.SocialMemory.db().people.find(p => p.id === 'pa').voice === true));
await shot('03-joined');

// Voice note for Bruno goes to Mira's notes.
for (let i = 0; i < 20 && !(await has('Guardar uma lembrança sobre Bruno')); i++) await ev(2);
check('Anotar card for Bruno', await has('Guardar uma lembrança sobre Bruno'), await all());
await ev(0); await page.waitForTimeout(50); await settle();
check('tap starts capture + dictation', await G(() => window.__glasses.mic.starts === 1 && window.__glasses.mic.dict === 1));
await G(() => window.__glasses.__emit({ type: 'dictation', text: 'ele vai correr a maratona do Rio em junho', final: false, captureID: window.SocialMemory.state.captureID }));
await settle();
check('live transcript on glasses', await has('maratona'));
await shot('04-recording');
await ev(0); await page.waitForTimeout(80); await settle();
check('note saved in Mira notes', await G(() => window.__glasses.saved && window.__glasses.saved.text === 'Sobre Bruno\nele vai correr a maratona do Rio em junho'));
check('saved confirmation on glasses', await has('Lembrança salva para Bruno nas notas do Mira'), await all());

// Hold: back to "who".
await hold(); await settle();
check('hold returns to who are you meeting', await has('Com quem você vai se reunir?'));

// Phone person page.
await page.click('[data-open="pa"]'); await page.waitForTimeout(50);
check('phone shows what Mira heard from Ana', (await page.textContent('#p-heard')).includes('desculpa o atraso'));
check('phone shows Mira notes citing Ana', (await page.textContent('#p-memos')).includes('Pinheiros'));
await page.setViewportSize({ width: 390, height: 2400 });
await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true });
await page.setViewportSize({ width: 390, height: 844 });

// Disconnect.
await G(() => { window.__glasses.ble = false; }); await tick(60);
check('no-phone status on glasses', await has('sem iPhone'));
await G(() => { window.__glasses.ble = true; }); await tick(60);

// Wipe: nobody recognized yet -> explain how people appear.
await page.click('#wipe'); await settle();
check('empty list explains voice recognition', await has('Ainda não reconheci ninguém pela voz'), await all());
await shot('05-empty');
check('no network calls (no AI API)', await G(() => window.__glasses.fetches === 0));
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
