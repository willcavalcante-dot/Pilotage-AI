/* Social Memory - pure logic (no DOM, no bridge): people, memories, natural
 * reminder phrases from Mira captions/notes, and what the glasses receive.
 * Everything runs on the phone: no external AI service. */
(function (root) {
  'use strict';
  var DAY = 86400000;
  var MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  var KINDS = { momento: 'Momento juntos', evento: 'Evento na vida da pessoa', gosto: 'Gosta de', perguntar: 'Perguntar', nota: 'Nota' };

  // ---------- text ----------
  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }
  function utf8len(s) { var n = 0; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3; } return n; }
  /* The glasses font covers ASCII and Latin-1 accents; `max` is in UTF-8 bytes. */
  function glassText(s, max) {
    s = String(s || '').replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"').replace(/[–—−]/g, '-')
      .replace(/[•●]/g, '-').replace(/…/g, '...').replace(/ /g, ' ').replace(/\r/g, '')
      .normalize('NFC').replace(/[^\n\x20-\x7e¡-ÿ]/g, '').replace(/[ \t]+/g, ' ').trim();
    if (max && utf8len(s) > max) {
      while (s && utf8len(s) > max - 3) s = s.slice(0, -1);
      s = s.replace(/\s+\S*$/, '') + '...';
    }
    return s;
  }
  function cap(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
  function clean(s) { return String(s || '').trim().replace(/[.!?;,]+$/, ''); }
  function lower1(s) { s = clean(s); return /^[A-ZÀ-Ý][a-zà-ÿ]/.test(s) && !/^[A-ZÀ-Ý][a-zà-ÿ]+\s+[A-ZÀ-Ý]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s; }
  function names(list) { return list.length <= 1 ? (list[0] || '') : list.slice(0, -1).join(', ') + ' e ' + list[list.length - 1]; }

  // ---------- dates ----------
  function parseDate(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null; }
  function dayStart(t) { var d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function daysFrom(ts, now) { return Math.round((dayStart(ts) - dayStart(now)) / DAY); }
  function shortDate(ts) { var d = new Date(ts); return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2); }
  /* "ontem", "semana passada", "em março", "daqui a 5 dias", "em 20/01" ... */
  function relDate(ts, now) {
    now = now || Date.now();
    var d = daysFrom(ts, now), dt = new Date(ts), sameYear = dt.getFullYear() === new Date(now).getFullYear();
    if (d === 0) return 'hoje'; if (d === -1) return 'ontem'; if (d === 1) return 'amanhã';
    if (d < 0 && d >= -6) return 'há ' + (-d) + ' dias';
    if (d < 0 && d >= -13) return 'semana passada';
    if (d < 0 && d >= -45) return 'há ' + Math.round(-d / 7) + ' semanas';
    if (d > 0 && d <= 6) return 'daqui a ' + d + ' dias';
    if (d > 0 && d <= 45) return 'no dia ' + shortDate(ts);
    var month = MONTHS[dt.getMonth()];
    return 'em ' + month + (sameYear || d > 0 && d < 300 ? '' : ' de ' + dt.getFullYear());
  }
  function relSince(ts, now) {
    var d = -daysFrom(ts, now || Date.now());
    if (d <= 0) return 'hoje'; if (d === 1) return 'ontem'; if (d < 14) return 'há ' + d + ' dias';
    if (d < 60) return 'há ' + Math.round(d / 7) + ' semanas';
    if (d < 365) return 'há ' + Math.round(d / 30) + ' meses';
    var y = Math.round(d / 365); return 'há ' + y + (y === 1 ? ' ano' : ' anos');
  }
  /* Next occurrence of an "MM-DD" or "YYYY-MM-DD" birthday, -365..+365 days from today. */
  function birthdayDays(bday, now) {
    var m = /(\d{2})-(\d{2})$/.exec(String(bday || '')); if (!m) return null;
    now = now || Date.now(); var y = new Date(now).getFullYear(), best = null;
    [y - 1, y, y + 1].forEach(function (yy) { var d = daysFrom(new Date(yy, +m[1] - 1, +m[2]).getTime(), now); if (best === null || Math.abs(d) < Math.abs(best)) best = d; });
    return best;
  }

  // ---------- people ----------
  function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function newPerson(name, voice) { return { id: uid('p'), name: String(name || '').trim(), birthday: '', memories: [], meetings: [], heard: [], voice: !!voice, created: Date.now() }; }
  function newMemory(kind, text, when) { return { id: uid('m'), kind: KINDS[kind] ? kind : 'nota', text: String(text || '').trim(), when: when || '', at: Date.now() }; }
  /* The previous Social Memory version stored likes/facts/followups/convos. */
  function migrateV1(people) {
    return (people || []).map(function (o) {
      var p = newPerson(o.name); p.id = o.id || p.id; p.created = o.created || p.created;
      (o.likes || []).forEach(function (t) { p.memories.push(newMemory('gosto', t)); });
      (o.facts || []).forEach(function (t) { p.memories.push(newMemory('nota', t)); });
      (o.followups || []).forEach(function (t) { p.memories.push(newMemory('perguntar', t)); });
      (o.convos || []).forEach(function (c) {
        var d = new Date(c.at), iso = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
        if (c.summary) p.memories.push(newMemory('momento', 'conversamos sobre ' + lower1(c.summary), iso));
        p.meetings.push(c.at);
      });
      return p;
    });
  }

  // ---------- natural reminders (offline) ----------
  function pick(list, seed) { return list[Math.abs(seed) % list.length]; }
  function hash(s) { var h = 2166136261; s = String(s); for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h | 0; }
  /* One card per memory, phrased the way a friend would whisper it. Returns
   * {label, text, score}: higher score = more useful to bring up today. */
  function phrase(person, m, now) {
    var n = person.name || 'a pessoa', t = clean(m.text), tl = lower1(m.text), seed = hash(m.id), when = parseDate(m.when);
    var d = when != null ? daysFrom(when, now) : null, rel = when != null ? relDate(when, now) : '';
    if (!t) return null;
    switch (m.kind) {
      case 'momento':
        if (when == null) return { label: 'Lembre-se', score: 40, text: pick(['Lembra de quando ' + tl + '? Pode render uma boa conversa.', 'Puxe a lembrança: ' + tl + '.'], seed) };
        return { label: 'Lembre-se', score: 45 + (d > -60 ? 10 : 0), text: 'Lembra de quando ' + tl + '? Foi ' + rel + '.' };
      case 'evento':
        if (when == null) return { label: 'Pergunte', score: 55, text: 'Pergunte a ' + n + ' sobre ' + tl + '.' };
        if (d < 0 && d >= -60) return { label: 'Pergunte', score: 90 - Math.min(30, -d / 2), text: n + ' ia ' + tl + ' ' + rel + '. Pergunte como foi!' };
        if (d >= 0 && d <= 60) return { label: 'Pergunte', score: 88 - Math.min(30, d / 2), text: pick([n + ' vai ' + tl + ' ' + rel + '. Pergunte se já está tudo pronto.', 'Daqui a pouco: ' + n + ' vai ' + tl + ' ' + rel + '. Mostre que você lembrou!'], seed) };
        if (d < 0) return { label: 'Lembre-se', score: 35, text: cap(rel) + ', ' + n + ' foi ' + tl + '. Ainda dá assunto?' };
        return { label: 'Pergunte', score: 50, text: n + ' tem planos de ' + tl + ' ' + rel + '. Pergunte como estão os preparativos.' };
      case 'gosto':
        return { label: 'Assunto', score: 38, text: pick([n + ' curte ' + tl + '. Ótimo assunto se a conversa esfriar.', 'Se faltar assunto: ' + tl + '. ' + n + ' adora.', 'Tem novidade sobre ' + tl + '? É algo de que ' + n + ' gosta.'], seed) };
      case 'perguntar':
        // "se ela conseguiu o apartamento" / "como está o pai" read naturally after "Pergunte a Ana".
        if (/^(se|como|o que|quando|onde|por que|porque|qual|quais|quem|quanto)\b/i.test(norm(t))) return { label: 'Pergunte', score: 75, text: 'Pergunte a ' + n + ' ' + tl + '.' };
        return { label: 'Pergunte', score: 75, text: /\?$/.test(m.text.trim()) ? 'Não esqueça de perguntar a ' + n + ': ' + m.text.trim() : 'Não esqueça de perguntar a ' + n + ' sobre ' + tl + '.' };
      default:
        return { label: 'Lembre-se', score: 30 + (when != null && Math.abs(d) < 30 ? 20 : 0), text: 'Sobre ' + n + ': ' + tl + (rel ? ' (' + rel + ')' : '') + '.' };
    }
  }
  /* Several people: interleave their best cards. */
  function interleave(lists, max) {
    var out = [], i = 0;
    while (out.length < max && lists.some(function (l) { return i < l.length; })) { lists.forEach(function (l) { if (i < l.length && out.length < max) out.push(l[i]); }); i++; }
    return out;
  }

  // ---------- Mira captions: who Mira recognized by voice ----------
  /* Meeting captions end each named, finalized paragraph with a profile/name
   * badge. The feed's byte encoding of that badge is not documented, so the
   * parser accepts the plausible shapes and the phone shows the raw text in
   * Diagnóstico for confirmation on a real device. */
  var NOT_NAMES = ['voce', 'você', 'eu', 'me', 'you', 'unknown', 'desconhecido', 'speaker', 'falante', 'pessoa', 'ok', 'sim', 'nao', 'não', 'obrigado', 'obrigada', 'tchau', 'oi', 'ola', 'olá', 'bom', 'boa', 'entao', 'então', 'isso', 'tudo', 'beleza', 'certo', 'claro', 'legal'];
  var NAME_RE = /^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]{1,20}(?: (?:d[aeo]s?|[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]{0,20})){0,2}$/;
  function isName(s) { s = String(s || '').trim(); return NAME_RE.test(s) && NOT_NAMES.indexOf(norm(s)) < 0 && s.length <= 32; }
  var BADGE = '[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u00a0\\u2000-\\u200f\\u2022\\u2028-\\u206f\\ue000-\\uf8ff\\ufffc\\ufffd]';
  var SHAPES = [
    new RegExp('^([\\s\\S]*?\\S)\\s*' + BADGE + '+\\s*([^\\u0000-\\u001f\\ue000-\\uf8ff\\ufffc\\ufffd]{2,32}?)\\s*' + BADGE + '*$'), // text<badge>Name
    /^([\s\S]*?\S)\s*[\[(]([^\])\n]{2,32})[\])]$/,                                                                           // text [Name]
    /^([\s\S]*?\S)\s+[—–-]\s+([^—–\n]{2,32})$/                                                                                 // text — Name
  ];
  function splitBadge(par) {
    for (var i = 0; i < SHAPES.length; i++) {
      var m = SHAPES[i].exec(par);
      if (m && isName(m[2])) return { speaker: m[2].trim(), text: m[1].trim() };
      if (m && i === 0 && NOT_NAMES.indexOf(norm(m[2])) >= 0) return { speaker: '', me: true, text: m[1].trim() };
    }
    var lead = /^([^:\n]{2,32}):\s+([\s\S]+)$/.exec(par);                                                                     // Name: text
    if (lead && isName(lead[1])) return { speaker: lead[1].trim(), text: lead[2].trim() };
    return { speaker: '', text: par.trim() };
  }
  /* -> [{speaker, text, live}] ; the last paragraph is still being spoken. */
  function parseCaptions(raw) {
    var pars = String(raw || '').split(/\r?\n+|\u2029/).map(function (x) { return x.trim(); }).filter(Boolean);
    return pars.map(function (par, i) { var r = splitBadge(par); r.text = r.text.replace(new RegExp(BADGE, 'g'), ' ').replace(/\s+/g, ' ').trim(); r.live = i === pars.length - 1 && !r.speaker; return r; })
      .filter(function (r) { return r.text; });
  }
  function sessionKey(ssHex, now) {
    var h = String(ssHex || '');
    if (/^[0-9a-f]{16}$/.test(h)) { var v = 0; for (var i = 7; i >= 0; i--) v = v * 256 + parseInt(h.substr(i * 2, 2), 16); if (v > 1.5e12 && v < 4e12) return 's' + v; }
    if (/^(3[0-9])+$/.test(h) && h.length >= 26) return 's' + h.replace(/3([0-9])/g, '$1');
    return h ? 'h' + h : 'd' + new Date(now || Date.now()).toDateString();
  }

  // ---------- reminders from what Mira heard and saved ----------
  function words(s) { return String(s || '').split(/\s+/).filter(Boolean).length; }
  function quote(s, max) { s = clean(s); return '"' + glassText(s, max || 120).replace(/"/g, "'") + '"'; }
  var PLAN = /\b(vou|vamos|irei|iremos|pretendo|estou planejando|semana que vem|m[eê]s que vem|amanh[aã]|viagem|viajar|mudar|mudan[cç]a|casamento|entrevista|prova|cirurgia|beb[eê]|show|f[eé]rias|come[cç]ar|novo emprego)\b/i;
  /* Up to 3 cards from the last conversation (an earlier session than today's). */
  function heardCards(person, session, now) {
    var n = person.name, heard = (person.heard || []).filter(function (h) { return h.s !== session; });
    if (!heard.length) return [];
    var lastS = heard[heard.length - 1].s, last = heard.filter(function (h) { return h.s === lastS; }), when = relSince(last[last.length - 1].at, now);
    var good = last.filter(function (h) { return words(h.text) >= 5; });
    var plans = good.filter(function (h) { return PLAN.test(h.text); }).slice(-2);
    var cards = plans.map(function (h) { return { label: 'Pergunte', score: 85, text: cap(when) + ', ' + n + ' disse: ' + quote(h.text, 110) + '. Pergunte como foi!' }; });
    var rest = good.filter(function (h) { return plans.indexOf(h) < 0; }).sort(function (a, b) { return words(b.text) - words(a.text); }).slice(0, plans.length ? 1 : 2);
    rest.forEach(function (h) { cards.push({ label: 'Da última conversa', score: 65, text: 'Da última vez (' + when + '), ' + n + ' comentou: ' + quote(h.text, 110) }); });
    return cards;
  }
  function nameMatcher(name) {
    var full = norm(name), first = full.split(/\s+/)[0], keys = [full];
    if (first !== full && first.length >= 3) keys.push(first);
    var res = keys.map(function (k) { return new RegExp('(^|[^a-z0-9])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])'); });
    return function (text) { var t = norm(text); return res.some(function (r) { return r.test(t); }); };
  }
  /* Mira notes and highlights that mention the person: the sentence with the name. */
  function memoCards(person, memos, now) {
    var match = nameMatcher(person.name), out = [];
    (memos || []).filter(function (m) { return m && m.text && match(m.text); })
      .sort(function (a, b) { return (b.at || 0) - (a.at || 0); }).slice(0, 4).forEach(function (m) {
        var parts = String(m.text).split(/\n+|(?<=[.!?])\s+/).map(clean).filter(Boolean);
        var sent = parts.filter(function (x) { return match(x); }).sort(function (a, b) { return words(b) - words(a); })[0] || parts[0];
        if (!sent) return;
        if (words(sent) <= 3 && parts.length > 1) sent = parts.filter(function (x) { return x !== sent; })[0];
        var ago = m.at ? relSince(m.at, now) : '', recent = m.at && now - m.at < 45 * DAY;
        out.push({ label: m.highlight ? 'Destaque do Mira' : 'Nota do Mira', score: recent ? 72 : 48,
          text: (m.highlight ? 'Destaque' : 'Você anotou') + (ago ? ' ' + ago : '') + ': ' + quote(sent, 120) });
      });
    return out;
  }
  /* Everything known about one person -> ranked cards. ctx: {memos, session}. */
  function personCards(person, ctx, now) {
    now = now || Date.now(); ctx = ctx || {};
    var n = person.name || 'a pessoa', cards = [];
    var b = birthdayDays(person.birthday, now);
    if (b !== null && b >= -10 && b <= 20) cards.push({ label: 'Data especial', score: 100, text: b === 0 ? 'Hoje é aniversário de ' + n + '! Comece com os parabéns.' :
      b < 0 ? 'O aniversário de ' + n + ' foi ' + relDate(now + b * DAY, now) + '. Dê parabéns atrasado!' : (b === 1 ? 'Amanhã é aniversário de ' + n + '. Vale comentar!' : 'O aniversário de ' + n + ' é dia ' + shortDate(now + b * DAY) + ', daqui a ' + b + ' dias. Vale comentar!') });
    var meets = (person.meetings || []).filter(function (t) { return daysFrom(t, now) < 0; });
    if (meets.length) cards.push({ label: 'Contexto', score: 60, text: 'Vocês se falaram pela última vez ' + relSince(meets[meets.length - 1], now) + '.' });
    heardCards(person, ctx.session, now).forEach(function (c) { cards.push(c); });
    memoCards(person, ctx.memos, now).forEach(function (c) { cards.push(c); });
    (person.memories || []).forEach(function (m) { var c = phrase(person, m, now); if (c) cards.push(c); });
    cards.sort(function (a, c) { return c.score - a.score; });
    if (cards.length <= (meets.length ? 1 : 0)) cards.push({ label: 'Dica', score: 0, text: 'Ainda não há lembranças de ' + n + '. Quando o Mira ouvir vocês conversando, guardo o que ' + n + ' contar.' });
    return cards.slice(0, 10).map(function (c) { return { who: person.name, label: c.label, text: c.text }; });
  }

  // ---------- glasses messages ----------
  function pickMessage(people, rev, hint) {
    var msg = { type: 'pick', rev: rev, n: Math.min(people.length, 20), hint: glassText(hint || '', 190) };
    people.slice(0, 20).forEach(function (p, i) { msg['p' + i] = glassText(p.name || '(sem nome)', 30); });
    return msg;
  }
  /* cards + one "anotar" action per person at the end of the deck. */
  function deckMessage(o) {
    var people = o.people, title = names(people.map(function (p) { return p.name; }));
    var cards = (o.cards || []).slice(0, 12 - people.length);
    var msg = { type: 'deck', did: o.did, title: glassText(title, 60), status: glassText(o.status || '', 100), live: glassText(o.live || '', 190), rec: o.rec ? 1 : 0 };
    var all = cards.map(function (c) { return { k: (people.length > 1 ? c.who + ' - ' : '') + c.label, c: c.text, a: -1 }; });
    people.forEach(function (p, i) { all.push({ k: 'Anotar', c: 'Guardar uma lembrança sobre ' + p.name + ' por voz.', a: i }); });
    msg.n = all.length;
    all.forEach(function (c, i) { msg['k' + i] = glassText(c.k, 22); msg['c' + i] = glassText(c.c, 180); msg['a' + i] = c.a; });
    return msg;
  }

  root.SMBrain = { KINDS: KINDS, isName: isName, parseCaptions: parseCaptions, sessionKey: sessionKey, heardCards: heardCards,
    memoCards: memoCards, personCards: personCards, nameMatcher: nameMatcher, norm: norm, glassText: glassText, relDate: relDate, relSince: relSince, birthdayDays: birthdayDays,
    parseDate: parseDate, newPerson: newPerson, newMemory: newMemory, migrateV1: migrateV1, phrase: phrase,
    interleave: interleave,
    pickMessage: pickMessage, deckMessage: deckMessage, names: names };
})(typeof window !== 'undefined' ? window : globalThis);
