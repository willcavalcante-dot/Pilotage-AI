# Social Memory (Mira glasses), v3

When the app opens, the glasses always ask **"Com quem você vai se reunir?"** ("Who are you meeting?"). The list shows **the people Mira recognizes by voice**. Pick one or more, and the glasses show one reminder at a time from **Mira's memory** of them, phrased the way a friend would whisper it:

> *Há 5 dias, Bruno disse: "Eu vou viajar para Lisboa semana que vem com meu irmão". Pergunte como foi!*
> *Da última vez (há 5 dias), Bruno comentou: "O trabalho anda corrido mas estou gostando do time novo"*
> *Destaque há 4 semanas: "Bruno recomendou o livro Sapiens"*
> *Você anotou há 10 dias: "A Ana contou que está procurando apartamento em Pinheiros"*
> *O aniversário de Ana é dia 16/12, daqui a 5 dias. Vale comentar!*

**No external AI.** Everything is composed on the iPhone from templates. The app makes no network calls.

**Install:** [`dist/SocialMemory.html`](../dist/SocialMemory.html). In the Mira app: **Apps → Create an app → Upload/Paste → Check code → Add → Install → Open**.

## Where the data comes from
| Source | How | Status |
|---|---|---|
| **People recognized by voice** | The glasses subscribe to Mira's conversation feed (topic `0x0050`, mode 1: the live captions Meeting shows). Mira ends each named, finished paragraph with the speaker's name badge. The app reads that name, adds the person to the list and keeps what they said. | ⚠️ Experimental: the SDK does not document how the name badge is encoded in the feed. The parser accepts the likely forms, and **Diagnóstico** on the iPhone shows the raw text so it can be adjusted. |
| **What they said last time** | Named caption paragraphs, grouped by Mira session. Plans ("vou…", "semana que vem", "viagem"…) become "Pergunte como foi!". | Works once names arrive. |
| **Mira notes and highlights** | `miraCompanion.listMemos()`: the sentence that mentions the person. | ⚠️ Documented for the Notes companion only. Feature-detected; Diagnóstico says whether it is available. |
| **Voice notes** ("Anotar") | Saved in Mira's notes (`saveMemo`) when available, otherwise in this app. | |
| Extras typed on the iPhone (birthday, events, questions…) | Optional. | |

Captions only reach the app **while it is open on the glasses** and Mira's captions (Meeting/Listen) are on. Keep the app open during the conversation so it learns who spoke and what was said.

## On the glasses
1. **Com quem você vai se reunir?**: swipe to move, tap to tick, tap **Começar**. If nobody has been recognized yet, the screen explains how people appear.
2. **Reminders**: swipe or tap. If Mira recognizes another person's voice during the conversation, their reminders join on their own ("Mira reconheceu a voz de Ana").
3. **Anotar** (one per person): tap, speak, tap to save. Hold to cancel.
4. **Hold**: change people. **Double tap**: Mira menu.

## On the iPhone
- List of people recognized by Mira (marked "voz"), what Mira heard from each, Mira notes that mention them, and a preview of the glasses cards.
- **Seu nome no Mira**, so your own voice is never listed. **"Não é uma pessoa para listar"** hides a voice.
- Optional manual person, backup, erase.
- **Diagnóstico do Mira**: whether notes can be read, how many caption updates arrived, the raw caption text and the detected speakers.
- Data from v1/v2 is migrated. The old v2 Anthropic key is removed from storage.

## Build & tests
```sh
python3 SocialMemory/package.py
node tests/social-e2e.mjs        # 40 checks in Chromium with an emulated Mira host
```

| Check | Status |
|---|---|
| Official `validate.py` (inside `package.py`) | ✅ PASS (WASM 42 KB, memory 64 KiB) |
| e2e: subscription to `0x0050`, captions → people by voice, your own voice ignored, "last time" and plan cards, Mira notes/highlights, a person joining mid-conversation, voice note → Mira notes, empty state, no network calls | ✅ 40/40 in an emulator (assumed badge format) |
| On real glasses: the real badge format in the feed, whether `listMemos` exists in this companion, gestures | ⚠️ Not tested: no hardware here |
