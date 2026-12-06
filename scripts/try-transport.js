// Step 3 check: open a transport, send a few commands, and print exactly what comes back.
//
//   npm run try:transport                       -> simulator
//   npm run try:transport -- COM5               -> USB/Bluetooth adapter on COM5
//   npm run try:transport -- tcp://192.168.0.10:35000   -> WiFi adapter
//
// (The "--" tells npm that what follows is for our script, not for npm itself.)
import { openTransport, listSerialPorts } from '../src/transports.js';

const target = process.argv[2] ?? 'sim'; // first argument after the script name
const baud = Number(process.env.OBD_BAUD ?? 38400);

console.log('serial ports on this computer:', await listSerialPorts());
console.log(`\nopening ${target} ...`);
const t = await openTransport(target, baud);

// Print every piece of text exactly as it arrives. JSON.stringify makes the invisible
// characters visible: "\r" shows up as \r instead of moving the cursor.
t.on('data', (text) => console.log('  received:', JSON.stringify(text)));
t.on('error', (e) => console.error('  error:', e.message));

// Send one command, then give the adapter time to answer before sending the next.
// (Step 4 replaces this crude waiting with "wait for the > prompt".)
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (const cmd of ['ATZ', 'ATE0', '0100', '010C', '03']) {
  console.log(`sent: ${cmd}`);
  t.write(cmd + '\r'); // the adapter only acts on a command once it gets a carriage return
  await wait(cmd === 'ATZ' ? 1500 : 800); // ATZ (reset) is slow on real adapters
}

t.close();
console.log('closed');
