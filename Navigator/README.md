# Pilotage Nav — waypoint & buoy navigation for Mira glasses

**Install file: [`../dist/PilotageNav.html`](../dist/PilotageNav.html)** (82 KB, WASM 33 KB, 1×64 KiB page).
Mira app: **Apps → Create an app → Upload/Paste → Check code → Add → Install → Open**.

> Navigation aid only. Does not replace official charts, a proper lookout or required equipment.

## How it works
- **iPhone** owns GPS, route and buoys. It sends route geometry to the glasses in a local metric
  frame (x east / y north, metres) on the ordered channel, and a ~90-byte live fix
  (position, COG, SOG, active waypoint, XTE) on the realtime channel.
- **Glasses** own heading (IMU yaw, shared with the look-up dashboard), map projection and drawing.
  Nothing heavy runs on the glasses: integer/f32 math, redraw only on change, 10 Hz update cadence.

## Glasses
| View | Content |
|---|---|
| **Mapa** | Map centred on the boat, rotated with your head (or course-up / north-up). Route, active waypoint, buoys with IALA shapes (can = port, cone = starboard, cardinal topmarks, isolated danger, safe water, special). Ring markers: ▼ desired course, ┃ course over ground. Top: RUMO · DIST · REAL (COG) · VEL. |
| **Governo** | Compass tape centred where you look, with desired-course and COG markers; **RUMO DESEJADO** vs **RUMO REAL (COG)** in large type; "N para BORESTE/BOMBORDO" or "NO RUMO"; DIST, VEL, ETA (from VMG), XTE. |

Gestures: **swipe** switch view · **tap** zoom (map: auto → 150 m … 20 NM) · **long press** menu:
next / previous waypoint, mark position, **man overboard (MOB)**, calibrate heading, map orientation.
Banners + sound for waypoint arrival, destination reached and **buoy proximity** (type, distance, bearing).

Heading calibration: look at the bow and pick *Calibrar proa* while under way (>1 kn, uses COG),
or enable the phone compass in Ajustes.

## iPhone
Canvas map with OpenStreetMap + OpenSeaMap seamark tiles; tap to add waypoints/buoys (24 WPs, 150 buoys,
the 48 nearest go to the glasses), edit/reorder/reverse, **load real buoys from OpenStreetMap** (Overpass)
for the visible area, auto-advance on arrival radius, XTE, ETA, IALA A/B colours, built-in **simulator**
(1×/5×/20×, with a 0.5 kn current so XTE shows). Route is persisted in companion storage.

Limitation: the phone position uses the WebView's `navigator.geolocation`, which the Mira SDK does
not document; if the WebView refuses location, the status pill shows "GPS sem permissão" and only
simulation works.

## Build & test
```sh
python3 Navigator/package.py              # compile (SDK flags) -> inline companion -> validate
python3 CompanionExample/validate.py dist/PilotageNav.html
node tests/nav-e2e.mjs                    # 26 checks, screenshots in dist/nav-screens
```
