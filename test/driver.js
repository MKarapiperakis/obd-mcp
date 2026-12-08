// =====================================================================================
// driver.js: tests for the ELM327 driver (src/elm327.js) against a fake adapter.
//
// smoke.js tests the whole server against a well-behaved simulator. This file covers what
// real adapters and cars do that the simulator normally doesn't:
//   - several fault codes, split over several lines (CAN multi-frame replies)
//   - replies from older (non-CAN) protocols and from two ECUs at once
//   - a reply that arrives after its command has timed out
//   - an adapter that never answers (wrong baud rate)
//   - a connection that drops (WiFi / Bluetooth)
//
//   node test/driver.js     (also run by `npm test`)
// =====================================================================================

import { EventEmitter } from 'node:events';
import { Elm327 } from '../src/elm327.js';
import { Simulator } from '../src/simulator.js';

let failures = 0;
function check(ok, message) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures++;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// -------------------------------------------------------------------------------------
// A fake adapter: answers through the simulator, but its behaviour can be changed.
//   delays:     { '010C': 400 } -> answer that command after 400 ms (default 5 ms)
//   replies:    { '03': '...' } -> send this raw text instead of the simulator's answer
//   interrupt:  true = like a real ELM327, a character sent while it's busy stops the
//               command ("STOPPED"); false = it ignores it and answers late anyway
//   silent:     true = never answers anything (wrong baud rate)
// -------------------------------------------------------------------------------------
class FakeAdapter extends EventEmitter {
  constructor({ sim = new Simulator(), delays = {}, replies = {}, interrupt = true, silent = false } = {}) {
    super();
    Object.assign(this, { sim, delays, replies, interrupt, silent });
    this.input = '';
    this.busy = null; // timer of the reply being "worked on"
  }

  write(s) {
    if (this.busy && this.interrupt) {               // interrupted while working
      clearTimeout(this.busy);
      this.busy = null;
      this.emit('data', 'STOPPED\r\r>');
      return;
    }
    this.input += s;
    let end;
    while ((end = this.input.indexOf('\r')) !== -1) {
      const cmd = this.input.slice(0, end).trim();
      this.input = this.input.slice(end + 1);
      if (this.silent) continue;
      const reply = this.replies[cmd] ?? this.sim.handle(cmd);
      this.busy = setTimeout(() => {
        this.busy = null;
        this.emit('data', `${reply}\r\r>`);
      }, this.delays[cmd] ?? 5);
    }
  }

  close() { clearTimeout(this.busy); this.emit('close'); }
  drop() { this.close(); } // the connection breaks without us asking
}

// Connect a new driver to a fake adapter.
async function connected(options) {
  const adapter = new FakeAdapter(options);
  const elm = new Elm327({ open: async () => adapter });
  await elm.connect('fake');
  return { elm, adapter };
}

// ---- Bug 1: fault codes ---------------------------------------------------------------
console.log('Fault codes');
const P0171 = [0x01, 0x71], P0300 = [0x03, 0x00], P0420 = [0x04, 0x20], P0443 = [0x04, 0x43];
for (const [label, dtcs, expected] of [
  ['none', [], []],
  ['one (single CAN line)', [P0171], ['P0171']],
  ['two (single CAN line)', [P0171, P0300], ['P0171', 'P0300']],
  ['four incl. P0443 (multi-line CAN)', [P0171, P0300, P0420, P0443], ['P0171', 'P0300', 'P0420', 'P0443']],
  ['seven (three CAN frames)', [P0171, P0300, P0420, P0443, [0x01, 0x01], [0x01, 0x02], [0x01, 0x03]],
    ['P0171', 'P0300', 'P0420', 'P0443', 'P0101', 'P0102', 'P0103']],
]) {
  const { elm } = await connected({ sim: new Simulator({ dtcs }) });
  const codes = await elm.readDtcs();
  check(same(codes, expected), `${label}: ${JSON.stringify(codes)}`);
}

// Older protocols (no count byte, 3 codes per line, padded with 00) and two ECUs answering.
for (const [label, raw, expected] of [
  ['older protocol, two lines', '43 01 71 03 00 04 20\r43 04 43 00 00 00 00', ['P0171', 'P0300', 'P0420', 'P0443']],
  ['two ECUs on CAN', '43 01 01 71\r43 01 07 00', ['P0171', 'P0700']],
]) {
  const { elm } = await connected({ replies: { '03': raw } });
  const codes = await elm.readDtcs();
  check(same(codes, expected), `${label}: ${JSON.stringify(codes)}`);
}

{
  const { elm } = await connected();
  check((await elm.readVin()) === 'WVWZZZ1KZ6W000001', 'VIN read from a multi-line CAN reply');
}

// A car that doesn't answer must be an error, never "no fault codes" (a wrong diagnosis).
// Only NO DATA (how some cars say "no codes") may become an empty list.
for (const raw of ['UNABLE TO CONNECT', 'CAN ERROR', 'BUS INIT: ...ERROR', '?', 'STOPPED']) {
  const { elm } = await connected({ replies: { '03': raw } });
  const err = await elm.readDtcs().then(() => null, (e) => e);
  check(!!err, `"${raw}" is an error, not "no codes" (${err?.message})`);
}
{
  const { elm } = await connected({ replies: { '03': 'NO DATA' } });
  check(same(await elm.readDtcs(), []), '"NO DATA" means no codes');
}

// ---- Bug 2: a late reply must not be handed to the next command ------------------------
console.log('Late replies');
for (const interrupt of [true, false]) {
  const how = interrupt ? 'adapter stops when interrupted' : 'adapter answers late anyway';
  const { elm } = await connected({ delays: { '010C': 400 }, interrupt });
  const timedOut = await elm.send('010C', 100).then(() => false, () => true);
  check(timedOut, `${how}: the RPM request times out`);
  const coolant = await elm.readPid('coolant_temp');
  check(typeof coolant.value === 'number' && !coolant.note, `${how}: next command gets its own reply (${JSON.stringify(coolant)})`);
  const volts = await elm.batteryVoltage();
  check(/^\d+(\.\d+)?V$/.test(volts), `${how}: battery voltage still correct (${volts})`);
}

// ---- Bug 3: a failed setup must not leave us "connected" -------------------------------
console.log('Adapter that never answers');
{
  const elm = new Elm327({ open: async () => new FakeAdapter({ silent: true }) });
  const err = await elm.connect('fake').then(() => null, (e) => e);
  check(!!err, `connect fails (${err?.message})`);
  check(elm.connected === false && same(elm.info, {}), 'and the driver is not connected afterwards');
}

// ---- Bug 4: a dropped connection is noticed, and disconnect forgets the adapter -------
console.log('Dropped connection');
{
  const { elm, adapter } = await connected({ delays: { '010C': 60000 } });
  const started = Date.now();
  const reading = elm.readPid('rpm').then(() => null, (e) => e); // will never be answered
  setTimeout(() => adapter.drop(), 50);
  const err = await reading;
  check(err && /lost/i.test(err.message) && Date.now() - started < 1000,
    `a waiting command fails at once (${err?.message})`);
  check(elm.connected === false && same(elm.info, {}), 'the driver reports not connected');
  const after = await elm.readPid('rpm').then(() => null, (e) => e);
  check(after && /not connected/i.test(after.message), 'later commands fail right away');
}
{
  // The server's 'lost' listener stops a running drive log. It must fire when the
  // connection drops, but not on a deliberate disconnect().
  const { elm, adapter } = await connected();
  let lost = 0;
  elm.on('lost', () => lost++);
  adapter.drop();
  check(lost === 1, `'lost' event fires once when the connection drops (fired ${lost} times)`);
  const again = await connected();
  again.elm.on('lost', () => lost++);
  await again.elm.disconnect();
  check(lost === 1, `'lost' event does not fire on disconnect()`);
}

// ---- Sensor names and cut-off replies ---------------------------------------------------
console.log('Sensor names and short replies');
{
  // A reply cut short ("41 0C 1A": RPM needs two data bytes) must not decode to NaN.
  const { elm } = await connected({ replies: { '010C': '41 0C 1A' } });
  const rpm = await elm.readPid('rpm');
  check(rpm.value === null && /unparsed/.test(rpm.note ?? ''), `a cut-off reply gives null with a note (${JSON.stringify(rpm)})`);
  // Names built into every JS object must be unknown sensors, with a clear message.
  for (const name of ['rmp', 'constructor', 'toString']) {
    const err = await elm.readPid(name).then(() => null, (e) => e);
    check(err && /Unknown sensor "/.test(err.message), `"${name}" is an unknown sensor (${err?.message})`);
  }
  check((await elm.readPid('0c')).name === 'rpm', 'a PID in lower case still works ("0c" = rpm)');
}

// ---- Mileage counters (for /obd:mileage-check) ----------------------------------------
console.log('Mileage counters');
{
  const { elm } = await connected();
  const odo = await elm.readPid('odometer');
  check(odo.value === 98450.3 && odo.unit === 'km', `ECU odometer (PID A6) read (${JSON.stringify(odo)})`);
  // PID 7F is 15 bytes: it arrives as a multi-frame reply and must be joined first.
  const hours = await elm.readPid('engine_run_time_total');
  check(hours.value >= 2140 && hours.value < 2141, `engine run time (PID 7F, multi-frame) read (${JSON.stringify(hours)})`);
  for (const [name, expected] of [['distance_since_codes_cleared', 4210], ['time_since_codes_cleared', 5520],
    ['warm_ups_since_codes_cleared', 37], ['distance_with_mil_on', 62], ['time_with_mil_on', 85]]) {
    const r = await elm.readPid(name);
    check(r.value === expected, `${name} = ${expected} (${JSON.stringify(r)})`);
  }
  // Clearing codes resets the "since cleared" / "light on" counters, never the lifetime ones.
  await elm.clearDtcs();
  const after = {};
  for (const n of ['distance_since_codes_cleared', 'time_since_codes_cleared', 'warm_ups_since_codes_cleared',
    'distance_with_mil_on', 'time_with_mil_on', 'odometer']) after[n] = (await elm.readPid(n)).value;
  check(after.distance_since_codes_cleared === 0 && after.time_since_codes_cleared === 0 && after.warm_ups_since_codes_cleared === 0
    && after.distance_with_mil_on === 0 && after.time_with_mil_on === 0 && after.odometer === 98450.3,
    `clearing codes resets the partial counters but not the odometer (${JSON.stringify(after)})`);
}
{
  // An older car without the lifetime counters: null with a note, not an error.
  const { elm } = await connected({ sim: new Simulator({ odometerKm: null, engineHours: null }) });
  const odo = await elm.readPid('odometer');
  const hours = await elm.readPid('engine_run_time_total');
  check(odo.value === null && hours.value === null && odo.note && hours.note,
    `a car without them reports null with a note (${JSON.stringify([odo, hours])})`);
  // The car answers 7F but says total run time isn't supported (bit 0 of A off).
  const { elm: e2 } = await connected({ replies: { '017F': '00F\r0: 41 7F 00 00 75 8D\r1: 00 00 00 00 00 00 00\r2: 00 00 00 00 00 00 00' } });
  const off = await e2.readPid('engine_run_time_total');
  check(off.value === null && /not reported/.test(off.note ?? ''), `7F with the "supported" bit off gives null (${JSON.stringify(off)})`);
}

// ---- Two connect calls at the same time (auto-connect at startup + Claude's connect) -----
console.log('Overlapping connects');
{
  const elm = new Elm327({ open: async () => new FakeAdapter({ delays: { ATZ: 50 } }) });
  const [a, b] = await Promise.allSettled([elm.connect('fake'), elm.connect('fake')]);
  check(a.status === 'fulfilled' && b.status === 'fulfilled',
    `both calls succeed (${a.reason?.message ?? 'ok'} / ${b.reason?.message ?? 'ok'})`);
  check(elm.connected && elm.info.adapter?.includes('ELM327'), 'the driver is connected afterwards');
  const rpm = await elm.readPid('rpm').catch((e) => ({ error: e.message }));
  check(typeof rpm.value === 'number', `and can read (${JSON.stringify(rpm)})`);
}

{
  const { elm } = await connected();
  check(elm.info.adapter?.includes('ELM327'), 'adapter info present while connected');
  await elm.disconnect();
  check(elm.connected === false && same(elm.info, {}), 'disconnect clears the adapter info');
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall driver checks passed');
process.exitCode = failures ? 1 : 0;
