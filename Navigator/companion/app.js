/* Pilotage Nav companion: route & buoy planner, GPS source and glasses link.
 * Geometry goes to the glasses in a local metric frame (x east, y north, m)
 * through the ordered channel; the live fix goes through the realtime channel. */
(function () {
  'use strict';
  var MC = window.miraCompanion || {
    sendToApp: function () { return Promise.resolve(); }, setLatestForApp: function () { return Promise.resolve(); },
    onFromApp: function () { return function () {}; },
    storeGet: function (k) { return Promise.resolve(localStorage.getItem(k)); },
    storeSet: function (k, v) { localStorage.setItem(k, v); return Promise.resolve(); }
  };
  var KEY = 'pilotage-nav-v1', MAXW = 24, MAXB_GLASSES = 48, MAXB = 150;
  var TYPES = [
    { n: 'Marca', c: ['#ddd', '#ddd'] }, { n: 'Lateral bombordo', c: ['#e53935', '#2e7d32'] }, { n: 'Lateral boreste', c: ['#2e7d32', '#e53935'] },
    { n: 'Cardinal Norte', c: ['#fdd835', '#fdd835'] }, { n: 'Cardinal Leste', c: ['#fdd835', '#fdd835'] }, { n: 'Cardinal Sul', c: ['#fdd835', '#fdd835'] },
    { n: 'Cardinal Oeste', c: ['#fdd835', '#fdd835'] }, { n: 'Perigo isolado', c: ['#222', '#222'] }, { n: 'Águas seguras', c: ['#e53935', '#e53935'] },
    { n: 'Especial', c: ['#fdd835', '#fdd835'] }
  ];
  var S = { wps: [], buoys: [], set: { arr: 30, alr: 60, iala: 'B', simx: 1 }, view: { lat: -22.905, lon: -43.17, z: 13 }, seq: 1 };
  var nav = { on: false, active: 0, done: false, legStart: null };
  var fix = null, prevFix = null, phoneHdg = null, glassesHdg = null, glassesSeen = 0;
  var geoRev = 1, origin = null, lastGeoPush = 0, mode = 'wp', selected = null, xteNow = 0;
  var sim = { on: false, timer: 0, lat: 0, lon: 0, hdg: 0 };
  var $ = function (id) { return document.getElementById(id); };
  var R2D = 180 / Math.PI, D2R = Math.PI / 180;

  // ---------- geometry ----------
  function computeOrigin() {
    var p = S.wps[0] || S.buoys[0] || fix;
    origin = p ? { lat: p.lat, lon: p.lon } : null;
  }
  function local(lat, lon) {
    var k = Math.cos(origin.lat * D2R);
    return [(lon - origin.lon) * 111320 * k, (lat - origin.lat) * 110574];
  }
  function fromLocal(x, y) { return { lat: origin.lat + y / 110574, lon: origin.lon + x / (111320 * Math.cos(origin.lat * D2R)) }; }
  function brgDist(a, b) { // a,b {lat,lon}
    var k = Math.cos((a.lat + b.lat) / 2 * D2R), dx = (b.lon - a.lon) * 111320 * k, dy = (b.lat - a.lat) * 110574;
    return [(Math.atan2(dx, dy) * R2D + 360) % 360, Math.hypot(dx, dy)];
  }
  function sanitize(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .\-]/g, '').trim().slice(0, 14) || 'WP';
  }
  function fmtDeg(d) { return d == null ? '---' : String(Math.round(d) % 360).padStart(3, '0') + '°'; }
  function fmtDist(m) {
    if (m == null) return '--';
    if (m < 926) return Math.round(m) + ' m';
    var nm = m / 1852; return nm.toFixed(nm < 10 ? 2 : 1).replace('.', ',') + ' NM';
  }

  // ---------- persistence ----------
  function save() { MC.storeSet(KEY, JSON.stringify(S)); }
  function load() {
    return Promise.resolve(MC.storeGet(KEY)).then(function (v) {
      try { var o = typeof v === 'string' ? JSON.parse(v) : v; if (o && o.wps) { S = Object.assign(S, o); S.set = Object.assign({ arr: 30, alr: 60, iala: 'B', simx: 1 }, o.set || {}); } } catch (e) {}
    }).catch(function () {});
  }

  // ---------- glasses link ----------
  function sendGeo() {
    if (!origin) computeOrigin();
    var w = [], b = [];
    if (origin) {
      S.wps.slice(0, MAXW).forEach(function (p) { var q = local(p.lat, p.lon); w.push(Math.round(q[0]) + ',' + Math.round(q[1]) + ',' + sanitize(p.name)); });
      var ref = fix || S.wps[nav.active] || origin;
      S.buoys.map(function (p) { return { p: p, d: brgDist(ref, p)[1] }; }).sort(function (a, c) { return a.d - c.d; })
        .slice(0, MAXB_GLASSES).forEach(function (e) { var q = local(e.p.lat, e.p.lon); b.push(Math.round(q[0]) + ',' + Math.round(q[1]) + ',' + e.p.k); });
    }
    lastGeoPush = Date.now();
    MC.sendToApp({ t: 'geo', g: geoRev, w: w.join('|'), b: b.join('|') }).catch(function () {});
  }
  function pushState() {
    var st = { f: 0, x: 0, y: 0, c: -1, s: 0, a: nav.on ? nav.active : -1, e: 0, p: phoneHdg == null ? -1 : Math.round(phoneHdg * 10),
      r: S.set.arr, b: S.set.alr, g: geoRev, n: nav.on ? 1 : 0, m: sim.on ? 1 : 0, d: nav.done ? 1 : 0 };
    if (fix && origin) {
      var q = local(fix.lat, fix.lon);
      st.f = 1; st.x = Math.round(q[0]); st.y = Math.round(q[1]);
      st.c = fix.cog == null ? -1 : Math.round(fix.cog * 10) % 3600; st.s = Math.round((fix.sog || 0) * 10); st.e = Math.round(xteNow);
    }
    MC.setLatestForApp(st).catch(function () {});
  }
  function geoChanged() {
    if (nav.active >= S.wps.length) nav.active = Math.max(0, S.wps.length - 1);
    if (!S.wps.length) { nav.on = false; nav.done = false; }
    computeOrigin(); geoRev++; save(); sendGeo(); recompute(); renderLists(); draw();
  }
  MC.onFromApp(function (m) {
    if (!m || typeof m !== 'object') return;
    glassesSeen = Date.now();
    if (typeof m.h === 'number') glassesHdg = m.h / 10;
    if (typeof m.g === 'number' && m.g !== geoRev && Date.now() - lastGeoPush > 3000) sendGeo();
    switch (m.t) {
      case 'hello': case 'sync': sendGeo(); pushState(); break;
      case 'next': if (S.wps.length) { goTo(Math.min(nav.active + 1, S.wps.length - 1)); } break;
      case 'prev': if (S.wps.length) { goTo(Math.max(nav.active - 1, 0)); } break;
      case 'mark': if (fix) { addBuoy(fix.lat, fix.lon, 0); } break;
      case 'mob': mob(); break;
    }
    status();
  });

  // ---------- navigation ----------
  function goTo(i) {
    nav.active = i; nav.on = true; nav.done = false;
    nav.legStart = fix ? { lat: fix.lat, lon: fix.lon } : null;
    recompute(); renderLists(); draw();
  }
  function mob() {
    if (!fix) return;
    var p = { id: S.seq++, lat: fix.lat, lon: fix.lon, name: 'MOB', mob: true };
    S.wps.splice(Math.min(nav.on ? nav.active : 0, S.wps.length), 0, p);
    if (S.wps.length > MAXW) S.wps.pop();
    nav.active = S.wps.indexOf(p); nav.on = true; nav.done = false; nav.legStart = { lat: fix.lat, lon: fix.lon };
    $('steer').textContent = 'HOMEM AO MAR — ponto MOB marcado ' + new Date().toLocaleTimeString('pt-BR');
    geoChanged();
  }
  function recompute() {
    xteNow = 0;
    if (fix && nav.on && !nav.done && S.wps[nav.active]) {
      var w = S.wps[nav.active];
      // a MOB point is where the boat already is: keep steering to it, never skip past it
      if (!w.mob && brgDist(fix, w)[1] <= S.set.arr) {
        if (nav.active < S.wps.length - 1) { nav.active++; nav.legStart = { lat: w.lat, lon: w.lon }; renderLists(); }
        else nav.done = true;
      }
      var a = nav.active > 0 ? S.wps[nav.active - 1] : nav.legStart, b = S.wps[nav.active];
      if (a && origin) {
        var A = local(a.lat, a.lon), B = local(b.lat, b.lon), P = local(fix.lat, fix.lon);
        var L = Math.hypot(B[0] - A[0], B[1] - A[1]);
        if (L > 1) xteNow = -((B[0] - A[0]) * (P[1] - A[1]) - (B[1] - A[1]) * (P[0] - A[0])) / L; // + = right of track
      }
    }
    pushState(); dashboard();
  }
  function onFix(lat, lon, cog, sog) {
    var now = Date.now();
    if ((cog == null || sog == null) && prevFix && now - prevFix.t >= 2500) {
      var bd = brgDist(prevFix, { lat: lat, lon: lon }), dt = (now - prevFix.t) / 1000;
      if (sog == null) sog = bd[1] / dt / 0.514444;
      if (cog == null && bd[1] >= 3) cog = bd[0];
    }
    if (!prevFix || now - prevFix.t >= 2500) prevFix = { lat: lat, lon: lon, t: now };
    var old = fix;
    fix = { lat: lat, lon: lon, cog: cog != null ? cog : (old && old.cog), sog: sog != null ? (old && old.sog != null ? old.sog * 0.6 + sog * 0.4 : sog) : (old ? old.sog : 0) };
    if (!origin) { computeOrigin(); geoRev++; sendGeo(); }
    if (!old && !S.wps.length) { S.view.lat = lat; S.view.lon = lon; }
    recompute(); draw(); status();
  }

  // ---------- GPS ----------
  var gpsState = 'off', watchId = null;
  function startGps() {
    if (!navigator.geolocation) { gpsState = 'sem GPS'; status(); return; }
    gpsState = 'buscando';
    watchId = navigator.geolocation.watchPosition(function (p) {
      if (sim.on) return;
      gpsState = 'ok ±' + Math.round(p.coords.accuracy) + ' m';
      var c = p.coords, sp = c.speed != null && c.speed >= 0 ? c.speed / 0.514444 : null;
      onFix(c.latitude, c.longitude, sp != null && sp > 0.5 && c.heading != null && !isNaN(c.heading) ? c.heading : null, sp);
    }, function (e) { gpsState = e.code === 1 ? 'sem permissão' : 'sem sinal'; status(); },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  }

  // ---------- simulator ----------
  function simStep() {
    var dt = 1 * S.set.simx, speed = 6; // knots
    if (nav.on && !nav.done && S.wps[nav.active]) {
      var want = brgDist(sim, S.wps[nav.active])[0], d = ((want - sim.hdg + 540) % 360) - 180;
      sim.hdg = (sim.hdg + Math.max(-12 * dt, Math.min(12 * dt, d)) + 360) % 360;
    } else if (nav.done) speed = 0;
    var m = speed * 0.514444 * dt, k = Math.cos(sim.lat * D2R);
    // boat + a 0.5 kn current setting east, so the cross-track error is visible
    var dx = Math.sin(sim.hdg * D2R) * m + 0.5 * 0.514444 * dt * (speed ? 1 : 0), dy = Math.cos(sim.hdg * D2R) * m;
    var nlat = sim.lat + dy / 110574, nlon = sim.lon + dx / (111320 * k);
    var bd = brgDist(sim, { lat: nlat, lon: nlon });
    sim.lat = nlat; sim.lon = nlon;
    onFix(sim.lat, sim.lon, bd[1] > 0.1 ? bd[0] : null, bd[1] / dt / 0.514444);
  }
  function toggleSim() {
    sim.on = !sim.on;
    clearInterval(sim.timer);
    if (sim.on) {
      var start = fix || (S.wps[0] ? { lat: S.wps[0].lat - 0.0018, lon: S.wps[0].lon - 0.0018 } : { lat: S.view.lat, lon: S.view.lon });
      sim.lat = start.lat; sim.lon = start.lon; sim.hdg = S.wps[0] ? brgDist(start, S.wps[0])[0] : 0;
      prevFix = null; sim.timer = setInterval(simStep, 1000); simStep();
    } else { fix = null; prevFix = null; pushState(); }
    $('simbtn').classList.toggle('on', sim.on); status(); draw();
  }

  // ---------- phone compass (optional) ----------
  function enableCompass() {
    function listen() {
      window.addEventListener('deviceorientation', function (e) {
        var h = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.absolute && e.alpha != null ? 360 - e.alpha : null);
        if (h != null) { phoneHdg = h; }
      });
      $('compass').textContent = 'Bússola do telefone ativa'; $('compass').classList.add('on');
    }
    if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then(function (r) { if (r === 'granted') listen(); }).catch(function () {});
    } else listen();
  }

  // ---------- route editing ----------
  function addWp(lat, lon) {
    if (S.wps.length >= MAXW) { alert('Máximo de ' + MAXW + ' waypoints.'); return; }
    S.wps.push({ id: S.seq++, lat: lat, lon: lon, name: 'WP' + (S.wps.length + 1) });
    geoChanged();
  }
  function addBuoy(lat, lon, k) {
    if (S.buoys.length >= MAXB) S.buoys.shift();
    S.buoys.push({ id: S.seq++, lat: lat, lon: lon, k: k });
    geoChanged();
  }
  function loadOsm() {
    if (S.view.z < 11) { alert('Aproxime o mapa (zoom 11 ou mais) para carregar boias.'); return; }
    var c = $('map'), w = c.clientWidth, h = c.clientHeight, cx = lon2x(S.view.lon, S.view.z), cy = lat2y(S.view.lat, S.view.z);
    var s = y2lat(cy + h / 2, S.view.z), n = y2lat(cy - h / 2, S.view.z), we = x2lon(cx - w / 2, S.view.z), e = x2lon(cx + w / 2, S.view.z);
    var q = '[out:json][timeout:20];(node["seamark:type"~"^(buoy|beacon)_"](' + [s, we, n, e].map(function (v) { return v.toFixed(5); }).join(',') + '););out 200;';
    $('osmbtn').textContent = 'Carregando…';
    fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        var added = 0;
        (j.elements || []).forEach(function (el) {
          if (S.buoys.some(function (b) { return b.osm === el.id; })) return;
          var t = el.tags || {}, ty = t['seamark:type'] || '', k = 0, cat = t['seamark:' + ty + ':category'] || '';
          if (/lateral/.test(ty)) k = /starboard/.test(cat) ? 2 : /port/.test(cat) ? 1 : 0;
          else if (/cardinal/.test(ty)) k = { north: 3, east: 4, south: 5, west: 6 }[cat] || 0;
          else if (/isolated_danger/.test(ty)) k = 7; else if (/safe_water/.test(ty)) k = 8; else if (/special_purpose/.test(ty)) k = 9;
          if (S.buoys.length < MAXB) { S.buoys.push({ id: S.seq++, osm: el.id, lat: el.lat, lon: el.lon, k: k, name: t['seamark:name'] || t.name || '' }); added++; }
        });
        $('osmbtn').textContent = 'Boias do OSM';
        alert(added + ' boias/balizas adicionadas do OpenStreetMap.\nConfira sempre com a carta náutica oficial.');
        geoChanged();
      }).catch(function (e) { $('osmbtn').textContent = 'Boias do OSM'; alert('Falha ao carregar boias: ' + e.message); });
  }

  // ---------- slippy map ----------
  var TS = 256, tiles = {}, tileKeys = [];
  function lon2x(lon, z) { return (lon + 180) / 360 * TS * Math.pow(2, z); }
  function lat2y(lat, z) { var s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TS * Math.pow(2, z); }
  function x2lon(x, z) { return x / (TS * Math.pow(2, z)) * 360 - 180; }
  function y2lat(y, z) { var n = Math.PI - 2 * Math.PI * y / (TS * Math.pow(2, z)); return R2D * Math.atan(Math.sinh(n)); }
  function tile(url) {
    var t = tiles[url];
    if (!t) {
      t = tiles[url] = new Image(); t.crossOrigin = 'anonymous'; t.onload = scheduleDraw; t.src = url; tileKeys.push(url);
      if (tileKeys.length > 250) delete tiles[tileKeys.shift()];
    }
    return t.complete && t.naturalWidth ? t : null;
  }
  var drawPending = false;
  function scheduleDraw() { if (!drawPending) { drawPending = true; requestAnimationFrame(function () { drawPending = false; draw(); }); } }
  function toScreen(p, cx, cy, w, h) { return [lon2x(p.lon, S.view.z) - cx + w / 2, lat2y(p.lat, S.view.z) - cy + h / 2]; }
  function buoyShape(g, k, x, y, sz) {
    var col = TYPES[k].c[S.set.iala === 'A' ? 0 : 1];
    g.fillStyle = col; g.strokeStyle = '#000'; g.lineWidth = 1.5;
    g.beginPath();
    if (k === 1) g.rect(x - sz, y - sz, sz * 2, sz * 2);
    else if (k === 2) { g.moveTo(x, y - sz * 1.3); g.lineTo(x + sz, y + sz); g.lineTo(x - sz, y + sz); g.closePath(); }
    else if (k >= 3 && k <= 6) { g.moveTo(x, y - sz * 1.3); g.lineTo(x + sz, y); g.lineTo(x, y + sz * 1.3); g.lineTo(x - sz, y); g.closePath(); }
    else { g.arc(x, y, sz, 0, 7); }
    g.fill(); g.stroke();
    if (k >= 3 && k <= 7) { g.fillStyle = '#000'; g.font = 'bold ' + Math.round(sz * 1.1) + 'px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(['N', 'L', 'S', 'O', '!'][k - 3], x, y + 1); }
  }
  function draw() {
    var c = $('map'), dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    var g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    var z = S.view.z, cx = lon2x(S.view.lon, z), cy = lat2y(S.view.lat, z), n = Math.pow(2, z);
    g.fillStyle = '#123a52'; g.fillRect(0, 0, w, h);
    var x0 = Math.floor((cx - w / 2) / TS), x1 = Math.floor((cx + w / 2) / TS), y0 = Math.floor((cy - h / 2) / TS), y1 = Math.floor((cy + h / 2) / TS);
    for (var tx = x0; tx <= x1; tx++) for (var ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= n) continue;
      var wx = ((tx % n) + n) % n, px = tx * TS - cx + w / 2, py = ty * TS - cy + h / 2;
      var base = tile('https://tile.openstreetmap.org/' + z + '/' + wx + '/' + ty + '.png');
      if (base) g.drawImage(base, px, py, TS, TS); else { g.strokeStyle = '#1d4c69'; g.strokeRect(px, py, TS, TS); }
      if (z >= 9) { var sea = tile('https://tiles.openseamap.org/seamark/' + z + '/' + wx + '/' + ty + '.png'); if (sea) g.drawImage(sea, px, py, TS, TS); }
    }
    var P = function (p) { return toScreen(p, cx, cy, w, h); };
    // route
    if (S.wps.length) {
      g.lineWidth = 3; g.strokeStyle = '#ff9800'; g.setLineDash([]); g.beginPath();
      S.wps.forEach(function (p, i) { var s = P(p); if (i) g.lineTo(s[0], s[1]); else g.moveTo(s[0], s[1]); }); g.stroke();
    }
    var mpp = 40075016 * Math.cos(S.view.lat * D2R) / (TS * n); // metres per pixel
    if (nav.on && S.wps[nav.active]) {
      var a = P(S.wps[nav.active]);
      g.strokeStyle = '#ffcc80aa'; g.lineWidth = 1.5; g.beginPath(); g.arc(a[0], a[1], Math.max(4, S.set.arr / mpp), 0, 7); g.stroke();
      if (fix) { var f = P(fix); g.setLineDash([6, 5]); g.strokeStyle = '#4fc3f7'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(f[0], f[1]); g.lineTo(a[0], a[1]); g.stroke(); g.setLineDash([]); }
    }
    S.buoys.forEach(function (b) { var s = P(b); if (s[0] > -20 && s[0] < w + 20 && s[1] > -20 && s[1] < h + 20) buoyShape(g, b.k, s[0], s[1], z >= 15 ? 8 : 6); });
    S.wps.forEach(function (p, i) {
      var s = P(p), act = nav.on && i === nav.active;
      g.fillStyle = act ? '#4fc3f7' : '#ff9800'; g.strokeStyle = '#000'; g.lineWidth = 2;
      g.beginPath(); g.arc(s[0], s[1], 11, 0, 7); g.fill(); g.stroke();
      g.fillStyle = '#012'; g.font = 'bold 12px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), s[0], s[1] + 1);
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.font = '12px sans-serif'; g.strokeStyle = '#000a'; g.lineWidth = 3;
      g.strokeText(p.name, s[0] + 14, s[1]); g.fillText(p.name, s[0] + 14, s[1]);
    });
    if (fix) {
      var f2 = P(fix), hd = (fix.cog != null ? fix.cog : 0) * D2R;
      g.strokeStyle = '#ffffff55'; g.lineWidth = 1; g.beginPath(); g.arc(f2[0], f2[1], Math.max(6, S.set.alr / mpp), 0, 7); g.stroke();
      g.save(); g.translate(f2[0], f2[1]); g.rotate(hd);
      g.fillStyle = sim.on ? '#ce93d8' : '#fff'; g.strokeStyle = '#000'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, -14); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath(); g.fill(); g.stroke();
      g.restore();
      if (glassesHdg != null) {
        g.strokeStyle = '#5ad19a'; g.lineWidth = 2; g.beginPath(); g.moveTo(f2[0], f2[1]);
        g.lineTo(f2[0] + Math.sin(glassesHdg * D2R) * 40, f2[1] - Math.cos(glassesHdg * D2R) * 40); g.stroke();
      }
    }
  }

  // map gestures
  (function () {
    var c = $('map'), pts = {}, start = null, moved = false, pinch = null;
    c.addEventListener('pointerdown', function (e) {
      c.setPointerCapture(e.pointerId); pts[e.pointerId] = [e.clientX, e.clientY];
      var ids = Object.keys(pts);
      if (ids.length === 1) { start = { x: e.clientX, y: e.clientY, lat: S.view.lat, lon: S.view.lon }; moved = false; }
      else if (ids.length === 2) { var a = pts[ids[0]], b = pts[ids[1]]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); moved = true; }
    });
    c.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId]) return;
      pts[e.pointerId] = [e.clientX, e.clientY];
      var ids = Object.keys(pts);
      if (ids.length === 2 && pinch) {
        var a = pts[ids[0]], b = pts[ids[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (d / pinch > 1.6) { zoom(1); pinch = d; } else if (d / pinch < 0.62) { zoom(-1); pinch = d; }
        return;
      }
      if (!start) return;
      var dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      var z = S.view.z, cx = lon2x(start.lon, z) - dx, cy = lat2y(start.lat, z) - dy;
      S.view.lon = x2lon(cx, z); S.view.lat = y2lat(cy, z); scheduleDraw();
    });
    function end(e) {
      if (!pts[e.pointerId]) return;
      delete pts[e.pointerId];
      if (Object.keys(pts).length) return;
      pinch = null;
      if (!moved && start && e.type === 'pointerup') tap(e);
      start = null; save();
    }
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', function (e) { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); }, { passive: false });
  })();
  function zoom(d) { S.view.z = Math.max(3, Math.min(18, S.view.z + d)); save(); draw(); }
  function tap(e) {
    var c = $('map'), r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = r.width, h = r.height;
    var z = S.view.z, cx = lon2x(S.view.lon, z), cy = lat2y(S.view.lat, z), hit = null;
    S.wps.forEach(function (p, i) { var s = toScreen(p, cx, cy, w, h); if (Math.hypot(s[0] - x, s[1] - y) < 20) hit = { kind: 'wp', i: i }; });
    if (!hit) S.buoys.forEach(function (p, i) { var s = toScreen(p, cx, cy, w, h); if (Math.hypot(s[0] - x, s[1] - y) < 16) hit = { kind: 'buoy', i: i }; });
    if (hit) { openSheet(hit); return; }
    var lon = x2lon(cx - w / 2 + x, z), lat = y2lat(cy - h / 2 + y, z);
    if (mode === 'wp') addWp(lat, lon);
    else if (mode === 'buoy') addBuoy(lat, lon, +$('buoytype').value);
  }

  // ---------- edit sheet ----------
  function openSheet(h) {
    selected = h;
    var p = h.kind === 'wp' ? S.wps[h.i] : S.buoys[h.i];
    $('sh-title').textContent = h.kind === 'wp' ? 'Waypoint ' + (h.i + 1) : 'Boia';
    $('sh-name').hidden = h.kind !== 'wp'; $('sh-type').hidden = h.kind === 'wp'; $('sh-go').hidden = h.kind !== 'wp';
    $('sh-name').value = p.name || ''; $('sh-type').value = p.k || 0;
    var info = p.lat.toFixed(5) + ', ' + p.lon.toFixed(5);
    if (fix) { var bd = brgDist(fix, p); info += ' — ' + fmtDeg(bd[0]) + ' / ' + fmtDist(bd[1]); }
    if (p.name && h.kind === 'buoy') info = p.name + ' · ' + info;
    if (p.osm) info += ' · OpenStreetMap';
    $('sh-info').textContent = info;
    $('sheet').classList.add('open');
  }
  function closeSheet() { $('sheet').classList.remove('open'); selected = null; }
  $('sh-close').onclick = closeSheet;
  $('sh-name').onchange = function () { if (selected && selected.kind === 'wp') { S.wps[selected.i].name = sanitize(this.value); geoChanged(); } };
  $('sh-type').onchange = function () { if (selected && selected.kind === 'buoy') { S.buoys[selected.i].k = +this.value; geoChanged(); } };
  $('sh-del').onclick = function () { if (!selected) return; (selected.kind === 'wp' ? S.wps : S.buoys).splice(selected.i, 1); closeSheet(); geoChanged(); };
  $('sh-go').onclick = function () { if (selected) { goTo(selected.i); closeSheet(); } };

  // ---------- lists & dashboard ----------
  function renderLists() {
    var ol = $('wplist'); ol.innerHTML = '';
    if (!S.wps.length) ol.innerHTML = '<li class="muted">Escolha “＋ Waypoint” e toque no mapa para criar a rota.</li>';
    S.wps.forEach(function (p, i) {
      var li = document.createElement('li'), leg = i ? brgDist(S.wps[i - 1], p) : null;
      if (nav.on && i === nav.active) li.className = 'act';
      li.innerHTML = '<span class="n">' + (i + 1) + '</span><span class="t"></span><button data-a="go">▶</button><button data-a="up">↑</button><button data-a="dn">↓</button><button data-a="del">✕</button>';
      li.querySelector('.t').textContent = p.name;
      if (leg) { var sm = document.createElement('small'); sm.textContent = '  ' + fmtDeg(leg[0]) + ' · ' + fmtDist(leg[1]); li.querySelector('.t').appendChild(sm); }
      li.onclick = function (e) {
        var a = e.target.dataset && e.target.dataset.a; if (!a) return;
        if (a === 'go') return goTo(i);
        if (a === 'del') S.wps.splice(i, 1);
        if (a === 'up' && i > 0) S.wps.splice(i - 1, 0, S.wps.splice(i, 1)[0]);
        if (a === 'dn' && i < S.wps.length - 1) S.wps.splice(i + 1, 0, S.wps.splice(i, 1)[0]);
        geoChanged();
      };
      ol.appendChild(li);
    });
    var ul = $('blist'); ul.innerHTML = '';
    if (!S.buoys.length) ul.innerHTML = '<li class="muted">Nenhuma boia. Use “＋ Boia” ou “Boias do OSM”.</li>';
    S.buoys.forEach(function (b, i) {
      var li = document.createElement('li');
      li.innerHTML = '<span class="sw"></span><span class="t"></span><button>✕</button>';
      li.querySelector('.sw').style.background = TYPES[b.k].c[S.set.iala === 'A' ? 0 : 1];
      li.querySelector('.t').textContent = TYPES[b.k].n + (b.name ? ' — ' + b.name : '') + (fix ? '  · ' + fmtDist(brgDist(fix, b)[1]) : '');
      li.querySelector('button').onclick = function () { S.buoys.splice(i, 1); geoChanged(); };
      ul.appendChild(li);
    });
    $('legend').innerHTML = TYPES.map(function (t) { return '<span><i class="sw" style="background:' + t.c[S.set.iala === 'A' ? 0 : 1] + '"></i>' + t.n + '</span>'; }).join('');
    $('navbtn').textContent = nav.on ? '■ Parar navegação' : '▶ Iniciar navegação';
    $('navbtn').className = nav.on ? 'danger grow' : 'primary grow';
  }
  function dashboard() {
    var w = nav.on && S.wps[nav.active], bd = w && fix ? brgDist(fix, w) : null;
    $('d-brg').textContent = bd ? fmtDeg(bd[0]) : '---';
    $('d-cog').textContent = fix && fix.cog != null ? fmtDeg(fix.cog) : '---';
    $('d-dist').textContent = bd ? fmtDist(bd[1]) : '--';
    $('d-sog').textContent = fix ? (fix.sog || 0).toFixed(1).replace('.', ',') + ' nós' : '--';
    $('d-xte').textContent = bd ? Math.abs(Math.round(xteNow)) + ' m ' + (xteNow > 0.5 ? 'BE' : xteNow < -0.5 ? 'BB' : '') : '--';
    var eta = '--';
    if (bd && fix.cog != null && fix.sog) {
      var vmg = fix.sog * Math.cos((fix.cog - bd[0]) * D2R);
      if (vmg > 0.2) { var min = Math.round(bd[1] / (vmg * 0.514444) / 60); eta = min >= 60 ? Math.floor(min / 60) + 'h' + String(min % 60).padStart(2, '0') : min + ' min'; }
    }
    $('d-eta').textContent = eta;
    var st = $('steer');
    if (/^HOMEM AO MAR/.test(st.textContent) && nav.on && S.wps[nav.active] && S.wps[nav.active].name === 'MOB') return;
    if (nav.done) st.textContent = 'Destino alcançado';
    else if (!S.wps.length) st.textContent = 'Adicione waypoints no mapa';
    else if (!nav.on) st.textContent = 'Rota com ' + S.wps.length + ' waypoints — toque em Iniciar';
    else if (!fix) st.textContent = 'Aguardando GPS…';
    else if (fix.cog == null || (fix.sog || 0) < 1) st.textContent = 'Governe no rumo ' + fmtDeg(bd[0]) + ' para ' + w.name;
    else {
      var c = Math.round(((bd[0] - fix.cog + 540) % 360) - 180);
      st.textContent = Math.abs(c) <= 3 ? 'No rumo para ' + w.name + ' ✓' : (c > 0 ? 'Corrija ' + c + '° para BORESTE ▶' : '◀ Corrija ' + (-c) + '° para BOMBORDO');
    }
  }
  function status() {
    var g = $('p-gps');
    g.textContent = sim.on ? 'GPS simulado' : 'GPS ' + gpsState;
    g.className = 'pill ' + (sim.on || /^ok/.test(gpsState) ? 'ok' : 'warn');
    var gl = $('p-gl'), on = Date.now() - glassesSeen < 5000;
    gl.textContent = on ? 'Óculos ' + (glassesHdg != null ? fmtDeg(glassesHdg) : 'ok') : 'Óculos —';
    gl.className = 'pill ' + (on ? 'ok' : '');
  }

  // ---------- wiring ----------
  TYPES.forEach(function (t, i) {
    [$('buoytype'), $('sh-type')].forEach(function (s) { var o = document.createElement('option'); o.value = i; o.textContent = t.n; s.appendChild(o); });
  });
  $('buoytype').value = 1;
  function setMode(m) {
    mode = m;
    ['pan', 'wp', 'buoy'].forEach(function (k) { $('m-' + k).classList.toggle('on', k === m); });
    $('hint').textContent = m === 'wp' ? 'Toque no mapa para adicionar waypoint' : m === 'buoy' ? 'Toque no mapa para adicionar boia' : 'Arraste para mover · toque num ponto para editar';
  }
  ['pan', 'wp', 'buoy'].forEach(function (k) { $('m-' + k).onclick = function () { setMode(k); }; });
  $('buoytype').onchange = function () { setMode('buoy'); };
  $('zin').onclick = function () { zoom(1); }; $('zout').onclick = function () { zoom(-1); };
  $('center').onclick = function () { var p = fix || S.wps[nav.active] || S.wps[0]; if (p) { S.view.lat = p.lat; S.view.lon = p.lon; draw(); } };
  $('navbtn').onclick = function () {
    if (nav.on) { nav.on = false; nav.done = false; }
    else if (S.wps.length) { nav.on = true; nav.done = false; nav.active = 0; nav.legStart = fix ? { lat: fix.lat, lon: fix.lon } : null; }
    else { alert('Adicione ao menos um waypoint.'); return; }
    recompute(); renderLists(); draw();
  };
  $('simbtn').onclick = toggleSim;
  $('osmbtn').onclick = loadOsm;
  $('rev').onclick = function () { S.wps.reverse(); nav.active = 0; geoChanged(); };
  $('clrw').onclick = function () { if (confirm('Apagar todos os waypoints?')) { S.wps = []; geoChanged(); } };
  $('clrb').onclick = function () { if (confirm('Apagar todas as boias?')) { S.buoys = []; geoChanged(); } };
  $('compass').onclick = enableCompass;
  document.querySelectorAll('.tabs button').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('.tabs button').forEach(function (x) { x.classList.toggle('on', x === b); });
      ['wps', 'buoys', 'set'].forEach(function (t) { $('t-' + t).hidden = t !== b.dataset.tab; });
    };
  });
  function bindSetting(id, key, num) {
    $(id).onchange = function () { S.set[key] = num ? Math.max(+this.min || 0, +this.value || 0) : this.value; save(); recompute(); renderLists(); draw(); };
  }
  bindSetting('s-arr', 'arr', true); bindSetting('s-alr', 'alr', true); bindSetting('s-iala', 'iala'); bindSetting('s-simx', 'simx', true);
  window.addEventListener('resize', scheduleDraw);
  setInterval(function () { status(); pushState(); }, 2000);

  load().then(function () {
    $('s-arr').value = S.set.arr; $('s-alr').value = S.set.alr; $('s-iala').value = S.set.iala; $('s-simx').value = S.set.simx;
    computeOrigin(); setMode(S.wps.length ? 'pan' : 'wp'); renderLists(); draw(); status();
    sendGeo(); pushState(); startGps();
  });

  // small test/automation surface (no effect on normal use)
  window.PNAV = { addWp: addWp, addBuoy: addBuoy, onFix: onFix, state: function () { return { S: S, nav: nav, fix: fix, geoRev: geoRev, xte: xteNow, glassesHdg: glassesHdg }; }, local: function (a, b) { return local(a, b); } };
})();
