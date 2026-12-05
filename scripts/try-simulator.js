// Step 2 check: talk to the fake car directly and decode its replies with pids.js.
// Run with: npm run try:sim
// This joins steps 1 and 2: the simulator ENCODES values into bytes, pids.js DECODES them back.
import { Simulator } from '../src/simulator.js';
import { PIDS, PID_BY_NAME, decodeDtcBytes } from '../src/pids.js';

const sim = new Simulator();

// Show the raw conversation first, so you can see what an adapter actually says.
console.log('--- raw replies ---');
for (const cmd of ['ATZ', 'ATRV', '010C', '0105', '015C', '03', 'HELLO']) {
  console.log(`${cmd.padEnd(6)} -> ${sim.handle(cmd)}`);
}

// Turn a reply like "41 0C 0C 30" into a value, the way the driver will in step 4.
function read(name) {
  const pid = PID_BY_NAME[name];
  const reply = sim.handle('01' + pid);
  if (reply === 'NO DATA') return `${name}: not supported`;
  const bytes = reply.split(' ').map((h) => parseInt(h, 16)); // "0C" -> 12
  const data = bytes.slice(2); // drop "41" and the PID echo, keep A, B, ...
  const { decode, unit } = PIDS[pid];
  return `${name}: ${decode(data)} ${unit}   (raw: ${reply})`;
}

console.log('\n--- decoded ---');
for (const name of ['rpm', 'coolant_temp', 'short_term_fuel_trim_b1', 'control_module_voltage', 'oil_temp']) {
  console.log(read(name));
}

// Fault codes: drop the "43" and decode the rest.
const dtcBytes = sim.handle('03').split(' ').slice(1).map((h) => parseInt(h, 16));
console.log('\nfault codes:', decodeDtcBytes(dtcBytes));
console.log('clear codes ->', sim.handle('04'));
console.log('fault codes after clear:', sim.handle('03'));
