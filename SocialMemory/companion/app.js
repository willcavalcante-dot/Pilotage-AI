/* Social Memory companion: people and memories on the phone; asks "who are you
 * meeting?" on the glasses and sends natural reminder cards. Uses only the
 * documented miraCompanion bridge. */
(function () {
  'use strict';
  var B = window.SMBrain, MC = window.miraCompanion, KEY = 'social-memory-v2', OLD = 'social-memory-v1';
  var DB = { people: [], settings: { mode: 'off', apiKey: '' }, aiCache: {} };
  var S = { view: 'pick', pickRev: 1, pickList: [], meeting: [], cards: [], did: 0, status: '', rec: false, live: '', noteWho: -1,
    captureID: '', noteText: '', aiBusy: false, aiError: '' };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function parse(v) { if (v == null) return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return null; } }

  // ---------- storage ----------
  function get(k) {
    var p = MC && MC.storeGet ? Promise.resolve().then(function () { return MC.storeGet(k); }) : Promise.resolve(window.localStorage ? localStorage.getItem(k) : null);
    return p.then(parse).catch(function () { return null; });
  }
  function save() {
    var v = JSON.stringify(DB);
    try { if (MC && MC.storeSet) Promise.resolve(MC.storeSet(KEY, v)).catch(function () {}); else if (window.localStorage) localStorage.setItem(KEY, v); } catch (e) {}
  }
  function aiReady() { return DB.settings.mode === 'key' && /^sk-ant-/.test(DB.settings.apiKey || ''); }
  function lastSeen(p) { var m = p.meetings || []; return m.length ? m[m.length - 1] : 0; }
  function sorted() { return DB.people.slice().sort(function (a, b) { return lastSeen(b) - lastSeen(a) || (a.name || '').localeCompare(b.name || ''); }); }

  // ---------- glasses ----------
  function send(msg) { if (!MC || !MC.setSnapshotForApp) return; try { Promise.resolve(MC.setSnapshotForApp(msg)).catch(function () {}); } catch (e) {} }
  /* Every time the app opens (hello) the glasses ask who you are meeting. */
  function askWho() {
    S.view = 'pick'; S.pickRev++; S.pickList = sorted().slice(0, 20); stopNote(true);
    send(B.pickMessage(S.pickList, S.pickRev)); render();
  }
  function pushDeck() {
    if (S.view !== 'deck') return;
    send(B.deckMessage({ people: S.meeting, cards: S.cards, did: S.did, status: S.status, live: S.live, rec: S.rec }));
  }
  function flash(msg, ms) { S.status = msg; pushDeck(); render(); setTimeout(function () { if (S.status === msg) { S.status = ''; pushDeck(); render(); } }, ms || 5000); }

  function startMeeting(people) {
    if (!people.length) return;
    S.meeting = people; S.view = 'deck'; S.did++;
    var now = Date.now();
    S.cards = B.interleave(people.map(function (p) { return B.offlineCards(p, now); }), 12 - people.length);
    // Record the meeting at most once per day per person (used for "you last met ...").
    people.forEach(function (p) {
      p.meetings = p.meetings || [];
      var last = p.meetings[p.meetings.length - 1];
      if (!last || new Date(last).toDateString() !== new Date(now).toDateString()) p.pendingMeet = now;
    });
    S.status = ''; pushDeck(); render();
    if (aiReady()) aiDeck(people);
    people.forEach(function (p) { if (p.pendingMeet) { p.meetings.push(p.pendingMeet); delete p.pendingMeet; } });
    save();
  }

  // ---------- AI (optional) ----------
  function timeout(ms) { var c = new AbortController(); setTimeout(function () { c.abort(); }, ms); return c.signal; }
  function callClaude(body) {
    return fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: timeout(60000),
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
  function aiDeck(people) {
    var did = S.did, key = B.deckKey(people), cached = DB.aiCache[key];
    var apply = function (cards) {
      if (did !== S.did || !cards.length) return;
      var actions = people.length;
      S.cards = cards.slice(0, 12 - actions); pushDeck(); render();
    };
    if (cached) { apply(cached); return; }
    S.aiBusy = true; S.aiError = ''; S.status = 'Preparando lembranças...'; pushDeck(); render();
    callClaude(B.deckRequest(people)).then(function (r) {
      var cards = B.cleanDeck(r, people);
      DB.aiCache = {}; DB.aiCache[key] = cards; save();
      S.aiBusy = false; if (did === S.did) S.status = ''; apply(cards);
    }, function (e) { S.aiBusy = false; S.aiError = errText(e); if (did === S.did) flash('IA indisponível: usando suas anotações', 5000); render(); });
  }

  // ---------- voice notes ----------
  function startNote(who) {
    var p = S.meeting[who]; if (!p || S.rec || !MC || !MC.startCapture) return;
    S.noteWho = who; S.noteText = ''; S.live = ''; S.captureID = 'sm-' + Date.now();
    S.rec = true; S.status = ''; pushDeck(); render();
    Promise.resolve().then(function () { return MC.startCapture(); })
      .then(function () { return MC.startDictation ? MC.startDictation({ endpointDetection: false, captureID: S.captureID }) : null; })
      .catch(function (e) { S.rec = false; flash('Microfone indisponível: ' + (e && e.message || e), 7000); });
  }
  function stopNote(cancel) {
    if (!S.rec) return Promise.resolve();
    S.rec = false;
    var who = S.noteWho, p = Promise.resolve();
    if (MC && MC.stopDictation) p = p.then(function () { return MC.stopDictation(); }).then(function (r) { if (r && r.text && r.text.length >= S.noteText.length) S.noteText = r.text; }).catch(function () {});
    if (MC && MC.stopCapture) p = p.then(function () { return MC.stopCapture(); }).catch(function () {});
    return p.then(function () {
      var text = S.noteText.trim(), person = S.meeting[who];
      S.live = '';
      if (cancel || !person) { if (!cancel) flash('Nada gravado', 3000); else { pushDeck(); render(); } return; }
      if (!text) { flash('Não ouvi nada. Tente de novo.', 4000); return; }
      var d = new Date(), iso = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      person.memories.push(B.newMemory('momento', text, iso)); save();
      flash('Lembrança salva para ' + person.name, 5000);
    });
  }
  function onDictation(m) {
    if (!S.rec || (m.captureID && m.captureID !== S.captureID)) return;
    var t = String(m.text || m.confirmedText || '').trim(); if (!t) return;
    // Keep the longest running text; some hosts restart the text after a pause.
    if (S.noteText && t.indexOf(S.noteText.slice(0, 12)) !== 0 && m.final) S.noteText += ' ' + t;
    else if (t.length >= S.noteText.length || m.final) S.noteText = t;
    S.live = S.noteText.slice(-180); pushDeck(); render();
  }

  // ---------- messages from the glasses ----------
  function onFromApp(m) {
    if (!m) return;
    if (m.type === 'hello') askWho();
    else if (m.type === 'start') {
      if (+m.rev !== S.pickRev) { askWho(); return; }
      var idx = String(m.sel || '').split(',').filter(function (x) { return x !== ''; }).map(Number);
      startMeeting(idx.map(function (i) { return S.pickList[i]; }).filter(Boolean));
    }
    else if (m.type === 'back') askWho();
    else if (m.type === 'note') { if (m.act === 'start') startNote(+m.who); else stopNote(m.act === 'cancel'); }
    else if (m.type === 'dictation') onDictation(m);
  }

  // ---------- phone UI ----------
  var open = null; // person being edited
  function render() {
    $('status').textContent = !MC ? 'Prévia no navegador: sem óculos.' : S.view === 'deck' ? 'Nos óculos: lembranças de ' + B.names(S.meeting.map(function (p) { return p.name; })) + '.' : 'Nos óculos: "Com quem você vai se reunir?"';
    $('ai-note').textContent = aiReady() ? (S.aiBusy ? 'IA preparando as lembranças...' : S.aiError ? 'IA: ' + S.aiError : 'IA ligada: as frases são reescritas pela IA.') : 'IA desligada: as frases são montadas a partir das suas anotações.';
    // Who are you meeting (also selectable here).
    var people = sorted();
    $('who').innerHTML = people.length ? people.map(function (p) {
      var on = S.view === 'deck' && S.meeting.indexOf(p) >= 0;
      return '<label class="chk"><input type="checkbox" data-meet="' + p.id + '"' + (on ? ' checked' : '') + '> ' + esc(p.name || '(sem nome)') + '</label>';
    }).join('') : '<p class="muted">Adicione as pessoas abaixo.</p>';
    $('deck').innerHTML = S.view === 'deck' ? S.cards.map(function (c) { return '<li><small class="muted">' + esc((S.meeting.length > 1 ? c.who + ' · ' : '') + c.label) + '</small><br>' + esc(c.text) + '</li>'; }).join('') : '';
    $('end').hidden = S.view !== 'deck';
    $('people').innerHTML = people.length ? people.map(function (p) {
      var ls = lastSeen(p);
      return '<li><button class="link" data-open="' + p.id + '">' + esc(p.name || '(sem nome)') + '</button> <small class="muted">' + (p.memories || []).length + ' lembranças' + (ls ? ' · visto ' + B.relSince(ls) : '') + '</small></li>';
    }).join('') : '<li class="muted">Nenhuma pessoa ainda.</li>';
    $('mode').value = DB.settings.mode; $('key-row').hidden = DB.settings.mode !== 'key';
    $('key').value = DB.settings.apiKey ? '••••••••' + DB.settings.apiKey.slice(-4) : '';
    renderPerson();
  }
  function renderPerson() {
    var box = $('person');
    if (!open) { box.hidden = true; return; }
    box.hidden = false;
    $('p-name').value = open.name || ''; $('p-bday').value = open.birthday || '';
    var mems = (open.memories || []).slice().sort(function (a, b) { return (b.when || '').localeCompare(a.when || '') || b.at - a.at; });
    $('p-mems').innerHTML = mems.map(function (m) {
      return '<li><small class="muted">' + esc(B.KINDS[m.kind] || m.kind) + (m.when ? ' · ' + m.when.split('-').reverse().join('/') : '') + '</small><br>' + esc(m.text) +
        ' <button class="small" data-del="' + m.id + '">apagar</button><br><small class="preview">' + esc((B.phrase(open, m, Date.now()) || {}).text || '') + '</small></li>';
    }).join('') || '<li class="muted">Nenhuma lembrança ainda.</li>';
    $('m-text').placeholder = HINTS[$('m-kind').value];
  }
  var HINTS = { momento: 'ex.: fomos ao show do Coldplay juntos', evento: 'ex.: viajar para Lisboa  (use o verbo: "ia ___ / vai ___")',
    gosto: 'ex.: café especial', perguntar: 'ex.: se ela conseguiu o apartamento novo', nota: 'ex.: tem um cachorro chamado Thor' };
  document.addEventListener('click', function (ev) {
    var d = ev.target.dataset || {};
    if (d.open) { open = DB.people.find(function (p) { return p.id === d.open; }) || null; renderPerson(); if ($('person').scrollIntoView) $('person').scrollIntoView(); }
    if (d.del && open) { open.memories = open.memories.filter(function (m) { return m.id !== d.del; }); save(); render(); }
  });
  document.addEventListener('change', function (ev) {
    if (!ev.target.dataset || !ev.target.dataset.meet) return;
    var chosen = Array.prototype.slice.call(document.querySelectorAll('[data-meet]:checked')).map(function (el) { return DB.people.find(function (p) { return p.id === el.dataset.meet; }); }).filter(Boolean);
    if (chosen.length) startMeeting(chosen); else askWho();
  });
  $('end').onclick = askWho;
  $('add-person').onclick = function () {
    var n = $('new-name').value.trim(); if (!n) { $('new-name').focus(); return; }
    var p = B.newPerson(n); DB.people.push(p); $('new-name').value = ''; open = p; save(); render();
    if (S.view === 'pick') askWho();
  };
  $('m-kind').onchange = renderPerson;
  $('m-add').onclick = function () {
    if (!open) return;
    var t = $('m-text').value.trim(); if (!t) { $('m-text').focus(); return; }
    open.memories.push(B.newMemory($('m-kind').value, t, $('m-when').value)); $('m-text').value = ''; $('m-when').value = ''; save(); render();
  };
  $('p-save').onclick = function () { if (!open) return; open.name = $('p-name').value.trim() || open.name; open.birthday = $('p-bday').value; save(); render(); if (S.view === 'pick') askWho(); };
  $('p-close').onclick = function () { open = null; renderPerson(); };
  $('p-delete').onclick = function () {
    if (!open || !window.confirm('Apagar ' + open.name + ' e todas as lembranças?')) return;
    DB.people = DB.people.filter(function (p) { return p !== open; }); open = null; save(); askWho();
  };
  // Settings
  function msg(text, ok) { var el = $('key-msg'); el.textContent = text; el.className = ok ? 'ok' : 'bad'; }
  function setKey(v) {
    v = String(v || '').replace(/\s+/g, '');
    if (!v || v.indexOf('•') >= 0) return;
    if (!/^sk-ant-/.test(v)) { msg('A chave deve começar com sk-ant-.', false); return; }
    DB.settings.apiKey = v; save(); render(); msg('Chave salva neste iPhone (termina em ' + v.slice(-4) + ').', true);
  }
  $('mode').onchange = function () { DB.settings.mode = this.value; save(); render(); };
  $('key').onchange = function () { setKey(this.value); };
  $('save-key').onclick = function () { setKey($('key').value); };
  $('forget').onclick = function () { DB.settings.apiKey = ''; save(); render(); msg('Chave apagada deste iPhone.', true); };
  $('test').onclick = function () {
    if (!aiReady()) { msg('Salve uma chave sk-ant- primeiro.', false); return; }
    msg('Testando...', true);
    var demo = B.newPerson('Carla'); demo.memories = [B.newMemory('evento', 'viajar para o Japão', new Date(Date.now() - 12 * 86400000).toISOString().slice(0, 10))];
    callClaude(B.deckRequest([demo])).then(function (r) { var c = B.cleanDeck(r, [demo]); msg('IA funcionando ✓ ' + (c[0] ? '— ex.: "' + c[0].text + '"' : ''), true); }, function (e) { msg('Falhou: ' + errText(e), false); });
  };
  if (MC && typeof MC.bindPasteButton === 'function') {
    $('paste').hidden = false;
    try { MC.bindPasteButton($('paste'), function (text) { setKey(text); }); } catch (e) { $('paste').hidden = true; }
  }
  $('export').onclick = function () { $('backup').hidden = false; $('backup').value = JSON.stringify({ app: 'social-memory', version: 2, people: DB.people }, null, 1); $('backup').select(); };
  $('import').onclick = function () {
    $('backup').hidden = false;
    var d = parse($('backup').value);
    if (!d || !Array.isArray(d.people)) { window.alert('Cole um backup JSON válido no campo e toque Importar de novo.'); return; }
    var list = d.version === 2 ? d.people : B.migrateV1(d.people), added = 0;
    list.forEach(function (p) { if (p && p.id && !DB.people.some(function (x) { return x.id === p.id; })) { DB.people.push(Object.assign(B.newPerson(''), p)); added++; } });
    save(); askWho(); window.alert(added + ' pessoa(s) importada(s).');
  };
  $('wipe').onclick = function () { if (!window.confirm('Apagar todas as pessoas e lembranças deste iPhone?')) return; DB.people = []; DB.aiCache = {}; open = null; save(); askWho(); };

  // ---------- boot ----------
  window.SocialMemory = { state: S, db: function () { return DB; } };
  Promise.all([get(KEY), get(OLD)]).then(function (r) {
    var d = r[0], old = r[1];
    if (d && d.people) DB = { people: d.people, settings: Object.assign(DB.settings, d.settings || {}), aiCache: d.aiCache || {} };
    else if (old && old.people) { DB.people = B.migrateV1(old.people); if (old.settings) { DB.settings.mode = old.settings.mode || 'off'; DB.settings.apiKey = old.settings.apiKey || ''; } save(); }
    render();
    if (MC && MC.onFromApp) {
      var off = MC.onFromApp(onFromApp);
      window.addEventListener('pagehide', function () { if (typeof off === 'function') off(); if (S.rec && MC.stopCapture) { try { MC.stopCapture(); } catch (e) {} } });
      askWho();
    }
  });
})();
