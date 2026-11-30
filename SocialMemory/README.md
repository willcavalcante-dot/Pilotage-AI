# Social Memory (Mira glasses)

A discreet social memory aid. While you talk with someone, the glasses show what you know about that person: suggested topics, likes, what you talked about last time and what to follow up on. If you have never met them, you get icebreakers that adapt as the conversation goes on.

**Install file: [`dist/SocialMemory.html`](../dist/SocialMemory.html)**. In the Mira app: **Apps → Create an app → Upload/Paste → Check code → Add → Install → Open**.
To update: long-press the app card → **Edit App → Upload → Save → Update → Open**.

## On the glasses
| Section | Known person | New person |
|---|---|---|
| 1 | **Puxe assunto**: one idea at a time, with "why" | **Quebra-gelo**: icebreakers for the selected context |
| 2 | **Gostos**: likes, things to avoid, facts | **Agora**: what you are learning right now |
| 3 | **Última vez**: date, summary, topics, "ask about…" | **Dicas** |
| 4 | **Agora**: live topics and new facts | — |

- **Swipe**: switch section (or scroll a long section). **Tap**: another idea. **Hold**: start listening, then stop and save the conversation. **Double tap**: Mira menu (not overridden).
- **Voice, while listening**: "Outra ideia", "Pessoa nova", "Falando com Ana", "Salvar conversa".
- The bottom line shows what the conversation is about right now.

## Who is talking: about "Speaker Identity"
**The Mira SDK does not expose speaker identity to third-party apps.** It is documented only as a Meeting caption badge inside Casa, with no API, topic or event that an SDK app can read. Inventing that interface would break on the device, so the app identifies the person in other ways, all funnelled through one function, `SocialMemory.identify({name})`:
1. **iPhone**: tap the person in the list, or use **Pessoa nova**.
2. **Voice**: "Falando com <nome>" (the 13 most recent people are registered as commands).
3. **Introduction in the transcript**: "meu nome é…", "me chamo…", "my name is…". If the name matches someone you know, the app switches to them; if not, it names the new person. Fill in **Seu nome** in Settings so your own introduction is not mistaken for theirs.
4. **AI** (if enabled): reports `name_heard` when the person clearly introduces themselves.

When Mira releases speaker identity for apps, its event only needs to call `window.SocialMemory.identify({ name })`. The rest of the flow is already ready for it.

## Listening and AI
- Audio: `miraCompanion.startCapture()` + `startDictation({endpointDetection:false})`. These are the documented APIs, started only when you hold or tap **Ouvir conversa**, and released on save, on app switch or when the page closes.
- **⚠️ Wearer isolation (E3a-Boost)**: per the SDK documentation it also applies to SDK capture and dictation, and it is **on by default**. It tries to keep only your voice, so the other person's speech may not reach the transcript. To capture both sides, turn off wearer isolation (and Privacy mode) in the Mira settings. This has not been tested on hardware.
- **AI off (default)**: everything stays on the iPhone. Topics come from a simple word count and ideas from templates (history, likes, context-based icebreakers).
- **AI on**: an Anthropic key stored only in the Mira app on the iPhone. `claude-opus-5-5` with JSON schemas, server-side refusal fallback (`fallbacks: "default"`) enabled, effort `low` for live ideas (about every 25 s when there is new speech) and `medium` for the end-of-conversation summary. It sends the profile and the transcript excerpt to `api.anthropic.com`. It is instructed not to record sensitive data (health, religion, politics, etc.).
- On save: summary, topics, new likes, dislikes and facts, plus **follow-ups** for next time. By default the full transcript is **not** saved, only the summary (optional setting).

## Privacy
Recording other people is subject to consent rules (e.g. LGPD). Tell the person before you listen. Data lives only in the Mira app on the iPhone (`storeSet`). Backup export and import, editing, deleting a person and **Apagar tudo** (erase everything) are in Settings.

## Build & tests
```sh
python3 SocialMemory/package.py                 # compiles with the SDK flags, inlines the companion, validates
python3 CompanionExample/validate.py dist/SocialMemory.html
node tests/social-e2e.mjs                       # 36 checks in Chromium with an emulated Mira host
```
Files: `social.rs` (glasses, draws the card pushed by the phone) · `companion/brain.js` (profiles, offline ideas, AI, card) · `companion/app.js` (phone UI, microphone, voice, bridge) · `companion/index.html`.

## Validation status
| Check | Status |
|---|---|
| Official `validate.py` (ABI, exports, memory initial = max = 64 KiB, JS, WASM) | ✅ PASS (WASM 23.8 KB) |
| e2e: card, sections, tap → next idea, hold → capture/dictation, name heard in an introduction, offline topics, save, voice command switching to a known person, history, likes, AI (simulated) with key only in the header, AI summary, disconnection | ✅ 36/36 in an emulator |
| On real glasses (gestures, real dictation, wearer isolation, voice commands, BLE timing, readability) | ⚠️ **Not tested: no hardware here** |

## Limitations
- No automatic speaker identification (see above). The transcript does not separate who said what; the AI infers it, with mistakes possible.
- Offline topics are word frequency, not semantic understanding.
- Direct calls from the phone to the API depend on the Mira WebView allowing them (as with RIPEAM Tutor).
