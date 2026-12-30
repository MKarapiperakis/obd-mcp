// =====================================================================================
// simulator.js: a fake car + fake ELM327 adapter, so everything can be tested at a desk.
//
// A real setup looks like this:
//
//   our code  --"010C\r"-->  ELM327 adapter  --CAN bus-->  car ECU
//   our code  <--"41 0C 0C 30"--  ELM327  <--------------  car ECU
//
// The simulator replaces BOTH the adapter and the car. It receives the same text
// commands and answers with the same text replies, so the code above it (the driver in
// step 4, the MCP server in step 5) can't tell the difference.
//
// The fake car:
// - is idling (~780 rpm, 0 km/h)
// - starts cold (25 °C) and warms up to 90 °C over about 2 minutes
// - has small random wobbles so live readings change between requests
// - has one stored fault code, P0171 ("system too lean"), and fuel trims that match it
// - has finished all its self-tests except one (readiness monitors, PID 01)
// - has a consistent mileage history for the mileage check: 98,450 km on the ECU odometer,
//   2,140 engine hours, and 4,210 km / 92 h / 37 warm-ups since its codes were last cleared
//
// Encoding is the reverse of pids.js: there we turn bytes into values (decode),
// here we turn values into bytes (encode). If pids.js says  value = A - 40,
// the simulator must send  A = value + 40.
// =====================================================================================

// Number -> 2-digit uppercase hex string, the way an ELM327 prints bytes.
// Examples: 5 -> "05", 255 -> "FF", 113 -> "71"
const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');

// Splits a number bigger than 255 into two bytes [A, B], so that 256*A + B = v.
// This is the reverse of the "256 * a + b" in pids.js.
//   v >> 8   = drop the low 8 bits -> the "high" byte (A)
//   v & 0xff = keep only the low 8 bits -> the "low" byte (B)
// Example: 3120 -> [12, 48] because 256*12 + 48 = 3120
const twoBytes = (v) => [v >> 8, v & 0xff];

// The same for four bytes (odometer, engine run time), the reverse of
// "a * 2**24 + b * 2**16 + c * 256 + d" in pids.js. Math.floor and % instead of >> and &,
// because JavaScript's bit operators only work up to 2**31.
const fourBytes = (v) => [Math.floor(v / 2 ** 24) % 256, Math.floor(v / 2 ** 16) % 256, Math.floor(v / 256) % 256, v % 256];

// -------------------------------------------------------------------------------------
// Format a reply the way an ELM327 prints it for a CAN car (protocol A6) with headers off.
// A CAN frame carries at most 7 bytes. A short message is printed as one line:
//   43 01 01 71
// A longer one is split into numbered frames, after a line with the total length in hex:
//   00A                       <- 10 bytes in total
//   0: 43 04 01 71 03 00      <- the first frame carries 6 bytes
//   1: 04 20 04 43 00 00 00   <- the next ones 7 each; the last is padded with 00
// Lines are separated by "\r", as on a real adapter.
// -------------------------------------------------------------------------------------
function canReply(bytes) {
  if (bytes.length <= 7) return bytes.map(hex).join(' ');

  const lines = [bytes.length.toString(16).toUpperCase().padStart(3, '0')];
  lines.push('0: ' + bytes.slice(0, 6).map(hex).join(' '));
  let rest = bytes.slice(6);
  for (let n = 1; rest.length; n++) {
    const frame = rest.slice(0, 7);
    rest = rest.slice(7);
    while (frame.length < 7) frame.push(0);                 // padding
    // Frame numbers are a single hex digit: after F comes 0 again.
    lines.push(`${(n % 16).toString(16).toUpperCase()}: ` + frame.map(hex).join(' '));
  }
  return lines.join('\r');
}

export class Simulator {
  // dtcs: optional list of stored fault codes as byte pairs, e.g. [[0x01, 0x71], [0x03, 0x00]].
  // test/driver.js uses it to check that a long, multi-line list of codes is read correctly.
  // odometerKm / engineHours: the car's lifetime counters (PIDs A6 and 7F). The defaults
  // fit together (98,450 km in 2,140 engine hours = 46 km/h on average). Pass null to
  // simulate a car that doesn't report one.
  constructor({ dtcs = [[0x01, 0x71]], odometerKm = 98450.3, engineHours = 2140, modules = null, car = 'vw' } = {}) {
    // Which car to play: 'vw' (default: a VW whose modules speak UDS), 'kia' (a
    // 2013-style Kia whose modules only speak KWP2000, the older protocol), or 'drive'
    // (the same VW, driving instead of idling: see #driving), or 'i20' (a 2021 Hyundai i20,
    // also driving, that answers the brand-specific questions of brand-sensors.js).
    this.car = car;
    this.vin = { kia: 'KNAFX411BD5000001', i20: 'NLHBN51GALZ000001' }[car] ?? 'WVWZZZ1KZ6W000001'; // made-up VINs in a realistic format

    // Remember when the "engine" started, so values can change over time.
    this.start = Date.now();

    // Stored fault codes, as raw byte pairs (the same format the car sends).
    // [0x01, 0x71] decodes to P0171; see decodeDtcBytes in pids.js.
    this.dtcs = dtcs;

    // Mode 07: noticed once, not confirmed yet. P0101 = air flow sensor out of range, which
    // points to one of the usual causes of P0171. Only on the VW.
    this.pending = dtcs.length && ['vw', 'drive'].includes(car) ? [[0x01, 0x01]] : [];
    // Mode 0A: emissions codes that clearing doesn't remove. null = the car doesn't know the
    // request, like most cars before about 2010 (here the Kia, for the tests).
    this.permanent = car === 'kia' ? null : [...dtcs];
    // Mode 02: what the engine was doing when the first code was stored. PID -> data bytes,
    // the reverse of the formulas in pids.js: 64 km/h, 2350 rpm, 88 °C, trims +12.5 / +7.8 %.
    this.freezeFrame = dtcs.length ? {
      '02': dtcs[0], '04': [0x7a], '05': [128], '06': [0x90], '07': [0x8a], '0C': twoBytes(2350 * 4),
      '0D': [64], '0F': [62], '10': twoBytes(1420), '11': [0x3d], '1F': twoBytes(1260), '42': twoBytes(14150),
    } : null;

    // Self-test results since the codes were last cleared (PID 01, see decodeMonitorStatus
    // in pids.js). This car has finished every test except the evaporative system.
    // Clearing codes (mode 04) resets all of them to "incomplete", like a real car.
    this.monitorsReset = false;

    // Counters since the codes were last cleared. All of them go back to 0 on mode 04.
    this.kmSinceClear = 4210;        // PID 31, km
    this.minutesSinceClear = 5520;   // PID 4E, engine-running minutes (92 h: 46 km/h on average)
    this.warmUpsSinceClear = 37;     // PID 30
    // How long the check-engine light has been on (since P0171 was stored). Also reset by 04.
    this.kmWithMil = 62;             // PID 21, km
    this.minutesWithMil = 85;        // PID 4D, minutes

    // Lifetime counters (the mileage check compares them with the dashboard). Never reset.
    this.odometerKm = odometerKm;    // PID A6
    this.engineHours = engineHours;  // PID 7F

    // Which module the adapter is talking to (ATSH). 7DF = the OBD broadcast, the default.
    this.header = '7DF';

    // The other control modules of this (VW group) car, for UDS 19 01 / 19 02 / 19 0A
    // (see modules.js). Each module: its fault codes (3 code bytes + a status byte), how
    // many codes it supports in total, and how many of its self-tests haven't run since
    // its codes were last cleared (status 0x50: "not completed" since clear and this cycle).
    //   ABS:     C0035-1C (front left wheel speed sensor, voltage out of range), active now
    //            and confirmed, ABS light on (status AF); U0100-00, stored, not active (28).
    //            40 codes supported, 2 tests not run: cleared long ago.
    //   Airbag:  B0001-13 (driver frontal stage 1 circuit open), stored, not active (28).
    //            30 supported, 20 not run: its codes were cleared recently (a red flag).
    //   7E1 (gearbox) and 714 (cluster): no codes, every test run.
    //   7E2: doesn't speak UDS (refuses, 7F 19 11). Every other address: NO DATA.
    // VINs stored in the modules (UDS 22 F190): engine and ABS = this car's VIN; airbag =
    // another car's VIN (a second-hand module); cluster = blank (replaced, never coded);
    // gearbox = stores none.
    // The engine (7E0) reports this.dtcs, the same codes as mode 03 (see #udsCodes).
    // The Kia: every module speaks KWP2000 only (refuses UDS 19 with 7F 19 11). Each KWP
    // code: 2 code bytes + a status byte (bits 5-6: 11 present now, 01 stored; bit 7 lamp).
    //   Engine (7E0):  this.dtcs, present now with the check-engine light (E0)
    //   7E1 gearbox, 7C6 cluster: no codes
    //   7D1 ABS:       C0031 stored, not present now (20)
    //   7D2 airbag:    B1620 present now, airbag light on (E0)
    //   7D4 steering:  C1290 present now (60); only accepts the older request 18 00 FF 00
    if (car === 'kia' && !modules) {
      modules = {
        '7E1': { kwp: true, faults: [], vin: this.vin },
        '7C6': { kwp: true, faults: [], vin: this.vin },
        '7D1': { kwp: true, faults: [[0x40, 0x31, 0x20]] },           // doesn't store a VIN
        '7D2': { kwp: true, faults: [[0x96, 0x20, 0xe0]], vin: this.vin },
        '7D4': { kwp: true, faults: [[0x52, 0x90, 0x60]], formats: ['00'], vin: this.vin },
      };
    }
    // The i20: UDS modules at Hyundai's addresses. ABS: the same wheel sensor fault as the VW,
    // but only stored. The airbag module doesn't answer, as OBDb has no i20 where it did.
    if (car === 'i20' && !modules) {
      modules = {
        '7E1': { letter: 0x07, faults: [], supported: 25, notRun: 0 },
        '7D1': { letter: 0x40, faults: [[0x40, 0x35, 0x1c, 0x28]], supported: 40, notRun: 2, vin: this.vin },
        '7D4': { letter: 0x40, faults: [], supported: 12, notRun: 0 },
        '7C6': { letter: 0x80, faults: [], supported: 15, notRun: 0, vin: this.vin },
        '7A0': { letter: 0x80, faults: [], supported: 30, notRun: 0 },
      };
    }
    this.modules = modules ?? {
      '713': { letter: 0x40, faults: [[0x40, 0x35, 0x1c, 0xaf], [0xc1, 0x00, 0x00, 0x28]], supported: 40, notRun: 2, vin: this.vin },
      '715': { letter: 0x80, faults: [[0x80, 0x01, 0x13, 0x28]], supported: 30, notRun: 20, vin: 'WVWZZZ1KZ8W123456' }, // from another car
      '714': { letter: 0x80, faults: [], supported: 15, notRun: 0, vin: '' },  // blank: replaced, never coded to this car
      '7E1': { letter: 0x07, faults: [], supported: 25, notRun: 0 },           // doesn't store a VIN
      '7E2': 'not_uds',
    };
  }

  // Every code the module at `header` supports, each [3 code bytes, status], or undefined
  // (no module) / 'not_uds'. The faults come first; the rest are made-up codes that passed
  // their test (status 00) or haven't been tested since the last clear (status 50).
  #udsCodes(header) {
    if (this.#kwpModule(header)) return 'not_uds';
    const mod = header === '7E0' || header === '7DF'
      ? { letter: 0x01, faults: this.dtcs.map(([a, b]) => [a, b, 0x00, 0xaf]), supported: 60,
        notRun: this.monitorsReset ? 60 - this.dtcs.length : 3 } // codes cleared: nothing tested yet
      : this.modules[header];
    if (mod === undefined || mod === 'not_uds') return mod;
    const others = Array.from({ length: Math.max(0, mod.supported - mod.faults.length) },
      (_, i) => [mod.letter, 0xa0 + i, 0x00, i < mod.notRun ? 0x50 : 0x00]);
    return [...mod.faults, ...others];
  }

  // The KWP2000 module at `header`, or null if it speaks UDS or isn't there. On the Kia
  // the engine is a KWP2000 module too, reporting this.dtcs.
  #kwpModule(header) {
    if (header === '7E0' || header === '7DF') {
      return this.car === 'kia' ? { kwp: true, faults: this.dtcs.map(([a, b]) => [a, b, 0xe0]) } : null;
    }
    const mod = this.modules[header];
    return mod?.kwp ? mod : null;
  }

  // -----------------------------------------------------------------------------------
  // The current state of the fake engine, in real units (rpm, °C, %...).
  // Called on every request, so each reading is slightly different.
  // -----------------------------------------------------------------------------------
  state() {
    if (this.car === 'drive' || this.car === 'i20') return this.#driving();
    const t = (Date.now() - this.start) / 1000; // seconds since start

    // A slow wave between -1 and +1 (a full cycle takes ~19 s). Added to a few values
    // so they drift together, like a real idling engine hunting slightly.
    const wobble = Math.sin(t / 3);

    return {
      rpm: 780 + wobble * 40 + Math.random() * 20,   // ~740-840 rpm
      speed: 0,                                      // parked
      coolant: Math.min(90, 25 + t * 0.5),           // +0.5 °C per second, capped at 90
      load: 22 + wobble * 3,                         // % engine load
      throttle: 14,                                  // % (closed throttle still reads >0)
      iat: 28,                                       // intake air temp, °C
      stft: 6 + Math.random() * 2,                   // short-term fuel trim, %
      ltft: 9,                                       // long-term fuel trim, %
      // Positive trims mean the ECU is adding fuel: consistent with the P0171 lean code.
      voltage: 14.1 + Math.random() * 0.1,           // alternator charging, V
      fuel: 63,                                      // % tank
      maf: 3.4 + wobble * 0.3,                       // mass air flow, g/s
      runtime: Math.floor(t),                        // seconds since engine start
    };
  }

  // The same car on the road: a one-minute loop of pulling away, cruising, overtaking and
  // stopping, so the live dashboard has something to show. Each row of the plan is
  // [second, speed in km/h, throttle %]; the values in between are interpolated.
  #driving() {
    const t = (Date.now() - this.start) / 1000;
    const plan = [[0, 0, 14], [4, 0, 14], [6, 12, 42], [18, 62, 46], [21, 64, 24], [32, 66, 25],
      [34, 72, 70], [41, 108, 72], [44, 110, 27], [50, 106, 25], [52, 96, 13], [59, 0, 13], [60, 0, 14]];
    const s = t % 60;
    const i = plan.findIndex(([at]) => at > s);
    const [a, b] = [plan[i - 1], plan[i]];
    const mix = (n) => a[n] + ((s - a[0]) / (b[0] - a[0])) * (b[n] - a[n]);
    const speed = mix(1);
    const throttle = mix(2);

    // The gearbox: rpm = speed x a factor per gear, shifting up at fixed speeds.
    const perKmh = [115, 68, 46, 34, 27][[18, 38, 60, 88].filter((v) => speed >= v).length];
    const rpm = Math.max(790, speed * perKmh) + Math.random() * 25;
    const load = Math.min(98, 18 + (throttle - 13) * 1.25 + Math.random() * 2);
    return {
      rpm, speed: Math.round(speed), throttle, load,
      coolant: Math.min(91, 60 + t * 0.4),           // already warm; reaches 90 in about a minute
      iat: 24,
      stft: 5 + Math.sin(t / 2) * 3 + Math.random(), // hunts more than at idle
      ltft: 9,
      voltage: 14.0 + Math.random() * 0.15,
      fuel: 63,
      maf: (rpm * load) / 24000,                     // air flow grows with rpm and load
      runtime: Math.floor(t),
    };
  }

  // -----------------------------------------------------------------------------------
  // The i20's answers to brand-specific questions (UDS 22), or null if this module doesn't
  // know the question. The reverse of the formulas in data/brands/hyundai/models/i20.json:
  // `at` puts bytes at their position after the 3 bytes that repeat the question. Lengths
  // and positions are those of a real 2021 i20; the values are made up.
  // The front right tyre is low, so there is something to find.
  // -----------------------------------------------------------------------------------
  #i20Reply(header, cmd) {
    const s = this.state();
    const t = (Date.now() - this.start) / 1000;
    const reply = (length, at) => {
      const data = Array(length - 3).fill(0);
      for (const [i, bytes] of Object.entries(at)) bytes.forEach((b, n) => { data[Number(i) + n] = b; });
      return canReply([0x62, parseInt(cmd.slice(2, 4), 16), parseInt(cmd.slice(4, 6), 16), ...data]);
    };
    const tyre = (psi) => [Math.round(psi * 5), 0x46, 0x01];       // pressure, temperature, "received"
    const km = Math.round(this.odometerKm);
    const wheel = Math.round(s.speed);
    return {
      '7E022E001': () => reply(0x5f, { 4: [Math.round(s.voltage / 0.0681176)], 34: [Math.round((Math.min(96, 45 + t * 0.3) + 48) / 0.75)] }),
      '7C622B002': () => reply(0x0f, { 4: [Math.round(s.fuel * 0.8)], 6: [km >> 16, (km >> 8) & 0xff, km & 0xff] }),
      '7A022C00B': () => reply(0x24, { 4: tyre(33.6), 9: tyre(26.4), 14: tyre(32.8), 19: tyre(33) }),
      '7D1220104': () => reply(0x2c, { 6: [wheel], 11: [wheel, wheel, wheel, wheel] }),
    }[header + cmd]?.() ?? null;
  }

  // -----------------------------------------------------------------------------------
  // Handle one command and return the reply text, exactly like an ELM327 would
  // (minus the trailing ">" prompt, which the transport adds in step 3).
  //
  // There are two kinds of command:
  //   "AT..."  - settings for the adapter itself (reset, echo off, ...). Never reach the car.
  //   hex      - OBD requests passed to the car: mode (2 hex digits) + optional PID.
  // -----------------------------------------------------------------------------------
  handle(cmd) {
    // Normalise: "01 0c" and "010C" mean the same thing to a real adapter.
    cmd = cmd.toUpperCase().replace(/\s+/g, '');

    // ---- Adapter (AT) commands -------------------------------------------------------
    if (cmd.startsWith('AT')) {
      if (cmd === 'ATZ') return 'ELM327 v1.5 (simulated)';               // reset: prints its version
      if (cmd === 'ATRV') return `${this.state().voltage.toFixed(1)}V`;   // read battery voltage
      if (cmd === 'ATDPN') return 'A6';                                   // which protocol? A6 = auto-detected CAN 11-bit 500k
      if (cmd.startsWith('ATSH')) { this.header = cmd.slice(4); return 'OK'; } // talk to another module
      if (cmd === 'ATZ' || cmd === 'ATD') this.header = '7DF';
      return 'OK';                                                        // every other setting: just accept it
    }

    // ---- UDS 19: fault code information of the module addressed with ATSH -------------
    //   19 01 <mask>  how many codes have a status matching the mask: 59 01 FF 01 <count>
    //   19 02 <mask>  those codes: 59 02 FF, then 4 bytes per code
    //   19 0A         every supported code with its status: 59 0A FF, then 4 bytes per code
    // A code matches the mask when (status AND mask) is not 0, as on a real module. Long
    // replies don't fit in one CAN frame, so canReply splits them like a real module.
    if (cmd.startsWith('19')) {
      const codes = this.#udsCodes(this.header);
      if (codes === undefined) return 'NO DATA';
      if (codes === 'not_uds') return '7F 19 11';
      const sub = cmd.slice(2, 4);
      const mask = parseInt(cmd.slice(4, 6) || '00', 16);
      const matching = codes.filter((c) => c[3] & mask);
      if (sub === '01') return canReply([0x59, 0x01, 0xff, 0x01, matching.length >> 8, matching.length & 0xff]);
      if (sub === '02') return canReply([0x59, 0x02, 0xff, ...matching.flat()]);
      if (sub === '0A') return canReply([0x59, 0x0a, 0xff, ...codes.flat()]);
      return '7F 19 12'; // sub-function not supported
    }

    // ---- KWP2000 18: fault codes by status, on a KWP2000 module -----------------------
    //   18 <format> FF 00  ->  58 <number of codes> then 3 bytes per code
    // A UDS module doesn't know this service (7F 18 11). A module may accept only some
    // formats (7F 18 12 = this request format isn't supported).
    if (cmd.startsWith('18')) {
      const mod = this.#kwpModule(this.header);
      if (!mod) return this.#udsCodes(this.header) === undefined ? 'NO DATA' : '7F 18 11';
      if (!(mod.formats ?? ['02', '00']).includes(cmd.slice(2, 4))) return '7F 18 12';
      return canReply([0x58, mod.faults.length, ...mod.faults.flat()]);
    }

    // ---- Brand-specific data (UDS 22), only on the i20 --------------------------------
    if (this.car === 'i20' && cmd.startsWith('22')) {
      const reply = this.#i20Reply(this.header, cmd);
      if (reply) return reply;
    }

    // ---- VIN stored in a module: UDS 22 F190, or KWP2000 1A 90 -------------------------
    //   22 F1 90  ->  62 F1 90 + 17 ASCII characters (UDS modules)
    //   1A 90     ->  5A 90 + 17 ASCII characters (KWP2000 modules)
    // A module that doesn't store a VIN refuses (31 = out of range, 12 = not supported);
    // one that doesn't speak the protocol refuses with 11. A blank VIN is sent as spaces.
    if (cmd.startsWith('22') || cmd.startsWith('1A')) {
      const uds = cmd.startsWith('22');
      const engine = this.header === '7E0' || this.header === '7DF';
      const kwpMod = this.#kwpModule(this.header);
      const udsMod = engine ? (kwpMod ? null : { vin: this.vin }) : (kwpMod ? null : this.modules[this.header]);
      if (!kwpMod && (udsMod === undefined || udsMod === 'not_uds')) return udsMod === 'not_uds' ? `7F ${cmd.slice(0, 2)} 11` : 'NO DATA';
      const mod = uds ? udsMod : kwpMod;
      if (!mod) return `7F ${cmd.slice(0, 2)} 11`;                   // the other protocol
      const vin = engine && kwpMod ? this.vin : mod.vin;
      if (uds && cmd !== '22F190') return '7F 22 31';
      if (!uds && cmd !== '1A90') return '7F 1A 12';
      if (vin === undefined) return uds ? '7F 22 31' : '7F 1A 12';
      const chars = [...vin.padEnd(17, ' ')].map((c) => c.charCodeAt(0));
      return canReply(uds ? [0x62, 0xf1, 0x90, ...chars] : [0x5a, 0x90, ...chars]);
    }

    // The OBD requests below go to the engine (7DF broadcast or 7E0). Another module
    // doesn't answer them, as in a real car.
    if (this.header !== '7DF' && this.header !== '7E0') return 'NO DATA';

    // ---- Mode 03: read stored fault codes -------------------------------------------
    // Reply: "43" (0x40 + 3), the number of codes (CAN cars send this), then the code
    // bytes. "43 00" means no codes. 3 or more codes don't fit in one CAN frame, so
    // canReply splits them over several lines.
    if (cmd === '03') {
      return canReply([0x43, this.dtcs.length, ...this.dtcs.flat()]); // [[1,0x71]] -> "43 01 01 71"
    }

    // ---- Modes 07 and 0A: pending and permanent codes, in the same format as mode 03 ----
    if (cmd === '07') return canReply([0x47, this.pending.length, ...this.pending.flat()]);
    if (cmd === '0A') return this.permanent ? canReply([0x4a, this.permanent.length, ...this.permanent.flat()]) : 'NO DATA';

    // ---- Mode 02: freeze frame ("02 0C 00" = rpm in frame 0) ---------------------------
    if (/^02[0-9A-F]{2}00$/.test(cmd)) {
      const pid = cmd.slice(2, 4);
      const n = parseInt(pid, 16);
      let data = this.freezeFrame?.[pid];
      if (pid === '02') data ??= [0, 0]; // no frame stored
      else if (this.freezeFrame && n % 0x20 === 0 && n <= 0x40) {
        // Which of the next 32 PIDs the frame has: one bit each, the highest bit first.
        data = [0, 0, 0, 0];
        for (const p of Object.keys(this.freezeFrame)) {
          const i = parseInt(p, 16) - n - 1;
          if (i >= 0 && i < 32) data[i >> 3] |= 0x80 >> (i % 8);
        }
      }
      return data ? canReply([0x42, n, 0x00, ...data]) : 'NO DATA';
    }

    // ---- Mode 04: clear fault codes ---------------------------------------------------
    // Reply: "44" (0x40 + 4) means done.
    if (cmd === '04') {
      this.dtcs = [];
      this.pending = [];
      this.freezeFrame = null; // the permanent codes stay, as on a real car
      this.monitorsReset = true;
      // Clearing resets every "since codes cleared" and "with light on" counter, as on a
      // real car. The lifetime counters (odometer, engine run time) are not affected.
      this.kmSinceClear = 0;
      this.minutesSinceClear = 0;
      this.warmUpsSinceClear = 0;
      this.kmWithMil = 0;
      this.minutesWithMil = 0;
      return '44';
    }

    // ---- Mode 09 PID 02: VIN (vehicle identification number) ----------------------
    // The 17-character VIN is sent as ASCII codes: 'W' -> 0x57, etc.
    // "49 02 01" = reply to mode 09, PID 02, message number 1. 20 bytes in total, so it
    // comes back over several lines, like on a real CAN car.
    if (cmd === '0902') {
      return canReply([0x49, 0x02, 0x01, ...[...this.vin].map((c) => c.charCodeAt(0))]);
    }

    // ---- Mode 01: live data -----------------------------------------------------------
    if (cmd.startsWith('01')) {
      const pid = cmd.slice(2, 4); // "010C" -> "0C"
      const s = this.state();

      // For each PID: the bytes the car would send. Each line reverses a formula in pids.js.
      const encoded = {
        // PID 00 is special: a 32-bit "which PIDs do I support" bitmap. Real software
        // uses it to skip unsupported PIDs. Ours is approximate and nothing reads it yet.
        '00': [0xbe, 0x3f, 0xb8, 0x13],
        // PID 01: four bytes of flags (see decodeMonitorStatus in pids.js).
        //   A: 0x80 = check-engine light on, + number of codes in the low 7 bits
        //   B: 0x07 = petrol, 3 common monitors available; 0x70 adds "all 3 incomplete"
        //   C: 0xE5 = catalyst, evap, O2 sensor, O2 heater, EGR available
        //   D: which of those are incomplete: only evap (0x04), or all (0xE5) after a clear
        '01': [
          (this.dtcs.length ? 0x80 : 0) | this.dtcs.length,
          this.monitorsReset ? 0x77 : 0x07,
          0xe5,
          this.monitorsReset ? 0xe5 : 0x04,
        ],
        '04': [Math.round((s.load * 255) / 100)],         // pids.js: A*100/255
        '05': [Math.round(s.coolant + 40)],                // pids.js: A - 40
        '06': [Math.round((s.stft * 128) / 100 + 128)],   // pids.js: (A-128)*100/128
        '07': [Math.round((s.ltft * 128) / 100 + 128)],
        '0C': twoBytes(Math.round(s.rpm * 4)),             // pids.js: (256A+B)/4
        '0D': [s.speed],
        '0F': [s.iat + 40],
        '10': twoBytes(Math.round(s.maf * 100)),           // pids.js: (256A+B)/100
        '11': [Math.round((s.throttle * 255) / 100)],
        '1F': twoBytes(s.runtime),                         // pids.js: 256A+B
        '21': twoBytes(this.kmWithMil),                    // pids.js: 256A+B
        '2F': [Math.round((s.fuel * 255) / 100)],
        '30': [this.warmUpsSinceClear],
        '31': twoBytes(this.kmSinceClear),                 // pids.js: 256A+B
        '42': twoBytes(Math.round(s.voltage * 1000)),     // pids.js: (256A+B)/1000
        '4D': twoBytes(this.minutesWithMil),
        '4E': twoBytes(this.minutesSinceClear),
        // A = 01: only the total run time is supported, then total / idle / PTO in seconds.
        // The engine is running in the simulator, so the total grows with it.
        '7F': this.engineHours === null ? null
          : [0x01, ...fourBytes(Math.round(this.engineHours * 3600) + s.runtime), 0, 0, 0, 0, 0, 0, 0, 0],
        'A6': this.odometerKm === null ? null : fourBytes(Math.round(this.odometerKm * 10)), // pids.js: /10
      }[pid];

      // A PID this car doesn't support (e.g. oil temp 5C). Real cars answer the same way.
      if (!encoded) return 'NO DATA';

      // "41" (0x40 + 1) + the PID echoed back + the data bytes. canReply prints it on one
      // line, or over several for a long reply (PID 7F: 15 bytes), like a real CAN car.
      return canReply([0x41, parseInt(pid, 16), ...encoded]);
    }

    // ELM327's reply to a command it doesn't understand.
    return '?';
  }
}
