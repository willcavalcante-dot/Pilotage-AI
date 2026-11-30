/* Social Memory companion: people, listening, AI and the glasses card.
 * Talks to the glasses only through the documented miraCompanion bridge. */
(function () {
  'use strict';
  var B = window.SMBrain, MC = window.miraCompanion, KEY = 'social-memory-v1';
  var DB = { people: [], settings: { mode: 'off', apiKey: '', myName: '', ctx: 'geral', keepTranscript: false } };
  // Live session (not persisted until saved).
  var S = { person: null, isNew: true, ctx: 'geral', listening: false, starting: false, transcript: '', base: '', lastText: '',
    liveTopics: [], learned: { likes: [], dislikes: [], facts: [], followups: [] }, ideas: [], ideaIdx: 0, message: '',
    aiBusy: false, aiAt: 0, aiLen: 0, aiError: '', rev: 0, captureID: '', focus: null, saving: false };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function parse(v) { if (v == null) return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return null; } }

  // ---------- storage ----------
  function load() {
    var p = MC && MC.storeGet ? Promise.resolve().then(function () { return MC.storeGet(KEY); }) : Promise.resolve(window.localStorage ? localStorage.getItem(KEY) : null);
    return p.then(parse).catch(function () { return null; });
  }
  function save() {
    var v = JSON.stringify(DB);
    try { if (MC && MC.storeSet) Promise.resolve(MC.storeSet(KEY, v)).catch(function () {}); else if (window.localStorage) localStorage.setItem(KEY, v); } catch (e) {}
  }
  function aiReady() { return DB.settings.mode === 'key' && /^sk-ant-/.test(DB.settings.apiKey || ''); }

  // ---------- glasses card ----------
  var pushTimer = null;
  function pushCard(immediate) {
    if (!MC || !MC.setSnapshotForApp) return;
    if (pushTimer) clearTimeout(pushTimer);
    var go = function () {
      pushTimer = null; S.rev++;
      var card = B.buildCard({ person: S.person, ctx: S.ctx, listening: S.listening, ideas: S.ideas, ideaIdx: S.ideaIdx, liveTopics: S.liveTopics,
        learned: S.learned, message: S.message, ai: aiReady(), rev: S.rev, focus: S.focus });
      S.focus = null;
      try { Promise.resolve(MC.setSnapshotForApp(card)).catch(function () {}); } catch (e) {}
    };
    if (immediate) go(); else pushTimer = setTimeout(go, 120);
  }
  function update() { render(); pushCard(); }
  function flash(msg, ms) {
    S.message = msg; update();
    setTimeout(function () { if (S.message === msg) { S.message = ''; update(); } }, ms || 6000);
  }

  // ---------- who is here ----------
  function startWith(person, isNew) {
    if (S.listening && S.person && person && S.person.id === person.id) return;
    S.person = person; S.isNew = !!isNew; S.ideaIdx = 0; S.liveTopics = []; S.message = '';
    S.learned = { likes: [], dislikes: [], facts: [], followups: [] };
    S.ideas = B.offlineIdeas(person, S.ctx, []);
    S.focus = 0;
    update(); registerVoice();
    if (aiReady()) askAI(true);
  }
  function startNew(name) { startWith(B.newPerson(name || ''), true); }
  /* Single entry point for "this is who is talking". Today it is fed by the phone
   * picker, voice commands ("Falando com Ana") and introductions heard in the
   * transcript. If Mira exposes its speaker identity to SDK apps, call
   * window.SocialMemory.identify({name}) from that event. */
  function identify(who) {
    var name = String(who && (who.name || who) || '').trim();
    if (!name || (DB.settings.myName && B.norm(name) === B.norm(DB.settings.myName))) return false;
    var found = B.findPerson(DB.people, name);
    if (found) { if (!S.person || S.person.id !== found.id) { carryOver(found); flash('Reconhecido: ' + found.name, 5000); } return true; }
    if (S.person && S.isNew && !S.person.name) { S.person.name = name; flash('Nome ouvido: ' + name + ' (confirme no iPhone)', 7000); return true; }
    return false;
  }
  /* Switching mid-conversation keeps what was heard so far for the new person. */
  function carryOver(person) {
    var learned = S.learned, topics = S.liveTopics;
    startWith(person, false);
    S.learned = learned; S.liveTopics = topics;
  }

  // ---------- listening ----------
  function registerVoice() {
    if (!MC || !MC.setVoiceCommands || !S.listening) return;
    var people = DB.people.slice().sort(function (a, b) { return lastAt(b) - lastAt(a); }).slice(0, 13);
    var labels = ['Outra ideia', 'Pessoa nova', 'Salvar conversa'], desc = {
      'Outra ideia': 'Show the next conversation idea on the glasses.',
      'Pessoa nova': 'Start a profile for someone the user has not met before.',
      'Salvar conversa': 'Stop listening and save this conversation.' };
    people.forEach(function (p) { if (!p.name) return; var l = 'Falando com ' + p.name; labels.push(l); desc[l] = 'The user is now talking with ' + p.name + '.'; });
    try { Promise.resolve(MC.setVoiceCommands(labels.slice(0, 16), 'social-' + (S.person ? S.person.id : 'none'), desc)).catch(function () {}); } catch (e) {}
  }
  function lastAt(p) { var c = p.convos || []; return c.length ? c[c.length - 1].at : (p.created || 0); }
  function startListening() {
    if (S.listening || S.starting || !MC) return;
    if (!S.person) startNew('');
    S.starting = true; S.transcript = ''; S.base = ''; S.lastText = ''; S.aiLen = 0;
    S.captureID = 'sm-' + Date.now();
    flash('Iniciando microfone...', 4000);
    Promise.resolve().then(function () { return MC.startCapture(); })
      .then(function () { S.listening = true; registerVoice(); return MC.startDictation ? MC.startDictation({ endpointDetection: false, captureID: S.captureID }) : null; })
      .then(function () { S.starting = false; S.message = ''; update(); if (aiReady()) askAI(true); })
      .catch(function (e) { S.starting = false; S.listening = false; flash('Microfone indisponível: ' + (e && e.message || e), 8000); });
  }
  function stopListening(saveIt) {
    if (!S.listening && !S.starting) { if (saveIt) finishConversation(); return; }
    S.listening = false;
    var p = Promise.resolve();
    if (MC && MC.stopDictation) p = p.then(function () { return MC.stopDictation(); }).then(function (r) { if (r && r.text) onText(r.text, true); }).catch(function () {});
    if (MC && MC.stopCapture) p = p.then(function () { return MC.stopCapture(); }).catch(function () {});
    return p.then(function () { update(); if (saveIt) return finishConversation(); });
  }
  /* Dictation text restarts after an endpoint; keep the earlier text as base. */
  function onText(text, final) {
    text = String(text || '').trim(); if (!text) return;
    var nt = B.norm(text), nb = B.norm(S.base);
    if (nb && (nb.slice(-nt.length) === nt)) { if (final) S.lastText = ''; return; } // already committed
    // A new utterance that did not start with the previous partial: keep that partial.
    if (S.lastText && B.norm(text).indexOf(B.norm(S.lastText).slice(0, 15)) !== 0 && text.length < S.lastText.length) {
      S.base += (S.base ? ' ' : '') + S.lastText; nb = B.norm(S.base);
    }
    // Some hosts send the whole session text cumulatively; others one utterance at a time.
    var cur = nb && nt.indexOf(nb.slice(0, 40)) === 0 ? text : (S.base ? S.base + ' ' : '') + text;
    if (final) { S.base = cur; S.lastText = ''; } else S.lastText = text;
    S.transcript = cur.trim();
    B.detectNames(S.transcript.slice(-400)).forEach(function (n) { identify(n); });
    if (!aiReady()) {
      var t = B.offlineTopics(S.transcript, 4);
      if (t.join() !== S.liveTopics.join()) { S.liveTopics = t; S.ideas = B.offlineIdeas(S.person, S.ctx, t); S.ideaIdx = 0; pushCard(); }
    }
    renderLive();
  }

  // ---------- AI ----------
  function timeout(ms) { var c = new AbortController(); setTimeout(function () { c.abort(); }, ms); return c.signal; }
  function callClaude(body, ms) {
    return fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: timeout(ms || 45000),
      headers: { 'content-type': 'application/json', 'x-api-key': DB.settings.apiKey, 'anthropic-version': '2023-06-01',
        'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status); return j; }); })
      .then(B.parseMessage);
  }
  function errText(e) {
    var m = e && e.name === 'AbortError' ? 'tempo esgotado' : String(e && e.message || e);
    if (/Failed to fetch|Load failed|NetworkError/i.test(m)) m += ' (sem internet ou chamada bloqueada)';
    else if (/credit|billing|balance/i.test(m)) m += ' (adicione créditos no console da Anthropic)';
    else if (/authentication|x-api-key|401/i.test(m)) m += ' (chave inválida)';
    return m;
  }
  function askAI(force) {
    if (!aiReady() || S.aiBusy) return;
    if (!force && (S.transcript.length - S.aiLen < 150 || Date.now() - S.aiAt < 25000)) return;
    S.aiBusy = true; S.aiAt = Date.now(); S.aiLen = S.transcript.length;
    var person = S.person, sent = S.transcript;
    callClaude(B.liveRequest(person, sent, S.ctx, DB.settings.myName))
      .then(function (raw) {
        var r = B.cleanLive(raw); S.aiBusy = false; S.aiError = '';
        if (person !== S.person) return;
        if (r.ideas.length) { S.ideas = r.ideas; S.ideaIdx = 0; }
        if (r.live_topics.length) S.liveTopics = r.live_topics;
        ['likes', 'dislikes', 'facts', 'followups'].forEach(function (k) { S.learned[k] = B.uniqPush(S.learned[k], r.learned[k], 12); });
        if (r.name_heard) identify(r.name_heard);
        update();
      }, function (e) { S.aiBusy = false; S.aiError = errText(e); render(); });
  }
  function nextIdea() {
    if (S.ideaIdx + 1 < S.ideas.length) S.ideaIdx++;
    else if (aiReady() && !S.aiBusy) { S.ideaIdx = 0; askAI(true); }
    else S.ideaIdx = 0;
    S.focus = 0; update();
  }

  // ---------- save ----------
  function finishConversation() {
    var person = S.person; if (!person || S.saving) return Promise.resolve();
    var text = S.transcript, hadAnything = text.length > 20 || ['likes', 'dislikes', 'facts', 'followups'].some(function (k) { return S.learned[k].length; });
    if (!hadAnything) { flash('Nada ouvido: conversa não salva', 5000); return Promise.resolve(); }
    S.saving = true; flash('Salvando conversa...', 30000);
    var offline = function () { return { summary: '', topics: S.liveTopics.length ? S.liveTopics : B.offlineTopics(text, 4), likes: [], dislikes: [], facts: [], followups: [] }; };
    var p = aiReady() && text.length > 20 ? callClaude(B.summaryRequest(person, text, DB.settings.myName), 60000).then(B.cleanSummary).catch(function (e) { S.aiError = errText(e); return offline(); }) : Promise.resolve(offline());
    return p.then(function (sum) {
      if (!person.name) person.name = 'Sem nome (' + B.shortDate(Date.now()).slice(0, 5) + ')';
      B.mergeLearned(person, S.learned);
      B.mergeLearned(person, { likes: sum.likes, dislikes: sum.dislikes, facts: sum.facts, followups: [] });
      // Follow-ups are replaced: the old ones were either asked now or carried over by the AI.
      if (sum.followups.length) person.followups = B.uniqPush([], sum.followups.concat(S.learned.followups), 10);
      var convo = { at: Date.now(), topics: sum.topics, summary: sum.summary, ctx: S.ctx };
      if (DB.settings.keepTranscript) convo.transcript = text.slice(-20000);
      person.convos = (person.convos || []).concat([convo]).slice(-50);
      if (!DB.people.some(function (x) { return x.id === person.id; })) DB.people.push(person);
      save(); S.isNew = false; S.saving = false; S.transcript = ''; S.base = ''; S.lastText = '';
      S.learned = { likes: [], dislikes: [], facts: [], followups: [] };
      S.ideas = B.offlineIdeas(person, S.ctx, []); S.ideaIdx = 0;
      flash('Conversa salva com ' + person.name, 6000);
    });
  }

  // ---------- glasses / voice events ----------
  function onFromApp(m) {
    if (!m) return;
    if (m.type === 'hello') { if (!S.person && DB.people.length === 0) startNew(''); pushCard(true); }
    else if (m.type === 'cmd' && m.c === 'next') nextIdea();
    else if (m.type === 'cmd' && m.c === 'listen') { if (S.listening || S.starting) stopListening(true); else startListening(); }
    else if (m.type === 'dictation') { if (!m.captureID || m.captureID === S.captureID) onText(m.text || m.confirmedText, !!m.final); }
    else if (m.type === 'voiceCommand') {
      var c = String(m.command || '');
      if (c === 'Outra ideia') nextIdea();
      else if (c === 'Pessoa nova') { var keep = S.listening; startNew(''); if (keep) registerVoice(); }
      else if (c === 'Salvar conversa') stopListening(true);
      else if (c.indexOf('Falando com ') === 0) identify(c.slice(12));
    }
  }

  // ---------- phone UI ----------
  var editing = null;
  function list(v) { return String(v || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }
  function render() {
    $('status').textContent = !MC ? 'Prévia no navegador: sem óculos.' : S.listening ? 'Ouvindo a conversa' + (S.person && S.person.name ? ' com ' + S.person.name : '') + '.' :
      S.person ? 'Pronto. Segure o toque nos óculos para ouvir.' : 'Escolha com quem você está falando.';
    $('ai-note').textContent = aiReady() ? (S.aiBusy ? 'IA pensando...' : S.aiError ? 'IA: ' + S.aiError : 'IA ligada.') : 'IA desligada: ideias e assuntos usam regras simples no iPhone.';
    var p = S.person;
    $('now').innerHTML = p ? '<b>' + esc(p.name || 'Pessoa nova') + '</b> ' + (S.isNew ? '<span class="tag">nova</span>' : '') +
      (S.isNew ? ' <input id="new-name" placeholder="Nome" value="' + esc(p.name) + '">' : '') +
      '<div class="muted">' + esc(S.message) + '</div>' +
      '<ol>' + S.ideas.map(function (i, k) { return '<li' + (k === S.ideaIdx ? ' class="cur"' : '') + '>' + esc(i.text) + (i.why ? ' <small class="muted">— ' + esc(i.why) + '</small>' : '') + '</li>'; }).join('') + '</ol>'
      : '<span class="muted">Ninguém selecionado.</span>';
    if ($('new-name')) $('new-name').onchange = function () { S.person.name = this.value.trim(); update(); };
    $('listen').textContent = S.listening ? 'Parar e salvar' : 'Ouvir conversa';
    $('listen').disabled = !p && !MC;
    renderLive();
    var q = B.norm($('search').value);
    var people = DB.people.filter(function (x) { return !q || B.norm(x.name).indexOf(q) >= 0 || (x.aliases || []).some(function (a) { return B.norm(a).indexOf(q) >= 0; }); })
      .sort(function (a, b) { return lastAt(b) - lastAt(a); });
    $('people').innerHTML = people.length ? people.map(function (x) {
      var c = x.convos || [];
      return '<li><button class="link" data-talk="' + x.id + '">' + esc(x.name || '(sem nome)') + '</button> <small class="muted">' +
        (c.length ? c.length + ' conv. · ' + B.relTime(c[c.length - 1].at) : 'sem conversas') + '</small> <button class="small" data-edit="' + x.id + '">Editar</button></li>';
    }).join('') : '<li class="muted">Nenhuma pessoa salva ainda.</li>';
    $('mode').value = DB.settings.mode; $('key-row').hidden = DB.settings.mode !== 'key';
    $('key').value = DB.settings.apiKey ? '••••••••' + DB.settings.apiKey.slice(-4) : '';
    $('my-name').value = DB.settings.myName || ''; $('ctx').value = S.ctx; $('keep').checked = !!DB.settings.keepTranscript;
    renderEditor();
  }
  function renderLive() {
    var l = S.learned, bits = [];
    if (S.liveTopics.length) bits.push('<b>Assuntos:</b> ' + esc(S.liveTopics.join(', ')));
    ['likes', 'dislikes', 'facts', 'followups'].forEach(function (k, i) { if (l[k].length) bits.push('<b>' + ['Gosta', 'Não curte', 'Fatos', 'Perguntar depois'][i] + ':</b> ' + esc(l[k].join('; '))); });
    $('live').innerHTML = (bits.join('<br>') || '<span class="muted">Nada ainda.</span>') +
      (S.transcript ? '<details><summary>Transcrição (' + S.transcript.length + ' caracteres, não é salva' + (DB.settings.keepTranscript ? ' — exceto se ativado' : '') + ')</summary><p class="muted">' + esc(S.transcript.slice(-1500)) + '</p></details>' : '');
  }
  function renderEditor() {
    var box = $('editor');
    if (!editing) { box.hidden = true; return; }
    box.hidden = false;
    var p = editing;
    $('e-name').value = p.name || ''; $('e-aliases').value = (p.aliases || []).join('\n');
    $('e-likes').value = (p.likes || []).join('\n'); $('e-dislikes').value = (p.dislikes || []).join('\n');
    $('e-facts').value = (p.facts || []).join('\n'); $('e-followups').value = (p.followups || []).join('\n');
    $('e-history').innerHTML = (p.convos || []).slice().reverse().map(function (c) {
      return '<li><b>' + B.shortDate(c.at) + '</b> ' + esc(c.summary || '') + (c.topics && c.topics.length ? ' <small class="muted">[' + esc(c.topics.join(', ')) + ']</small>' : '') + '</li>';
    }).join('') || '<li class="muted">Sem conversas.</li>';
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (t.dataset && t.dataset.talk) { var p = DB.people.find(function (x) { return x.id === t.dataset.talk; }); if (p) startWith(p, false); }
    if (t.dataset && t.dataset.edit) { editing = DB.people.find(function (x) { return x.id === t.dataset.edit; }) || null; renderEditor(); $('editor').scrollIntoView && $('editor').scrollIntoView(); }
  });
  $('search').oninput = render;
  $('new-person').onclick = function () { startNew($('new-person-name').value); $('new-person-name').value = ''; };
  $('listen').onclick = function () { if (S.listening || S.starting) stopListening(true); else startListening(); };
  $('next').onclick = nextIdea;
  $('save-convo').onclick = function () { stopListening(true); };
  $('ctx').onchange = function () { S.ctx = DB.settings.ctx = this.value; save(); if (!S.liveTopics.length) { S.ideas = B.offlineIdeas(S.person, S.ctx, []); S.ideaIdx = 0; } update(); if (aiReady() && S.person) askAI(true); };
  $('e-save').onclick = function () {
    var p = editing; if (!p) return;
    p.name = $('e-name').value.trim() || p.name; p.aliases = list($('e-aliases').value);
    p.likes = list($('e-likes').value); p.dislikes = list($('e-dislikes').value); p.facts = list($('e-facts').value); p.followups = list($('e-followups').value);
    save(); editing = null; update();
  };
  $('e-cancel').onclick = function () { editing = null; renderEditor(); };
  $('e-delete').onclick = function () {
    var p = editing; if (!p || !window.confirm('Apagar ' + (p.name || 'esta pessoa') + ' e todo o histórico?')) return;
    DB.people = DB.people.filter(function (x) { return x.id !== p.id; });
    if (S.person && S.person.id === p.id) S.person = null;
    save(); editing = null; update();
  };
  // Settings
  function msg(text, ok) { var el = $('key-msg'); el.textContent = text; el.className = ok ? 'ok' : 'bad'; }
  function setKey(v) {
    v = String(v || '').replace(/\s+/g, '');
    if (!v || v.indexOf('•') >= 0) return;
    if (!/^sk-ant-/.test(v)) { msg('A chave deve começar com sk-ant-.', false); return; }
    DB.settings.apiKey = v; save(); render(); pushCard();
    msg('Chave salva neste iPhone (termina em ' + v.slice(-4) + ').', true);
  }
  $('mode').onchange = function () { DB.settings.mode = this.value; save(); update(); };
  $('key').onchange = function () { setKey(this.value); };
  $('save-key').onclick = function () { setKey($('key').value); };
  $('forget').onclick = function () { DB.settings.apiKey = ''; save(); update(); msg('Chave apagada deste iPhone.', true); };
  $('test').onclick = function () {
    if (!aiReady()) { msg('Salve uma chave sk-ant- primeiro.', false); return; }
    msg('Testando...', true);
    callClaude(B.liveRequest(null, 'Oi, tudo bem? Eu me chamo Carla, trabalho com fotografia.', 'evento', DB.settings.myName))
      .then(function (r) { r = B.cleanLive(r); msg('IA funcionando ✓ ' + (r.ideas[0] ? '— ex.: "' + r.ideas[0].text + '"' : ''), true); }, function (e) { msg('Falhou: ' + errText(e), false); });
  };
  if (MC && typeof MC.bindPasteButton === 'function') {
    $('paste').hidden = false;
    try { MC.bindPasteButton($('paste'), function (text) { setKey(text); }); } catch (e) { $('paste').hidden = true; }
  }
  $('my-name').onchange = function () { DB.settings.myName = this.value.trim(); save(); };
  $('keep').onchange = function () { DB.settings.keepTranscript = this.checked; save(); };
  $('export').onclick = function () {
    var data = JSON.stringify({ app: 'social-memory', version: 1, people: DB.people }, null, 1);
    $('backup').value = data; $('backup').hidden = false; $('backup').select();
  };
  $('import').onclick = function () {
    var d = parse($('backup').value); $('backup').hidden = false;
    if (!d || !Array.isArray(d.people)) { window.alert('Cole um backup JSON válido no campo e toque Importar de novo.'); return; }
    var added = 0;
    d.people.forEach(function (p) { if (p && p.id && !DB.people.some(function (x) { return x.id === p.id; })) { DB.people.push(Object.assign(B.newPerson(''), p)); added++; } });
    save(); update(); window.alert(added + ' pessoa(s) importada(s).');
  };
  $('wipe').onclick = function () { if (!window.confirm('Apagar todas as pessoas e conversas deste iPhone?')) return; DB.people = []; S.person = null; save(); update(); };

  // ---------- boot ----------
  window.SocialMemory = { identify: identify, state: S, db: function () { return DB; } };
  load().then(function (d) {
    if (d && d.people) DB = { people: d.people, settings: Object.assign(DB.settings, d.settings || {}) };
    S.ctx = DB.settings.ctx || 'geral';
    render();
    if (MC && MC.onFromApp) {
      var off = MC.onFromApp(onFromApp);
      window.addEventListener('pagehide', function () {
        if (typeof off === 'function') off();
        if (S.listening && MC.stopCapture) { try { MC.stopCapture(); } catch (e) {} }
      });
      pushCard(true);
      setInterval(function () { if (S.listening) askAI(false); }, 5000);
    }
  });
})();
