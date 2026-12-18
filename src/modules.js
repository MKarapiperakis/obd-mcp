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
// The status byte of a UDS fault code (ISO 14229). Each bit is one fact about it:
//   0x01  test failed                         the fault is present right now
//   0x02  test failed this operation cycle
//   0x04  pending                             failed in this or the last drive cycle
//   0x08  confirmed                           stored: failed often enough to be confirmed
//   0x10  test not completed since clear      the self-test hasn't run since codes were cleared
//   0x20  test failed since clear
//   0x40  test not completed this cycle
//   0x80  warning indicator requested         the module has a warning light on for it
//
// A module answers 19 01 / 19 02 with every code whose status shares a bit with the
// mask we send. 0x10 and 0x40 only say "not tested yet", so a mask of FF would also list
// codes that are not faults at all. FAULT_MASK keeps only the fault bits: AF =
// 0x01 + 0x02 + 0x04 + 0x08 + 0x20 + 0x80.
// -------------------------------------------------------------------------------------
export const FAULT_MASK = 0xaf;
export const FAULT_MASK_HEX = 'AF';

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');

// -------------------------------------------------------------------------------------
// Decode a positive reply to 19 02 (or 19 0A, same layout):
//   59 02 <availability mask> then 4 bytes per code: <3 code bytes> <status byte>
// The 3 code bytes: the first two are the code as in OBD (C0035), the third is the
// "failure type" (FTB), e.g. 1C = circuit voltage out of range. Shown as "C0035-1C".
// faultsOnly (default): skip codes without a fault bit, in case a module ignores the
// mask; 19 0A lists every supported code, so it passes false.
// -------------------------------------------------------------------------------------
export function decodeUdsDtcs(bytes, { faultsOnly = true } = {}) {
  const codes = [];
  for (let i = 3; i + 3 < bytes.length; i += 4) {
    const [h, m, l, st] = bytes.slice(i, i + 4);
    if (h === 0 && m === 0 && l === 0) continue;          // padding
    if (faultsOnly && !(st & FAULT_MASK)) continue;       // "not tested yet" only: no fault
    const base = decodeDtcBytes([h, m])[0];
    if (!base) continue;
    codes.push({
      code: `${base}-${hex(l)}`,
      active_now: !!(st & 0x01),
      pending: !!(st & 0x04),
      confirmed: !!(st & 0x08),
      warning_light: !!(st & 0x80),
      not_tested_since_clear: !!(st & 0x10),
      status_byte: hex(st),
    });
  }
  return codes;
}

// -------------------------------------------------------------------------------------
// KWP2000 (ISO 14230), the protocol before UDS. Many modules from before ~2015 (e.g.
// Hyundai/Kia) speak it over the same CAN addresses and refuse UDS 19 ("service not
// supported"). Their fault codes are read with service 18:
//   request  18 <which codes> <group high> <group low>
//            02 FF 00 = identified codes, all groups; some modules only accept 00 FF 00
//   reply    58 <number of codes> then 3 bytes per code: <2 code bytes> <status>
// The 2 code bytes are the usual code (C1611), without the failure type UDS adds.
// The status byte (ISO 14230-3):
//   bits 5-6  storage state: 11 = present now, 01 = stored (not present now),
//             10 = maturing / intermittent, 00 = no fault
//   bit 7     warning lamp requested
// Manufacturers use the lower bits their own way, so only these bits are decoded.
// -------------------------------------------------------------------------------------
export const KWP_DTC_REQUESTS = ['18 02 FF 00', '18 00 FF 00'];

export function decodeKwpDtcs(bytes) {
  const codes = [];
  for (let i = 2; i + 2 < bytes.length; i += 3) {
    const [h, m, st] = bytes.slice(i, i + 3);
    if (h === 0 && m === 0) continue;                     // padding
    const state = (st >> 5) & 3;
    if (state === 0) continue;                            // "no fault" entry
    const code = decodeDtcBytes([h, m])[0];
    if (!code) continue;
    codes.push({
      code,
      active_now: state === 3,
      pending: state === 2,
      confirmed: state === 3 || state === 1,
      warning_light: !!(st & 0x80),
      status_byte: hex(st),
    });
  }
  return codes;
}

// Reply to 19 01: 59 01 <availability mask> <format> <count high> <count low>.
export function decodeDtcCount(bytes) {
  return bytes.length >= 6 ? bytes[4] * 256 + bytes[5] : null;
}

// -------------------------------------------------------------------------------------
// Summarise a reply to 19 0A (every code the module can report, with its status):
//   supported_codes                  how many faults the module can detect
//   self_tests_not_run_since_clear   codes whose test hasn't run since the module's codes
//                                    were last cleared (status bit 0x10)
//   percent_not_run                  the same as a percentage: a per-module "readiness".
//                                    High = codes cleared recently, or a module that only
//                                    tests under rare conditions
//   failed_since_clear               codes that failed at least once since then (0x20)
// -------------------------------------------------------------------------------------
export function summariseSupported(bytes) {
  let supported = 0, notRun = 0, failedSinceClear = 0;
  for (let i = 3; i + 3 < bytes.length; i += 4) {
    const [h, m, l, st] = bytes.slice(i, i + 4);
    if (h === 0 && m === 0 && l === 0) continue;
    supported++;
    if (st & 0x10) notRun++;
    if (st & 0x20) failedSinceClear++;
  }
  return {
    supported_codes: supported,
    self_tests_not_run_since_clear: notRun,
    percent_not_run: supported ? Math.round((notRun * 100) / supported) : null,
    failed_since_clear: failedSinceClear,
  };
}

// -------------------------------------------------------------------------------------
// VIN stored in a module. Many modules (engine, gearbox, ABS, airbag, cluster,
// immobiliser...) keep the VIN of the car they were coded to:
//   UDS      22 F1 90  ->  62 F1 90 + the VIN in ASCII
//   KWP2000  1A 90     ->  5A 90 + the VIN in ASCII
// `skip` is how many bytes come before the text (3 for UDS, 2 for KWP2000).
// Returns the text without padding (spaces, 00, FF); '' for a blank VIN.
// -------------------------------------------------------------------------------------
export const VIN_REQUESTS = { uds: '22 F1 90', kwp: '1A 90' };

export function decodeModuleVin(bytes, skip) {
  return String.fromCharCode(...bytes.slice(skip).filter((c) => c > 0x20 && c < 0x7f)).toUpperCase();
}

// Compare a module's VIN with the car's own (OBD mode 09):
//   matches    the same 17 characters
//   partial    shorter, and the car's VIN ends with it (some modules keep only the last digits)
//   blank      empty: usually a replacement module never coded to this car
//   different  another VIN: the module was coded to (or comes from) another car
//   unknown    the car's own VIN couldn't be read, so nothing to compare with
export function compareVin(reference, stored) {
  if (!stored) return 'blank';
  if (!reference) return 'unknown';
  if (stored === reference) return 'matches';
  if (stored.length < 17 && reference.endsWith(stored)) return 'partial';
  return 'different';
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
