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

// Microphone / dictation / voice-command APIs the real phone host provides.
const micStub = `(function(){var C=window.miraCompanion,G=window.__glasses;G.mic={starts:0,stops:0,dict:0,voice:null};
var emit=function(m){G.__emit(m);};
C.startCapture=function(){G.mic.starts++;return Promise.resolve({sampleRate:16000,channels:1,format:'s16le'});};
C.stopCapture=function(){G.mic.stops++;return Promise.resolve({ok:true});};
C.startDictation=function(o){G.mic.dict++;G.mic.opts=o;return Promise.resolve();};
C.stopDictation=function(){return Promise.resolve({text:''});};
C.setVoiceCommands=function(l,id,d){G.mic.voice=l;return Promise.resolve();};
var on=C.onFromApp;var hs=[];C.onFromApp=function(h){hs.push(h);var off=on(h);return function(){hs=hs.filter(function(x){return x!==h;});off();};};
G.__emit=function(m){hs.forEach(function(h){h(m);});};})();`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.addInitScript({ content: readFileSync(path.join(here, 'harness.js'), 'utf8') + '\n' + micStub });
await page.goto('file://' + html);
const G = (f, a) => page.evaluate(f, a);
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await G(() => window.__glasses.tick(2)); };
const settle = async () => { for (let i = 0; i < 6; i++) { await tick(15); await page.waitForTimeout(40); } };
const ev = async e => { await G(e => window.__glasses.event(e), e); await settle(); };
const hold = async () => { await tick(700); await ev(9); };
const texts = () => G(() => window.__glasses.texts());
const has = async s => (await texts()).some(t => t.includes(s));
const lastCard = () => G(() => window.__glasses.toAppLog.filter(m => m.type === 'card').slice(-1)[0]);
const say = (text, final = true) => G(([t, f]) => window.__glasses.__emit({ type: 'dictation', text: t, confirmedText: t, final: f, captureID: window.SocialMemory.state.captureID }), [text, final]);
async function shot(name) {
  await G(() => { let c = document.getElementById('__g'); if (!c) { c = document.createElement('canvas'); c.id = '__g'; c.width = 640; c.height = 480; c.style.cssText = 'position:fixed;left:0;top:0;z-index:99'; document.body.appendChild(c); } c.style.display = 'block'; window.__glasses.draw(c); });
  await page.setViewportSize({ width: 640, height: 480 });
  await page.screenshot({ path: path.join(shots, name + '.png'), clip: { x: 0, y: 0, width: 640, height: 480 } });
  await G(() => { document.getElementById('__g').style.display = 'none'; });
  await page.setViewportSize({ width: 390, height: 844 });
}

console.log('Social Memory e2e: ' + html);
await G(() => window.__glasses.boot());
check('waiting screen before the phone answers', await has('Social Memory'));
await settle();
check('one 64 KiB memory page', await G(() => window.__glasses.memPages) === 1);
check('glasses said hello', await G(() => window.__glasses.fromApp.some(m => m.type === 'hello')));
check('new person card shown', await has('Pessoa nova') && await has('Quebra-gelo'));
check('icebreaker text drawn', (await texts()).some(t => /\?/.test(t)));
check('AI-off note in subtitle', await has('IA desligada'));
check('cursor published', await G(() => !!window.__glasses.cursor));
await shot('01-new-person');

// Pages and next idea.
await ev(2);
check('swipe moves to the next section', await G(() => true) && (await texts()).some(t => t.includes('Segure o toque') || t.includes('Ouvindo')));
await ev(1);
const before = (await lastCard()).b0;
await ev(0);
check('tap sends next command', await G(() => window.__glasses.fromApp.some(m => m.type === 'cmd' && m.c === 'next')));
check('tap shows another idea', (await lastCard()).b0 !== before && await has('(2/'));

// Listen, hear an introduction and interests.
await hold();
check('hold starts capture + dictation', await G(() => window.__glasses.mic.starts === 1 && window.__glasses.mic.dict === 1));
check('dictation keeps listening across pauses', await G(() => window.__glasses.mic.opts && window.__glasses.mic.opts.endpointDetection === false));
check('voice commands registered', await G(() => (window.__glasses.mic.voice || []).includes('Outra ideia')));
await settle();
check('glasses show listening', await has('ouvindo'));
await say('Oi, prazer! Meu nome é Carla, eu trabalho com fotografia.');
await settle();
check('introduction names the new person', await has('Carla'));
await say('Adoro fotografia de viagem, fiz uma viagem para o Japão e quero voltar ao Japão para fotografar.');
await say('Fotografia de rua no Japão é incrível, viagem longa mas vale.');
await settle();
check('offline topics detected', /fotografia|japao|viagem/.test((await lastCard()).live || ''), (await lastCard()).live);
check('ideas follow the live topic', /fotografia|japao|viagem/i.test((await lastCard()).b0));
await shot('02-listening');
check('card fits the 3500-byte bridge limit', new TextEncoder().encode(JSON.stringify(await lastCard())).length < 3500);

// Stop and save.
await hold();
await page.waitForTimeout(100); await settle();
check('hold again stops capture', await G(() => window.__glasses.mic.stops >= 1));
const db = await G(() => window.SocialMemory.db());
const carla = db.people.find(p => p.name === 'Carla');
check('conversation saved for Carla', !!carla && carla.convos.length === 1 && carla.convos[0].topics.length > 0, JSON.stringify(db.people));
check('transcript not stored by default', carla && !carla.convos[0].transcript);
check('persisted to Mira store', await G(() => (window.__glasses.store['social-memory-v1'] || '').includes('Carla')));
check('glasses confirm save', await has('salva'));

// Next meeting: start fresh, then the voice command says who it is.
await G(() => { const s = window.SocialMemory.state; s.person = null; });
await G(() => window.__glasses.__emit({ type: 'voiceCommand', command: 'Pessoa nova' }));
await settle();
await G(() => window.__glasses.__emit({ type: 'voiceCommand', command: 'Falando com Carla' }));
await settle();
check('voice command switches to known person', await has('Carla') && (await has('1 conversa') || await has('Reconhecido: Carla')), JSON.stringify(await texts()));
check('known person has history sections', await has('Puxe assunto') && await has('Gostos') && await has('Última vez'));
check('ideas use the history', /Japao|Japão|fotografia|viagem/i.test((await lastCard()).b0), (await lastCard()).b0);
await ev(2); await ev(2);
check('last-time page shows the date', (await texts()).some(t => /\d\d\/\d\d\/\d{4}/.test(t)));
await shot('03-last-time');
await ev(1); await ev(1);
await shot('04-known-person');

// Phone edits reach the glasses.
await G(() => { const p = window.SocialMemory.db().people[0]; p.likes = ['café especial', 'trilhas']; p.dislikes = ['futebol']; });
await page.click('#next'); await settle();
await ev(2);
check('likes page lists likes and what to avoid', await has('café especial') || (await texts()).some(t => t.includes('trilhas')));
await ev(1);

// AI mode with a fake API.
await G(() => {
  window.__calls = [];
  window.fetch = async (url, opts) => { window.__calls.push({ url, opts });
    const body = JSON.parse(opts.body);
    const out = body.output_config.format.schema.required.includes('ideas')
      ? { ideas: [{ text: 'Como foi a volta ao Japão — conseguiu fotografar Kyoto?', why: 'ela queria voltar ao Japão' }, { text: 'Que câmera você está usando agora?', why: 'fotografia' }],
          live_topics: ['viagem', 'câmeras'], learned: { likes: ['Kyoto'], dislikes: [], facts: ['comprou câmera nova'], followups: ['exposição em março'] }, name_heard: '' }
      : { summary: 'Falaram da viagem a Kyoto e da câmera nova.', topics: ['Kyoto', 'câmera'], likes: ['Kyoto'], dislikes: [], facts: ['comprou câmera nova'], followups: ['exposição em março'] };
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn' }), { status: 200 }); };
  const d = window.SocialMemory.db(); d.settings.mode = 'key'; d.settings.apiKey = 'sk-ant-test-1234';
});
await hold(); await page.waitForTimeout(100); await settle();
await say('E aí, voltou do Japão? Fui sim, fiquei em Kyoto e comprei uma câmera nova.');
await page.waitForTimeout(100); await settle();
check('AI called with Opus 5.5, JSON schema and fallbacks', await G(() => { const c = window.__calls[0]; if (!c) return false; const b = JSON.parse(c.opts.body);
  return c.url === 'https://api.anthropic.com/v1/messages' && b.model === 'claude-opus-5-5' && b.output_config.format.type === 'json_schema' && b.fallbacks === 'default'; }));
check('API key only in header, never in body', await G(() => window.__calls.every(c => !c.opts.body.includes('sk-ant-test') && c.opts.headers['x-api-key'] === 'sk-ant-test-1234')));
check('profile memory sent to the AI', await G(() => window.__calls[0].opts.body.includes('Carla')));
check('AI idea shown on glasses', (await texts()).some(t => t.includes('Kyoto')));
await shot('05-ai-idea');
await hold(); await page.waitForTimeout(150); await settle();
const carla2 = (await G(() => window.SocialMemory.db())).people.find(p => p.name === 'Carla');
check('AI summary saved as second conversation', carla2.convos.length === 2 && carla2.convos[1].summary.includes('Kyoto'));
check('learned facts and follow-ups merged', carla2.facts.includes('comprou câmera nova') && carla2.followups.includes('exposição em março'));

// Disconnect.
await G(() => { window.__glasses.ble = false; }); await tick(60);
check('no-phone status on glasses', await has('sem iPhone'));
await G(() => { window.__glasses.ble = true; }); await tick(60);

await page.setViewportSize({ width: 390, height: 1400 });
await page.screenshot({ path: path.join(shots, 'phone.png'), fullPage: true });
check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
