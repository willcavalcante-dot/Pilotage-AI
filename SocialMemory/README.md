# Social Memory (Mira glasses), v2

When the app opens, the glasses always ask **"Com quem você vai se reunir?"** ("Who are you meeting?"). You pick one or more people, and the app goes through your memories with them. It shows one reminder at a time, written the way a friend would whisper it:

> *O aniversário de Ana é dia 16/12, daqui a 5 dias. Vale comentar!*
> *Ana ia viajar para Lisboa há 3 semanas. Pergunte como foi!*
> *Pergunte a Ana se ela conseguiu o apartamento novo.*
> *Lembra de quando fomos ao show do Coldplay juntos? Foi em maio.*
> *Se faltar assunto: café especial. Ana adora.*

**Install:** [`dist/SocialMemory.html`](../dist/SocialMemory.html). In the Mira app: **Apps → Create an app → Upload/Paste → Check code → Add → Install → Open**.

## On the glasses
1. **Com quem você vai se reunir?**: swipe to move, tap to tick people, tap **Começar**.
2. **Reminders**: swipe or tap for the next one. Each card has a label (Data especial, Pergunte, Lembre-se, Assunto, Contexto). With two or more people, the label says who it is about.
3. **Anotar** (last card, one per person): tap and speak a memory, then tap again to save it. Hold to cancel.
4. **Hold**: change people. **Double tap**: Mira menu.

## On the iPhone
- Add people (with an optional birthday) and **memories** of five kinds:
  - **Momento juntos** ("fomos ao show do Coldplay juntos")
  - **Evento na vida da pessoa**, written with a verb ("viajar para Lisboa") plus a date
  - **Gosta de** ("café especial")
  - **Perguntar** ("se ela conseguiu o apartamento novo")
  - **Nota** ("tem um cachorro chamado Thor")
- Each memory shows in blue **exactly how it will read on the glasses**.
- You can also choose who you are meeting on the phone itself.
- Settings: backup export and import, erase everything. Data from the previous version (v1) is migrated automatically.

## How reminders are chosen
Priority: birthday within 10 days before or 20 days after, events from the last or next 60 days (with "how did it go?" or "is everything ready?"), pending questions, how long since you last met, shared moments, interests, notes. Dates become natural phrases ("ontem", "há 3 semanas", "em março", "daqui a 5 dias"). Each time you start a meeting it is logged, at most once per day per person.

**Optional AI** (Anthropic key, stored only on the iPhone): `claude-opus-5-5` rewrites the deck more naturally, using **only** your memories. It is told not to invent anything, and cards naming people outside the meeting are discarded. Server-side refusal fallback (`fallbacks: "default"`) is on. The result is cached for the day, so it costs one call per person or group per day. Without AI, everything runs offline with the phrase templates.

## Build & tests
```sh
python3 SocialMemory/package.py
python3 CompanionExample/validate.py dist/SocialMemory.html
node tests/social-e2e.mjs        # 41 checks in Chromium with an emulated Mira host
```

| Check | Status |
|---|---|
| Official `validate.py` | ✅ PASS (WASM 25.9 KB, memory 64 KiB) |
| e2e: asks on open and again on reopen, selection, natural cards, counter, voice note → memory saved, hold → change people, two people, AI (simulated) with key only in the header and daily cache | ✅ 41/41 in an emulator |
| On real glasses (gestures, dictation of the voice note, readability) | ⚠️ Not tested: no hardware here |

Mira's Speaker Identity is still not exposed to SDK apps, so you choose who you are meeting.
