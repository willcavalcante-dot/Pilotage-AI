//! Pilotage Nav - waypoint navigation for Mira glasses.
//! The phone owns GPS, the route and the buoys; it sends route geometry in a
//! local metric frame (x east, y north, metres) and a small realtime fix.
//! The glasses own heading (IMU yaw), map projection and all drawing.
#![no_std]
#![allow(static_mut_refs)]
#[path = "../Shared/companion.rs"] mod companion;
#[path = "../Shared/content.rs"] mod content;
#[path = "../PilotageAI/ui.rs"] mod ui;
#[path = "../PilotageAI/json.rs"] mod json;
use ui::*;

// Compass with a navigation arrow.
app_icon!(content::app_icon::Icon::new()
    .circle(16, 16, 14).line(16, 6, 10, 24).line(16, 6, 22, 24).line(10, 24, 16, 19).line(22, 24, 16, 19).0);

#[link(wasm_import_module = "mira")]
extern "C" {
    fn imu_yaw_cdeg() -> i32;
    fn imu_ready() -> i32;
    fn imu_share_thresholds(enabled: i32) -> i32;
    fn ble_send(method: i32, payload: *const u8, len: i32) -> i32;
    fn foreground_interval_ms(ms: i32) -> i32;
    fn device_status(out: *mut u8, cap: i32) -> i32;
}
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

const APP: &[u8] = b"Pilotage Nav";
static mut BRIDGE: companion::Companion<3072, 160> = companion::Companion::new(APP);
static mut RT: companion::Realtime = companion::Realtime::new(APP);

// ---------- route geometry (from the phone) ----------
const MAXW: usize = 24;
const MAXB: usize = 48;
const NAME: usize = 14;
static mut WX: [i32; MAXW] = [0; MAXW];
static mut WY: [i32; MAXW] = [0; MAXW];
static mut WN: [[u8; NAME]; MAXW] = [[0; NAME]; MAXW];
static mut WL: [u8; MAXW] = [0; MAXW];
static mut NW: usize = 0;
static mut BX: [i32; MAXB] = [0; MAXB];
static mut BY: [i32; MAXB] = [0; MAXB];
static mut BK: [u8; MAXB] = [0; MAXB];
static mut NB: usize = 0;
static mut GEO: i32 = -1;

// ---------- realtime fix (from the phone) ----------
static mut HAVE: bool = false; // any realtime scene received
static mut FIX: bool = false;
static mut PX: i32 = 0;
static mut PY: i32 = 0;
static mut COG: i32 = -1; // deg*10, -1 unknown
static mut SOG: i32 = 0; // knots*10
static mut ACT: i32 = -1; // active waypoint index
static mut XTE: i32 = 0; // metres, + = boat right of track
static mut PHDG: i32 = -1; // phone compass deg*10
static mut ARR: i32 = 30;
static mut ALR: i32 = 60;
static mut PGEO: i32 = -1; // phone's geometry revision
static mut NAV: bool = false;
static mut SIM: bool = false;
static mut DONE: bool = false;
static mut RT_AGE: u32 = 99_999;

// ---------- local state ----------
static mut YAW: i32 = 0;
static mut IMU_OK: bool = false;
static mut OFF: i32 = 0;
static mut CAL: bool = false;
static mut VIEW: u8 = 0; // 0 map, 1 steer
static mut ORIENT: u8 = 0; // 0 head-up, 1 course-up, 2 north-up
static mut ZOOM: usize = 0;
const ZOOMS: [i32; 9] = [0, 150, 300, 600, 1200, 2500, 5000, 10_000, 20_000];
static mut MENU: bool = false;
static mut SEL: usize = 0;
static mut BANNER: [u8; 48] = [0; 48];
static mut BLEN: usize = 0;
static mut BANNER_MS: u32 = 0;
static mut ALERT_B: i32 = -1;
static mut LAST_ACT: i32 = -1;
static mut LAST_DONE: bool = false;
static mut DIRTY: bool = true;
static mut DRAWN_H: i32 = -99_999;
static mut SYNC_MS: u32 = 0;
static mut CTRL_MS: u32 = 0;
static mut EVQ: [u8; 8] = [0; 8];
static mut EVN: usize = 0;
static mut LINK: bool = true;
static mut STATUS_MS: u32 = 0;

// ---------- math (no_std) ----------
fn norm(v: i32) -> i32 { v.rem_euclid(3600) }
/// Signed shortest difference a-b in deg*10, -1800..1800.
fn diff(a: i32, b: i32) -> i32 { (a - b + 5400).rem_euclid(3600) - 1800 }
fn sin_d(deg: f32) -> f32 {
    let mut x = deg;
    while x > 180.0 { x -= 360.0; }
    while x < -180.0 { x += 360.0; }
    if x > 90.0 { x = 180.0 - x; } else if x < -90.0 { x = -180.0 - x; }
    let r = x * 0.017_453_292;
    let r2 = r * r;
    r * (1.0 - r2 / 6.0 * (1.0 - r2 / 20.0 * (1.0 - r2 / 42.0)))
}
fn cos_d(deg: f32) -> f32 { sin_d(deg + 90.0) }
fn atan_unit(z: f32) -> f32 { (0.785_398_2 * z + z * (1.0 - z) * (0.2447 + 0.0663 * z)) * 57.295_78 }
/// Compass bearing (deg, 0..360) of the vector east=dx, north=dy.
fn bearing(dx: f32, dy: f32) -> f32 {
    let (ax, ay) = (abs(dx), abs(dy));
    if ax == 0.0 && ay == 0.0 { return 0.0; }
    // angle from north towards east, in the first quadrant
    let a = if ay >= ax { atan_unit(ax / ay) } else { 90.0 - atan_unit(ay / ax) };
    let a = if dy < 0.0 { 180.0 - a } else { a };
    if dx < 0.0 { 360.0 - a } else { a }
}
fn abs(v: f32) -> f32 { if v < 0.0 { -v } else { v } }
fn sqrt(v: f32) -> f32 {
    if v <= 0.0 { return 0.0; }
    let mut g = f32::from_bits((v.to_bits() >> 1) + 0x1fc0_0000);
    for _ in 0..4 { g = 0.5 * (g + v / g); }
    g
}

// ---------- text building ----------
struct B { b: [u8; 64], n: usize }
impl B {
    const fn new() -> Self { Self { b: [0; 64], n: 0 } }
    fn s(&mut self, v: &[u8]) -> &mut Self {
        let k = v.len().min(64 - self.n);
        self.b[self.n..self.n + k].copy_from_slice(&v[..k]);
        self.n += k;
        self
    }
    fn i(&mut self, v: i32) -> &mut Self {
        if v < 0 { self.s(b"-"); }
        let mut t = [0u8; 10];
        let (mut k, mut u) = (10, v.unsigned_abs());
        loop { k -= 1; t[k] = b'0' + (u % 10) as u8; u /= 10; if u == 0 { break; } }
        self.s(&t[k..])
    }
    /// Three-digit bearing from deg*10.
    fn deg(&mut self, v10: i32) -> &mut Self {
        let d = norm(v10 + 5) / 10;
        let t = [b'0' + (d / 100) as u8, b'0' + (d / 10 % 10) as u8, b'0' + (d % 10) as u8];
        self.s(&t)
    }
    /// Tenths with a comma decimal separator.
    fn tenths(&mut self, v: i32) -> &mut Self {
        if v < 0 { self.s(b"-"); }
        let u = v.unsigned_abs() as i32;
        self.i(u / 10).s(b",").i(u % 10)
    }
    fn dist(&mut self, m: f32) -> &mut Self {
        if m < 926.0 { return self.i((m + 0.5) as i32).s(b" m"); }
        let nm = m / 1852.0;
        if nm < 10.0 {
            let c = (nm * 100.0 + 0.5) as i32;
            self.i(c / 100).s(b",");
            if c % 100 < 10 { self.s(b"0"); }
            self.i(c % 100).s(b" NM")
        } else { self.tenths((nm * 10.0 + 0.5) as i32).s(b" NM") }
    }
    fn get(&self) -> &[u8] { &self.b[..self.n] }
}

unsafe fn banner(s: &[u8]) {
    BLEN = s.len().min(BANNER.len());
    BANNER[..BLEN].copy_from_slice(&s[..BLEN]);
    BANNER_MS = 3500;
    DIRTY = true;
}
unsafe fn cue() { let c = [28u8]; ble_send(0x0066, c.as_ptr(), 1); }

// ---------- phone messages ----------
fn num(v: Option<&[u8]>) -> i32 { json::int(v, 0) }
fn unquote(v: Option<&[u8]>) -> &[u8] {
    match v { Some(v) if v.len() >= 2 && v[0] == b'"' => &v[1..v.len() - 1], _ => b"" }
}
unsafe fn parse_geo(m: &[u8]) {
    GEO = json::int(json::get(m, b"g"), -1);
    NW = 0;
    for rec in unquote(json::get(m, b"w")).split(|&c| c == b'|') {
        if NW >= MAXW || rec.is_empty() { continue; }
        let mut it = rec.splitn(3, |&c| c == b',');
        WX[NW] = num(it.next());
        WY[NW] = num(it.next());
        let name = it.next().unwrap_or(b"");
        let n = name.len().min(NAME);
        WN[NW][..n].copy_from_slice(&name[..n]);
        WL[NW] = n as u8;
        NW += 1;
    }
    NB = 0;
    for rec in unquote(json::get(m, b"b")).split(|&c| c == b'|') {
        if NB >= MAXB || rec.is_empty() { continue; }
        let mut it = rec.splitn(3, |&c| c == b',');
        BX[NB] = num(it.next());
        BY[NB] = num(it.next());
        BK[NB] = num(it.next()).clamp(0, 9) as u8;
        NB += 1;
    }
    ALERT_B = -1;
    DIRTY = true;
}
unsafe fn parse_rt(s: &[u8]) {
    let g = |k: &[u8], d: i32| json::int(json::get(s, k), d);
    HAVE = true;
    RT_AGE = 0;
    FIX = g(b"f", 0) != 0;
    PX = g(b"x", 0);
    PY = g(b"y", 0);
    COG = g(b"c", -1);
    SOG = g(b"s", 0);
    ACT = g(b"a", -1);
    XTE = g(b"e", 0);
    PHDG = g(b"p", -1);
    ARR = g(b"r", 30);
    ALR = g(b"b", 60);
    PGEO = g(b"g", -1);
    NAV = g(b"n", 0) != 0;
    SIM = g(b"m", 0) != 0;
    DONE = g(b"d", 0) != 0;
    DIRTY = true;
}
const EV_HELLO: u8 = 0;
const EV_NEXT: u8 = 1;
const EV_PREV: u8 = 2;
const EV_MARK: u8 = 3;
const EV_MOB: u8 = 4;
const EV_SYNC: u8 = 5;
unsafe fn queue(code: u8) {
    if EVQ[..EVN].contains(&code) { return; }
    if EVN < EVQ.len() { EVQ[EVN] = code; EVN += 1; }
}
unsafe fn flush() {
    if EVN == 0 { return; }
    let msg: &[u8] = match EVQ[0] {
        EV_NEXT => b"{\"t\":\"next\"}",
        EV_PREV => b"{\"t\":\"prev\"}",
        EV_MARK => b"{\"t\":\"mark\"}",
        EV_MOB => b"{\"t\":\"mob\"}",
        EV_SYNC => b"{\"t\":\"sync\"}",
        _ => b"{\"t\":\"hello\"}",
    };
    if BRIDGE.send(msg) {
        EVQ.copy_within(1..EVN, 0);
        EVN -= 1;
    }
}

// ---------- derived navigation values ----------
fn head() -> i32 { unsafe { norm(YAW + OFF) } }
unsafe fn active() -> Option<usize> {
    if ACT >= 0 && (ACT as usize) < NW { Some(ACT as usize) } else { None }
}
/// (bearing deg*10, distance m) from the boat to the active waypoint.
unsafe fn leg() -> Option<(i32, f32)> {
    let a = active()?;
    if !FIX { return None; }
    let (dx, dy) = ((WX[a] - PX) as f32, (WY[a] - PY) as f32);
    Some(((bearing(dx, dy) * 10.0 + 0.5) as i32 % 3600, sqrt(dx * dx + dy * dy)))
}
fn moving() -> bool { unsafe { COG >= 0 && SOG >= 10 } }
/// The course actually being made: COG when under way, else where the bow/head points.
fn actual() -> (i32, bool) { if moving() { unsafe { (COG, true) } } else { (head(), false) } }
unsafe fn nearest_buoy() -> Option<(usize, f32)> {
    if !FIX { return None; }
    let mut best: Option<(usize, f32)> = None;
    for i in 0..NB {
        let (dx, dy) = ((BX[i] - PX) as f32, (BY[i] - PY) as f32);
        let d = sqrt(dx * dx + dy * dy);
        if best.map_or(true, |(_, b)| d < b) { best = Some((i, d)); }
    }
    best
}
const BUOY_NAMES: [&[u8]; 10] = [b"Marca", b"Bombordo", b"Boreste", b"Cardinal N", b"Cardinal L",
    b"Cardinal S", b"Cardinal O", b"Perigo isolado", b"\xc3\x81guas seguras", b"Especial"];

// ---------- drawing ----------
unsafe fn buoy(k: u8, x: i32, y: i32, c: i32) {
    match k {
        1 => fill_rect(x - 6, y - 6, 12, 12, c),                       // port: can
        2 => fill_triangle(x - 7, y + 6, x + 7, y + 6, x, y - 8, c),     // starboard: cone
        3 => { fill_triangle(x - 5, y - 1, x + 5, y - 1, x, y - 9, c); fill_triangle(x - 5, y + 8, x + 5, y + 8, x, y, c); }
        4 => { fill_triangle(x - 5, y - 1, x + 5, y - 1, x, y - 9, c); fill_triangle(x - 5, y + 1, x + 5, y + 1, x, y + 9, c); }
        5 => { fill_triangle(x - 5, y - 9, x + 5, y - 9, x, y - 1, c); fill_triangle(x - 5, y, x + 5, y, x, y + 8, c); }
        6 => { fill_triangle(x - 5, y - 9, x + 5, y - 9, x, y - 1, c); fill_triangle(x - 5, y + 9, x + 5, y + 9, x, y + 1, c); }
        7 => { fill_circle(x, y - 5, 4, c); fill_circle(x, y + 4, 4, c); }
        8 => { stroke_circle(x, y, 7, 2, c); fill_circle(x, y, 3, c); }
        9 => { line(x - 6, y - 6, x + 6, y + 6, 3, c); line(x - 6, y + 6, x + 6, y - 6, 3, c); }
        _ => fill_circle(x, y, 5, c),
    }
}

const CX: f32 = 320.0;
const CY: f32 = 278.0;
const R: f32 = 176.0;
const CLIP: [f32; 4] = [0.0, 90.0, 640.0, 470.0];
/// Liang-Barsky clip of a segment to the map area.
fn clip(mut x0: f32, mut y0: f32, mut x1: f32, mut y1: f32) -> Option<(i32, i32, i32, i32)> {
    let (dx, dy) = (x1 - x0, y1 - y0);
    let (mut t0, mut t1) = (0.0f32, 1.0f32);
    for (p, q) in [(-dx, x0 - CLIP[0]), (dx, CLIP[2] - x0), (-dy, y0 - CLIP[1]), (dy, CLIP[3] - y0)] {
        if p == 0.0 { if q < 0.0 { return None; } continue; }
        let r = q / p;
        if p < 0.0 { if r > t1 { return None; } if r > t0 { t0 = r; } }
        else { if r < t0 { return None; } if r < t1 { t1 = r; } }
    }
    let (ox, oy) = (x0, y0);
    x0 = ox + t0 * dx; y0 = oy + t0 * dy; x1 = ox + t1 * dx; y1 = oy + t1 * dy;
    Some((x0 as i32, y0 as i32, x1 as i32, y1 as i32))
}
fn inside(x: f32, y: f32) -> bool { x > 6.0 && x < 634.0 && y > CLIP[1] + 6.0 && y < CLIP[3] - 4.0 }

struct Proj { ox: f32, oy: f32, s: f32, sv: f32, cv: f32 }
impl Proj {
    fn p(&self, x: i32, y: i32) -> (f32, f32) {
        let (dx, dy) = (x as f32 - self.ox, y as f32 - self.oy);
        (CX + (dx * self.cv - dy * self.sv) * self.s, CY - (dx * self.sv + dy * self.cv) * self.s)
    }
}
/// Point on the range ring at compass angle `deg` relative to the view.
fn ring(rel: f32, r: f32) -> (i32, i32) { ((CX + r * sin_d(rel)) as i32, (CY - r * cos_d(rel)) as i32) }

unsafe fn view_heading() -> i32 {
    match ORIENT {
        0 => if IMU_OK { head() } else if COG >= 0 { COG } else { 0 },
        1 => if COG >= 0 { COG } else { head() },
        _ => 0,
    }
}

unsafe fn top_bar() {
    let l = leg();
    let (act, cog) = actual();
    let cols: [(&[u8], B); 4] = [
        (b"RUMO", { let mut b = B::new(); if let Some((brg, _)) = l { b.deg(brg); } else { b.s(b"---"); } b }),
        (b"DIST", { let mut b = B::new(); if let Some((_, d)) = l { b.dist(d); } else { b.s(b"--"); } b }),
        (if cog { b"REAL (COG)" } else { b"PROA" }, { let mut b = B::new(); b.deg(act); b }),
        (b"VEL", { let mut b = B::new(); if FIX { b.tenths(SOG).s(b" n\xc3\xb3s"); } else { b.s(b"--"); } b }),
    ];
    for (k, (lab, val)) in cols.iter().enumerate() {
        let x = 14 + k as i32 * 156;
        raw(x, 42, 150, 8, F18, 0, lab);
        raw(x, 60, 150, 15, F24, 0, val.get());
    }
}

unsafe fn draw_map() {
    top_bar();
    let v = view_heading();
    let vd = v as f32 / 10.0;
    let l = leg();
    let (ox, oy) = if FIX { (PX, PY) } else if let Some(a) = active() { (WX[a], WY[a]) } else if NW > 0 { (WX[0], WY[0]) } else { (0, 0) };
    let range = if ZOOM == 0 {
        let want = l.map_or(600.0, |(_, d)| d * 1.25);
        let mut r = ZOOMS[ZOOMS.len() - 1];
        for z in ZOOMS[1..].iter() { if *z as f32 >= want { r = *z; break; } }
        r
    } else { ZOOMS[ZOOM] };
    let pr = Proj { ox: ox as f32, oy: oy as f32, s: R / range as f32, sv: sin_d(vd), cv: cos_d(vd) };

    stroke_circle(CX as i32, CY as i32, R as i32, 1, 4);
    stroke_circle(CX as i32, CY as i32, (R / 2.0) as i32, 1, 2);
    let (nx, ny) = ring(-vd, R - 30.0);
    fill_circle(nx, ny, 12, 0);
    raw(nx - 10, ny - 11, 20, 12, F18, 1, b"N");

    // route legs (passed legs dimmer)
    let a = active().unwrap_or(0);
    for i in 1..NW {
        let (x0, y0) = pr.p(WX[i - 1], WY[i - 1]);
        let (x1, y1) = pr.p(WX[i], WY[i]);
        if let Some((a0, b0, a1, b1)) = clip(x0, y0, x1, y1) { line(a0, b0, a1, b1, 2, if i <= a { 3 } else { 7 }); }
    }
    if let (Some(ai), true) = (active(), FIX) {
        let (x1, y1) = pr.p(WX[ai], WY[ai]);
        if let Some((a0, b0, a1, b1)) = clip(CX, CY, x1, y1) { line(a0, b0, a1, b1, 3, 12); }
    }
    for i in 0..NB {
        let (x, y) = pr.p(BX[i], BY[i]);
        if inside(x, y) { buoy(BK[i], x as i32, y as i32, if ALERT_B == i as i32 { 15 } else { 11 }); }
    }
    for i in 0..NW {
        let (x, y) = pr.p(WX[i], WY[i]);
        if !inside(x, y) { continue; }
        let (xi, yi) = (x as i32, y as i32);
        if Some(i) == active() {
            fill_circle(xi, yi, 9, 15);
            fill_circle(xi, yi, 4, 0);
        } else { stroke_circle(xi, yi, 7, 2, if i < a { 5 } else { 10 }); }
        if Some(i) == active() || Some(i) == active().map(|k| k + 1) {
            label(xi + 12, yi - 10, 150, if Some(i) == active() { 15 } else { 9 }, F18, 0, &WN[i][..WL[i] as usize]);
        }
    }
    // boat: pointing along COG when moving, else along the bow/head
    if FIX {
        let (act, _) = actual();
        let rel = (act - v) as f32 / 10.0;
        let (tx, ty) = ring(rel, 16.0);
        let (lx, ly) = ring(rel + 140.0, 12.0);
        let (rx, ry) = ring(rel - 140.0, 12.0);
        fill_triangle(tx, ty, lx, ly, rx, ry, 15);
    } else {
        stroke_circle(CX as i32, CY as i32, 6, 2, 8);
    }
    // ring markers: desired course (filled) and course over ground (hollow)
    if let Some((brg, _)) = l {
        let rel = (brg - v) as f32 / 10.0;
        let (tx, ty) = ring(rel, R - 16.0);
        let (lx, ly) = ring(rel - 4.0, R + 2.0);
        let (rx, ry) = ring(rel + 4.0, R + 2.0);
        fill_triangle(tx, ty, lx, ly, rx, ry, 15);
    }
    if moving() {
        let (x0, y0) = ring((COG - v) as f32 / 10.0, R - 14.0);
        let (x1, y1) = ring((COG - v) as f32 / 10.0, R + 8.0);
        line(x0, y0, x1, y1, 3, 9);
    }
    let mut b = B::new();
    if range >= 1852 { b.i(range / 1852).s(b",").i(range % 1852 * 10 / 1852).s(b" NM"); } else { b.i(range).s(b" m"); }
    if ZOOM == 0 { b.s(b" auto"); }
    raw(14, 446, 200, 8, F18, 0, b.get());
    raw(426, 446, 200, 8, F18, 2, match ORIENT { 0 => b"PROA", 1 => b"RUMO", _ => b"NORTE" });
}

unsafe fn draw_steer() {
    let l = leg();
    let (act, cog) = actual();
    let hv = head();
    // header: active waypoint and cross-track error
    let mut b = B::new();
    if let Some(a) = active() { b.s(b"WP ").i(a as i32 + 1).s(b"/").i(NW as i32).s(b"  ").s(&WN[a][..WL[a] as usize]); }
    else { b.s(b"Sem rota ativa"); }
    label(14, 44, 420, 12, F24, 0, b.get());
    if l.is_some() {
        let mut e = B::new();
        e.s(b"XTE ").i(XTE.abs()).s(b" m");
        if XTE.abs() >= 1 { e.s(if XTE > 0 { b" BE" } else { b" BB" }); }
        raw(430, 46, 196, 10, F18, 2, e.get());
    }

    // compass tape centred on where the head points
    let top = 84;
    let base = 152;
    line(20, base, 620, base, 1, 4);
    let first = (hv - 600 + 49) / 50 * 50;
    let mut d = first;
    while d <= hv + 600 {
        let x = 320 + (d - hv) / 2;
        let dn = norm(d);
        let big = dn % 100 == 0;
        line(x, base - if big { 16 } else { 8 }, x, base, if big { 2 } else { 1 }, if big { 9 } else { 5 });
        if dn % 300 == 0 {
            let mut t = B::new();
            match dn { 0 => { t.s(b"N"); } 900 => { t.s(b"L"); } 1800 => { t.s(b"S"); } 2700 => { t.s(b"O"); } _ => { t.deg(dn); } }
            raw(x - 30, top + 24, 60, if dn % 900 == 0 { 15 } else { 9 }, F18, 1, t.get());
        }
        d += 50;
    }
    fill_triangle(312, base + 14, 328, base + 14, 320, base + 2, 15);
    let mark = |v10: i32| -> (i32, i32) {
        let rel = diff(v10, hv);
        (320 + rel.clamp(-600, 600) / 2, rel)
    };
    if moving() {
        let (x, _) = mark(COG);
        stroke_round_rect(x - 7, top, 14, 22, 3, 2, 10);
    }
    if let Some((brg, _)) = l {
        let (x, rel) = mark(brg);
        if rel.abs() <= 600 { fill_triangle(x - 11, top, x + 11, top, x, top + 20, 15); }
        else if rel > 0 { fill_triangle(606, top, 606, top + 22, 626, top + 11, 15); }
        else { fill_triangle(34, top, 34, top + 22, 14, top + 11, 15); }
    }

    // desired vs actual course
    raw(40, 168, 260, 8, F18, 1, b"RUMO DESEJADO");
    raw(340, 168, 260, 8, F18, 1, if cog { b"RUMO REAL (COG)" } else { b"PROA (parado)" });
    let mut s = B::new();
    if let Some((brg, _)) = l { s.deg(brg); } else { s.s(b"---"); }
    raw(40, 190, 260, 15, 3, 1, s.get());
    let mut r = B::new();
    r.deg(act);
    raw(340, 190, 260, if cog { 15 } else { 9 }, 3, 1, r.get());

    // steering cue
    let y = 258;
    if DONE {
        raw(20, y, 600, 15, F32, 1, b"DESTINO ALCAN\xc3\x87ADO");
    } else if let Some((brg, _)) = l {
        let c = diff(brg, act);
        let deg = (c.abs() + 5) / 10;
        if deg <= 3 {
            raw(20, y, 600, 15, F32, 1, b"NO RUMO");
        } else {
            let mut t = B::new();
            t.i(deg).s(if c > 0 { b" para BORESTE" } else { b" para BOMBORDO" });
            raw(90, y, 460, 15, F32, 1, t.get());
            if c > 0 { fill_triangle(560, y - 2, 560, y + 38, 600, y + 18, 15); }
            else { fill_triangle(80, y - 2, 80, y + 38, 40, y + 18, 15); }
        }
    } else if !FIX {
        raw(20, y, 600, 10, F24, 1, b"Aguardando GPS do telefone");
    } else {
        raw(20, y, 600, 10, F24, 1, b"Inicie a navega\xc3\xa7\xc3\xa3o no telefone");
    }

    // data row
    let mut cells: [(&[u8], B); 4] = [(b"DIST", B::new()), (b"VEL", B::new()), (b"ETA", B::new()), (b"CHEGADA", B::new())];
    if let Some((brg, dist)) = l {
        cells[0].1.dist(dist);
        // time to go from the speed made good towards the waypoint
        let vmg = if moving() { SOG as f32 / 10.0 * cos_d(diff(COG, brg) as f32 / 10.0) } else { 0.0 };
        if vmg > 0.2 {
            let min = (dist / (vmg * 0.514_444) / 60.0 + 0.5) as i32;
            if min >= 60 { cells[2].1.i(min / 60).s(b"h").s(if min % 60 < 10 { b"0" } else { b"" }).i(min % 60); }
            else { cells[2].1.i(min).s(b" min"); }
        } else { cells[2].1.s(b"--"); }
    } else { cells[0].1.s(b"--"); cells[2].1.s(b"--"); }
    if FIX { cells[1].1.tenths(SOG).s(b" n\xc3\xb3s"); } else { cells[1].1.s(b"--"); }
    cells[3].1.i(ARR).s(b" m");
    for (k, (lab, val)) in cells.iter().enumerate() {
        let x = 14 + k as i32 * 156;
        raw(x, 330, 150, 8, F18, 0, lab);
        raw(x, 350, 150, 15, F24, 0, val.get());
    }
    raw(14, 446, 612, 6, F18, 1, b"Deslize: mapa  |  Toque longo: menu");
}

const MENU_N: usize = 7;
unsafe fn menu_item(i: usize, b: &mut B) {
    match i {
        0 => { b.s(b"Pr\xc3\xb3ximo waypoint"); }
        1 => { b.s(b"Waypoint anterior"); }
        2 => { b.s(b"Marcar posi\xc3\xa7\xc3\xa3o"); }
        3 => { b.s(b"Homem ao mar (MOB)"); }
        4 => { b.s(b"Calibrar proa (olhe p/ proa)"); }
        5 => { b.s(b"Mapa: ").s(match ORIENT { 0 => b"proa para cima" as &[u8], 1 => b"rumo para cima", _ => b"norte para cima" }); }
        _ => { b.s(b"Fechar"); }
    }
}
unsafe fn draw_menu() {
    let (x, y, w, h) = (110, 92, 420, 40 + MENU_N as i32 * 44);
    fill_round_rect(x, y, w, h, 14, 0);
    stroke_round_rect(x, y, w, h, 14, 2, 10);
    for i in 0..MENU_N {
        let ry = y + 20 + i as i32 * 44;
        if i == SEL { fill_round_rect(x + 12, ry - 4, w - 24, 40, 10, 3); stroke_round_rect(x + 12, ry - 4, w - 24, 40, 10, 2, 15); }
        let mut b = B::new();
        menu_item(i, &mut b);
        label(x + 28, ry + 2, w - 56, if i == SEL { 15 } else { 9 }, F24, 0, b.get());
    }
    content::cursor(x + w - 30, y + 36 + SEL as i32 * 44, true);
}

unsafe fn draw_status() {
    // the most important message wins the banner slot
    let mut b = B::new();
    let mut strong = false;
    if BANNER_MS > 0 { b.s(&BANNER[..BLEN]); strong = true; }
    else if ALERT_B >= 0 && (ALERT_B as usize) < NB && FIX {
        let i = ALERT_B as usize;
        let (dx, dy) = ((BX[i] - PX) as f32, (BY[i] - PY) as f32);
        b.s(b"BOIA ").s(BUOY_NAMES[BK[i] as usize]).s(b"  ").dist(sqrt(dx * dx + dy * dy)).s(b"  ").deg((bearing(dx, dy) * 10.0) as i32);
        strong = true;
    }
    else if !LINK { b.s(b"Telefone desconectado"); }
    else if !HAVE || RT_AGE > 6000 { b.s(b"Abra Pilotage Nav no telefone"); }
    else if NW == 0 && NB == 0 { b.s(b"Adicione waypoints no telefone"); }
    else if !FIX { b.s(b"Aguardando GPS do telefone"); }
    else if SIM { b.s(b"SIMULA\xc3\x87\xc3\x83O"); }
    if b.n == 0 { return; }
    let w = (width(b.get(), F24) + 36).min(600);
    let x = 320 - w / 2;
    let y = if VIEW == 0 { 404 } else { 396 };
    fill_round_rect(x, y, w, 38, 12, 0);
    stroke_round_rect(x, y, w, 38, 12, 2, if strong { 15 } else { 6 });
    label(x + 18, y + 4, w - 36, if strong { 15 } else { 10 }, F24, 0, b.get());
}

unsafe fn render() {
    begin();
    if VIEW == 0 { draw_map(); } else { draw_steer(); }
    draw_status();
    if MENU { draw_menu(); } else { content::cursor(614, 440, false); }
    present();
    DIRTY = false;
    DRAWN_H = head();
}

// ---------- lifecycle ----------
#[no_mangle]
pub unsafe extern "C" fn app_init() {
    BRIDGE = companion::Companion::new(APP);
    RT = companion::Realtime::new(APP);
    NW = 0; NB = 0; GEO = -1; HAVE = false; FIX = false; MENU = false; VIEW = 0; EVN = 0;
    DIRTY = true; BANNER_MS = 0; ALERT_B = -1; LAST_ACT = -1; LAST_DONE = false; RT_AGE = 99_999;
    content::holds_local(true);
    imu_share_thresholds(1); // keep the look-up dashboard alongside heading
    foreground_interval_ms(100);
    queue(EV_HELLO);
    YAW = imu_yaw_cdeg() / 10;
    render();
}

#[no_mangle]
pub unsafe extern "C" fn app_render(ms: i32) {
    let dt = ms.clamp(0, 1000) as u32;
    if content::context_changed() { DIRTY = true; }

    if let Some(m) = BRIDGE.tick(dt) {
        if json::get(m, b"t") == Some(b"\"geo\"") { parse_geo(m); }
    }
    let mut ctl = B::new();
    CTRL_MS += dt;
    if CTRL_MS >= 500 {
        CTRL_MS = 0;
        ctl.s(b"{\"h\":").i(head()).s(b",\"g\":").i(GEO).s(b"}");
        RT.send(ctl.get());
    }
    if let Some(s) = RT.tick(dt) {
        let mut copy = [0u8; 384];
        let n = s.len().min(384);
        copy[..n].copy_from_slice(&s[..n]);
        parse_rt(&copy[..n]);
    }
    RT_AGE = RT_AGE.saturating_add(dt);

    // geometry out of date: ask the phone again (rate-limited)
    SYNC_MS = SYNC_MS.saturating_add(dt);
    if HAVE && PGEO >= 0 && PGEO != GEO && SYNC_MS >= 3000 { SYNC_MS = 0; queue(EV_SYNC); }
    flush();

    // heading
    let yaw = imu_yaw_cdeg();
    IMU_OK = imu_ready() != 0;
    if IMU_OK { YAW = norm(yaw / 10); }

    // arrivals and buoy alerts
    if HAVE && ACT != LAST_ACT {
        if LAST_ACT >= 0 && ACT > LAST_ACT && NAV {
            let mut b = B::new();
            b.s(b"Waypoint ").i(LAST_ACT + 1).s(b" alcan\xc3\xa7ado");
            banner(b.get());
            cue();
        }
        LAST_ACT = ACT;
    }
    if DONE != LAST_DONE {
        if DONE { banner(b"Destino alcan\xc3\xa7ado"); cue(); }
        LAST_DONE = DONE;
    }
    let near = nearest_buoy().filter(|(_, d)| *d <= ALR as f32).map(|(i, _)| i as i32).unwrap_or(-1);
    if near != ALERT_B {
        if near >= 0 { cue(); }
        ALERT_B = near;
        DIRTY = true;
    }
    if BANNER_MS > 0 {
        BANNER_MS = BANNER_MS.saturating_sub(dt);
        if BANNER_MS == 0 { DIRTY = true; }
    }
    STATUS_MS += dt;
    if STATUS_MS >= 1000 {
        STATUS_MS = 0;
        let mut st = [0u8; 10];
        if device_status(st.as_mut_ptr(), 10) == 10 {
            let link = st[3] != 0;
            if link != LINK { LINK = link; DIRTY = true; }
        }
        if RT_AGE > 6000 && RT_AGE < 7000 { DIRTY = true; }
    }

    let uses_head = VIEW == 1 || ORIENT == 0;
    if DIRTY || (uses_head && diff(head(), DRAWN_H).abs() >= 8) { render(); }
}

unsafe fn activate(i: usize) {
    match i {
        0 => queue(EV_NEXT),
        1 => queue(EV_PREV),
        2 => { queue(EV_MARK); banner(b"Posi\xc3\xa7\xc3\xa3o marcada"); }
        3 => { queue(EV_MOB); banner(b"MOB: navegando de volta"); cue(); }
        4 => {
            let r = if moving() { COG } else { PHDG };
            if r >= 0 && IMU_OK { OFF = norm(r - YAW); CAL = true; banner(b"Proa calibrada"); }
            else { banner(b"Calibre andando a +1 n\xc3\xb3"); }
        }
        5 => { ORIENT = (ORIENT + 1) % 3; return; }
        _ => {}
    }
    MENU = false;
}

#[no_mangle]
pub unsafe extern "C" fn app_event(e: i32) {
    if MENU {
        match e {
            1 => SEL = (SEL + MENU_N - 1) % MENU_N,
            2 => SEL = (SEL + 1) % MENU_N,
            0 => activate(SEL),
            9 => MENU = false,
            _ => return,
        }
    } else {
        match e {
            1 | 2 => VIEW = 1 - VIEW,
            0 => if VIEW == 0 { ZOOM = (ZOOM + 1) % ZOOMS.len(); } else { VIEW = 0; },
            9 => { if content::sidebar_open() || content::overlay_visible() { return; } MENU = true; SEL = 0; }
            _ => return, // hold start/end: nothing held
        }
    }
    DIRTY = true;
    render();
}

#[no_mangle]
pub extern "C" fn app_stop() {}
