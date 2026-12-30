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
import { checkRequest } from '../src/safety.js';
import {
  findMakeProfile, modulesFor, decodeUdsDtcs, summariseSupported, decodeKwpDtcs, decodeModuleVin, compareVin,
} from '../src/modules.js';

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

// ---- Pending and permanent codes, and the freeze frame ---------------------------------
console.log('Pending and permanent codes, freeze frame');
{
  const { elm } = await connected({ sim: new Simulator() });
  check(same(await elm.readPendingDtcs(), { codes: ['P0101'] }) && same(await elm.readPermanentDtcs(), { codes: ['P0171'] }), 'pending (07) and permanent (0A) codes read');
  const f = await elm.readFreezeFrame();
  check(f.code === 'P0171' && !f.note && same(f.readings, {
    speed: { value: 64, unit: 'km/h' }, rpm: { value: 2350, unit: 'rpm' }, coolant_temp: { value: 88, unit: '°C' },
    engine_load: { value: 47.8, unit: '%' }, throttle_position: { value: 23.9, unit: '%' }, run_time_since_start: { value: 1260, unit: 's' },
    short_term_fuel_trim_b1: { value: 12.5, unit: '%' }, long_term_fuel_trim_b1: { value: 7.8, unit: '%' },
    maf_rate: { value: 14.2, unit: 'g/s' }, intake_air_temp: { value: 22, unit: '°C' }, control_module_voltage: { value: 14.15, unit: 'V' },
  }), `every value of the freeze frame decoded (${JSON.stringify(f)})`);
  await elm.clearDtcs();
  const after = await elm.readFreezeFrame();
  check(after.code === null && !after.readings && same(await elm.readPendingDtcs(), { codes: [] }) && same(await elm.readPermanentDtcs(), { codes: ['P0171'] }),
    'clearing erases the freeze frame and the pending codes, not the permanent ones');
}
{
  const { elm, adapter } = await connected({ sim: new Simulator() });
  const sent = [];
  const write = adapter.write.bind(adapter);
  adapter.write = (s) => { sent.push(s.trim()); write(s); };
  await elm.readFreezeFrame();
  check(!sent.some((c) => c.startsWith('020B')) && sent.some((c) => c.startsWith('020C')), `only sensors that are in the frame are asked (${sent.join(' ')})`);
}
for (const raw of ['NO DATA', '7F 0A 11', 'CAN ERROR']) {
  const { elm } = await connected({ replies: { '07': raw, '0A': raw } });
  const [p, q] = [await elm.readPendingDtcs(), await elm.readPermanentDtcs()];
  check(p.codes === null && p.note && q.codes === null && q.note, `"${raw}" is "unknown", never "no codes"`);
}
for (const raw of ['NO DATA', '7F 02 11']) {
  const { elm } = await connected({ replies: { '020200': raw } });
  const f = await elm.readFreezeFrame();
  check(f.code === null && !!f.note, `freeze frame, "${raw}": none, with a note`);
}
{
  const { elm } = await connected({ replies: { '020200': 'UNABLE TO CONNECT' } });
  const err = await elm.readFreezeFrame().then(() => null, (e) => e);
  check(/did not answer/.test(err?.message ?? ''), 'a car that does not answer is an error, not "no freeze frame"');
}
{
  // An older car without the PID list, and a cut-off speed reply.
  const { elm } = await connected({ replies: { '020000': 'NO DATA', '022000': 'NO DATA', '024000': 'NO DATA', '020D00': '42 0D 00' } });
  const f = await elm.readFreezeFrame();
  check(f.readings.rpm?.value === 2350 && !('speed' in f.readings) && !('oil_temp' in f.readings), 'without the PID list every sensor is asked; a cut-off value is left out');
}
{
  // Engine and gearbox both answer. The same value is kept, different ones are not mixed.
  const { elm } = await connected({ replies: { '020200': '42 02 00 01 71\r42 02 00 07 00', '020D00': '42 0D 00 40\r42 0D 00 40', '020C00': '42 0C 00 24 B8\r42 0C 00 10 00' } });
  const f = await elm.readFreezeFrame();
  check(f.code === 'P0171' && f.readings.speed.value === 64 && !('rpm' in f.readings) && /P0700/.test(f.note) && /rpm/.test(f.note), `two modules with a frame: values are not mixed (${f.note})`);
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
// ---- Fault codes from other modules (UDS 19 02) --------------------------------------
console.log('Module fault codes');
{
  // Make detection: from what the user said, else from the VIN's first 3 characters.
  check(findMakeProfile({ make: 'Skoda' }, null).profile?.id === 'vw_group', 'make "Skoda" -> VW group');
  check(findMakeProfile({ description: '2017 Ford Focus 1.0 EcoBoost' }, null).profile?.id === 'ford', 'description with Ford -> Ford');
  check(findMakeProfile(null, 'KNAB2512AFT123456').profile?.id === 'hyundai_kia', 'VIN KNA... -> Hyundai/Kia');
  check(findMakeProfile({ make: 'Peugeot' }, 'VF3XXXXXXXXXXXXXX').profile === null, 'unknown make -> no profile');
  check(modulesFor(null).length === 8 && modulesFor(null)[0].tx === '7E0', 'without a make: only the 8 OBD addresses');
  check(same(decodeUdsDtcs([0x59, 0x02, 0xff, 0x40, 0x35, 0x1c, 0xaf, 0, 0, 0, 0]).map((c) => c.code), ['C0035-1C']),
    'UDS code bytes 40 35 1C -> C0035-1C, padding skipped');
}
{
  const { elm, adapter } = await connected();
  const vw = findMakeProfile({ make: 'VW' }, null).profile;
  // A drive-log reading started at the same time must wait, not go to the airbag module.
  const [mods, rpm] = await Promise.all([elm.readModuleDtcs(modulesFor(vw)), elm.readPid('rpm')]);
  const abs = mods.find((m) => m.tx === '713');
  check(same(abs?.codes?.map((c) => c.code), ['C0035-1C', 'U0100-00']), `ABS: two codes from a multi-frame reply (${JSON.stringify(abs?.codes?.map((c) => c.code))})`);
  check(abs.codes[0].active_now && abs.codes[0].warning_light && !abs.codes[1].active_now && abs.codes[1].confirmed,
    'status byte: active + warning light vs stored only');
  check(mods.find((m) => m.tx === '7E0')?.codes?.[0]?.code === 'P0171-00', 'engine module reports P0171');
  check(/not support/.test(mods.find((m) => m.tx === '7E2')?.note ?? ''), 'a module that refuses (7F 19 11) is reported as refused');
  check(mods.find((m) => m.tx === '712')?.answered === false, 'an unused address is "no answer"');
  check(typeof rpm.value === 'number', `a read during the module scan waits and still reaches the engine (${JSON.stringify(rpm)})`);
  check(adapter.sim.header === '7DF', `the header is restored afterwards (${adapter.sim.header})`);
}
{
  // A clone without flow-control commands: still reads the modules with a short reply.
  const { elm } = await connected({ replies: { 'ATFCSM 1': '?', 'ATFCSH 715': '?' } });
  const mods = await elm.readModuleDtcs(modulesFor(findMakeProfile({ make: 'VW' }, null).profile));
  check(mods.find((m) => m.tx === '715')?.codes?.[0]?.code === 'B0001-13', 'a clone that rejects ATFCSM still gives single-frame codes');
}
{
  // A busy module (response pending) and an older, non-CAN car.
  const { elm } = await connected({ replies: { '19 02 AF': '7F 19 78' } });
  const mods = await elm.readModuleDtcs([{ tx: '7E0', rx: '7E8', name: 'Engine' }]);
  check(/pending/.test(mods[0].note ?? ''), `response pending is reported, not mistaken for "no codes" (${mods[0].note})`);
  check(!mods[0].codes, 'no code list when the module refused');
}
{
  const { elm } = await connected({ replies: { ATDPN: 'A3' } });
  const err = await elm.readModuleDtcs(modulesFor(null)).then(() => null, (e) => e);
  check(/CAN car/.test(err?.message ?? ''), `non-CAN car: clear error (${err?.message})`);
}

// ---- Fault-status mask and module summary (UDS 19 01 / 19 0A) ---------------------------
console.log('Module summary');
{
  // A module that ignores the mask and also returns a code that was only "not tested
  // yet" (status 50): that code is not a fault and must not be listed.
  check(same(decodeUdsDtcs([0x59, 0x02, 0xff, 0x40, 0x35, 0x1c, 0xaf, 0x40, 0xa1, 0x00, 0x50]).map((c) => c.code), ['C0035-1C']),
    'a "not tested yet" code (status 50) is not reported as a fault');
  check(same(summariseSupported([0x59, 0x0a, 0xff, 1, 1, 0, 0x50, 1, 2, 0, 0x00, 1, 3, 0, 0x28, 1, 4, 0, 0x50]),
    { supported_codes: 4, self_tests_not_run_since_clear: 2, percent_not_run: 50, failed_since_clear: 1 }),
    'supported-code summary counts tests not run and failed since clear');

  const { elm, adapter } = await connected();
  const vw = modulesFor(findMakeProfile({ make: 'VW' }, null).profile);
  const sent = [];
  const write = adapter.write.bind(adapter);
  adapter.write = (x) => { sent.push(x.trim()); write(x); };
  const sum = await elm.readModuleSummary(vw);
  const by = Object.fromEntries(sum.map((m) => [m.tx, m]));
  check(by['713']?.fault_codes === 2 && by['713'].supported_codes === 40 && by['713'].percent_not_run === 5,
    `ABS: 2 codes, 40 supported, 5 % not run (${JSON.stringify(by['713'])})`);
  check(by['715']?.fault_codes === 1 && by['715'].percent_not_run === 67, `airbag: recently cleared, 67 % not run (${by['715']?.percent_not_run})`);
  check(by['7E1']?.fault_codes === 0 && by['7E1'].percent_not_run === 0, 'gearbox: no codes, every test run');
  check(by['7E2']?.answered && by['7E2'].fault_codes === null && /not supported/.test(by['7E2'].count_note ?? ''), 'module without UDS: refused');
  check(by['712']?.answered === false, 'unused address: no answer');
  // 14 addresses asked for the count; only the 5 that answered in UDS (7E0, 7E1, 713, 714,
  // 715) are asked for the longer supported list (7E2 refuses UDS).
  const n = (r) => sent.filter((c) => c === r).length;
  check(n('19 01 AF') === 14 && n('19 0A') === 5, `19 0A only sent to modules that answered (${n('19 01 AF')} / ${n('19 0A')})`);
  const codes = await elm.readModuleDtcs(vw);
  check(codes.every((m) => !m.codes || m.codes.every((c) => c.status_byte !== '50')), 'fault lists contain no "not tested" codes');
  const one = await elm.readModuleSummary(vw.filter((m) => m.tx === '715'), { listCodes: true });
  check(one[0]?.supported_list?.length === 30 && one[0].supported_list[0].code === 'B0001-13', 'listing one module returns all its supported codes');
}

// ---- KWP2000 fallback (older modules, e.g. Hyundai/Kia before ~2015) -----------------
console.log('KWP2000 modules');
{
  // 58 <count>, then 2 code bytes + status: E0 = present now + lamp, 20 = stored,
  // 40 = intermittent, 00 = "no fault" entry (skipped).
  const k = decodeKwpDtcs([0x58, 4, 0x96, 0x20, 0xe0, 0x40, 0x31, 0x20, 0x01, 0x71, 0x40, 0x01, 0x72, 0x00]);
  check(same(k.map((c) => c.code), ['B1620', 'C0031', 'P0171']), `KWP2000 codes decoded, "no fault" entry skipped (${k.map((c) => c.code)})`);
  check(k[0].active_now && k[0].warning_light && !k[1].active_now && k[1].confirmed && k[2].pending,
    'KWP2000 states: present now + lamp / stored / intermittent');

  const sim = new Simulator({ car: 'kia' });
  const { elm, adapter } = await connected({ sim });
  const kia = findMakeProfile(null, await elm.readVin());
  check(kia.profile?.id === 'hyundai_kia', `make from the Kia VIN (${kia.source})`);
  const sent = [];
  const write = adapter.write.bind(adapter);
  adapter.write = (x) => { sent.push(x.trim()); write(x); };
  const mods = Object.fromEntries((await elm.readModuleDtcs(modulesFor(kia.profile))).map((m) => [m.tx, m]));
  check(mods['7E0']?.protocol === 'KWP2000' && mods['7E0'].codes?.[0]?.code === 'P0171', 'engine refuses UDS, answers in KWP2000');
  check(mods['7D2']?.codes?.[0]?.code === 'B1620' && mods['7D2'].codes[0].active_now, 'airbag: B1620 present now');
  check(mods['7D1']?.codes?.[0]?.code === 'C0031' && !mods['7D1'].codes[0].active_now, 'ABS: C0031 stored');
  check(mods['7D4']?.codes?.[0]?.code === 'C1290', 'a module that only accepts 18 00 FF 00 is read with the second format');
  check(mods['7C6']?.answered && same(mods['7C6'].codes, []), 'cluster: answers in KWP2000, no codes');
  check(mods['7A0']?.answered === false, 'unused address: no answer, and no KWP2000 request sent to it');
  const toBody = sent.slice(sent.indexOf('ATSH 7A0'), sent.indexOf('ATSH 7A0') + 7);
  check(!toBody.some((c) => c.startsWith('18')), `KWP2000 is only tried on modules that answered (${toBody.join(' | ')})`);
  check(sim.header === '7DF' && typeof (await elm.readPid('rpm')).value === 'number', 'engine reads work again afterwards');

  const sum = Object.fromEntries((await elm.readModuleSummary(modulesFor(kia.profile))).map((m) => [m.tx, m]));
  check(sum['7D2']?.protocol === 'KWP2000' && sum['7D2'].fault_codes === 1 && /KWP2000/.test(sum['7D2'].supported_note ?? ''),
    'summary on a KWP2000 module: code count, no supported list');
  check(sent.filter((c) => c === '19 0A').length === 0, 'the UDS supported-list request is never sent to the KWP2000 car');

  // A VW (UDS) module must not be asked in KWP2000.
  const { elm: vwElm, adapter: vwAdapter } = await connected();
  const vwSent = [];
  const vwWrite = vwAdapter.write.bind(vwAdapter);
  vwAdapter.write = (x) => { vwSent.push(x.trim()); vwWrite(x); };
  await vwElm.readModuleDtcs([{ tx: '713', rx: '77D', name: 'ABS' }]);
  check(!vwSent.some((c) => c.startsWith('18')), 'modules that speak UDS are never asked in KWP2000');
}

// ---- VIN stored in each module (UDS 22 F190 / KWP2000 1A 90) -------------------------
console.log('Module VINs');
{
  const car = 'WVWZZZ1KZ6W000001';
  check(decodeModuleVin([0x62, 0xf1, 0x90, 0x57, 0x56, 0x57, 0x20, 0x00, 0xff], 3) === 'WVW', 'VIN text without padding (spaces, 00, FF)');
  check(compareVin(car, car) === 'matches' && compareVin(car, 'Z6W000001') === 'partial' && compareVin(car, '') === 'blank'
    && compareVin(car, 'WVWZZZ1KZ8W123456') === 'different' && compareVin(null, car) === 'unknown',
    'VIN comparison: matches / partial / blank / different / unknown');

  const { elm, adapter } = await connected();
  const sent = [];
  const write = adapter.write.bind(adapter);
  adapter.write = (x) => { sent.push(x.trim()); write(x); };
  const vw = Object.fromEntries((await elm.readModuleVins(modulesFor(findMakeProfile({ make: 'VW' }, null).profile))).map((m) => [m.tx, m]));
  check(vw['7E0']?.vin === car && vw['713']?.vin === car && vw['713'].protocol === 'UDS', 'engine and ABS store this car\'s VIN');
  check(vw['715']?.vin === 'WVWZZZ1KZ8W123456', `airbag stores another car's VIN (${vw['715']?.vin})`);
  check(vw['714']?.vin === '', 'cluster: blank VIN');
  check(vw['7E1']?.answered && vw['7E1'].vin === undefined && /out of range/.test(vw['7E1'].note ?? ''), 'gearbox stores no VIN (refused 31)');
  // Only 7E2 refuses UDS with "service not supported"; the gearbox's "out of range" just
  // means it stores no VIN, so it isn't asked again in KWP2000.
  check(sent.filter((c) => c === '1A 90').length === 1, `KWP2000 1A 90 only tried on the module that doesn't speak UDS (${sent.filter((c) => c === '1A 90').length})`);
  check(adapter.sim.header === '7DF', 'header restored afterwards');

  const { elm: kElm } = await connected({ sim: new Simulator({ car: 'kia' }) });
  const kiaVin = await kElm.readVin();
  const kia = Object.fromEntries((await kElm.readModuleVins(modulesFor(findMakeProfile(null, kiaVin).profile))).map((m) => [m.tx, m]));
  check(kia['7E0']?.protocol === 'KWP2000' && kia['7E0'].vin === kiaVin && kia['7D2']?.vin === kiaVin, 'Kia: modules answer the VIN in KWP2000');
  check(kia['7D1']?.answered && kia['7D1'].vin === undefined, 'Kia ABS stores no VIN');
}

// ---- Read-only guard: nothing that could change the car may reach the adapter ----------
console.log('Read-only guard');
{
  const { elm, adapter } = await connected();
  // Record every command that actually reaches the adapter.
  const sent = [];
  const write = adapter.write.bind(adapter);
  adapter.write = (s) => { sent.push(s.trim()); write(s); };

  for (const [cmd, what] of [
    ['2E F1 90 57 56 57', 'UDS write data (e.g. VIN)'], ['2F 01 23 03 FF', 'UDS actuator control'],
    ['31 01 FF 00', 'UDS routine (e.g. DPF regeneration)'], ['27 01', 'UDS security access'],
    ['11 01', 'UDS ECU reset'], ['10 02', 'UDS programming session'], ['28 03 01', 'UDS communication control'],
    ['85 02', 'UDS stop fault recording'], ['34 00 44', 'UDS reprogramming'], ['3D 14 00 00 00 00 01', 'UDS write memory'],
    ['08 01', 'OBD control of on-board systems'], ['04', 'OBD clear codes without confirmation'],
    ['14 FF FF FF', 'UDS clear codes without confirmation'], ['ATCAF0', 'raw CAN mode'],
    ['ATPP 0C SV 23', 'persistent adapter setting'], ['STPX h:7E0, d:2E F1 90', 'OBDLink raw frame'],
    ['10', 'session without a type'], ['', 'empty command'],
    ['3B 90 57 56 57', 'KWP2000 write by local identifier'], ['30 10 07 01', 'KWP2000 actuator control'],
    ['32 01', 'KWP2000 stop routine'], ['10 85', 'KWP2000 programming session'],
    ['2E F1 90 57 56 57 5A 5A 5A', 'writing a VIN into a module (UDS)'], ['3B 90 4B 4E 41', 'writing a VIN into a module (KWP2000)'],
  ]) {
    const err = await elm.send(cmd).then(() => null, (e) => e);
    check(/^Blocked by the read-only guard/.test(err?.message ?? ''), `${what} is blocked (${err?.message ?? 'was sent!'})`);
  }
  check(sent.length === 0, `no blocked command reached the adapter (${JSON.stringify(sent)})`);

  // Read services still pass.
  for (const cmd of ['010C', '03', '0902', '19 02 FF', '22 F1 90', '10 03', '10 01', '3E 00', 'ATSH 7E1', 'ATCRA 7E9',
    '18 02 FF 00', '17 01 71', '1A 90', '21 01']) {
    check(checkRequest(cmd).ok, `${cmd} is allowed`);
  }
  check(checkRequest('04', { allowClear: true }).ok && checkRequest('14FFFFFF', { allowClear: true }).ok,
    'clearing is allowed only with allowClear (clearDtcs)');
  const rpm = await elm.readPid('rpm');
  check(typeof rpm.value === 'number', `reading still works after blocked commands (${JSON.stringify(rpm)})`);
  check(await elm.clearDtcs(), 'clearDtcs (after the user confirmed) still clears');
}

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
