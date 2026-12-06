// Step 4 check: use the driver the way the MCP server will in step 5.
//
//   npm run try:driver                  -> simulator
//   npm run try:driver -- COM5          -> real adapter (ignition ON)
//   npm run try:driver -- tcp://192.168.0.10:35000
import { Elm327 } from '../src/elm327.js';

const target = process.argv[2] ?? 'sim';
const elm = new Elm327();

console.log(`connecting to ${target} (a real adapter can take 10+ seconds) ...`);
console.log('connected:', await elm.connect(target, Number(process.env.OBD_BAUD) || undefined));

// Friendly names work, and so does a raw PID ("0D" = speed). oil_temp is unsupported in the sim.
for (const sensor of ['rpm', 'coolant_temp', 'long_term_fuel_trim_b1', '0D', 'oil_temp']) {
  console.log(await elm.readPid(sensor));
}

console.log('fault codes:', await elm.readDtcs());
console.log('VIN:', await elm.readVin());
console.log('battery:', await elm.batteryVoltage());

// Rule 3 in action: fire three commands at once WITHOUT awaiting each one.
// The queue in send() still sends them one after another, so every reply is matched
// to the right command.
const results = await Promise.all([elm.readPid('rpm'), elm.readPid('speed'), elm.readPid('fuel_level')]);
console.log('three at once:', results.map((r) => `${r.name}=${r.value}`).join(', '));

// Clearing codes changes the car, so this script only does it on the simulator.
if (target === 'sim') {
  console.log('clear codes:', await elm.clearDtcs());
  console.log('fault codes after clear:', await elm.readDtcs());
}

await elm.disconnect();
console.log('disconnected');
