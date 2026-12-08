// Step 1 check: feed example bytes into the decoders and compare with values worked out by hand.
// Run with: npm run check:pids
// This is a temporary sanity check. Step 6 replaces it with a full end-to-end test.
import { PIDS, PID_BY_NAME, decodeDtcBytes, decodeMonitorStatus } from '../src/pids.js';

// [PID, data bytes the car would send, the value we expect]
const cases = [
  ['0C', [0x1a, 0xf8], 1726],  // rpm: (256*26 + 248) / 4
  ['05', [0x7b], 83],          // coolant: 123 - 40
  ['0D', [0x32], 50],          // speed: 50 km/h
  ['06', [0x80], 0],           // fuel trim: 128 = 0%
  ['42', [0x36, 0xb0], 14],    // voltage: 14000 mV = 14 V
  ['A6', [0x00, 0x0f, 0x05, 0xb7], 98450.3],  // odometer: (15*65536 + 5*256 + 183) / 10 km
  ['A6', [0xff, 0x00, 0x00, 0x00], 427819008], // odometer: top byte set, must not turn negative
  ['7F', [0x01, 0x00, 0x75, 0x8d, 0xc0], 2140], // run time: 7,704,000 s = 2140 h
  ['7F', [0x00, 0x00, 0x75, 0x8d, 0x00], null], // run time: "supported" bit off -> null
];

let failed = 0;
for (const [pid, bytes, expected] of cases) {
  const { name, unit, decode } = PIDS[pid];
  const value = decode(bytes);
  const ok = value === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${pid} ${name}: ${value} ${unit} (expected ${expected})`);
}

console.log('lookup rpm ->', PID_BY_NAME.rpm);

// Two codes plus 00 00 padding, which should be skipped.
const dtcs = decodeDtcBytes([0x01, 0x71, 0x03, 0x00, 0x00, 0x00]);
console.log('DTCs:', dtcs);
if (dtcs.join() !== 'P0171,P0300') failed++;

// Readiness monitors (PID 01): 81 = light on + 1 code; 07 = petrol, 3 common monitors
// available and complete; E5 = 5 petrol monitors available; 04 = evaporative incomplete.
const ready = decodeMonitorStatus([0x81, 0x07, 0xe5, 0x04]);
console.log('monitors:', ready);
if (!ready.mil_on || ready.dtc_count !== 1 || ready.engine !== 'petrol'
  || ready.monitors.length !== 8 || ready.incomplete.join() !== 'evaporative_system') failed++;

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
