//! Social Memory - "who are you meeting?" then natural reminder cards.
//! The glasses subscribe to Mira's conversation feed (topic 0x0050, the same
//! live captions Meeting shows, with the names Mira recognizes by voice) and
//! forward it to the phone. The phone turns recognized speakers into people,
//! reads Mira notes/highlights, and composes the cards offline (no AI API).
#![no_std]
#![allow(static_mut_refs)]
#[path = "../Shared/companion.rs"] mod companion;
#[path = "../Shared/content.rs"] mod content;
#[path = "../PilotageAI/ui.rs"] mod ui;
#[path = "../PilotageAI/json.rs"] mod json;
#[path = "../Shared/push_data.rs"] #[allow(dead_code)] mod push_data;
use ui::*;

// Two heads facing each other.
app_icon!(content::app_icon::Icon::new()
    .circle(9, 11, 5).circle(23, 11, 5)
    .line(2, 27, 4, 19).line(4, 19, 14, 19).line(14, 19, 16, 27)
    .line(16, 27, 18, 19).line(18, 19, 28, 19).line(28, 19, 30, 27).0);

#[link(wasm_import_module = "mira")]
extern "C" { fn device_status(out: *mut u8, cap: i32) -> i32; }
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

const APP: &[u8] = b"Social Memory";
const MAXP: usize = 20;
const MAXC: usize = 12;

static mut BRIDGE: companion::Companion<3584, 1536> = companion::Companion::new(APP);
static mut OUT: json::W<1536> = json::W::new();
// Mira's conversation feed: field 0 caption state, 9 caption text, 19 session.
static mut CONV: push_data::Fields<4096> = push_data::Fields::new();
static mut CAP_HASH: u32 = 0;
static mut CAP_DIRTY: bool = false;
static mut CAP_MS: u32 = 0;
const CAP_TAIL: usize = 1100;
static mut PENDING: bool = false;

#[derive(Clone, Copy, PartialEq)]
enum M { Wait, Pick, Deck }
static mut MODE: M = M::Wait;

// Who are you meeting?
static mut NAMES: [[u8; 32]; MAXP] = [[0; 32]; MAXP];
static mut NAMEN: [usize; MAXP] = [0; MAXP];
static mut NP: usize = 0;
static mut SEL: [bool; MAXP] = [false; MAXP];
static mut ROW: usize = 0;
static mut PREV: i32 = -1;
static mut PMSG: u8 = 0; // 1 = choose someone first
static mut PHINT: [u8; 200] = [0; 200];
static mut PHINTN: usize = 0;

// Reminder cards.
static mut TITLE: [u8; 64] = [0; 64];
static mut TITLEN: usize = 0;
static mut KIND: [[u8; 24]; MAXC] = [[0; 24]; MAXC];
static mut KINDN: [usize; MAXC] = [0; MAXC];
static mut CARD: [[u8; 192]; MAXC] = [[0; 192]; MAXC];
static mut CARDN: [usize; MAXC] = [0; MAXC];
static mut ACT: [i32; MAXC] = [-1; MAXC];
static mut NC: usize = 0;
static mut CI: usize = 0;
static mut DID: i32 = -1;
static mut STATUS: [u8; 104] = [0; 104];
static mut STATUSN: usize = 0;
static mut LIVE: [u8; 200] = [0; 200];
static mut LIVEN: usize = 0;
static mut REC: bool = false;

static mut DIRTY: bool = true;
static mut CLOCK: u32 = 0;
static mut BLE: bool = false;
static mut STATUS_MS: u32 = 10_000;
static mut HELLO: bool = true;
static mut LAST_LONG: u32 = 0;
static mut LONG_EVER: bool = false;

unsafe fn s(m: &[u8], key: &[u8], out: &mut [u8]) -> usize { json::unescape(json::get(m, key), out) }
fn key(c: u8, i: usize) -> [u8; 3] { if i < 10 { [c, b'0' + i as u8, 0] } else { [c, b'1', b'0' + (i - 10) as u8] } }
fn k(b: &[u8; 3]) -> &[u8] { if b[2] == 0 { &b[..2] } else { &b[..] } }

unsafe fn on_msg(m: &[u8]) {
    DIRTY = true;
    let mut tb = [0u8; 8];
    let tn = s(m, b"type", &mut tb);
    match &tb[..tn] {
        b"pick" => {
            let rev = json::int(json::get(m, b"rev"), 0);
            NP = json::int(json::get(m, b"n"), 0).clamp(0, MAXP as i32) as usize;
            for i in 0..NP { let kb = key(b'p', i); NAMEN[i] = s(m, k(&kb), &mut NAMES[i]); }
            PHINTN = s(m, b"hint", &mut PHINT);
            if rev != PREV { SEL = [false; MAXP]; ROW = 0; PREV = rev; }
            if ROW > NP { ROW = NP; }
            MODE = M::Pick; PMSG = 0; REC = false;
        }
        b"deck" => {
            let did = json::int(json::get(m, b"did"), 0);
            TITLEN = s(m, b"title", &mut TITLE);
            STATUSN = s(m, b"status", &mut STATUS);
            LIVEN = s(m, b"live", &mut LIVE);
            REC = json::int(json::get(m, b"rec"), 0) == 1;
            NC = json::int(json::get(m, b"n"), 0).clamp(0, MAXC as i32) as usize;
            for i in 0..NC {
                let kb = key(b'k', i); KINDN[i] = s(m, k(&kb), &mut KIND[i]);
                let cb = key(b'c', i); CARDN[i] = s(m, k(&cb), &mut CARD[i]);
                let ab = key(b'a', i); ACT[i] = json::int(json::get(m, k(&ab)), -1);
            }
            if did != DID { DID = did; CI = 0; }
            if CI >= NC { CI = NC.saturating_sub(1); }
            MODE = M::Deck;
        }
        _ => {}
    }
}

// ---------- outgoing ----------
unsafe fn send_start() {
    OUT.clear();
    OUT.s(b"{\"type\":\"start\",\"rev\":").num(PREV.max(0) as u32).s(b",\"sel\":\"");
    let mut first = true;
    for i in 0..NP { if SEL[i] { if !first { OUT.s(b","); } OUT.num(i as u32); first = false; } }
    OUT.s(b"\"}");
    PENDING = true;
}
unsafe fn send_simple(t: &[u8]) { OUT.clear(); OUT.s(b"{\"type\":\"").s(t).s(b"\"}"); PENDING = true; }
unsafe fn send_note(act: &[u8], who: i32) {
    OUT.clear();
    OUT.s(b"{\"type\":\"note\",\"act\":\"").s(act).s(b"\",\"who\":").num(who.max(0) as u32).s(b"}");
    PENDING = true;
}
fn hash(h: u32, b: &[u8]) -> u32 { let mut h = h; for &c in b { h = (h ^ c as u32).wrapping_mul(16777619); } h }
unsafe fn hex(b: &[u8]) { const H: &[u8; 16] = b"0123456789abcdef"; for &c in b.iter().take(16) { OUT.s(&[H[(c >> 4) as usize], H[(c & 15) as usize]]); } }
/// Latest caption state for the phone: raw text (tail), state and session bytes.
unsafe fn caption_message() {
    let t = CONV.field(9);
    let mut a = t.len().saturating_sub(CAP_TAIL);
    while a < t.len() && t[a] & 0xC0 == 0x80 { a += 1; } // UTF-8 boundary
    OUT.clear();
    OUT.s(b"{\"type\":\"cap\",\"st\":\""); hex(CONV.field(0));
    OUT.s(b"\",\"ss\":\""); hex(CONV.field(19));
    OUT.s(b"\",\"cut\":").num(a as u32).s(b",\"t\":").q(&t[a..], 2).s(b"}");
}
unsafe fn pump() {
    if PENDING { if BRIDGE.send(OUT.bytes()) { PENDING = false; } return; }
    if HELLO { OUT.clear(); OUT.s(b"{\"type\":\"hello\"}"); if BRIDGE.send(OUT.bytes()) { HELLO = false; } return; }
    if CAP_DIRTY && CAP_MS >= 1200 {
        caption_message();
        if BRIDGE.send(OUT.bytes()) { CAP_DIRTY = false; CAP_MS = 0; }
    }
}

// ---------- drawing ----------
unsafe fn header_status() {
    if !BLE { raw(400, 46, 216, 8, F18, 2, b"sem iPhone"); }
}
unsafe fn draw_wait() {
    raw(24, 40, 592, 15, F32, 0, b"Social Memory");
    let msg: &[u8] = if BLE { "Abra o Social Memory no iPhone para carregar suas pessoas.".as_bytes() } else { "Conecte o iPhone e abra o app Mira.".as_bytes() };
    para(24, 150, 592, 12, F24, msg, 4);
    content::cursor(0, 0, false);
}
const ROWH: i32 = 38;
const VIS: usize = 7;
unsafe fn draw_pick() {
    para(24, 40, 592, 15, F32, "Com quem você vai se reunir?".as_bytes(), 2);
    if NP == 0 {
        let h: &[u8] = if PHINTN > 0 { &PHINT[..PHINTN] } else { "Ninguém reconhecido ainda.".as_bytes() };
        para(24, 140, 592, 12, F24, h, 6);
        content::cursor(0, 0, false);
        return;
    }
    let total = NP + 1; // last row: Começar
    let first = if ROW + 1 > VIS { ROW + 1 - VIS } else { 0 };
    let top = 102;
    let mut cur = (0, 0);
    for r in first..(first + VIS).min(total) {
        let y = top + (r - first) as i32 * ROWH;
        let focus = r == ROW;
        if r < NP {
            let ink = if focus { 15 } else { 8 };
            stroke_round_rect(28, y + 6, 22, 22, 4, 2, ink);
            if SEL[r] { fill_round_rect(32, y + 10, 14, 14, 3, ink); }
            label(64, y + 2, 520, ink, F24, 0, &NAMES[r][..NAMEN[r]]);
            if focus { fill_rect(64, y + 33, width(&NAMES[r][..NAMEN[r]], F24).min(520).max(20), 2, 15); cur = (600, y + 18); }
        } else {
            let n = SEL[..NP].iter().filter(|x| **x).count();
            let mut b = [0u8; 32]; let mut bn = 0;
            for &c in "Começar".as_bytes() { b[bn] = c; bn += 1; }
            if n > 0 { b[bn] = b' '; b[bn + 1] = b'('; bn += 2; if n >= 10 { b[bn] = b'0' + (n / 10) as u8; bn += 1; } b[bn] = b'0' + (n % 10) as u8; b[bn + 1] = b')'; bn += 2; }
            if focus { stroke_round_rect(24, y + 2, 240, 34, 10, 3, 15); } else { stroke_round_rect(24, y + 2, 240, 34, 10, 2, if n > 0 { 9 } else { 5 }); }
            raw(24, y + 5, 240, if n > 0 || focus { 15 } else { 6 }, F24, 1, &b[..bn]);
            if focus { cur = (276, y + 18); }
        }
    }
    if first > 0 { arrow_up(620, top + 6); }
    if first + VIS < total { arrow_down(620, top + VIS as i32 * ROWH - 10); }
    let hint: &[u8] = if PMSG == 1 { "Marque pelo menos uma pessoa.".as_bytes() } else { "Deslize: mover  -  Toque: marcar / começar".as_bytes() };
    raw(24, 446, 592, if PMSG == 1 { 13 } else { 6 }, F18, 1, hint);
    content::cursor(cur.0, cur.1, true);
}
unsafe fn draw_deck() {
    label(24, 40, 470, 15, F32, 0, &TITLE[..TITLEN]);
    if NC == 0 { content::cursor(0, 0, false); return; }
    // n/N counter
    let mut b = [0u8; 8]; let mut bn = 0;
    let push = |b: &mut [u8; 8], bn: &mut usize, v: usize| { if v >= 10 { b[*bn] = b'0' + (v / 10) as u8; *bn += 1; } b[*bn] = b'0' + (v % 10) as u8; *bn += 1; };
    push(&mut b, &mut bn, CI + 1); b[bn] = b'/'; bn += 1; push(&mut b, &mut bn, NC);
    raw(500, 52, 116, 8, F18, 2, &b[..bn]);
    let action = ACT[CI] >= 0;
    // kind chip
    let kind = &KIND[CI][..KINDN[CI]];
    let kw = width(kind, F18) + 24;
    stroke_round_rect(24, 92, kw.min(592), 30, 15, 2, if action { 15 } else { 10 });
    raw(24, 96, kw.min(592), 15, F18, 1, kind);
    let card = &CARD[CI][..CARDN[CI]];
    if action && REC {
        fill_circle(36, 158, 8, if (CLOCK / 500) % 2 == 0 { 15 } else { 5 });
        raw(54, 144, 560, 15, F24, 0, "Gravando... fale a lembrança".as_bytes());
        let t: &[u8] = if LIVEN > 0 { &LIVE[..LIVEN] } else { b"..." };
        let mut ls = [(0u16, 0u16); 16];
        let n = wrap(t, F24, 592, &mut ls);
        let show = n.min(6);
        lines(24, 190, 592, 12, F24, t, &ls[..n], n - show, show);
    } else {
        // Big type when it fits, smaller when the reminder is long.
        let mut ls = [(0u16, 0u16); 16];
        let n32 = wrap(card, F32, 592, &mut ls);
        if n32 <= 6 { lines(24, 142, 592, 15, F32, card, &ls[..n32], 0, n32); }
        else { let n = wrap(card, F24, 592, &mut ls); lines(24, 142, 592, 15, F24, card, &ls[..n], 0, n.min(8)); }
    }
    // progress dots
    let gap = 16; let x0 = 320 - (NC as i32 * gap) / 2 + gap / 2;
    for i in 0..NC { let x = x0 + i as i32 * gap; if i == CI { fill_circle(x, 392, 5, 15); } else { fill_circle(x, 392, 3, 5); } }
    if STATUSN > 0 { label(24, 410, 592, 12, F18, 1, &STATUS[..STATUSN]); }
    let hint: &[u8] = if action && REC { "Toque: salvar  -  Segure: cancelar".as_bytes() }
        else if action { "Toque: gravar  -  Deslize: lembranças  -  Segure: pessoas".as_bytes() }
        else { "Deslize ou toque: próxima  -  Segure: trocar pessoas".as_bytes() };
    raw(24, 446, 592, 6, F18, 1, hint);
    content::cursor(24 + kw + 14, 107, true);
}
unsafe fn render() {
    DIRTY = false;
    begin();
    match MODE { M::Wait => draw_wait(), M::Pick => draw_pick(), M::Deck => draw_deck() }
    header_status();
    present();
}

// ---------- input ----------
unsafe fn tap() {
    match MODE {
        M::Wait => { HELLO = true; }
        M::Pick => {
            if NP == 0 { HELLO = true; return; }
            if ROW < NP { SEL[ROW] = !SEL[ROW]; PMSG = 0; }
            else if SEL[..NP].iter().any(|x| *x) { send_start(); STATUSN = 0; }
            else { PMSG = 1; }
        }
        M::Deck => {
            if NC == 0 { return; }
            if ACT[CI] >= 0 { send_note(if REC { b"stop" } else { b"start" }, ACT[CI]); }
            else { CI = (CI + 1) % NC; }
        }
    }
}
unsafe fn swipe(d: i32) {
    match MODE {
        M::Pick => { let total = (NP + 1) as i32; if NP > 0 { ROW = ((ROW as i32 + d).rem_euclid(total)) as usize; } }
        M::Deck => { if NC > 0 && !REC { CI = ((CI as i32 + d).rem_euclid(NC as i32)) as usize; } }
        M::Wait => {}
    }
}
unsafe fn hold() {
    if content::sidebar_open() || content::overlay_visible() { return; }
    if LONG_EVER && CLOCK.wrapping_sub(LAST_LONG) <= 1200 { return; } // one hold = one action
    LAST_LONG = CLOCK; LONG_EVER = true;
    if MODE == M::Deck {
        if REC && ACT[CI] >= 0 { send_note(b"cancel", ACT[CI]); }
        else { send_simple(b"back"); MODE = M::Pick; }
    }
}

// ---------- exports ----------
#[no_mangle]
pub unsafe extern "C" fn app_init() {
    BRIDGE = companion::Companion::new(APP);
    MODE = M::Wait; NP = 0; NC = 0; CI = 0; DID = -1; PREV = -1; ROW = 0; SEL = [false; MAXP];
    REC = false; PENDING = false; HELLO = true; DIRTY = true; CLOCK = 0; STATUS_MS = 10_000;
    CONV.reset(); CAP_HASH = 0; CAP_DIRTY = false; CAP_MS = 0; PHINTN = 0;
    content::holds_local(true);
    render();
}

#[no_mangle]
pub unsafe extern "C" fn app_render(ms: i32) {
    let dt = ms.clamp(0, 1000) as u32;
    let blink = CLOCK / 500;
    CLOCK = CLOCK.wrapping_add(dt);
    if content::context_changed() { DIRTY = true; }
    if let Some(m) = BRIDGE.tick(dt) { on_msg(m); }
    CAP_MS = CAP_MS.saturating_add(dt);
    if CONV.tick(0x0050, 1, dt) {
        let h = hash(hash(hash(2166136261, CONV.field(0)), CONV.field(9)), CONV.field(19));
        if h != CAP_HASH { CAP_HASH = h; CAP_DIRTY = true; }
    }
    STATUS_MS += dt;
    if STATUS_MS >= 1000 {
        STATUS_MS = 0;
        let was = BLE;
        let mut b = [0u8; 10];
        if device_status(b.as_mut_ptr(), 10) == 10 { BLE = b[3] != 0; }
        if was != BLE { DIRTY = true; if BLE && MODE == M::Wait { HELLO = true; } }
    }
    if REC && blink != CLOCK / 500 { DIRTY = true; }
    pump();
    if DIRTY { render(); }
}

#[no_mangle]
pub unsafe extern "C" fn app_event(e: i32) {
    match e {
        0 => tap(),
        1 => swipe(-1),
        2 => swipe(1),
        9 | 10 => hold(),
        _ => return,
    }
    render();
}

// The phone companion owns the microphone; the host releases it on app switch.
#[no_mangle]
pub extern "C" fn app_stop() {}
