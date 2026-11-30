/* Social Memory - pure logic (no DOM, no bridge): profiles, offline ideas,
 * AI request/response handling and the compact card shown on the glasses. */
(function (root) {
  'use strict';
  var MODEL = 'claude-opus-5-5';

  // ---------- text helpers ----------
  function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }
  function utf8len(s) { var n = 0; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3; } return n; }
  /* The glasses font covers ASCII and Latin-1 accents; map the rest to ASCII. */
  function glassText(s, max) {
    s = String(s || '').replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"').replace(/[–—−]/g, '-')
      .replace(/[•●·]/g, '-').replace(/…/g, '...').replace(/ /g, ' ').replace(/\r/g, '')
      .normalize('NFC').replace(/[^\n\x20-\x7e -ÿ]/g, '');
    // `max` is in UTF-8 bytes: the glasses keep fixed byte buffers per field.
    if (max && utf8len(s) > max) {
      while (s && utf8len(s) > max - 3) s = s.slice(0, Math.max(0, s.length - Math.max(1, Math.ceil((utf8len(s) - max + 3) / 2))));
      s = s.replace(/\s+\S*$/, '') + '...';
    }
    return s;
  }
  function uniqPush(list, items, limit) {
    list = Array.isArray(list) ? list.slice() : [];
    (items || []).forEach(function (it) {
      it = String(it || '').trim(); if (!it) return;
      var n = norm(it);
      if (!list.some(function (x) { return norm(x) === n; })) list.push(it);
    });
    return limit ? list.slice(-limit) : list;
  }
  function relTime(ts, now) {
    if (!ts) return '';
    var d = Math.floor(((now || Date.now()) - ts) / 86400000);
    if (d <= 0) return 'hoje'; if (d === 1) return 'ontem'; if (d < 30) return 'há ' + d + ' dias';
    var m = Math.round(d / 30); if (m < 12) return 'há ' + m + (m === 1 ? ' mês' : ' meses');
    var y = Math.round(d / 365); return 'há ' + y + (y === 1 ? ' ano' : ' anos');
  }
  function shortDate(ts) { var d = new Date(ts); return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear(); }

  // ---------- people ----------
  function newPerson(name) {
    return { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(name || '').trim(),
      aliases: [], likes: [], dislikes: [], facts: [], followups: [], convos: [], created: Date.now() };
  }
  function findPerson(people, name) {
    var n = norm(name); if (!n) return null;
    var first = n.split(/\s+/)[0];
    return (people || []).find(function (p) {
      var names = [p.name].concat(p.aliases || []).map(norm);
      return names.indexOf(n) >= 0 || names.some(function (x) { return x && (x.split(/\s+/)[0] === first) && first.length > 2; });
    }) || null;
  }
  /* Introductions heard in the transcript ("meu nome é Ana", "I'm Ana"). */
  var NAME_RX = [
    /\b[Mm]eu nome (?:é|e)\s+([A-ZÀ-Ý][\wÀ-ÿ'-]+(?:\s+[A-ZÀ-Ý][\wÀ-ÿ'-]+)?)/,
    /\b(?:[Ee]u )?[Mm]e chamo\s+([A-ZÀ-Ý][\wÀ-ÿ'-]+(?:\s+[A-ZÀ-Ý][\wÀ-ÿ'-]+)?)/,
    /\b[Pp]ode me chamar de\s+([A-ZÀ-Ý][\wÀ-ÿ'-]+)/,
    /\b[Mm]y name is\s+([A-Z][\w'-]+(?:\s+[A-Z][\w'-]+)?)/,
    /\b(?:I'm|I am)\s+([A-Z][a-z'-]{2,})\b/
  ];
  var NOT_NAMES = ['brasileiro', 'brasileira', 'casado', 'casada', 'solteiro', 'solteira', 'engenheiro', 'engenheira', 'medico', 'medica', 'advogado', 'advogada', 'sure', 'fine', 'good', 'here', 'from', 'not', 'sorry', 'just', 'going', 'happy', 'glad', 'really'];
  function detectNames(text) {
    var out = [];
    NAME_RX.forEach(function (rx) {
      var g = new RegExp(rx.source, rx.flags.indexOf('g') >= 0 ? rx.flags : rx.flags + 'g'), m;
      while ((m = g.exec(String(text || '')))) {
        var name = m[1].trim().replace(/[.,!?]+$/, '');
        name = name.charAt(0).toUpperCase() + name.slice(1);
        if (NOT_NAMES.indexOf(norm(name.split(' ')[0])) < 0) out.push(name);
      }
    });
    return out;
  }

  // ---------- offline topics and ideas ----------
  var STOP = ('a o os as um uma uns umas de da do das dos em no na nos nas por para pra pro com sem que se nao não sim mas ou e é era foi ser estar está estou tá ta ele ela eles elas eu você voce vocês a gente nós nos me te lhe isso isto aquilo esse essa este esta aquele aquela muito muita muitos pouco mais menos já ja ainda também tambem bem então entao aí ai lá la aqui ali quando como onde porque porquê qual quais quem tudo nada coisa coisas tipo assim né ne então gente vai vou vamos fazer faz fiz tem tenho tinha ter acho achei sei saber pode posso olha cara mesmo sobre depois antes agora hoje ontem amanhã dia dias ano anos vez vezes the and you that this with have what for are was but not they your from just like about there would really know think going yeah okay right well some them then very much were been here when been also into because'.split(/\s+/));
  function offlineTopics(text, limit) {
    var counts = {}, order = [], shown = {};
    String(text || '').toLowerCase().split(/[^a-z0-9\u00c0-\u00ff-]+/).forEach(function (raw) {
      var w = norm(raw);
      if (w.length < 5 || STOP.indexOf(w) >= 0 || /^\d+$/.test(w)) return;
      if (!counts[w]) { order.push(w); shown[w] = raw; }
      counts[w] = (counts[w] || 0) + 1;
    });
    return order.filter(function (w) { return counts[w] >= 2; }).sort(function (a, b) { return counts[b] - counts[a]; })
      .slice(0, limit || 4).map(function (w) { return shown[w]; });
  }
  var ICEBREAKERS = {
    geral: ['O que tem ocupado mais o seu tempo ultimamente?', 'Qual foi a melhor parte da sua semana até agora?', 'Tem algum projeto pessoal que te empolga no momento?', 'Viu alguma série, filme ou livro bom recentemente?', 'Você é daqui mesmo? O que mais gosta da cidade?'],
    trabalho: ['Em que você está trabalhando agora que mais te anima?', 'Como você chegou na sua área?', 'Qual parte do seu trabalho as pessoas costumam não entender?', 'Tem alguma ferramenta ou hábito que mudou seu jeito de trabalhar?'],
    evento: ['O que te trouxe a este evento?', 'Qual palestra ou conversa mais te marcou até agora?', 'Você conhece mais alguém por aqui?', 'Já veio em outras edições? O que mudou?'],
    festa: ['De onde você conhece o anfitrião?', 'Qual seria seu plano ideal para um fim de semana livre?', 'Tem alguma viagem marcada ou sonhada?', 'Qual a melhor comida que você comeu nos últimos tempos?'],
    esporte: ['Há quanto tempo você treina?', 'Qual o seu objetivo atual no treino?', 'Pratica algum outro esporte?', 'Tem alguma prova ou competição em vista?']
  };
  function offlineIdeas(person, ctx, liveTopics) {
    var ideas = [];
    (liveTopics || []).slice(0, 2).forEach(function (t) { ideas.push({ text: 'Aprofunde em "' + t + '": o que mais te atrai nisso?', why: 'assunto que apareceu agora na conversa' }); });
    if (person && (person.convos || []).length) {
      (person.followups || []).slice(-3).reverse().forEach(function (f) { ideas.push({ text: 'Pergunte: ' + f, why: 'ficou pendente da última conversa' }); });
      var last = person.convos[person.convos.length - 1];
      (last.topics || []).slice(0, 2).forEach(function (t) { ideas.push({ text: 'Retome: como andam as coisas com ' + t + '?', why: 'vocês falaram disso ' + relTime(last.at) }); });
      (person.likes || []).slice(-3).forEach(function (l) { ideas.push({ text: 'Novidades sobre ' + l + '?', why: 'é algo que ' + (person.name || 'a pessoa') + ' gosta' }); });
    } else if (person && (person.likes || []).length) {
      (person.likes || []).slice(-3).forEach(function (l) { ideas.push({ text: 'Puxe o assunto ' + l, why: 'você anotou que gosta disso' }); });
    }
    (ICEBREAKERS[ctx] || ICEBREAKERS.geral).forEach(function (t) { ideas.push({ text: t, why: person && person.convos && person.convos.length ? 'pergunta aberta' : 'quebra-gelo para ' + (ctx || 'geral') }); });
    var seen = {};
    return ideas.filter(function (i) { var k = norm(i.text); if (seen[k]) return false; seen[k] = 1; return true; }).slice(0, 8);
  }

  // ---------- AI ----------
  var LIST = { type: 'array', items: { type: 'string' } };
  var LIVE_SCHEMA = { type: 'object', additionalProperties: false, required: ['ideas', 'live_topics', 'learned', 'name_heard'], properties: {
    ideas: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'why'], properties: { text: { type: 'string' }, why: { type: 'string' } } } },
    live_topics: LIST,
    learned: { type: 'object', additionalProperties: false, required: ['likes', 'dislikes', 'facts', 'followups'], properties: { likes: LIST, dislikes: LIST, facts: LIST, followups: LIST } },
    name_heard: { type: 'string' } } };
  var SUMMARY_SCHEMA = { type: 'object', additionalProperties: false, required: ['summary', 'topics', 'likes', 'dislikes', 'facts', 'followups'], properties: {
    summary: { type: 'string' }, topics: LIST, likes: LIST, dislikes: LIST, facts: LIST, followups: LIST } };
  var SYSTEM = [
    'You are a discreet social memory assistant shown on the user\'s smart glasses during a face-to-face conversation.',
    'You receive what the user remembers about the other person (may be empty for someone new) and a live speech transcript.',
    'The transcript mixes the user and the other person with NO speaker labels and contains recognition errors; infer carefully who said what, and when unsure do not attribute it to the other person.',
    'ideas: 3 to 5 natural, open-ended things the user could say or ask next. Build on what is being discussed now and on the remembered history (follow up on pending items, likes, last topics). For a new person, start with light context-appropriate icebreakers and adapt them to what the transcript reveals. Never suggest something the person dislikes. Each text under 90 characters, written as the user would say it; why under 60 characters.',
    'live_topics: 1 to 4 short labels (1-3 words) for what the conversation is about right now.',
    'learned: only clear, new facts about the OTHER person (likes, dislikes, facts like job/family/plans, followups = things worth asking about next time). Never record or infer sensitive data (health, religion, politics, sexuality, finances, ethnicity) unless the person volunteered it and it is clearly socially relevant; prefer omitting it.',
    'name_heard: the other person\'s name if they clearly introduced themselves, else an empty string. Ignore the user\'s own name.',
    'Write everything in Brazilian Portuguese unless the conversation is clearly in another language. Plain text, no emoji.'
  ].join('\n');
  var SUMMARY_SYSTEM = [
    'You update a private social memory after a conversation. Inputs: what was already known about the other person and the conversation transcript (mixed speakers, no labels, recognition errors).',
    'summary: 1-2 sentences of what was talked about (under 220 characters). topics: 2-5 short labels.',
    'likes, dislikes, facts: only NEW, clear information about the other person, not about the user. followups: things worth asking next time (plans, pending events, problems they mentioned).',
    'Do not record sensitive data (health, religion, politics, sexuality, finances, ethnicity) unless clearly volunteered and socially relevant. Each item under 80 characters. Brazilian Portuguese unless the conversation is in another language. Plain text.'
  ].join('\n');
  function profileText(person, myName) {
    if (!person) return 'OTHER PERSON: unknown / new' + (myName ? '\nUSER\'S OWN NAME (not the other person): ' + myName : '');
    var p = person, lines = ['OTHER PERSON: ' + (p.name || '(name unknown yet)') + ((p.aliases || []).length ? ' (also: ' + p.aliases.join(', ') + ')' : '')];
    if (myName) lines.push('USER\'S OWN NAME (not the other person): ' + myName);
    if ((p.likes || []).length) lines.push('Likes: ' + p.likes.join('; '));
    if ((p.dislikes || []).length) lines.push('Dislikes: ' + p.dislikes.join('; '));
    if ((p.facts || []).length) lines.push('Facts: ' + p.facts.join('; '));
    if ((p.followups || []).length) lines.push('Pending to ask about: ' + p.followups.join('; '));
    (p.convos || []).slice(-5).forEach(function (c) { lines.push('Conversation ' + shortDate(c.at) + ': ' + (c.summary || '') + (c.topics && c.topics.length ? ' [topics: ' + c.topics.join(', ') + ']' : '')); });
    if (lines.length === 1 + (myName ? 1 : 0)) lines.push('(nothing remembered yet: treat as a new acquaintance)');
    return lines.join('\n');
  }
  function liveRequest(person, transcript, ctx, myName) {
    var user = profileText(person, myName) + '\n\nSETTING: ' + (ctx || 'geral') + '\nLOCAL TIME: ' + new Date().toLocaleString('pt-BR') +
      '\n\nTRANSCRIPT SO FAR (most recent last):\n' + (String(transcript || '').slice(-4000) || '(conversation has not started)');
    return { model: MODEL, max_tokens: 4000, fallbacks: 'default', output_config: { effort: 'low', format: { type: 'json_schema', schema: LIVE_SCHEMA } },
      system: SYSTEM, messages: [{ role: 'user', content: user }] };
  }
  function summaryRequest(person, transcript, myName) {
    var user = profileText(person, myName) + '\n\nTRANSCRIPT:\n' + String(transcript || '').slice(-24000);
    return { model: MODEL, max_tokens: 6000, fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema', schema: SUMMARY_SCHEMA } },
      system: SUMMARY_SYSTEM, messages: [{ role: 'user', content: user }] };
  }
  function parseMessage(msg) {
    if (!msg || !Array.isArray(msg.content)) throw new Error('resposta inválida da IA');
    if (msg.stop_reason === 'refusal') throw new Error('a IA recusou a solicitação');
    if (msg.stop_reason === 'max_tokens') throw new Error('resposta da IA truncada');
    return JSON.parse(msg.content.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join(''));
  }
  function strs(a, n) { return (Array.isArray(a) ? a : []).map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, n || 8); }
  function cleanLive(r) {
    r = r || {}; var l = r.learned || {};
    return { ideas: (Array.isArray(r.ideas) ? r.ideas : []).map(function (i) { return { text: String(i && i.text || '').trim(), why: String(i && i.why || '').trim() }; }).filter(function (i) { return i.text; }).slice(0, 6),
      live_topics: strs(r.live_topics, 4), learned: { likes: strs(l.likes), dislikes: strs(l.dislikes), facts: strs(l.facts), followups: strs(l.followups) },
      name_heard: String(r.name_heard || '').trim() };
  }
  function cleanSummary(r) {
    r = r || {};
    return { summary: String(r.summary || '').trim(), topics: strs(r.topics, 6), likes: strs(r.likes), dislikes: strs(r.dislikes), facts: strs(r.facts), followups: strs(r.followups) };
  }
  function mergeLearned(person, l) {
    if (!person || !l) return person;
    person.likes = uniqPush(person.likes, l.likes, 30);
    person.dislikes = uniqPush(person.dislikes, l.dislikes, 20);
    person.facts = uniqPush(person.facts, l.facts, 30);
    if (l.followups && l.followups.length) person.followups = uniqPush(person.followups, l.followups, 10);
    return person;
  }

  // ---------- glasses card ----------
  function bullets(items, max) { return (items || []).slice(0, max || 4).map(function (x) { return '- ' + x; }).join('\n'); }
  function buildCard(s) {
    var p = s.person, known = !!(p && (p.convos || []).length), pages = [];
    var idea = (s.ideas || [])[s.ideaIdx || 0];
    var ideaBody = idea ? idea.text + (idea.why ? '\n\nPor que: ' + idea.why : '') + '\n\n(' + ((s.ideaIdx || 0) + 1) + '/' + s.ideas.length + ')' : 'Preparando ideias...';
    var learned = s.learned || {};
    var nowLines = [];
    if ((s.liveTopics || []).length) nowLines.push('Assuntos: ' + s.liveTopics.join(', '));
    if ((learned.likes || []).length) nowLines.push('Gosta: ' + learned.likes.slice(-3).join(', '));
    if ((learned.facts || []).length) nowLines.push('Soube agora: ' + learned.facts.slice(-3).join('; '));
    if ((learned.followups || []).length) nowLines.push('Para perguntar depois: ' + learned.followups.slice(-2).join('; '));
    var nowBody = nowLines.join('\n') || (s.listening ? 'Ouvindo... os assuntos aparecem aqui.' : 'Segure o toque para ouvir a conversa.');
    if (known) {
      pages.push(['Puxe assunto', ideaBody]);
      var likes = [];
      if ((p.likes || []).length) likes.push('Gosta: ' + p.likes.slice(-6).join(', '));
      if ((p.dislikes || []).length) likes.push('Evite: ' + p.dislikes.slice(-4).join(', '));
      if ((p.facts || []).length) likes.push('Sobre: ' + p.facts.slice(-4).join('; '));
      pages.push(['Gostos', likes.join('\n') || 'Nada anotado ainda.']);
      var last = p.convos[p.convos.length - 1];
      var lastBody = shortDate(last.at) + ' (' + relTime(last.at) + ')' + (last.summary ? ': ' + last.summary : '') +
        ((last.topics || []).length ? '\nAssuntos: ' + last.topics.join(', ') : '') + ((p.followups || []).length ? '\nPergunte: ' + p.followups.slice(-3).join('; ') : '');
      pages.push(['Última vez', lastBody]);
      pages.push(['Agora', nowBody]);
    } else {
      pages.push([p && (p.likes || []).length ? 'Puxe assunto' : 'Quebra-gelo', ideaBody]);
      pages.push(['Agora', nowBody]);
      var tips = (p && ((p.likes || []).length || (p.facts || []).length)) ? bullets([].concat(p.likes || [], p.facts || []), 5)
        : '- Repita o nome da pessoa ao cumprimentar\n- Faça perguntas abertas e escute\n- Ache algo em comum e aprofunde';
      pages.push([p && (p.likes || []).length ? 'Gostos' : 'Dicas', tips]);
    }
    var sub;
    if (s.message) sub = s.message;
    else if (known) sub = p.convos.length + (p.convos.length === 1 ? ' conversa' : ' conversas') + ' - última ' + relTime(p.convos[p.convos.length - 1].at);
    else sub = 'Primeiro encontro - ' + (s.ctx || 'geral') + (s.ai ? '' : ' - IA desligada');
    var card = { type: 'card', who: glassText((p && p.name) || 'Pessoa nova', 40), sub: glassText(sub, 90),
      live: s.listening ? glassText('Agora: ' + ((s.liveTopics || []).join(', ') || 'ouvindo...'), 120) : '',
      listening: s.listening ? 1 : 0, n: pages.length, rev: s.rev || 0 };
    if (s.focus != null) card.focus = s.focus;
    pages.forEach(function (pg, i) { card['t' + i] = glassText(pg[0], 20); card['b' + i] = glassText(pg[1], 520); });
    return card;
  }

  root.SMBrain = { MODEL: MODEL, norm: norm, glassText: glassText, uniqPush: uniqPush, relTime: relTime, shortDate: shortDate, newPerson: newPerson,
    findPerson: findPerson, detectNames: detectNames, offlineTopics: offlineTopics, offlineIdeas: offlineIdeas, ICEBREAKERS: ICEBREAKERS,
    liveRequest: liveRequest, summaryRequest: summaryRequest, parseMessage: parseMessage, cleanLive: cleanLive, cleanSummary: cleanSummary,
    mergeLearned: mergeLearned, buildCard: buildCard, profileText: profileText };
})(typeof window !== 'undefined' ? window : globalThis);
