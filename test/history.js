// =====================================================================================
// history.js: tests of the car history (src/history.js) on its own, in a temporary folder:
// recognising cars, nicknames, updates, deleting, and damaged files.
//
//   node test/history.js      (npm test runs it too)
// =====================================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History, carKey, cleanName, localDate, matching, view } from '../src/history.js';

let failures = 0;
function check(ok, message) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`);
  if (!ok) failures++;
}
const fails = (fn, pattern) => { try { fn(); return false; } catch (e) { return pattern.test(e.message); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-mcp-history-unit-'));
const VIN_A = 'WVWZZZ1KZ6W000001';
const VIN_B = 'KNAFX411BD5000001';
const real = (vin) => ({ key: carKey(vin), simulator: false });
const sim = (vin) => ({ key: carKey(vin), simulator: true });

try {
  // ---- Recognising a car ----
  check(carKey(VIN_A) === carKey(VIN_A) && carKey(VIN_A) !== carKey(VIN_B), 'the same VIN gives the same key, another VIN another key');
  check(!carKey(VIN_A).includes(VIN_A) && carKey(null) === null && carKey('WVWZZZ') === null, 'the key hides the VIN; no key from a missing or short VIN');
  check(cleanName('  My   golf ') === 'golf' && cleanName('the red car') === 'red car' && cleanName('My') === 'My' && cleanName('Mythos') === 'Mythos', 'nicknames lose "my" and extra spaces, nothing else');

  const h = new History(path.join(root, 'a'));
  check(h.load().events.length === 0 && h.cars().length === 0 && !fs.existsSync(h.dir), 'no folder yet: empty history, and reading creates nothing');

  // ---- Saving ----
  check(fails(() => h.add({ connected: real(VIN_A), codes: ['P0171'] }), /nickname/), 'the first event of a car needs a nickname');
  check(fails(() => h.add({ car: 'golf', connected: null }), /Nothing to remember/) && !fs.existsSync(h.dir), 'an empty event is refused');
  check(fails(() => h.add({ car: 'golf', connected: null, codes: ['P0171'], date: '2026-02-30' }), /valid date/)
    && fails(() => h.add({ car: 'golf', connected: null, codes: ['P0171'], date: '2999-01-01' }), /future/), 'impossible and future dates are refused');

  const first = h.add({ car: 'My Golf', connected: null, codes: ['p0171', 'P0171'], date: '2025-10-12', repair: `cleaned the sensor of ${VIN_A}` });
  check(first.car === 'Golf' && first.codes.join() === 'P0171' && first.status === 'open' && first.car_key === null, 'saved by nickname without a car: codes tidied, status open');
  check(!first.repair.includes(VIN_A), 'a VIN in the text is left out');

  const second = h.add({ car: 'golf', connected: real(VIN_A), codes: ['C0035-1C'], date: '2025-11-02' });
  check(second.car === 'Golf' && h.forCar(real(VIN_A)).length === 2, 'once the car is connected, its older events by nickname belong to it');
  check(h.add({ connected: real(VIN_A), symptoms: 'rough idle' }).car === 'Golf', 'after that the nickname is not needed');
  check(h.add({ car: 'golf', connected: null, symptoms: 'noise' }).car_key === carKey(VIN_A), 'an event added later without the car still belongs to it');

  // ---- Cars never mix ----
  check(fails(() => h.add({ car: 'golf', connected: real(VIN_B), codes: ['P0300'] }), /another car/), 'a nickname can\'t be used for a second car');
  check(fails(() => h.add({ car: 'polo', connected: real(VIN_A), codes: ['P0300'] }), /already saved as "Golf"/), 'a car can\'t get a second nickname');
  check(fails(() => h.add({ car: 'golf', connected: sim(VIN_A), codes: ['P0300'] }), /another car/), 'the simulator can\'t add to a real car');
  h.add({ car: 'test car', connected: sim(VIN_A), codes: ['P0171'] });
  check(h.forCar(sim(VIN_A)).length === 1 && h.forCar(real(VIN_A)).length === 4, 'a simulated and a real car with the same VIN stay apart');
  check(fails(() => h.add({ car: 'test car', connected: real(VIN_B), codes: ['P0300'] }), /simulated/), 'a real car can\'t use a simulated car\'s nickname');
  check(h.forCar({ key: null, simulator: false }).length === 0, 'a car without a VIN never matches by accident');

  // ---- Linking a car that was saved while not connected ----
  const l = new History(path.join(root, 'b'));
  l.add({ car: 'polo', connected: null, codes: ['P0300'] });
  l.add({ car: 'ibiza', connected: real(VIN_B), codes: ['P0300'] });
  check(l.unlinked().map((c) => c.car).join() === 'polo', 'a car saved by nickname only is listed as not linked');
  check(fails(() => l.link('polo', real(VIN_B)), /already saved as "ibiza"/) && fails(() => l.link('ibiza', real(VIN_A)), /another car/)
    && fails(() => l.link('polo', null), /No car connected/), 'linking to the wrong car, or to none, is refused');
  check(l.link('my Polo', sim(VIN_A)).length === 1 && l.unlinked().length === 0 && l.forCar(sim(VIN_A)).length === 1, 'linked: the car is recognised from now on');

  // ---- Finding ----
  const { same, others } = matching(h.forCar(real(VIN_A)), ['C0035']);
  check(same.length === 1 && same[0].id === second.id && others === 3, 'a code is found with or without its failure type');
  check(h.load().events[0].date === localDate() && h.load().events.at(-1).id === first.id, 'newest first');
  check(!('car_key' in view(first)) && !('status_history' in view(first)), 'Claude sees neither the key nor an unchanged status history');
  const cars = h.cars();
  check(cars.length === 2 && cars.find((c) => c.car === 'Golf').events === 4 && cars.find((c) => c.car === 'test car').simulator, 'one line per car');

  // ---- Updating ----
  const fixed = h.update(first.id, { status: 'fixed' });
  check(fixed.repair === first.repair && fixed.date === '2025-10-12' && fixed.status_history.length === 2, 'an update keeps the rest and notes when the status changed');
  check(h.update(first.id, { codes_cleared: false }).status_history.length === 2, 'another change does not touch the status history');
  check(fails(() => h.update('2025-01-01-00000000', { status: 'fixed' }), /no saved event/), 'an unknown id is refused');

  // ---- Deleting ----
  const before = h.load().events.length;
  check(fails(() => h.remove([first.id, '2025-01-01-00000000']), /no saved event/) && h.load().events.length === before, 'one wrong id: nothing is deleted');
  check(fails(() => h.remove(['../a']), /no saved event/), 'an id can\'t point outside the folder');
  h.remove([first.id, first.id]);
  check(h.load().events.length === before - 1, 'deletes only the given event');

  // ---- Damaged and foreign files ----
  fs.writeFileSync(path.join(h.dir, '2025-05-05-aaaaaaaa.json'), '{"car": "Gol');
  fs.writeFileSync(path.join(h.dir, '2025-05-05-bbbbbbbb.json'), '{"car":"x","date":"2025-05-05","codes":"P0171","status":"open"}');
  fs.writeFileSync(path.join(h.dir, 'notes.json'), '{}');
  const { events, unreadable } = h.load();
  check(events.length === before - 1 && unreadable === 2, 'a damaged file is counted and costs nothing else; other files are ignored');
  check(!fs.readdirSync(h.dir).some((f) => f.endsWith('.tmp')), 'no temporary files are left behind');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
