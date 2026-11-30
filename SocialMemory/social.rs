//! Social Memory - conversation memory cards for Mira glasses.
//! The phone companion owns people, history, AI and the microphone; it pushes a
//! compact "card" snapshot (who, status, up to 4 pages). The glasses only draw it,
//! switch pages locally and send small commands (next idea, listen, new person).
#![no_std]
#![allow(static_mut_refs)]
#[path = "../Shared/companion.rs"] mod companion;
#[path = "../Shared/content.rs"] mod content;
#[path = "../PilotageAI/ui.rs"] mod ui;
#[path = "../PilotageAI/json.rs"] mod json;
use ui::*;

// Two heads facing each other with a speech line between them.
app_icon!(content::app_icon::Icon::new()
    .circle(9, 11, 5).circle(23, 11, 5)
    .line(2, 27, 4, 19).line(4, 19, 14, 19).line(14, 19, 16, 27)
    .line(16, 27, 18, 19).line(18, 19, 28, 19).line(28, 19, 30, 27).0);

#[link(wasm_import_module = "mira")]
extern "C" {
    fn device_status(out: *mut u8, cap: i32) -> i32;
}
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

const APP: &[u8] = b"Social Memory";
const PAGES: usize = 4;
const BODY: usize = 640;

static mut BRIDGE: companion::Companion<3584, 256> = companion::Companion::new(APP);
static mut OUT: json::W<256> = json::W::new();

static mut WHO: [u8; 64] = [0; 64];
static mut WHON: usize = 0;
static mut SUB: [u8; 120] = [0; 120];
static mut SUBN: usize = 0;
static mut LIVE: [u8; 200] = [0; 200];
static mut LIVEN: usize = 0;
static mut TITLE: [[u8; 32]; PAGES] = [[0; 32]; PAGES];
static mut TITLEN: [usize; PAGES] = [0; PAGES];
static mut BODYB: [[u8; BODY]; PAGES] = [[0; BODY]; PAGES];
static mut BODYN: [usize; PAGES] = [0; PAGES];
static mut NPAGES: usize = 0;
static mut PAGE: usize = 0;
static mut SCROLL: usize = 0;
static mut LISTENING: bool = false;
static mut HAVE_CARD: bool = false;
static mut WAITING: bool = false; // a command is in flight; shows "..." until the next card

static mut DIRTY: bool = true;
static mut CLOCK: u32 = 0;
static mut BLE: bool = false;
static mut STATUS_MS: u32 = 10_000;
static mut LAST_LONG: u32 = 0;
static mut LONG_EVER: bool = false;
static mut HELLO: bool = true;
static mut CMD: [u8; 16] = [0; 16];
static mut CMDN: usize = 0;
static mut WAIT_MS: u32 = 0;

unsafe fn str_into(m: &[u8], key: &[u8], out: &mut [u8]) -> usize { json::unescape(json::get(m, key), out) }

unsafe fn on_msg(m: &[u8]) {
    DIRTY = true;
    let mut tb = [0u8; 16];
    let tn = str_into(m, b"type", &mut tb);
    if &tb[..tn] != b"card" { return; }
    let first = !HAVE_CARD;
    HAVE_CARD = true;
    WAITING = false;
    WHON = str_into(m, b"who", &mut WHO);
    SUBN = str_into(m, b"sub", &mut SUB);
    LIVEN = str_into(m, b"live", &mut LIVE);
    LISTENING = json::int(json::get(m, b"listening"), 0) == 1;
    let old = NPAGES;
    NPAGES = (json::int(json::get(m, b"n"), 0).clamp(0, PAGES as i32)) as usize;
    let mut key = [b't', b'0'];
    for i in 0..NPAGES {
        key[1] = b'0' + i as u8;
        key[0] = b't'; TITLEN[i] = str_into(m, &key, &mut TITLE[i]);
        key[0] = b'b'; BODYN[i] = str_into(m, &key, &mut BODYB[i]);
    }
    // The phone may ask to show a page (e.g. after "next idea"); otherwise keep the reader's place.
    let focus = json::int(json::get(m, b"focus"), -1);
    if focus >= 0 && (focus as usize) < NPAGES { if PAGE != focus as usize { SCROLL = 0; } PAGE = focus as usize; }
    if first || old != NPAGES { if PAGE >= NPAGES { PAGE = 0; SCROLL = 0; } }
}

unsafe fn command(c: &[u8]) {
    CMDN = c.len().min(16);
    CMD[..CMDN].copy_from_slice(&c[..CMDN]);
    WAITING = true; WAIT_MS = 0;
}

unsafe fn pump() {
    OUT.clear();
    if HELLO {
        OUT.s(b"{\"type\":\"hello\"}");
        if BRIDGE.send(OUT.bytes()) { HELLO = false; }
        return;
    }
    if CMDN > 0 {
        OUT.s(b"{\"type\":\"cmd\",\"c\":").q(&CMD[..CMDN], 0).s(b",\"page\":").num(PAGE as u32).s(b"}");
        if BRIDGE.send(OUT.bytes()) { CMDN = 0; }
    }
}

// ---------- drawing ----------
const BODY_TOP: i32 = 172;
const BODY_LINES: usize = 7; // 7 x 28 px = 196 -> ends at 368

unsafe fn render() {
    DIRTY = false;
    begin();
    // Header: person + status.
    let status: &[u8] = if !BLE { b"sem iPhone" } else if !HAVE_CARD { b"" } else if LISTENING { b"ouvindo" } else { b"pausado" };
    let sw = width(status, F18);
    if LISTENING && BLE { fill_circle(616 - sw - 14, 58, 6, if (CLOCK / 600) % 2 == 0 { 15 } else { 6 }); }
    raw(330, 48, 286, if LISTENING { 15 } else { 8 }, F18, 2, status);
    if !HAVE_CARD {
        raw(24, 40, 400, 15, F32, 0, b"Social Memory");
        let msg: &[u8] = if BLE { "Abra o Social Memory no iPhone para carregar suas pessoas.".as_bytes() } else { "Conecte o iPhone e abra o app Mira.".as_bytes() };
        para(24, 150, 592, 12, F24, msg, 4);
        content::cursor(0, 0, false);
        present();
        return;
    }
    label(24, 40, 300 + (286 - sw).max(0), 15, F32, 0, &WHO[..WHON]);
    label(24, 84, 592, 9, F18, 0, &SUB[..SUBN]);
    line(24, 114, 616, 114, 1, 4);
    // Section tabs.
    let mut cur = (0, 0);
    if NPAGES > 0 {
        let tw = 592 / NPAGES as i32;
        for i in 0..NPAGES {
            let x = 24 + tw * i as i32;
            let sel = i == PAGE;
            label(x, 124, tw - 8, if sel { 15 } else { 6 }, F18, 0, &TITLE[i][..TITLEN[i]]);
            if sel {
                let w = width(&TITLE[i][..TITLEN[i]], F18).min(tw - 8);
                fill_rect(x, 150, w.max(12), 3, 15);
                cur = (x + w + 14, 138);
            }
        }
        // Body (scrolls with swipes when longer than the box).
        let s = &BODYB[PAGE][..BODYN[PAGE]];
        let mut ls = [(0u16, 0u16); 32];
        let n = wrap(s, F24, 592, &mut ls);
        if SCROLL + BODY_LINES > n { SCROLL = n.saturating_sub(BODY_LINES); }
        lines(24, BODY_TOP, 592, if WAITING && PAGE == 0 { 7 } else { 15 }, F24, s, &ls[..n], SCROLL, BODY_LINES);
        if SCROLL > 0 { arrow_up(624, BODY_TOP + 4); }
        if SCROLL + BODY_LINES < n { arrow_down(624, BODY_TOP + 190); }
    }
    if WAITING { raw(24, 376, 592, 9, F18, 0, b"..."); }
    // Live line: what the conversation is about right now.
    if LIVEN > 0 {
        line(24, 400, 616, 400, 1, 4);
        label(24, 408, 592, 11, F18, 0, &LIVE[..LIVEN]);
    }
    let hint: &[u8] = if LISTENING { "Toque: outra ideia  -  Segure: parar e salvar".as_bytes() } else { "Toque: outra ideia  -  Segure: ouvir conversa".as_bytes() };
    raw(24, 446, 592, 6, F18, 1, hint);
    if NPAGES > 0 { content::cursor(cur.0, cur.1, true); } else { content::cursor(0, 0, false); }
    present();
}

unsafe fn turn(d: i32) {
    if NPAGES == 0 { return; }
    // Scroll inside a long section first, then move to the neighbouring section.
    let s = &BODYB[PAGE][..BODYN[PAGE]];
    let mut ls = [(0u16, 0u16); 32];
    let n = wrap(s, F24, 592, &mut ls);
    if d > 0 && SCROLL + BODY_LINES < n { SCROLL += 3; return; }
    if d < 0 && SCROLL > 0 { SCROLL = SCROLL.saturating_sub(3); return; }
    PAGE = ((PAGE as i32 + d).rem_euclid(NPAGES as i32)) as usize;
    SCROLL = 0;
}

// ---------- exports ----------
#[no_mangle]
pub unsafe extern "C" fn app_init() {
    BRIDGE = companion::Companion::new(APP);
    HAVE_CARD = false; NPAGES = 0; PAGE = 0; SCROLL = 0; LISTENING = false; WAITING = false;
    HELLO = true; CMDN = 0; DIRTY = true; CLOCK = 0; STATUS_MS = 10_000;
    content::holds_local(true);
    render();
}

#[no_mangle]
pub unsafe extern "C" fn app_render(ms: i32) {
    let dt = ms.clamp(0, 1000) as u32;
    let before = CLOCK / 600;
    CLOCK = CLOCK.wrapping_add(dt);
    if content::context_changed() { DIRTY = true; }
    if let Some(m) = BRIDGE.tick(dt) { on_msg(m); }
    STATUS_MS += dt;
    if STATUS_MS >= 1000 {
        STATUS_MS = 0;
        let was = BLE;
        let mut b = [0u8; 10];
        if device_status(b.as_mut_ptr(), 10) == 10 { BLE = b[3] != 0; }
        if was != BLE { DIRTY = true; if BLE { HELLO = true; } }
    }
    if WAITING { WAIT_MS = WAIT_MS.saturating_add(dt); if WAIT_MS > 20_000 { WAITING = false; DIRTY = true; } }
    if LISTENING && before != CLOCK / 600 { DIRTY = true; } // blink the listening dot
    pump();
    if DIRTY { render(); }
}

#[no_mangle]
pub unsafe extern "C" fn app_event(e: i32) {
    match e {
        0 => { if HAVE_CARD { command(b"next"); PAGE = 0; SCROLL = 0; } else { HELLO = true; } }
        1 => turn(-1),
        2 => turn(1),
        9 | 10 => {
            if content::sidebar_open() || content::overlay_visible() { return; }
            if LONG_EVER && CLOCK.wrapping_sub(LAST_LONG) <= 1200 { return; } // one hold = one toggle
            LAST_LONG = CLOCK; LONG_EVER = true;
            if HAVE_CARD { command(b"listen"); }
        }
        12 => return,
        _ => return,
    }
    render();
}

// Capture is owned by the phone companion; the host also releases it on app switch.
#[no_mangle]
pub extern "C" fn app_stop() {}
