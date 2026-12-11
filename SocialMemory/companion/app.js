/* Social Memory companion. People come from the speakers Mira recognizes by
 * voice (named caption paragraphs forwarded by the glasses from Mira's
 * conversation feed); reminders come from what they said, from Mira notes and
 * highlights (miraCompanion.listMemos, when the host offers it) and from
 * optional notes kept here. Everything is composed on the phone: no AI API. */
(function () {
  'use strict';
  var B = window.SMBrain, MC = window.miraCompanion, KEY = 'social-memory-v3', OLDS = ['social-memory-v2', 'social-memory-v1'];
  function freshDiag() { return { caps: 0, lastAt: 0, raw: '', st: '', ss: '', named: 0 }; }
  var DB = { version: 3, people: [], settings: { me: '', ignored: [] }, diag: freshDiag() };
  var S = { view: 'pick', pickRev: 1, pickList: [], pickSig: '', meeting: [], cards: [], did: 0, status: '', rec: false, live: '', noteWho: -1,
    captureID: '', noteText: '', memos: [], memoState: 'não verificado', session: B.sessionKey('', Date.now()), seen: {} };
  var $ = function (id) { return document.getElementById(id); };
  /* Captions arrive every second or so: only touch the DOM when the content
   * changed, so a tap on the phone is never lost to a redraw. */
  var htmlCache = {};
  function setHTML(id, h) { if (htmlCache[id] === h) return; htmlCache[id] = h; $(id).innerHTML = h; }
  function setText(id, t) { var el = $(id); if (el.textContent !== t) el.textContent = t; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function parse(v) { if (v == null) return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return null; } }
  function isoToday() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

  // ---------- storage ----------
  function get(k) {
    var p = MC && MC.storeGet ? Promise.resolve().then(function () { return MC.storeGet(k); }) : Promise.resolve(window.localStorage ? localStorage.getItem(k) : null);
    return p.then(parse).catch(function () { return null; });
  }
  function put(k, v) { try { if (MC && MC.storeSet) Promise.resolve(MC.storeSet(k, v)).catch(function () {}); else if (window.localStorage) localStorage.setItem(k, v); } catch (e) {} }
  var saveTimer = 0;
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(function () { put(KEY, JSON.stringify(DB)); }, 30); }
  function lastSeen(p) { var m = p.meetings || []; return m.length ? m[m.length - 1] : 0; }
  function ignored(name) { var n = B.norm(name); return (!!DB.settings.me && n === B.norm(DB.settings.me)) || (DB.settings.ignored || []).indexOf(n) >= 0; }
  function visible() { return DB.people.filter(function (p) { return !ignored(p.voiceName || p.name); }); }
  /* Voice-recognized people first (most recently seen), then the ones added by hand. */
  function sorted() {
    return visible().sort(function (a, b) { return (b.voice ? 1 : 0) - (a.voice ? 1 : 0) || lastSeen(b) - lastSeen(a) || (a.name || '').localeCompare(b.name || ''); });
  }
  function byVoice(name) { var n = B.norm(name); return DB.people.find(function (p) { return B.norm(p.voiceName || p.name) === n; }); }

  // ---------- glasses ----------
  function send(msg) { if (!MC || !MC.setSnapshotForApp) return; try { Promise.resolve(MC.setSnapshotForApp(msg)).catch(function () {}); } catch (e) {} }
  var EMPTY = 'Ainda não reconheci ninguém pela voz. Com as legendas do Mira (Meeting) ativas, deixe este app aberto na conversa: os nomes que o Mira reconhecer aparecem aqui.';
  /* Every time the app opens (hello) the glasses ask who you are meeting. */
  function askWho() {
    S.view = 'pick'; S.pickRev++; S.pickList = sorted().slice(0, 20); stopNote(true);
    S.pickSig = S.pickList.map(function (p) { return p.id + p.name; }).join('|');
    send(B.pickMessage(S.pickList, S.pickRev, S.pickList.length ? '' : EMPTY)); render();
  }
  function pushDeck() {
    if (S.view !== 'deck') return;
    send(B.deckMessage({ people: S.meeting, cards: S.cards, did: S.did, status: S.status, live: S.live, rec: S.rec }));
  }
  function flash(msg, ms) { S.status = msg; pushDeck(); render(); setTimeout(function () { if (S.status === msg) { S.status = ''; pushDeck(); render(); } }, ms || 5000); }

  function buildCards() {
    var now = Date.now(), ctx = { memos: S.memos, session: S.session };
    S.cards = B.interleave(S.meeting.map(function (p) { return B.personCards(p, ctx, now); }), 12 - S.meeting.length);
  }
  function noteMeeting(p, now) {
    p.meetings = p.meetings || [];
    var last = p.meetings[p.meetings.length - 1];
    if (!last || new Date(last).toDateString() !== new Date(now).toDateString()) p.meetings.push(now);
  }
  function startMeeting(people) {
    if (!people.length) return;
    S.meeting = people; S.view = 'deck'; S.did++; S.status = '';
    buildCards();   // "last time" is computed before today's meeting is recorded
    var now = Date.now(); people.forEach(function (p) { noteMeeting(p, now); });
    pushDeck(); render(); save();
    var did = S.did;
    loadMemos().then(function (changed) { if (changed && did === S.did && S.view === 'deck') { buildCards(); pushDeck(); render(); } });
  }

  // ---------- Mira notes and highlights ----------
  var memoSig = '';
  function loadMemos() {
    if (!MC || typeof MC.listMemos !== 'function') { S.memoState = 'indisponível neste app (o Mira só documenta listMemos no app Notes)'; return Promise.resolve(false); }
    return Promise.resolve().then(function () { return MC.listMemos(); }).then(function (list) {
      list = Array.isArray(list) ? list : (list && Array.isArray(list.memos) ? list.memos : []);
      S.memos = list.filter(function (m) { return m && typeof m.text === 'string'; });
      S.memoState = S.memos.length + ' notas/destaques lidos';
      var sig = S.memos.map(function (m) { return m.id + ':' + m.at + ':' + m.text.length; }).join('|'), changed = sig !== memoSig; memoSig = sig;
      render(); return changed;
    }, function (e) { S.memoState = 'erro ao ler: ' + (e && e.message || e); render(); return false; });
  }

  // ---------- Mira captions: who Mira recognized ----------
  function onCaption(m) {
    var now = Date.now(), text = String(m.t || '');
    var d = DB.diag; d.caps++; d.lastAt = now; d.raw = text.slice(-1500); d.st = String(m.st || ''); d.ss = String(m.ss || '');
    S.session = B.sessionKey(m.ss, now);
    var joined = [];
    B.parseCaptions(text).forEach(function (par) {
      if (!par.speaker || par.live) return;
      var key = S.session + '|' + par.speaker + '|' + B.norm(par.text).slice(0, 80);
      if (S.seen[key]) return; S.seen[key] = 1;
      d.named++;
      if (ignored(par.speaker)) return;
      var p = byVoice(par.speaker);
      if (!p) { p = B.newPerson(par.speaker, true); DB.people.push(p); }
      p.voice = true; p.voiceName = p.voiceName || par.speaker; p.heard = p.heard || [];
      if (!p.heard.some(function (h) { return h.s === S.session && h.text === par.text; })) p.heard.push({ s: S.session, at: now, text: par.text.slice(0, 400) });
      if (p.heard.length > 80) p.heard = p.heard.slice(-80);
      if (S.view === 'deck' && S.meeting.indexOf(p) < 0 && joined.indexOf(p) < 0) joined.push(p);
    });
    save();
    if (joined.length && S.meeting.length + joined.length <= 6) {
      // Someone else joined the conversation: add their reminders, keep the current card.
      S.meeting = S.meeting.concat(joined); buildCards(); joined.forEach(function (p) { noteMeeting(p, now); });
      flash('Mira reconheceu a voz de ' + B.names(joined.map(function (p) { return p.name; })), 6000);
    } else if (S.view === 'pick') {
      var sig = sorted().slice(0, 20).map(function (p) { return p.id + p.name; }).join('|');
      if (sig !== S.pickSig) askWho(); else render();   // re-send only when the list changed (keeps the selection)
    } else render();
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
  /* With the Notes API available the note goes to Mira's own notes (part of
   * Mira's memory); otherwise it is kept in this app. */
  function keepNote(person, text) {
    var local = function () { person.memories.push(B.newMemory('momento', text, isoToday())); save(); return 'neste app'; };
    if (MC && typeof MC.saveMemo === 'function' && typeof MC.listMemos === 'function') {
      var memo = 'Sobre ' + person.name + '\n' + text;
      return Promise.resolve().then(function () { return MC.saveMemo({ text: memo }); }).then(function (r) {
        S.memos.push({ id: (r && r.id) || 'local-' + Date.now(), text: memo, at: Date.now(), highlight: false });
        return 'nas notas do Mira';
      }, local);
    }
    return Promise.resolve(local());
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
      return keepNote(person, text).then(function (where) { flash('Lembrança salva para ' + person.name + ' ' + where, 5000); });
    });
  }
  function onDictation(m) {
    if (!S.rec || (m.captureID && m.captureID !== S.captureID)) return;
    var t = String(m.text || m.confirmedText || '').trim(); if (!t) return;
    if (S.noteText && t.indexOf(S.noteText.slice(0, 12)) !== 0 && m.final) S.noteText += ' ' + t;
    else if (t.length >= S.noteText.length || m.final) S.noteText = t;
    S.live = S.noteText.slice(-180); pushDeck(); render();
  }

  // ---------- messages from the glasses ----------
  function onFromApp(m) {
    if (!m) return;
    if (m.type === 'hello') { askWho(); loadMemos(); }
    else if (m.type === 'start') {
      if (+m.rev !== S.pickRev) { askWho(); return; }
      var idx = String(m.sel || '').split(',').filter(function (x) { return x !== ''; }).map(Number);
      startMeeting(idx.map(function (i) { return S.pickList[i]; }).filter(Boolean));
    }
    else if (m.type === 'back') askWho();
    else if (m.type === 'note') { if (m.act === 'start') startNote(+m.who); else stopNote(m.act === 'cancel'); }
    else if (m.type === 'cap') onCaption(m);
    else if (m.type === 'dictation') onDictation(m);
  }

  // ---------- phone UI ----------
  var open = null; // person being edited
  function time(t) { return t ? new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '-'; }
  function render() {
    setText('status', !MC ? 'Prévia no navegador: sem óculos.' : S.view === 'deck' ? 'Nos óculos: lembranças de ' + B.names(S.meeting.map(function (p) { return p.name; })) + '.' : 'Nos óculos: "Com quem você vai se reunir?"');
    var people = sorted();
    setHTML('who', people.length ? people.map(function (p) {
      var on = S.view === 'deck' && S.meeting.indexOf(p) >= 0;
      return '<label class="chk"><input type="checkbox" data-meet="' + p.id + '"' + (on ? ' checked' : '') + '> ' + esc(p.name || '(sem nome)') + (p.voice ? ' <small class="voice">voz</small>' : '') + '</label>';
    }).join('') : '<p class="muted">' + esc(EMPTY) + '</p>');
    setHTML('deck', S.view === 'deck' ? S.cards.map(function (c) { return '<li><small class="muted">' + esc((S.meeting.length > 1 ? c.who + ' · ' : '') + c.label) + '</small><br>' + esc(c.text) + '</li>'; }).join('') : '');
    $('end').hidden = S.view !== 'deck';
    setHTML('people', people.length ? people.map(function (p) {
      var ls = lastSeen(p), extra = [p.voice ? 'reconhecida pelo Mira' : 'adicionada à mão'];
      if ((p.heard || []).length) extra.push(p.heard.length + ' falas');
      if (ls) extra.push('vista ' + B.relSince(ls));
      return '<li><button class="link" data-open="' + p.id + '">' + esc(p.name || '(sem nome)') + '</button> <small class="muted">' + esc(extra.join(' · ')) + '</small></li>';
    }).join('') : '<li class="muted">Ninguém ainda.</li>');
    var ign = DB.settings.ignored || [];
    setHTML('ignored', ign.length ? 'Vozes ignoradas: ' + ign.map(function (n) { return esc(n) + ' <button class="small" data-unignore="' + esc(n) + '">voltar</button>'; }).join(' ') : '');
    if (document.activeElement !== $('me')) $('me').value = DB.settings.me || '';
    // Diagnostics: what the app really receives from Mira.
    var d = DB.diag;
    setText('d-memos', S.memoState);
    setText('d-caps', d.caps ? d.caps + ' atualizações recebidas, última às ' + time(d.lastAt) + ' · ' + d.named + ' falas com nome' : 'nenhuma ainda (abra o app com as legendas do Mira ativas)');
    setText('d-raw', d.raw ? JSON.stringify(d.raw).slice(-1200) : '(vazio)');
    setText('d-meta', 'estado: ' + (d.st || '-') + ' · sessão: ' + (d.ss || '-'));
    var parsed = d.raw ? B.parseCaptions(d.raw) : [];
    setHTML('d-parsed', parsed.slice(-6).map(function (r) { return '<li><b>' + esc(r.speaker || (r.me ? '(você)' : r.live ? '(ao vivo)' : '(sem nome)')) + '</b>: ' + esc(r.text) + '</li>'; }).join(''));
    renderPerson();
  }
  function renderPerson() {
    var box = $('person');
    if (!open) { box.hidden = true; return; }
    box.hidden = false;
    if (document.activeElement !== $('p-name')) $('p-name').value = open.name || '';
    $('p-bday').value = open.birthday || '';
    setText('p-voice', open.voice ? 'Reconhecida pelo Mira pela voz como "' + (open.voiceName || open.name) + '".' : 'Adicionada à mão (o Mira ainda não reconheceu esta voz com este nome).');
    $('p-ignore').hidden = !open.voice;
    var heard = (open.heard || []).slice(-8).reverse();
    setHTML('p-heard', heard.map(function (h) { return '<li><small class="muted">' + esc(B.relSince(h.at)) + '</small><br>' + esc(h.text) + '</li>'; }).join('') || '<li class="muted">Nada ainda.</li>');
    var match = B.nameMatcher(open.name), memos = S.memos.filter(function (m) { return match(m.text); }).slice(-6).reverse();
    setHTML('p-memos', memos.map(function (m) { return '<li><small class="muted">' + (m.highlight ? 'Destaque' : 'Nota') + (m.at ? ' · ' + esc(B.relSince(m.at)) : '') + '</small><br>' + esc(String(m.text).slice(0, 240)) + '</li>'; }).join('') ||
      '<li class="muted">' + esc(/indispon|erro/.test(S.memoState) ? 'Notas do Mira: ' + S.memoState + '.' : 'Nenhuma nota do Mira cita ' + open.name + '.') + '</li>');
    var cards = B.personCards(open, { memos: S.memos, session: S.session }, Date.now());
    setHTML('p-cards', cards.map(function (c) { return '<li><small class="muted">' + esc(c.label) + '</small><br><span class="preview">' + esc(c.text) + '</span></li>'; }).join(''));
    var mems = (open.memories || []).slice().sort(function (a, b) { return (b.when || '').localeCompare(a.when || '') || b.at - a.at; });
    setHTML('p-mems', mems.map(function (m) {
      return '<li><small class="muted">' + esc(B.KINDS[m.kind] || m.kind) + (m.when ? ' · ' + m.when.split('-').reverse().join('/') : '') + '</small><br>' + esc(m.text) +
        ' <button class="small" data-del="' + m.id + '">apagar</button></li>';
    }).join('') || '<li class="muted">Nenhuma.</li>');
    $('m-text').placeholder = HINTS[$('m-kind').value];
  }
  var HINTS = { momento: 'ex.: fomos ao show do Coldplay juntos', evento: 'ex.: viajar para Lisboa  (use o verbo: "ia ___ / vai ___")',
    gosto: 'ex.: café especial', perguntar: 'ex.: se ela conseguiu o apartamento novo', nota: 'ex.: tem um cachorro chamado Thor' };
  document.addEventListener('click', function (ev) {
    var d = ev.target.dataset || {};
    if (d.open) { open = DB.people.find(function (p) { return p.id === d.open; }) || null; renderPerson(); if ($('person').scrollIntoView) $('person').scrollIntoView(); }
    if (d.del && open) { open.memories = open.memories.filter(function (m) { return m.id !== d.del; }); save(); render(); }
    if (d.unignore) { DB.settings.ignored = (DB.settings.ignored || []).filter(function (n) { return n !== d.unignore; }); save(); if (S.view === 'pick') askWho(); else render(); }
  });
  document.addEventListener('change', function (ev) {
    if (!ev.target.dataset || !ev.target.dataset.meet) return;
    var chosen = Array.prototype.slice.call(document.querySelectorAll('[data-meet]:checked')).map(function (el) { return DB.people.find(function (p) { return p.id === el.dataset.meet; }); }).filter(Boolean);
    if (chosen.length) startMeeting(chosen); else askWho();
  });
  $('end').onclick = askWho;
  $('add-person').onclick = function () {
    var n = $('new-name').value.trim(); if (!n) { $('new-name').focus(); return; }
    var p = byVoice(n) || B.newPerson(n); if (DB.people.indexOf(p) < 0) DB.people.push(p);
    $('new-name').value = ''; open = p; save(); render();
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
  $('p-ignore').onclick = function () {
    if (!open) return;
    DB.settings.ignored = (DB.settings.ignored || []).concat([B.norm(open.voiceName || open.name)]);
    open = null; save(); if (S.view === 'pick') askWho(); else render();
  };
  $('p-delete').onclick = function () {
    if (!open || !window.confirm('Apagar ' + open.name + ' e o que foi guardado sobre essa pessoa? (Se o Mira reconhecer a voz de novo, ela volta para a lista.)')) return;
    DB.people = DB.people.filter(function (p) { return p !== open; }); open = null; save(); askWho();
  };
  $('me').onchange = function () { DB.settings.me = $('me').value.trim(); save(); if (S.view === 'pick') askWho(); else render(); };
  $('d-reload').onclick = function () { loadMemos().then(function () { if (S.view === 'deck') { buildCards(); pushDeck(); } render(); }); };
  $('export').onclick = function () { var t = $('backup'); t.hidden = false; t.value = JSON.stringify({ version: 3, people: DB.people, settings: DB.settings }); t.select(); };
  $('import').onclick = function () {
    var t = $('backup'); if (t.hidden) { t.hidden = false; t.value = ''; t.focus(); return; }
    var d = parse(t.value);
    if (!d || !Array.isArray(d.people)) { window.alert('Cole um backup JSON válido no campo e toque Importar de novo.'); return; }
    var list = d.version >= 2 ? d.people : B.migrateV1(d.people), added = 0;
    list.forEach(function (p) { if (p && p.id && !DB.people.some(function (x) { return x.id === p.id; })) { DB.people.push(Object.assign(B.newPerson(''), p)); added++; } });
    save(); askWho(); window.alert(added + ' pessoa(s) importada(s).');
  };
  $('wipe').onclick = function () {
    if (!window.confirm('Apagar todas as pessoas e o que foi guardado neste iPhone? (As notas do Mira não são apagadas.)')) return;
    DB.people = []; DB.diag = freshDiag(); open = null; save(); askWho();
  };

  // ---------- boot ----------
  window.SocialMemory = { state: S, db: function () { return DB; } };
  Promise.all([get(KEY)].concat(OLDS.map(get))).then(function (r) {
    var d = r[0], v2 = r[1], v1 = r[2];
    if (d && d.people) { DB.people = d.people; DB.settings = Object.assign(DB.settings, d.settings || {}); DB.diag = Object.assign(freshDiag(), d.diag || {}); }
    else if (v2 && v2.people) { DB.people = v2.people.map(function (p) { return Object.assign(B.newPerson(''), p); }); save(); }
    else if (v1 && v1.people) { DB.people = B.migrateV1(v1.people); save(); }
    // v2 could hold an Anthropic API key: AI is gone, so drop the key from storage.
    if (v2 && v2.settings && v2.settings.apiKey) put('social-memory-v2', JSON.stringify({ people: v2.people || [] }));
    render();
    loadMemos();
    if (MC && MC.onFromApp) {
      var off = MC.onFromApp(onFromApp);
      window.addEventListener('pagehide', function () { if (typeof off === 'function') off(); if (S.rec && MC.stopCapture) { try { MC.stopCapture(); } catch (e) {} } });
      askWho();
    }
  });
})();
