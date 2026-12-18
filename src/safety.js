// =====================================================================================
// safety.js: the read-only guard. Every command the driver sends to the adapter passes
// through checkRequest() first (see Elm327.send). Anything that could change the car is
// refused here, in code, before a single byte leaves the computer. Prompts and the skill
// also tell Claude not to try, but they are advice; this file is the rule.
//
// Background: the first byte of a request to the car is the "service" (what to do).
//   01-0A  standard OBD-II modes (01 live data, 03 fault codes, 09 vehicle info...)
//   10-87  UDS services (ISO 14229), the language every control module speaks:
//          ABS, airbag, gearbox, body... Most of them read, some write, reprogram or
//          move parts. The allowlist below keeps only the ones that read.
//          Older modules (roughly before 2015, e.g. many Hyundai/Kia) speak KWP2000
//          (ISO 14230), UDS's predecessor, with partly different numbers: its read
//          services are allowed too, its write/routine/actuator services are blocked.
//
// An allowlist, not a blocklist: a service that isn't listed is refused, so a service
// we forgot about can't slip through.
// =====================================================================================

// Services that only read. Each entry: service byte -> what it does.
const READ_SERVICES = {
  '01': 'OBD live data',
  '02': 'OBD freeze frame',
  '03': 'OBD stored fault codes',
  '06': 'OBD on-board monitor test results',
  '07': 'OBD pending fault codes',
  '09': 'OBD vehicle information (VIN...)',
  '0A': 'OBD permanent fault codes',
  '17': 'KWP2000 read status of fault codes',
  '18': 'KWP2000 read fault codes by status',
  '19': 'UDS read fault code information',
  '1A': 'KWP2000 read ECU identification',
  '21': 'KWP2000 read data by local identifier',
  '22': 'UDS read data by identifier',
  '3E': 'UDS tester present (keeps a diagnostic session open)',
};

// Diagnostic sessions (UDS 10 xx). Default and extended only: extended unlocks some read
// data on some modules. 02 (programming session) is the entry to reflashing: never.
const ALLOWED_SESSIONS = { '01': 'default session', '03': 'extended diagnostic session' };

// Clearing fault codes changes the car's memory (and resets readiness monitors), so it is
// only allowed when the caller passes allowClear, which only clearDtcs() does, and only
// after the user confirmed (the clear_fault_codes tool requires confirm: true).
const CLEAR_SERVICES = { '04': 'OBD clear fault codes', '14': 'UDS clear fault codes' };

// Services refused with a specific reason, so Claude can explain it to the user.
// (Anything else not in the lists above is refused too, with a general reason.)
const BLOCKED_SERVICES = {
  '05': 'OBD O2 sensor test results (not needed: not used on CAN cars)',
  '08': 'OBD control of on-board systems (runs tests on the car)',
  '11': 'ECU reset (can briefly disable systems, dangerous while driving)',
  '12': 'KWP2000 read freeze frame (not needed yet)',
  '23': 'read memory by address (undocumented, not needed)',
  '24': 'read scaling data (not needed)',
  '27': 'security access (unlocks writing and reprogramming)',
  '28': 'communication control (can silence modules on the bus)',
  '29': 'authentication (unlocks protected functions)',
  '2A': 'periodic data streaming (adds bus load)',
  '2C': 'dynamically define data identifier (writes a definition into the module)',
  '2E': 'write data by identifier (coding, adaptations, VIN, mileage)',
  '2F': 'input/output control (moves actuators: fans, pumps, valves, brakes)',
  '30': 'KWP2000 input/output control by local identifier (moves actuators)',
  '31': 'routine control / KWP2000 start routine (actuator tests, calibrations, DPF regeneration, brake service mode)',
  '32': 'KWP2000 stop routine',
  '33': 'KWP2000 request routine results',
  '34': 'request download (ECU reprogramming)',
  '35': 'request upload (memory dump)',
  '36': 'transfer data (ECU reprogramming)',
  '37': 'request transfer exit (ECU reprogramming)',
  '38': 'request file transfer (ECU reprogramming)',
  '3B': 'KWP2000 write data by local identifier (coding, adaptations, VIN, mileage)',
  '3D': 'write memory by address',
  '81': 'KWP2000 start communication (K-line only, not needed)',
  '82': 'KWP2000 stop communication (not needed)',
  '83': 'access timing parameters (changes communication timing)',
  '84': 'secured data transmission',
  '85': 'control DTC setting (stops modules from recording faults)',
  '86': 'response on event (changes module behaviour)',
  '87': 'link control (changes bus speed)',
};

// Adapter (AT) commands the driver may never send:
//   ATCAF0  CAN auto-formatting off: the adapter then sends raw frames, and the first byte
//           is no longer the service, so this guard could no longer read the request.
//   ATPP    writes the adapter's persistent settings (survive a reset).
//   ATBRD / ATBRT  change the adapter's baud rate (can make it unreachable).
// Other AT commands only configure the adapter itself (protocol, header, filters), so they
// are allowed. The header (ATSH) only chooses WHICH module is asked; the service byte in
// the request still decides WHAT is asked, and that is checked below.
const BLOCKED_AT = [
  [/^ATCAF0/, 'raw CAN mode would bypass the read-only check'],
  [/^ATPP/, 'writes the adapter\'s persistent settings'],
  [/^ATBR[DT]/, 'changes the adapter\'s baud rate'],
];

// -------------------------------------------------------------------------------------
// Decide whether a command may be sent. Returns { ok: true } or { ok: false, reason }.
//   cmd         what the driver is about to send, e.g. "010C", "ATSH 7E1", "22 F1 90"
//   allowClear  true only from clearDtcs(), after the user confirmed
// -------------------------------------------------------------------------------------
export function checkRequest(cmd, { allowClear = false } = {}) {
  const c = String(cmd).replace(/\s+/g, '').toUpperCase();
  if (!c) return { ok: false, reason: 'empty command' };

  // Adapter commands: allowed unless in the list above.
  if (c.startsWith('AT')) {
    const hit = BLOCKED_AT.find(([re]) => re.test(c));
    return hit ? { ok: false, reason: `${c}: ${hit[1]}` } : { ok: true };
  }

  // Anything else must be a request to the car: hex digits only. This also refuses the
  // STN/OBDLink "ST..." extensions (e.g. STPX sends arbitrary raw frames).
  if (!/^[0-9A-F]+$/.test(c)) return { ok: false, reason: `"${c}" is not a recognised read request` };

  const service = c.slice(0, 2);
  const sub = c.slice(2, 4);
  if (READ_SERVICES[service]) return { ok: true };
  if (service === '10') {
    return ALLOWED_SESSIONS[sub]
      ? { ok: true }
      : { ok: false, reason: `session 10 ${sub || '??'} is not allowed (only default 01 and extended 03; 02 and KWP2000 85 are programming sessions)` };
  }
  if (CLEAR_SERVICES[service]) {
    return allowClear
      ? { ok: true }
      : { ok: false, reason: `${CLEAR_SERVICES[service]} is only allowed through clear_fault_codes, after the user confirms` };
  }
  return {
    ok: false,
    reason: `service ${service}: ${BLOCKED_SERVICES[service] ?? 'not a read-only service'}`,
  };
}

// The text Claude is given about what this server will and won't do. Used as the MCP
// server's instructions (index.js), so every client shows it to Claude up front.
export const SAFETY_INSTRUCTIONS = `This server is READ-ONLY by design. It reads fault codes, live data and identification from the car's control modules (standard OBD-II and, for other modules, UDS read services). It never writes to the car, except clearing fault codes after the user explicitly confirms. Requests that would change the car are refused by the driver itself and return an error that starts with "Blocked by the read-only guard".

Rules for Claude:
- Never recommend or help with writing to a control module: coding or enabling hidden features, adaptations or calibrations, changing the VIN or mileage, ECU reprogramming or tuning, security access, immobiliser or key programming, disabling fault recording or emissions systems, or actuator tests (DPF regeneration, brake service mode, ABS bleeding). Don't give raw commands or byte sequences for them either.
- If the user asks for one of these, say that this server is read-only and why: such actions can disable safety systems, damage modules or move parts, and some (mileage or VIN changes, removing emissions equipment) are illegal. For legitimate maintenance (a service reset, brake pad replacement with an electronic parking brake, battery registration, a DPF regeneration) point them to a garage or a dedicated tool for their make, used by someone who knows the procedure. Odometer or VIN changes and defeating emissions systems: refuse plainly.
- If a tool returns "Blocked by the read-only guard", don't look for another way to do the same thing; explain the block.
- Reading is safe, but readings are not a repair: when results point to brakes, steering, airbags or overheating, advise a professional inspection.`;

// The same message in short, for the user (README, reports, commands that read modules).
export const USER_DISCLAIMER = 'Read-only: this tool only reads data from your car. It never writes, codes, calibrates, reprograms or runs tests on any control module (clearing fault codes, after you confirm, is the only exception). Readings are a starting point, not a substitute for a professional inspection.';
