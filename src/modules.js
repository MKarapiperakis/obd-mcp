// =====================================================================================
// modules.js: which control modules to ask for fault codes, and how to read their answer.
//
// Background: a modern car has many control modules (engine, gearbox, ABS, airbag, body,
// instrument cluster...). Standard OBD-II (mode 03) only reaches the engine and, on some
// cars, the gearbox. Every module, however, answers the UDS service 19 02 ("read fault
// codes by status") if you address it directly. On CAN each module has a pair of IDs:
//   request ID   where the tester sends, e.g. 713 (VW ABS)
//   reply ID     where the module answers, e.g. 77D
//
// The OBD range 7E0-7E7 (replies 7E8-7EF) is the same on every CAN car. Every other
// address depends on the manufacturer, so it comes from a table per make below.
//
// No blind scanning: we only send to addresses known to be diagnostic addresses. Sending
// to an unknown CAN ID could collide with the car's normal traffic.
//
// The make-specific addresses come from public community sources (forums, open
// diagnostic apps), not from the manufacturers, and are not verified on every model.
// A wrong address is harmless: nobody answers, and the module is reported "no answer".
// =====================================================================================

import { decodeDtcBytes } from './pids.js';

// The standard OBD addresses. Every CAN car has the engine at 7E0; 7E1 is usually the
// gearbox; the others are used by some cars (hybrid system, a second engine ECU...).
const OBD_RANGE = [
  { tx: '7E0', rx: '7E8', name: 'Engine (ECM)' },
  { tx: '7E1', rx: '7E9', name: 'Gearbox (TCM), on most cars' },
  ...['7E2', '7E3', '7E4', '7E5', '7E6', '7E7'].map((tx) => ({
    tx, rx: (parseInt(tx, 16) + 8).toString(16).toUpperCase(), name: `OBD module ${tx} (hybrid system, second ECU... varies by car)`,
  })),
];

// Per make: how to recognise it (a pattern for the make the user gave, and the first
// characters of the VIN, the "world manufacturer identifier"), and its module addresses.
export const MAKE_PROFILES = [
  {
    id: 'vw_group',
    label: 'Volkswagen group (VW, Audi, Skoda, Seat, Cupra)',
    // \b...\b: whole words, so "vw" doesn't match inside another word.
    makes: /\b(volkswagen|vw|audi|skoda|škoda|seat|cupra)\b/i,
    wmi: ['WVW', 'WV1', 'WV2', 'WVG', 'WAU', 'WA1', 'WUA', 'TRU', 'TMB', 'VSS', 'VS6'],
    modules: [
      { tx: '713', rx: '77D', name: 'ABS / ESP (brakes, stability control)' },
      { tx: '715', rx: '77F', name: 'Airbag' },
      { tx: '712', rx: '77C', name: 'Power steering' },
      { tx: '714', rx: '77E', name: 'Instrument cluster' },
      { tx: '710', rx: '77A', name: 'Gateway (network between modules)' },
      { tx: '746', rx: '7B0', name: 'Climate control' },
    ],
  },
  {
    id: 'ford',
    label: 'Ford',
    makes: /\b(ford|lincoln)\b/i,
    wmi: ['1FA', '1FB', '1FC', '1FD', '1FM', '1FT', '2FA', '2FM', '3FA', '3FM', 'WF0', 'WF1', 'MAJ', 'NM0'],
    modules: [
      { tx: '760', rx: '768', name: 'ABS (brakes, stability control)' },
      { tx: '737', rx: '73F', name: 'Airbag (restraints control)' },
      { tx: '730', rx: '738', name: 'Power steering' },
      { tx: '720', rx: '728', name: 'Instrument cluster' },
      { tx: '726', rx: '72E', name: 'Body control module' },
      { tx: '736', rx: '73E', name: 'Parking aid' },
      { tx: '733', rx: '73B', name: 'Climate control' },
    ],
  },
  {
    id: 'hyundai_kia',
    label: 'Hyundai / Kia',
    makes: /\b(hyundai|kia|genesis)\b/i,
    wmi: ['KMH', 'KM8', 'KMF', 'KNA', 'KNC', 'KND', 'KNE', '5NP', '5NM', '5XY', 'TMA', 'U5Y', 'U6Y'],
    modules: [
      { tx: '7D1', rx: '7D9', name: 'ABS / ESC (brakes, stability control)' },
      { tx: '7D2', rx: '7DA', name: 'Airbag' },
      { tx: '7D4', rx: '7DC', name: 'Power steering' },
      { tx: '7C6', rx: '7CE', name: 'Instrument cluster' },
      { tx: '7A0', rx: '7A8', name: 'Body control module' },
    ],
  },
  {
    id: 'toyota',
    label: 'Toyota / Lexus',
    makes: /\b(toyota|lexus)\b/i,
    wmi: ['JTD', 'JTE', 'JTH', 'JTJ', 'JTK', 'JTM', 'JTN', 'SB1', '4T1', '4T3', '5TD', '5TF', 'NMT', 'VNK'],
    modules: [
      { tx: '7B0', rx: '7B8', name: 'ABS / VSC (brakes, stability control)' },
      { tx: '780', rx: '788', name: 'Airbag' },
    ],
  },
];

// -------------------------------------------------------------------------------------
// Pick the make profile: from the car the user described first, then from the VIN.
//   vehicle  the server's vehicle object ({ make, ... } or { description }) or null
//   vin      the VIN read from the car, or null
// Returns { profile, source } or { profile: null }.
// -------------------------------------------------------------------------------------
export function findMakeProfile(vehicle, vin) {
  const text = [vehicle?.make, vehicle?.description].filter(Boolean).join(' ');
  if (text) {
    const p = MAKE_PROFILES.find((m) => m.makes.test(text));
    if (p) return { profile: p, source: 'vehicle' };
  }
  const wmi = typeof vin === 'string' ? vin.slice(0, 3).toUpperCase() : '';
  if (wmi.length === 3) {
    const p = MAKE_PROFILES.find((m) => m.wmi.includes(wmi));
    if (p) return { profile: p, source: `VIN (${wmi})` };
  }
  return { profile: null };
}

// The full list of modules to ask: the OBD range, then the make's modules.
export function modulesFor(profile) {
  return [...OBD_RANGE, ...(profile?.modules ?? [])];
}

// -------------------------------------------------------------------------------------
// Decode a positive reply to 19 02:
//   59 02 <availability mask> then 4 bytes per code: <3 code bytes> <status byte>
// The 3 code bytes: the first two are the code as in OBD (C0035), the third is the
// "failure type" (FTB), e.g. 1C = circuit voltage out of range. Shown as "C0035-1C".
//
// The status byte (ISO 14229) says what state the fault is in. The bits used here:
//   0x01  test failed            the fault is present right now
//   0x04  pending                failed in this or the last drive cycle, not confirmed yet
//   0x08  confirmed              stored: failed often enough to be confirmed
//   0x80  warning indicator      the module has a warning light on for it
// -------------------------------------------------------------------------------------
export function decodeUdsDtcs(bytes) {
  const codes = [];
  for (let i = 3; i + 3 < bytes.length; i += 4) {
    const [h, m, l, st] = bytes.slice(i, i + 4);
    if (h === 0 && m === 0 && l === 0) continue;          // padding
    const base = decodeDtcBytes([h, m])[0];
    if (!base) continue;
    const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
    codes.push({
      code: `${base}-${hex(l)}`,
      active_now: !!(st & 0x01),
      pending: !!(st & 0x04),
      confirmed: !!(st & 0x08),
      warning_light: !!(st & 0x80),
      status_byte: hex(st),
    });
  }
  return codes;
}

// The usual negative replies (7F 19 <code>), in words.
export const NEGATIVE_REPLIES = {
  0x10: 'general reject',
  0x11: 'service not supported (the module does not speak UDS; it may use an older protocol)',
  0x12: 'sub-function not supported',
  0x13: 'request format not accepted',
  0x22: 'conditions not correct (try with the ignition on, engine off)',
  0x31: 'request out of range',
  0x33: 'security access denied',
  0x78: 'response pending (the module was busy; try again)',
  0x7F: 'service not supported in the active session',
};
