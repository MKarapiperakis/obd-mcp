// =====================================================================================
// dashboard-page.js: the page served by dashboard.js (HTML, CSS and browser JavaScript).
//
// It's a string in a .js file, not an .html file, so that the single executable
// (scripts/build-exe.js) includes it without extra work. String.raw keeps backslashes as
// they are; the page's own code must not use backticks or dollar-brace (the one exception
// puts the tooltip texts of dashboard-help.js in the page).
//
// No libraries: the charts are drawn as SVG by the ~100 lines in "Charts" below.
// Text from the car (codes, adapter name) is always set with textContent, never as HTML.
// =====================================================================================

import { HELP } from './dashboard-help.js';

// Data as text for inside a <script>: a "<" is written as its code, so that a text with
// "</script>" in it can't end the script early.
export const inlineJson = (data) => JSON.stringify(data).replace(/</g, '\\u003c');

export const DASHBOARD_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live car data</title>
<style>
:root {
  color-scheme: light dark;
  --page: #f9f9f9; --surface: #ffffff; --ink: #191919; --ink-2: #666666;
  --grid: #e7e7e7; --axis: #c2c2c2; --border: rgba(11,11,11,.10); --track: #cce3fd;
  --s1: #257de0; --s2: #f47230;
  --good: #0aac23; --warning: #fbb315; --critical: #dc3c3d;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #0b0b0b; --surface: #191919; --ink: #efefef; --ink-2: #9c9c9c;
    --grid: #303030; --axis: #474747; --border: rgba(255,255,255,.10); --track: #0e3d7e;
    --s1: #338ced; --s2: #e76624;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--ink); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1280px; margin: 0 auto; padding: 20px 16px 40px; }
h1 { font-size: 20px; margin: 0; }
h2 { font-size: 14px; font-weight: 600; margin: 0; }
button, select { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--axis); border-radius: 6px; padding: 5px 10px; cursor: pointer; }
button:hover, select:hover { border-color: var(--ink-2); }
:focus-visible { outline: 2px solid var(--s1); outline-offset: 2px; }
header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-bottom: 16px; }
header .grow { flex: 1; min-width: 200px; }
.muted { color: var(--ink-2); }
.state { display: inline-flex; gap: 6px; align-items: center; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--axis); flex: none; }
.dot.good { background: var(--good); } .dot.warning { background: var(--warning); } .dot.critical { background: var(--critical); }
#notice { border: 1px solid var(--border); border-left: 4px solid var(--warning); background: var(--surface); border-radius: 6px; padding: 10px 14px; margin-bottom: 16px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px; min-width: 0; }
.grid { display: grid; gap: 12px; margin-bottom: 12px; }
#gauges { grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
#tiles, #brandTiles { grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
#charts { grid-template-columns: repeat(auto-fit, minmax(min(100%, 370px), 1fr)); }
.gauge { text-align: center; }
.gauge svg { display: block; width: 100%; max-width: 210px; margin: 6px auto 0; }
.gauge .value { font-size: 34px; font-weight: 600; line-height: 1; margin-top: -48px; }
.gauge .unit { color: var(--ink-2); margin-top: 4px; }
.note { min-height: 20px; margin-top: 4px; font-size: 13px; }
.tile .label { color: var(--ink-2); }
.tile .value { font-size: 24px; font-weight: 600; }
.tile .value small { font-size: 14px; font-weight: 400; color: var(--ink-2); }
.off { opacity: .55; }
.bar { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 20px 0 10px; }
.bar h2 { flex: 1; font-size: 16px; }
.charthead { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; }
.charthead h2 { flex: 1; }
.key { display: inline-flex; gap: 5px; align-items: center; color: var(--ink-2); font-size: 13px; }
.key i { width: 14px; height: 2px; border-radius: 1px; }
.plot { position: relative; height: 170px; margin-top: 8px; touch-action: pan-y; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
/* The drawing is replaced on every update. If a finger were on a line that is removed, the
   phone would stop reporting that touch, so touches go to .plot, which stays. */
.plot svg { display: block; width: 100%; height: 100%; pointer-events: none; }
#touchHint { display: none; margin: -4px 0 10px; }
@media (hover: none) { #touchHint { display: block; } }
.plot text { fill: var(--ink-2); font-size: 11px; font-variant-numeric: tabular-nums; }
.tip { position: absolute; top: 4px; pointer-events: none; background: var(--surface); border: 1px solid var(--axis); border-radius: 6px; padding: 5px 8px; font-size: 12px; white-space: nowrap; }
.codes { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); }
.code { font-size: 20px; font-weight: 600; margin-right: 14px; }
code { background: var(--page); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: right; padding: 6px 8px; border-bottom: 1px solid var(--grid); font-variant-numeric: tabular-nums; }
th:first-child, td:first-child { text-align: left; }
th { color: var(--ink-2); font-weight: 500; }
ul { margin: 6px 0 0; padding-left: 18px; }
#phonePanel { display: flex; flex-wrap: wrap; gap: 16px 24px; align-items: flex-start; margin-bottom: 16px; }
#phonePanel img { width: 220px; height: 220px; image-rendering: pixelated; border-radius: 6px; }
#phonePanel > div { flex: 1; min-width: 260px; }
#phonePanel ol { margin: 8px 0; padding-left: 20px; }
#phonePanel .bar { margin: 12px 0 0; }
#phoneLink { overflow-wrap: anywhere; }
#help { position: fixed; z-index: 10; max-width: min(340px, calc(100vw - 16px)); pointer-events: none; background: var(--surface); border: 1px solid var(--axis); border-radius: 8px; padding: 10px 12px; font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,.18); }
#help p { margin: 4px 0 0; }
#help .dot { display: inline-block; margin-right: 6px; }
[data-help] { cursor: help; }
button[data-help], select[data-help] { cursor: pointer; }
.card[data-help]:hover { border-color: var(--ink-2); }
h2[data-help] span, td[data-help] span, th[data-help] span { text-decoration: underline dotted var(--axis); text-underline-offset: 4px; }
.tests { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 4px 12px; }
[hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <header>
    <div class="grow">
      <h1>Live car data</h1>
      <span class="muted" id="car" data-help="ui:car"></span>
    </div>
    <span class="state" id="recording" data-help="ui:recording" hidden><span class="dot critical"></span>Recording a drive log</span>
    <span class="state" role="status" data-help="ui:conn"><span class="dot" id="connDot"></span><span id="conn">Starting…</span></span>
    <button id="phoneBtn" data-help="ui:phone" aria-expanded="false" hidden>Open on phone</button>
  </header>
  <section class="card" id="phonePanel" aria-label="Phone access" hidden>
    <img id="phoneQr" alt="QR code with the link to this page" data-help="ui:phoneqr">
    <div>
      <h2>Open this page on your phone</h2>
      <ol>
        <li>Connect the phone to the same network as this computer.</li>
        <li>Scan the code with the phone's camera and open the link.</li>
      </ol>
      <div class="muted">Or type: <span id="phoneLink"></span></div>
      <p class="state" data-help="ui:phonecount"><span class="dot" id="phoneDot"></span><span id="phoneCount"></span></p>
      <details>
        <summary>The phone can't open it?</summary>
        <ul>
          <li>If Windows asks whether Node.js may use the network, allow it. The question may be hidden behind this window.</li>
          <li>Windows treats networks as public or private. If yours is marked public, which is common, allow Node.js on public networks too, or mark your home network as private in Settings, Network &amp; internet.</li>
          <li>Guest WiFi often keeps devices apart. Use the normal WiFi or the phone's hotspot.</li>
        </ul>
      </details>
      <p class="muted">Only for networks you trust: the link isn't encrypted. The phone can watch, but not clear codes.</p>
      <div class="bar">
        <label id="phoneNet" hidden>Network <select id="phoneAddr" data-help="ui:phoneaddr"></select></label>
        <button id="phoneOff" data-help="ui:phoneoff">Turn off phone access</button>
      </div>
    </div>
  </section>
  <div id="notice" role="alert" hidden></div>

  <section class="grid" id="gauges" aria-label="Gauges"></section>
  <section class="grid" id="tiles" aria-label="Other readings"></section>

  <section id="brand" aria-label="Brand sensors" hidden>
    <div class="bar"><h2 data-help="ui:brand"><span id="brandTitle"></span></h2></div>
    <p class="state" id="brandNote" style="margin:0 0 10px"><span class="dot warning"></span><span id="brandNoteText"></span></p>
    <div class="grid" id="brandTiles"></div>
    <p class="muted" style="margin:0 0 16px;font-size:12px">Sensor definitions adapted from the <a href="https://github.com/OBDb" target="_blank" rel="noopener noreferrer">OBDb</a>, by OBDb contributors, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></p>
  </section>

  <section class="codes" aria-label="Fault codes">
    <div class="card">
      <div class="charthead"><h2 data-help="ui:codes"><span>Fault codes</span></h2><button id="reread" data-help="ui:reread">Read again</button></div>
      <p id="mil" class="state" data-help="ui:mil"></p>
      <div id="codeList"></div>
      <p class="muted" id="codeHint"></p>
    </div>
    <div class="card">
      <h2 data-help="ui:tests"><span>Emissions self-tests</span></h2>
      <div id="readiness" class="muted" style="margin-top:8px">Not read yet</div>
    </div>
  </section>

  <div class="bar">
    <h2 data-help="ui:history"><span>History</span></h2>
    <label>Show <select id="window" data-help="ui:window">
      <option value="60000">last minute</option>
      <option value="300000">last 5 minutes</option>
      <option value="600000">last 10 minutes</option>
    </select></label>
    <button id="pause" data-help="ui:pause" aria-pressed="false">Pause</button>
    <button id="tableBtn" data-help="ui:table" aria-pressed="false">Show as table</button>
  </div>
  <p class="muted" id="touchHint">Tap a chart, or slide your finger along it, to see the values.</p>
  <section class="grid" id="charts" aria-label="Charts"></section>
  <section class="card" id="tableCard" hidden>
    <table><thead><tr><th>Sensor</th><th data-help="ui:now"><span>Now</span></th><th data-help="ui:low"><span>Lowest</span></th><th data-help="ui:avg"><span>Average</span></th><th data-help="ui:high"><span>Highest</span></th></tr></thead><tbody id="rows"></tbody></table>
  </section>
</main>
<div id="help" role="tooltip" hidden></div>

<script>
// Inside a function: a global called "status" would be the browser's own window.status,
// which turns every value into text.
(function () {
'use strict';
// ---- What to show ---------------------------------------------------------------------
var HELP = ${inlineJson(HELP)};
var LABELS = {
  rpm: 'Engine speed', speed: 'Road speed', coolant_temp: 'Coolant temperature', engine_load: 'Engine load',
  throttle_position: 'Throttle', control_module_voltage: 'Voltage', intake_air_temp: 'Intake air',
  maf_rate: 'Air flow', fuel_level: 'Fuel level',
  short_term_fuel_trim_b1: 'Fuel trim, short term', long_term_fuel_trim_b1: 'Fuel trim, long term'
};
var GAUGES = [['rpm', 0, 8000], ['speed', 0, 240], ['coolant_temp', 0, 140], ['engine_load', 0, 100]];
var TILES = ['throttle_position', 'control_module_voltage', 'fuel_level', 'intake_air_temp', 'maf_rate',
  'short_term_fuel_trim_b1', 'long_term_fuel_trim_b1'];
// span: the smallest range of the vertical axis, so that noise on a steady value stays small.
// Each chart has one unit, so one axis.
var CHARTS = [
  { title: 'Engine speed', series: ['rpm'], span: 1000, floor: 0 },
  { title: 'Road speed', series: ['speed'], span: 40, floor: 0 },
  { title: 'Load and throttle', series: ['engine_load', 'throttle_position'], names: ['Engine load', 'Throttle'], span: 40, floor: 0 },
  { title: 'Coolant temperature', series: ['coolant_temp'], span: 20 },
  { title: 'Fuel trims', series: ['short_term_fuel_trim_b1', 'long_term_fuel_trim_b1'], names: ['Short term', 'Long term'], span: 10 },
  { title: 'Voltage', series: ['control_module_voltage'], span: 2 }
];
var DECIMALS = { rpm: 0, speed: 0, coolant_temp: 0, engine_load: 0, throttle_position: 0, fuel_level: 0,
  intake_air_temp: 0, control_module_voltage: 1, maf_rate: 1, short_term_fuel_trim_b1: 1, long_term_fuel_trim_b1: 1 };
// What the current value means: [tone, text for the tooltip, short text for the card].
// Only a warning or critical one also shows on the card. The limits are those of the
// obd-diagnostics skill; anything finer is Claude's job.
function verdict(name, v) {
  // Only judge by readings that are live. The coolant changes slowly, so its last value will do.
  var rpm = live('rpm'), speed = live('speed'), coolant = last('coolant_temp');
  var running = rpm > 300, idle = running && speed === 0;
  if (name === 'rpm') {
    if (!running) return ['', 'The engine is off.'];
    if (!idle) return ['good', speed == null ? 'The engine is running.' : 'The car is moving, so this follows your speed, gear and right foot.'];
    if (v < 600) return ['warning', 'Low for an engine standing still. It may shake or stall.', 'Low idle'];
    if (v <= 1000) return ['good', 'Normal for a car standing still.'];
    return coolant != null && coolant < 70 ? ['good', 'A bit high, which is normal while the engine is cold.'] : ['', 'Above the usual idle. Normal if someone is pressing the pedal.'];
  }
  if (name === 'speed') return ['', v ? 'The car is moving.' : 'The car is standing still.'];
  if (name === 'coolant_temp') {
    if (v >= 115) return ['critical', 'Far too hot. Stop when it is safe and switch the engine off.', 'Too hot: stop when it is safe'];
    if (v > 105) return ['warning', 'Hotter than normal. Keep watching it, and stop when it is safe if it keeps rising.', 'Hotter than normal'];
    if (v >= 85) return ['good', 'Normal working temperature.'];
    return ['', rpm == null ? 'Below working temperature.' : running ? 'The engine is still warming up.' : 'The engine is cold or cooling down.'];
  }
  if (rpm == null && /engine_load|maf_rate|fuel_trim|voltage/.test(name)) return null; // is the engine running?
  if (name === 'engine_load') {
    if (!running) return ['', 'The engine is off.'];
    if (idle) return v > 40 ? ['', 'High for standing still. Air conditioning or other big consumers can cause it.'] : ['good', 'Normal for standing still.'];
    return ['', v >= 75 ? 'The engine is working hard.' : v >= 40 ? 'The engine is working moderately.' : 'The engine is working lightly.'];
  }
  if (name === 'throttle_position') return ['', v < 20 ? 'The pedal is released or barely pressed.' : v > 60 ? 'The throttle is wide open.' : 'The throttle is partly open.'];
  if (name === 'control_module_voltage') {
    if (!running) return v < 12.2 ? ['warning', 'Low with the engine off: the battery is weak or empty.', 'Weak battery'] : ['good', 'Enough with the engine off.'];
    if (v > 15) return ['warning', 'Too high: the battery is being overcharged.', 'Overcharging'];
    if (v < 13.2) return ['warning', 'Low with the engine running: the battery may not be charging.', 'May not be charging'];
    return ['good', 'The battery is being charged.'];
  }
  if (name === 'maf_rate') return running && speed == null ? null : !running ? ['', 'The engine is off.'] : idle ? (v >= 2 && v <= 7 ? ['good', 'Normal for standing still.'] : ['', 'Outside the usual 2 to 7 g/s for standing still. A small or large engine can explain it.']) : ['', 'The car is moving, so this changes with speed and load.'];
  if (name === 'fuel_level') return v < 10 ? ['warning', 'Nearly empty. Fill up soon.', 'Nearly empty'] : ['good', 'Enough fuel.'];
  if (name.indexOf('fuel_trim') > 0) {
    if (!running) return ['', 'Only means something with the engine running.'];
    if (coolant != null && coolant <= 70) return ['', 'The engine is still cold. Judge this once the coolant is above 70 °C.'];
    var total = trimTotal();
    if (total == null) return null;
    var both = 'Both trims together: ' + (total > 0 ? '+' : '') + total.toFixed(0) + ' %. ';
    if (total > 10) return ['warning', both + 'The engine keeps adding fuel, so it is running lean.', 'Lean, both: +' + total.toFixed(0) + ' %'];
    if (total < -10) return ['warning', both + 'The engine keeps taking fuel away, so it is running rich.', 'Rich, both: ' + total.toFixed(0) + ' %'];
    return ['good', both + 'That is normal.'];
  }
  return null; // e.g. intake air: the outside temperature isn't known
}
// Short + long term. The short one swings all the time, so take its average over 20 s.
function trimTotal() {
  var s = data.short_term_fuel_trim_b1, l = last('long_term_fuel_trim_b1');
  if (!s.length || l == null) return null;
  var from = s[s.length - 1][0] - 20000, recent = s.filter(function (p) { return p[0] >= from; });
  return l + recent.reduce(function (a, p) { return a + p[1]; }, 0) / recent.length;
}
function warning(name, v) { var r = verdict(name, v); return r && r[2] ? [r[0], r[2]] : null; }

// ---- State ----------------------------------------------------------------------------
var KEEP = 600000;
// How old a reading may be and still count as live. The first four are read in every round,
// the others in turn (see FAST and SLOW in dashboard.js).
function maxAge(name) { return /^(rpm|speed|engine_load|throttle_position)$/.test(name) ? 5000 : 15000; }
var data = {}, units = {}, status = {}, frozenAt = null, clockSkew = 0, hoverT = null, lastSample = 0;
Object.keys(LABELS).forEach(function (n) { data[n] = []; });
function $(id) { return document.getElementById(id); }
function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function svg(tag, attrs, parent) {
  var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (var k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function fmt(name, v) { return v == null ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: DECIMALS[name], maximumFractionDigits: DECIMALS[name] }); }
function lastTime(name) { var a = data[name]; return a.length ? a[a.length - 1][0] : null; }
// The last value if it is still live, otherwise null.
function live(name) {
  var ok = online && status.connected && !status.problem && lastTime(name) != null
    && Date.now() + clockSkew - lastTime(name) < maxAge(name) && !(lastSample && Date.now() - lastSample > 5000);
  return ok ? last(name) : null;
}
function last(name) { var a = data[name]; return a.length ? a[a.length - 1][1] : null; }
function flag(node, warn) {
  node.textContent = '';
  if (!warn) return;
  var s = el('span', 'state'); s.appendChild(el('span', 'dot ' + warn[0])); s.appendChild(el('span', null, warn[1])); node.appendChild(s);
}

// Mark an element as having a tooltip; key = 'kind:name', see helpFor().
function help(node, key) { node.setAttribute('data-help', key); return node; }

// ---- Gauges and tiles -----------------------------------------------------------------
var ARC = Math.PI * 80, widgets = [];
GAUGES.forEach(function (g) {
  var card = el('div', 'card gauge'), name = g[0];
  help(card, 'sensor:' + name);
  card.appendChild(el('h2', null, LABELS[name]));
  var s = svg('svg', { viewBox: '0 0 200 112', 'aria-hidden': 'true' }, card), d = 'M20 100 A80 80 0 0 1 180 100';
  svg('path', { d: d, fill: 'none', stroke: 'var(--track)', 'stroke-width': 12, 'stroke-linecap': 'round' }, s);
  var arc = svg('path', { d: d, fill: 'none', stroke: 'var(--s1)', 'stroke-width': 12, 'stroke-linecap': 'round', 'stroke-dasharray': '0 999' }, s);
  var value = card.appendChild(el('div', 'value')), unit = card.appendChild(el('div', 'unit')), note = card.appendChild(el('div', 'note'));
  $('gauges').appendChild(card);
  widgets.push({ name: name, card: card, note: note, draw: function (v, warn) {
    var part = v == null ? 0 : Math.max(0, Math.min(1, (v - g[1]) / (g[2] - g[1])));
    arc.setAttribute('stroke-dasharray', part * ARC + ' 999');
    arc.setAttribute('visibility', part > 0 ? 'visible' : 'hidden'); // a round cap would show a dot at 0
    arc.setAttribute('stroke', warn ? 'var(--' + warn[0] + ')' : 'var(--s1)');
    value.textContent = fmt(name, v); unit.textContent = units[name] || '';
  } });
});
TILES.forEach(function (name) {
  var card = help(el('div', 'card tile'), 'sensor:' + name);
  card.appendChild(el('div', 'label', LABELS[name]));
  var value = card.appendChild(el('div', 'value')), note = card.appendChild(el('div', 'note'));
  $('tiles').appendChild(card);
  widgets.push({ name: name, card: card, note: note, draw: function (v) {
    value.textContent = fmt(name, v) + ' '; value.appendChild(el('small', null, units[name] || ''));
  } });
});
function drawWidgets() {
  widgets.forEach(function (w) {
    var v = last(w.name), missing = v == null && (status.unsupported || []).indexOf(w.name) >= 0;
    var old = v != null && live(w.name) == null, warn = v == null || old ? null : warning(w.name, v);
    w.draw(v, warn);
    flag(w.note, warn);
    if (missing) w.note.textContent = 'Not reported by this car';
    if (old) w.note.textContent = 'Last read ' + clock(lastTime(w.name));
    w.card.classList.toggle('off', missing || old || !status.connected);
  });
}

// ---- The brand's own sensors ------------------------------------------------------------
// They come with their label, unit and texts, so a new model needs no change here.
var brand = null, brandCards = {}, brandTitle = null;
var BRAND_MAX_AGE = 30000; // each is read about every 10 seconds
function brandSensor(name) { return brand && brand.sensors.filter(function (s) { return s.name === name; })[0]; }
function brandText(s) { return s.value == null ? '–' : s.value.toLocaleString('en-US', { minimumFractionDigits: s.decimals, maximumFractionDigits: s.decimals }); }
function brandOld(s) { return !online || !status.connected || Date.now() + clockSkew - s.t > BRAND_MAX_AGE; }
function drawBrand() {
  $('brand').hidden = !brand;
  if (!brand) { brandTitle = null; return; }
  // The cards are made once per car and then only updated, so a tooltip can stay open.
  var key = brand.title + brand.sensors.map(function (s) { return s.name; }).join();
  if (key !== brandTitle) {
    brandTitle = key; brandCards = {}; $('brandTiles').textContent = ''; $('brandTitle').textContent = brand.title;
    brand.sensors.forEach(function (s) {
      var card = help(el('div', 'card tile'), 'brand:' + s.name);
      card.appendChild(el('div', 'label', s.label));
      brandCards[s.name] = { card: card, value: card.appendChild(el('div', 'value')), note: card.appendChild(el('div', 'note')) };
      $('brandTiles').appendChild(card);
    });
  }
  $('brandNote').hidden = brand.tested; $('brandNoteText').textContent = brand.note;
  brand.sensors.forEach(function (s) {
    var c = brandCards[s.name], old = s.value != null && brandOld(s);
    c.value.textContent = brandText(s) + ' '; c.value.appendChild(el('small', null, s.unit));
    c.note.textContent = old ? 'Last read ' + clock(s.t) : s.value == null ? (s.note ? 'No value' : 'Reading…') : '';
    c.card.classList.toggle('off', old || s.value == null);
  });
}

// ---- Charts ---------------------------------------------------------------------------
var M = { left: 44, right: 10, top: 8, bottom: 20 };
var colors = ['var(--s1)', 'var(--s2)'];
function niceStep(range) {
  var raw = range / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function clock(t) { return new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
var charts = CHARTS.map(function (c) {
  var card = el('div', 'card'), head = card.appendChild(el('div', 'charthead'));
  var title = help(head.appendChild(el('h2')), 'chart:' + c.title).appendChild(el('span', null, c.title));
  if (c.series.length > 1) c.series.forEach(function (n, i) {
    var k = help(head.appendChild(el('span', 'key')), 'sensor:' + n), line = k.appendChild(el('i'));
    line.style.background = colors[i]; k.appendChild(document.createTextNode(c.names[i]));
  });
  var plot = card.appendChild(el('div', 'plot')), s = svg('svg', { role: 'img', 'aria-label': c.title + ' over time' }, plot);
  var tip = plot.appendChild(el('div', 'tip')); tip.hidden = true;
  $('charts').appendChild(card);
  var chart = { def: c, title: title, plot: plot, svg: s, tip: tip, t0: 0, t1: 1 };
  // The crosshair is shared: the same moment is marked in every chart.
  function point(e) {
    var r = plot.getBoundingClientRect(), x = (e.clientX - r.left - M.left) / (r.width - M.left - M.right);
    var t = chart.t0 + Math.max(0, Math.min(1, x)) * (chart.t1 - chart.t0);
    // Where there are no readings (yet), use the nearest moment that has some.
    var first = Infinity, end = -Infinity;
    c.series.forEach(function (n) { visible(n, chart.t0, chart.t1).forEach(function (p) { first = Math.min(first, p[0]); end = Math.max(end, p[0]); }); });
    hoverT = first <= end ? Math.max(first, Math.min(end, t)) : null;
    drawCharts();
  }
  plot.addEventListener('pointerdown', point); // a tap has no pointermove
  plot.addEventListener('pointermove', point);
  // A mouse that leaves hides the values. After a tap they stay, until a tap elsewhere.
  plot.addEventListener('pointerleave', function (e) { if (e.pointerType !== 'touch') clearHover(); });
  plot.addEventListener('pointercancel', clearHover); // the finger is scrolling the page
  return chart;
});
function clearHover() { if (hoverT != null) { hoverT = null; drawCharts(); } }
document.addEventListener('pointerdown', function (e) { if (e.pointerType === 'touch' && !e.target.closest('.plot')) clearHover(); });
function now() { return frozenAt || Date.now() + clockSkew; }
function visible(name, t0, t1) { return data[name].filter(function (p) { return p[0] >= t0 && p[0] <= t1; }); }
function nearest(points, t, gap) {
  var best = null;
  points.forEach(function (p) { if (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p; });
  return best && Math.abs(best[0] - t) < gap ? best : null;
}
function drawCharts() {
  var t1 = now(), t0 = t1 - Number($('window').value);
  if (hoverT != null && hoverT < t0) hoverT = null; // the marked moment has scrolled out
  charts.forEach(function (ch) {
    var c = ch.def, W = ch.plot.clientWidth, H = ch.plot.clientHeight, s = ch.svg;
    if (!W) return;
    ch.t0 = t0; ch.t1 = t1;
    ch.title.textContent = c.title + (units[c.series[0]] ? ' (' + units[c.series[0]] + ')' : '');
    s.textContent = ''; s.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var sets = c.series.map(function (n) { return visible(n, t0, t1); }), all = [].concat.apply([], sets).map(function (p) { return p[1]; });
    ch.tip.hidden = true;
    if (!all.length) {
      svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, s).textContent = 'No readings yet';
      return;
    }
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), extra = Math.max(0, c.span - (hi - lo)) / 2;
    lo -= extra; hi += extra;
    if (c.floor != null && lo < c.floor) { hi += c.floor - lo; lo = c.floor; }
    var step = niceStep(hi - lo); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    var x = function (t) { return M.left + (t - t0) / (t1 - t0) * (W - M.left - M.right); };
    var y = function (v) { return H - M.bottom - (v - lo) / (hi - lo) * (H - M.top - M.bottom); };
    for (var i = 0; i <= Math.round((hi - lo) / step); i++) {
      var v = lo + i * step;
      svg('line', { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), stroke: i ? 'var(--grid)' : 'var(--axis)' }, s);
      svg('text', { x: M.left - 6, y: y(v) + 4, 'text-anchor': 'end' }, s).textContent = v.toLocaleString('en-US', { maximumFractionDigits: step < 1 ? 1 : 0 });
    }
    svg('text', { x: M.left, y: H - 4 }, s).textContent = clock(t0);
    svg('text', { x: W - M.right, y: H - 4, 'text-anchor': 'end' }, s).textContent = clock(t1);
    sets.forEach(function (points, i) {
      // Lift the pen where readings are missing, instead of drawing a line across the gap.
      var d = '', prev = null;
      points.forEach(function (p) { d += (prev && p[0] - prev < maxAge(c.series[i]) ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); prev = p[0]; });
      svg('path', { d: d, fill: 'none', stroke: colors[i], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, s);
    });
    if (hoverT == null) return;
    var hits = sets.map(function (p, i) { return nearest(p, hoverT, maxAge(c.series[i])); });
    if (!hits.some(Boolean)) return;
    var hx = x(Math.max(t0, Math.min(t1, hoverT)));
    svg('line', { x1: hx, x2: hx, y1: M.top, y2: H - M.bottom, stroke: 'var(--ink-2)' }, s);
    ch.tip.textContent = ''; ch.tip.appendChild(el('div', 'muted', clock(hoverT)));
    hits.forEach(function (p, i) {
      if (!p) return;
      svg('circle', { cx: x(p[0]), cy: y(p[1]), r: 4, fill: colors[i], stroke: 'var(--surface)', 'stroke-width': 2 }, s);
      var row = ch.tip.appendChild(el('div', 'key')), line = row.appendChild(el('i')), n = c.series[i];
      line.style.background = colors[i];
      row.appendChild(document.createTextNode((c.names ? c.names[i] + ': ' : '') + fmt(n, p[1]) + ' ' + units[n]));
      ch.tip.appendChild(el('br'));
    });
    ch.tip.lastChild.remove();
    ch.tip.hidden = false;
    var w = ch.tip.offsetWidth;
    ch.tip.style.left = (hx + 10 + w > W ? hx - 10 - w : hx + 10) + 'px';
  });
}
// The rows are made once and then only updated, so a tooltip on one can stay open.
var rows = Object.keys(LABELS).map(function (n) {
  var tr = $('rows').appendChild(el('tr')), name = help(tr.appendChild(el('td')), 'sensor:' + n).appendChild(el('span'));
  return { n: n, name: name, cells: [0, 1, 2, 3].map(function () { return tr.appendChild(el('td')); }) };
});
function drawTable() {
  var t1 = now(), t0 = t1 - Number($('window').value);
  rows.forEach(function (row) {
    var n = row.n, vals = visible(n, t0, t1).map(function (p) { return p[1]; });
    row.name.textContent = LABELS[n] + (units[n] ? ' (' + units[n] + ')' : '');
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    (vals.length ? [vals[vals.length - 1], Math.min.apply(null, vals), sum / vals.length, Math.max.apply(null, vals)] : [null, null, null, null])
      .forEach(function (v, i) { row.cells[i].textContent = fmt(n, v); });
  });
}

// ---- Status and fault codes -----------------------------------------------------------
var online = false, onPhone = false;
function drawStatus() {
  var dot = $('connDot'), text, tone = '', notice = '';
  var quiet = status.connected && !status.problem && lastSample && Date.now() - lastSample > 4000;
  if (!online) { text = 'Dashboard stopped'; tone = 'critical'; notice = onPhone ? 'The connection to the computer was lost. Phone access may have been turned off, or the phone left the network. To continue, scan the QR code on the computer again.' : 'The connection to the OBD server was lost. If you closed the Claude session, start it again and ask for the dashboard.'; }
  else if (status.connecting) { text = 'Connecting to the adapter…'; tone = 'warning'; }
  else if (!status.connected) { text = 'No adapter connected'; notice = 'Ask Claude to connect to your adapter, or type "connect to sim:drive" to try a simulated drive. This page will start by itself.'; }
  else if (status.problem) { text = 'Connected, no data'; tone = 'warning'; notice = status.problem; }
  else if (quiet) { text = 'Waiting for the adapter…'; tone = 'warning'; notice = 'The adapter is busy, for example with a scan of all modules. Live readings continue when it is done.'; }
  else { text = (/^sim/.test(status.target) ? 'Simulator' : 'Connected') + ' (' + status.target + ')'; tone = 'good'; }
  dot.className = 'dot ' + tone; $('conn').textContent = text;
  $('notice').hidden = !notice; $('notice').textContent = notice;
  $('car').textContent = status.vehicle || 'Car not set'; $('recording').hidden = !status.logging;
}
var shownCodes = null;
function drawCodes(c) {
  // Usually only the time has changed: then leave the rest alone (a tooltip may be open).
  var key = c && JSON.stringify([c.codes, c.error, c.readiness]);
  if (key && key === shownCodes) { $('codeTime').textContent = clock(c.at); return; }
  shownCodes = key;
  var list = $('codeList'), mil = $('mil'), r = c && c.readiness, box = $('readiness');
  list.textContent = ''; mil.textContent = ''; box.textContent = ''; $('codeHint').textContent = '';
  if (!c) { mil.textContent = 'Not read yet'; box.textContent = 'Not read yet'; return; }
  if (r) { mil.appendChild(el('span', 'dot ' + (r.mil_on ? 'warning' : 'good'))); mil.appendChild(el('span', null, 'Check-engine light is ' + (r.mil_on ? 'on' : 'off'))); }
  if (c.codes) {
    c.codes.forEach(function (x) { list.appendChild(help(el('span', 'code', x), 'code:' + x)); });
    if (!c.codes.length) list.textContent = 'No stored codes';
  } else list.textContent = 'Could not read the codes: ' + c.error;
  var hint = $('codeHint');
  if (c.codes && c.codes.length) { hint.append('For an explanation, type ', el('code', null, '/obd:check-engine'), ' in Claude. '); }
  var time = el('span', null, clock(c.at)), read = help(el('span', null, 'Read at '), 'ui:readat'); time.id = 'codeTime';
  read.append(time); hint.append(read);
  if (!r) { box.textContent = 'Not reported by this car'; return; }
  var done = r.monitors.length - r.incomplete.length;
  box.appendChild(help(el('span'), 'ui:tests')).append(el('span', null, done + ' of ' + r.monitors.length + ' finished'));
  var ul = box.appendChild(el('ul', 'tests'));
  r.monitors.forEach(function (m) {
    var li = ul.appendChild(el('li')), s = help(li.appendChild(el('span', 'state')), 'monitor:' + m.name + ':' + (m.complete ? 'done' : 'open'));
    s.appendChild(el('span', 'dot ' + (m.complete ? 'good' : 'warning')));
    s.appendChild(el('span', null, pretty(m.name) + (m.complete ? '' : ' (not finished)')));
  });
}

// ---- Tooltips: what each thing on the page means ----------------------------------------
function pretty(n) { return n.replace(/_/g, ' ').replace(/^(egr|ac|nox|nmhc)\b/, function (m) { return m.toUpperCase(); }).replace(/^[a-z]/, function (m) { return m.toUpperCase(); }); }
function codeHelp(code) {
  var family = HELP.code_families[code[2]], misfire = /^P030([1-9])$/.exec(code);
  if (HELP.codes[code]) return HELP.codes[code];
  if (misfire) return 'Cylinder ' + misfire[1] + ' misfires: its fuel does not burn properly. Often a spark plug, an ignition coil or an injector. If the check-engine light flashes, stop when it is safe.';
  var maker = code[1] === '1' || (code[1] === '3' && code[0] === 'P') || (code[1] === '2' && code[0] !== 'P');
  if (maker) return 'A code of the car maker (system: ' + HELP.code_systems[code[0]] + '). Its meaning depends on the make, so tell Claude which car it is.';
  return 'A fault in ' + (code[0] === 'P' && code[1] === '0' && family ? family : 'this system: ' + HELP.code_systems[code[0]]) + '.';
}
// The content for a key: { title, text, normal, now: [tone, text] }.
function helpFor(key) {
  var p = key.split(':'), kind = p[0], name = p[1];
  if (kind === 'ui') return { title: HELP.ui[name][0], text: HELP.ui[name][1] };
  if (kind === 'brand') {
    var s = brandSensor(name);
    if (!s) return { title: '', text: '' };
    return { title: s.label, text: s.text, normal: s.normal, now: ['', s.value == null ? (s.note ? 'No value: ' + s.note + '.' : 'Not read yet.')
      : (brandOld(s) ? 'No live reading. The last one was ' : '') + brandText(s) + ' ' + s.unit + ' (read at ' + clock(s.t) + ').'] };
  }
  if (kind === 'code') return { title: 'Fault code ' + name, text: codeHelp(name), normal: 'No stored codes.', now: ['warning', 'Stored in the car. Type /obd:check-engine in Claude to find the cause.'] };
  if (kind === 'monitor') return { title: pretty(name) + ' test', text: HELP.monitors[name] || 'One of the checks the car runs by itself.',
    now: p[2] === 'done' ? ['good', 'Finished since the codes were last cleared.'] : ['warning', 'Not finished yet. This is not a fault: it needs more driving, often a mix of town and motorway.'] };
  if (kind === 'chart') {
    var def = CHARTS.filter(function (c) { return c.title === name; })[0], h = HELP.charts[name];
    if (h) return { title: name, text: h.text, normal: h.normal, now: [sensorNow(def.series[0])[0], def.series.map(function (n, i) { return def.names[i] + ': ' + sensorNow(n)[1].split('. ')[0]; }).join('. ') + '. ' + sensorNow(def.series[0])[1].split('. ').slice(1).join('. ')] };
    name = def.series[0];
  }
  return { title: LABELS[name], text: HELP.sensors[name].text, normal: HELP.sensors[name].normal, now: sensorNow(name) };
}
function sensorNow(name) {
  var v = last(name);
  if ((status.unsupported || []).indexOf(name) >= 0) return ['', 'This car does not report it.'];
  if (v == null) return ['', 'No live reading.'];
  if (live(name) == null) return ['', 'No live reading. The last one was ' + fmt(name, v) + ' ' + units[name] + ' at ' + clock(lastTime(name)) + '.'];
  var r = verdict(name, v);
  return [r ? r[0] : '', fmt(name, v) + ' ' + units[name] + (r ? '. ' + r[1] : '.')];
}
var helpBox = $('help'), anchor = null, helpTimer = null, helpText = '';
function drawHelp() {
  if (!anchor) return;
  if (!anchor.isConnected || !anchor.offsetParent) return hideHelp();
  var h = helpFor(anchor.getAttribute('data-help')), text = JSON.stringify(h);
  if (text !== helpText) {
    helpText = text; helpBox.textContent = '';
    helpBox.appendChild(el('strong', null, h.title));
    helpBox.appendChild(el('p', null, h.text));
    if (h.normal) { var n = helpBox.appendChild(el('p')); n.append(el('strong', null, 'Normal: '), h.normal); }
    if (h.now) { var w = helpBox.appendChild(el('p')); w.append(el('span', 'dot ' + h.now[0]), el('strong', null, 'Right now: '), h.now[1]); }
  }
  helpBox.hidden = false;
  // Below the element, or above it when there is no room; always inside the window.
  var a = anchor.getBoundingClientRect(), W = document.documentElement.clientWidth, H = window.innerHeight, b = helpBox.getBoundingClientRect();
  var top = a.bottom + 8 + b.height > H && a.top - 8 - b.height >= 0 ? a.top - 8 - b.height : a.bottom + 8;
  helpBox.style.left = Math.max(8, Math.min(W - b.width - 8, a.left + a.width / 2 - b.width / 2)) + 'px';
  helpBox.style.top = Math.max(8, Math.min(H - b.height - 8, top)) + 'px';
}
function showHelp(node) { hideHelp(); anchor = node; node.setAttribute('aria-describedby', 'help'); drawHelp(); }
function hideHelp() {
  clearTimeout(helpTimer);
  if (anchor) anchor.removeAttribute('aria-describedby');
  anchor = null; helpText = ''; helpBox.hidden = true;
}
function helpTarget(e) { return e.target.closest ? e.target.closest('[data-help]') : null; }
document.addEventListener('pointerover', function (e) {
  if (e.pointerType === 'touch') return; // see pointerup
  var t = helpTarget(e);
  if (t === anchor && t) return;
  hideHelp();
  if (t) helpTimer = setTimeout(function () { showHelp(t); }, 200); // not while just passing by
});
document.documentElement.addEventListener('pointerleave', hideHelp);
// A tap (scrolling with a finger doesn't end in pointerup). Not on buttons: a tap uses them.
function isControl(t) { return /^(BUTTON|SELECT)$/.test(t.tagName); }
document.addEventListener('pointerup', function (e) {
  if (e.pointerType !== 'touch') return;
  var t = helpTarget(e);
  // After the browser has moved the focus, which would hide it again.
  setTimeout(function () { if (t && !isControl(t)) showHelp(t); else hideHelp(); }, 50);
});
// With the keyboard (Tab). Everything with a tooltip can be focused, see focusable().
document.addEventListener('focusin', function (e) { var t = helpTarget(e); if (t && (!isControl(t) || t.matches(':focus-visible'))) showHelp(t); });
document.addEventListener('focusout', hideHelp);
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideHelp(); });
window.addEventListener('scroll', function () { drawHelp(); }, { passive: true });
function focusable() {
  document.querySelectorAll('[data-help]:not(button):not(select):not([tabindex])').forEach(function (n) { n.tabIndex = 0; });
}

// ---- Live connection ------------------------------------------------------------------
var dirty = true;
function add(s) {
  for (var n in s.v) if (data[n]) data[n].push([s.t, s.v[n]]);
}
function clear() { for (var n in data) data[n] = []; brand = null; lastSample = 0; frozenAt = null; showPause(); drawCodes(null); dirty = true; }
var token = new URLSearchParams(location.search).get('token');
var events = new EventSource('/events?token=' + encodeURIComponent(token));
function on(name, fn) { events.addEventListener(name, function (e) { fn(JSON.parse(e.data)); dirty = true; }); }
on('init', function (d) { online = true; clear(); units = d.units; clockSkew = d.now - Date.now(); status = d.status; d.history.forEach(add); drawCodes(d.codes); brand = d.brand; onPhone = d.on_phone; $('phoneBtn').hidden = onPhone; if (d.phone) drawPhone(d.phone); });
on('phone', drawPhone);
on('reset', clear);
on('brand', function (d) { brand = d; });
on('status', function (d) { status = d; });
on('sample', function (s) {
  lastSample = Date.now(); clockSkew = s.t - lastSample; add(s);
  for (var n in data) while (data[n].length && data[n][0][0] < s.t - 2 * KEEP) data[n].shift();
});
on('codes', function (c) { drawCodes(c); $('reread').disabled = false; });
events.onerror = function () { online = false; dirty = true; };

// ---- Phone access ---------------------------------------------------------------------
var phoneOn = false;
function drawPhone(p) {
  var btn = $('phoneBtn');
  if (p.on !== phoneOn) showPhone(p.on); // turned on or off, here or by Claude
  phoneOn = p.on; btn.disabled = false;
  btn.textContent = p.on ? 'Phone access is on' : 'Open on phone';
  if (!p.on) { $('phoneQr').removeAttribute('src'); $('phoneLink').textContent = ''; return; }
  if ($('phoneQr').getAttribute('src') !== p.qr) $('phoneQr').src = p.qr;
  $('phoneLink').textContent = p.url;
  $('phoneDot').className = 'dot' + (p.viewers ? ' good' : '');
  $('phoneCount').textContent = p.viewers ? p.viewers + (p.viewers === 1 ? ' phone is' : ' phones are') + ' watching' : 'Waiting for a phone…';
  $('phoneNet').hidden = p.options.length < 2;
  var sel = $('phoneAddr'); sel.textContent = '';
  p.options.forEach(function (o) { var opt = sel.appendChild(el('option', null, o.name + ' (' + o.address + ')')); opt.value = o.address; });
  sel.value = p.address;
}
function showPhone(show) { $('phonePanel').hidden = !show; $('phoneBtn').setAttribute('aria-expanded', String(show)); }
function phoneRequest(method, address) {
  $('phoneBtn').disabled = true;
  fetch('/phone?token=' + encodeURIComponent(token) + (address ? '&address=' + encodeURIComponent(address) : ''), { method: method })
    .then(function (r) { return r.ok ? null : r.text().then(function (t) { window.alert(t); }); })
    .catch(function () {}) // the page already shows that the connection is lost
    .then(function () { $('phoneBtn').disabled = false; });
}
$('phoneBtn').onclick = function () { if (phoneOn) showPhone($('phonePanel').hidden); else phoneRequest('POST'); };
$('phoneOff').onclick = function () { phoneRequest('DELETE'); };
$('phoneAddr').onchange = function () { phoneRequest('POST', this.value); };

$('reread').onclick = function () {
  this.disabled = true;
  var b = this; setTimeout(function () { b.disabled = false; }, 8000);
  fetch('/codes?token=' + encodeURIComponent(token), { method: 'POST' }).catch(function () {});
};
function showPause() { $('pause').textContent = frozenAt ? 'Resume' : 'Pause'; $('pause').setAttribute('aria-pressed', String(!!frozenAt)); }
$('pause').onclick = function () { frozenAt = frozenAt ? null : now(); showPause(); draw(); };
$('window').onchange = function () { draw(); };
$('tableBtn').onclick = function () {
  var show = $('tableCard').hidden;
  $('tableCard').hidden = !show; $('charts').hidden = show;
  this.textContent = show ? 'Show as charts' : 'Show as table'; this.setAttribute('aria-pressed', String(show));
  draw();
};
window.addEventListener('resize', function () { drawCharts(); });
function draw() {
  drawStatus(); drawWidgets(); drawBrand();
  if ($('tableCard').hidden) drawCharts(); else drawTable();
  focusable(); drawHelp();
}
// Redraw 4 times a second at most; a hidden tab keeps collecting but doesn't draw.
setInterval(function () { if (!document.hidden && (dirty || lastSample)) { dirty = false; draw(); } }, 250);
drawCodes(null); draw();
})();
</script>
</body>
</html>
`;
