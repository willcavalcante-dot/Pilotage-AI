/* Social Memory - pure logic (no DOM, no bridge): people, memories, natural
 * reminder phrases, the optional AI deck, and what the glasses receive. */
(function (root) {
  'use strict';
  var MODEL = 'claude-opus-5-5';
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
  function newPerson(name) { return { id: uid('p'), name: String(name || '').trim(), birthday: '', memories: [], meetings: [], created: Date.now() }; }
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
  function offlineCards(person, now) {
    now = now || Date.now();
    var n = person.name || 'a pessoa', cards = [];
    var b = birthdayDays(person.birthday, now);
    if (b !== null && b >= -10 && b <= 20) cards.push({ label: 'Data especial', score: 100, text: b === 0 ? 'Hoje é aniversário de ' + n + '! Comece com os parabéns.' :
      b < 0 ? 'O aniversário de ' + n + ' foi ' + relDate(now + b * DAY, now) + '. Dê parabéns atrasado!' : (b === 1 ? 'Amanhã é aniversário de ' + n + '. Vale comentar!' : 'O aniversário de ' + n + ' é dia ' + shortDate(now + b * DAY) + ', daqui a ' + b + ' dias. Vale comentar!') });
    var meets = (person.meetings || []).filter(function (t) { return daysFrom(t, now) < 0; });
    if (meets.length) cards.push({ label: 'Contexto', score: 60, text: 'Vocês se viram pela última vez ' + relSince(meets[meets.length - 1], now) + '.' });
    (person.memories || []).forEach(function (m) { var c = phrase(person, m, now); if (c) cards.push(c); });
    cards.sort(function (a, c) { return c.score - a.score; });
    if (!(person.memories || []).length) cards.push({ label: 'Dica', score: 0, text: 'Ainda não há lembranças de ' + n + '. Depois do encontro, anote algo para a próxima vez.' });
    return cards.slice(0, 10).map(function (c) { return { who: person.name, label: c.label, text: c.text }; });
  }
  /* Several people: interleave their best cards. */
  function interleave(lists, max) {
    var out = [], i = 0;
    while (out.length < max && lists.some(function (l) { return i < l.length; })) { lists.forEach(function (l) { if (i < l.length && out.length < max) out.push(l[i]); }); i++; }
    return out;
  }

  // ---------- optional AI deck ----------
  var DECK_SCHEMA = { type: 'object', additionalProperties: false, required: ['cards'], properties: { cards: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['who', 'label', 'text'], properties: {
      who: { type: 'string' }, label: { type: 'string', enum: ['Lembre-se', 'Pergunte', 'Assunto', 'Data especial', 'Contexto'] }, text: { type: 'string' } } } } } };
  var SYSTEM = [
    'You prepare discreet reminder cards that appear one at a time on the user\'s smart glasses while they meet people they know.',
    'Use ONLY the memories provided. Never invent events, dates, names or details. If something is unclear, leave it out.',
    'Write each card the way a close friend would whisper it: warm, natural, specific, in Brazilian Portuguese, e.g. "A Ana ia viajar para Lisboa em novembro. Pergunte como foi!" or "Lembra do churrasco na casa do Bruno em março? Ele fez aquela costela."',
    'Prioritise what is most useful to bring up today: birthdays near today, recent or upcoming events in the person\'s life (ask how it went / how the preparations are going), pending questions, shared moments worth recalling, then interests that make good conversation topics.',
    'Turn dates into natural relative expressions using TODAY (ontem, semana passada, em março, daqui a 5 dias). Do not repeat the same memory twice. Avoid sensitive topics (health, money, politics, religion) unless the memory makes clear it is welcome.',
    'who = the exact person name. label = Lembre-se | Pergunte | Assunto | Data especial | Contexto. text under 150 characters, plain text, no emoji. 4 to 8 cards per person, best first.'
  ].join('\n');
  function personText(p, now) {
    var lines = ['PERSON: ' + p.name + (p.birthday ? ' (birthday ' + p.birthday.slice(-5) + ')' : '')];
    if ((p.meetings || []).length) lines.push('Last met: ' + new Date(p.meetings[p.meetings.length - 1]).toISOString().slice(0, 10));
    (p.memories || []).slice(-60).forEach(function (m) { lines.push('- [' + (KINDS[m.kind] || m.kind) + (m.when ? ', ' + m.when : '') + '] ' + m.text); });
    if (!(p.memories || []).length) lines.push('- (no memories yet)');
    return lines.join('\n');
  }
  function deckRequest(people, now) {
    now = now || Date.now();
    var d = new Date(now), today = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
    return { model: MODEL, max_tokens: 8000, fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema', schema: DECK_SCHEMA } },
      system: SYSTEM, messages: [{ role: 'user', content: 'TODAY: ' + today + ' (' + d.toLocaleDateString('pt-BR', { weekday: 'long' }) + ')\n\n' + people.map(function (p) { return personText(p, now); }).join('\n\n') }] };
  }
  function deckKey(people) { return hash(people.map(function (p) { return p.id + ':' + p.birthday + ':' + JSON.stringify(p.memories) + ':' + (p.meetings || []).slice(-1); }).join('|') + new Date().toDateString()); }
  function parseMessage(msg) {
    if (!msg || !Array.isArray(msg.content)) throw new Error('resposta inválida da IA');
    if (msg.stop_reason === 'refusal') throw new Error('a IA recusou a solicitação');
    if (msg.stop_reason === 'max_tokens') throw new Error('resposta da IA truncada');
    return JSON.parse(msg.content.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join(''));
  }
  function cleanDeck(r, people) {
    var valid = people.map(function (p) { return p.name; });
    return (r && Array.isArray(r.cards) ? r.cards : []).map(function (c) {
      var who = valid.find(function (n) { return norm(n) === norm(c && c.who); }) || (valid.length === 1 && !String(c && c.who || '').trim() ? valid[0] : '');
      return { who: who, label: String(c && c.label || 'Lembre-se'), text: String(c && c.text || '').trim() };
    }).filter(function (c) { return c.text && c.who; }).slice(0, 12);
  }

  // ---------- glasses messages ----------
  function pickMessage(people, rev) {
    var msg = { type: 'pick', rev: rev, n: Math.min(people.length, 20) };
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

  root.SMBrain = { MODEL: MODEL, KINDS: KINDS, norm: norm, glassText: glassText, relDate: relDate, relSince: relSince, birthdayDays: birthdayDays,
    parseDate: parseDate, newPerson: newPerson, newMemory: newMemory, migrateV1: migrateV1, phrase: phrase, offlineCards: offlineCards,
    interleave: interleave, deckRequest: deckRequest, deckKey: deckKey, parseMessage: parseMessage, cleanDeck: cleanDeck,
    pickMessage: pickMessage, deckMessage: deckMessage, names: names };
})(typeof window !== 'undefined' ? window : globalThis);
