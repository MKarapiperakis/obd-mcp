// =====================================================================================
// pids.js: turns the raw bytes a car sends back into human-readable values.
//
// This file has no dependencies and does no I/O. It's pure "byte -> number" logic,
// which is why we build it first: everything else in the project uses it.
//
// Background:
// - OBD-II is the standard diagnostic port every car sold since ~1996 (US) / 2001 (EU petrol)
//   / 2004 (EU diesel) has under the dashboard.
// - To ask the car for data you send a "mode" + a "PID" (Parameter ID), both in hex.
//   Mode 01 = "show current live data". Example: "01 0C" means "give me the engine RPM".
// - The car replies with "41 0C 1A F8". The 41 means "reply to mode 01" (0x40 + mode),
//   0C echoes the PID, and 1A F8 are the data bytes (called A and B in the spec).
// - Each PID has its own formula for turning A, B, ... into a value. The formulas come
//   from the SAE J1979 standard: https://en.wikipedia.org/wiki/OBD-II_PIDs
// =====================================================================================

// Many PIDs encode a percentage as one byte from 0 to 255. This scales it to 0-100.
const pct = (a) => (a * 100) / 255;

// Round to `d` decimal places (default 1), so we return 41.2 instead of 41.17647058823529.
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// -------------------------------------------------------------------------------------
// The PID table. Key = PID in hex (as the car sends it). Each entry has:
//   name   - a friendly name Claude can use ("rpm" instead of "0C")
//   unit   - shown next to the value so Claude knows how to interpret it
//   bytes  - how many data bytes the car sends for this PID (A, or A and B)
//   decode - the formula: receives the data bytes as an array of numbers, returns the value
// -------------------------------------------------------------------------------------
export const PIDS = {
  // Engine load: how hard the engine is working relative to its maximum. Formula: A*100/255
  '04': { name: 'engine_load', unit: '%', bytes: 1, decode: ([a]) => round(pct(a)) },

  // Temperatures use an offset of -40 so one byte can cover -40°C to 215°C.
  '05': { name: 'coolant_temp', unit: '°C', bytes: 1, decode: ([a]) => a - 40 },

  // Fuel trims: how much the ECU is adding (+) or removing (-) fuel to keep the mixture right.
  // 128 means 0%. Large positive values (> +10%) suggest a vacuum leak or weak fuel pump.
  '06': { name: 'short_term_fuel_trim_b1', unit: '%', bytes: 1, decode: ([a]) => round((a - 128) * 100 / 128) },
  '07': { name: 'long_term_fuel_trim_b1', unit: '%', bytes: 1, decode: ([a]) => round((a - 128) * 100 / 128) },

  // Intake manifold absolute pressure. The byte is already in kPa.
  '0B': { name: 'intake_manifold_pressure', unit: 'kPa', bytes: 1, decode: ([a]) => a },

  // RPM is two bytes. (256*A + B) combines them into one 16-bit number, and the spec
  // says the unit is quarter-RPMs, so divide by 4.
  // Example: 1A F8 -> 256*26 + 248 = 6904 -> 6904/4 = 1726 rpm
  '0C': { name: 'rpm', unit: 'rpm', bytes: 2, decode: ([a, b]) => (256 * a + b) / 4 },

  // Vehicle speed. The byte is already in km/h.
  '0D': { name: 'speed', unit: 'km/h', bytes: 1, decode: ([a]) => a },

  // Ignition timing advance in degrees before top dead centre. Formula: A/2 - 64
  '0E': { name: 'timing_advance', unit: '° before TDC', bytes: 1, decode: ([a]) => a / 2 - 64 },

  '0F': { name: 'intake_air_temp', unit: '°C', bytes: 1, decode: ([a]) => a - 40 },

  // Mass air flow: grams of air per second entering the engine. Formula: (256A + B) / 100
  '10': { name: 'maf_rate', unit: 'g/s', bytes: 2, decode: ([a, b]) => round((256 * a + b) / 100, 2) },

  '11': { name: 'throttle_position', unit: '%', bytes: 1, decode: ([a]) => round(pct(a)) },
  '1F': { name: 'run_time_since_start', unit: 's', bytes: 2, decode: ([a, b]) => 256 * a + b },

  // Distance driven with the check-engine light (MIL = Malfunction Indicator Lamp) on.
  '21': { name: 'distance_with_mil_on', unit: 'km', bytes: 2, decode: ([a, b]) => 256 * a + b },

  '2F': { name: 'fuel_level', unit: '%', bytes: 1, decode: ([a]) => round(pct(a)) },

  // How many times the engine warmed up (cold start to ~70 °C) since codes were cleared.
  // Like PIDs 31 and 4E, it goes back to 0 when codes are cleared or the battery is disconnected.
  '30': { name: 'warm_ups_since_codes_cleared', unit: 'count', bytes: 1, decode: ([a]) => a },

  '31': { name: 'distance_since_codes_cleared', unit: 'km', bytes: 2, decode: ([a, b]) => 256 * a + b },
  '33': { name: 'barometric_pressure', unit: 'kPa', bytes: 1, decode: ([a]) => a },

  // Voltage the ECU sees, in millivolts. ~12.4 V engine off, ~13.5-14.5 V engine running.
  '42': { name: 'control_module_voltage', unit: 'V', bytes: 2, decode: ([a, b]) => round((256 * a + b) / 1000, 2) },

  '46': { name: 'ambient_air_temp', unit: '°C', bytes: 1, decode: ([a]) => a - 40 },

  // Engine running time with the check-engine light on, and since codes were cleared. Minutes.
  '4D': { name: 'time_with_mil_on', unit: 'min', bytes: 2, decode: ([a, b]) => 256 * a + b },
  '4E': { name: 'time_since_codes_cleared', unit: 'min', bytes: 2, decode: ([a, b]) => 256 * a + b },

  // Not every car supports every PID. Oil temp and fuel rate are often missing on older cars.
  '5C': { name: 'oil_temp', unit: '°C', bytes: 1, decode: ([a]) => a - 40 },
  '5E': { name: 'fuel_rate', unit: 'L/h', bytes: 2, decode: ([a, b]) => round((256 * a + b) / 20, 2) },

  // ---- Lifetime counters, used by the mileage check ------------------------------------
  // They are stored in the engine computer (ECU), not in the dashboard, so they can be
  // compared with the dashboard odometer. Many cars, especially older ones, don't support them.

  // Total engine running time. The full reply is 13 bytes: A says which of three counters
  // are supported (bit 0 = total run time), then three 4-byte counters in seconds: total,
  // idle, and PTO (power take-off, for trucks). Only A and the total are needed, so only
  // the first 5 bytes are read. It doesn't fit in one CAN frame, so it arrives multi-frame.
  '7F': {
    name: 'engine_run_time_total', unit: 'h', bytes: 5,
    // `* 2 ** 24` instead of `<< 24`: JavaScript's bit shifts work on signed 32-bit numbers,
    // so a large counter would turn negative.
    decode: ([a, b, c, d, e]) => (a & 1 ? round((b * 2 ** 24 + c * 2 ** 16 + d * 256 + e) / 3600) : null),
  },

  // Odometer as the ECU knows it, in 0.1 km steps. Added to the standard in the late 2010s,
  // so mostly cars from about 2019 on report it.
  'A6': {
    name: 'odometer', unit: 'km', bytes: 4,
    decode: ([a, b, c, d]) => round((a * 2 ** 24 + b * 2 ** 16 + c * 256 + d) / 10),
  },
};

// Reverse lookup: friendly name -> PID hex. Lets Claude ask for "rpm" and we find "0C".
// Object.entries turns PIDS into [['04', {...}], ['05', {...}], ...] pairs, we flip each pair
// to [name, pid], and Object.fromEntries turns that back into an object.
export const PID_BY_NAME = Object.fromEntries(
  Object.entries(PIDS).map(([pid, def]) => [def.name, pid]),
);

// The sensors returned when Claude asks for "live data" without naming specific ones.
// Chosen to give a useful overall picture without taking too long to read
// (each PID is a separate request to the car, roughly 50-200 ms each).
export const DEFAULT_SNAPSHOT = [
  'rpm', 'speed', 'coolant_temp', 'engine_load', 'throttle_position',
  'intake_air_temp', 'short_term_fuel_trim_b1', 'long_term_fuel_trim_b1',
  'control_module_voltage', 'fuel_level',
];

// The sensors worth asking for in a freeze frame (mode 02): what the engine was doing when
// a fault was stored. Without the counters and the odometer, which say nothing about that
// moment. Cars store only some of them.
export const FREEZE_FRAME_PIDS = ['0D', '0C', '05', '04', '11', '1F', '06', '07', '10', '0B',
  '0F', '0E', '42', '2F', '33', '46', '5C', '5E'];

// -------------------------------------------------------------------------------------
// Trouble codes (DTCs, Diagnostic Trouble Codes), e.g. "P0171".
//
// When you ask the car for stored codes (mode 03), each code arrives as 2 bytes (16 bits):
//
//   first byte (a)             second byte (b)
//   [ 2 bits ][ 2 bits ][ 4 bits ] [ 8 bits ]
//    letter    digit 1   digit 2   digits 3+4
//
//   letter: 00=P (Powertrain), 01=C (Chassis), 10=B (Body), 11=U (Network)
//
// Example: bytes 01 71
//   a = 0x01 = 0000 0001 -> letter bits 00 = 'P', digit1 bits 00 = '0', digit2 = '1'
//   b = 0x71             -> '71'
//   result: P0171 ("System too lean, bank 1")
// -------------------------------------------------------------------------------------
export function decodeDtcBytes(bytes) {
  // Lookup table for the letter. The car can't send letters, only numbers, so the OBD-II
  // standard numbers the 4 fault categories 0-3 and both sides agree on what each means.
  // The array position IS that number: letters[0] = 'P', letters[1] = 'C', and so on.
  // There's no maths turning 00 into P; the order is simply the one the standard chose.
  //   0 (00) = P  Powertrain: engine, gearbox
  //   1 (01) = C  Chassis: ABS, suspension, steering
  //   2 (10) = B  Body: airbags, AC, seats
  //   3 (11) = U  Network: communication between control modules
  const letters = ['P', 'C', 'B', 'U'];
  const codes = [];

  // Walk through the bytes two at a time. Each pair is one code.
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const a = bytes[i];
    const b = bytes[i + 1];

    // Cars pad the reply with 00 00 pairs when there are fewer codes than fit in a message.
    if (a === 0 && b === 0) continue;

    const code =
      letters[a >> 6] +                 // top 2 bits:  shift right by 6 to get 0-3, then look up the letter
      ((a >> 4) & 0x3).toString(16) +   // next 2 bits: shift right 4, keep the lowest 2 bits
      (a & 0xf).toString(16) +          // low 4 bits:  mask with 0xf (binary 1111)
      b.toString(16).padStart(2, '0');  // second byte as 2 hex digits ("7" -> "07")
    codes.push(code.toUpperCase());
  }
  return codes;
}

// -------------------------------------------------------------------------------------
// Mode 01 PID 01: "monitor status since codes cleared" (readiness monitors).
//
// Not a measurement like the PIDs above, but 4 bytes of yes/no flags (bits), so it has
// its own decoder instead of an entry in PIDS. It answers two questions:
//   - Is the check-engine light (MIL) on, and how many codes are stored?
//   - Has the car finished its self-tests ("monitors") since the codes were last cleared?
//
// Why monitors matter: after clearing codes (mode 04) or disconnecting the battery, every
// monitor goes back to "incomplete" until the car has been driven enough to re-run its
// self-tests. Emissions inspections reject a car with incomplete monitors, and a used
// car with everything incomplete may have had its codes cleared just before the sale.
//
// Layout (SAE J1979), A = first byte:
//   A  bit 7      check-engine light on
//      bits 0-6   number of stored codes
//   B  bit 3      0 = petrol (spark ignition), 1 = diesel (compression ignition)
//      bits 0-2   three monitors every car has: available?  (1 = yes)
//      bits 4-6   the same three:                incomplete? (1 = still running)
//   C  bits 0-7   eight engine-specific monitors: available?
//   D  bits 0-7   the same eight:                 incomplete?
// Note the inversion: for "incomplete" bits, 0 is the GOOD value (test finished).
// -------------------------------------------------------------------------------------

// Which monitor each bit of B (bits 0-2), and of C/D (bits 0-7), stands for. The names
// for C/D depend on the engine type, read from bit 3 of B.
const COMMON_MONITORS = ['misfire', 'fuel_system', 'components'];
const PETROL_MONITORS = ['catalyst', 'heated_catalyst', 'evaporative_system', 'secondary_air',
  'ac_refrigerant', 'oxygen_sensor', 'oxygen_sensor_heater', 'egr_system'];
const DIESEL_MONITORS = ['nmhc_catalyst', 'nox_scr', null, 'boost_pressure',
  null, 'exhaust_gas_sensor', 'particulate_filter', 'egr_vvt'];   // null = reserved bit

// (x >> n) & 1 = the value (0 or 1) of bit number n of x, counting from 0 on the right.
const bit = (x, n) => (x >> n) & 1;

export function decodeMonitorStatus([a, b, c, d]) {
  const diesel = bit(b, 3) === 1;
  const monitors = [];

  // List only the monitors this car has ("available" bit set); report each as complete or not.
  COMMON_MONITORS.forEach((name, n) => {
    if (bit(b, n)) monitors.push({ name, complete: !bit(b, n + 4) });
  });
  (diesel ? DIESEL_MONITORS : PETROL_MONITORS).forEach((name, n) => {
    if (name && bit(c, n)) monitors.push({ name, complete: !bit(d, n) });
  });

  return {
    mil_on: bit(a, 7) === 1,
    dtc_count: a & 0x7f,                         // 0x7f = binary 0111 1111: the low 7 bits
    engine: diesel ? 'diesel' : 'petrol',
    monitors,
    incomplete: monitors.filter((m) => !m.complete).map((m) => m.name),
  };
}
