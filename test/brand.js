// =====================================================================================
// brand.js: tests of the brand sensors (src/brand-sensors.js) and of every file in
// data/brands. Run by `npm test`.
//
// The recordings are replies of real cars (see data/brands/README.md), so they check our
// positions and formulas, which the simulator can't: it uses the same formulas backwards.
// =====================================================================================
import fs from 'node:fs';
import path from 'node:path';
import { Elm327 } from '../src/elm327.js';
import { BRAND_DATA, loadBrandData } from '../src/brand-data.js';
import { findCar, questionsFor, decodeSensor, askQuestion, readBrandSensors, testedNote } from '../src/brand-sensors.js';
import { findMakeProfile, modulesFor } from '../src/modules.js';

let failures = 0;
const check = (ok, message) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); if (!ok) failures++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- Every data file --------------------------------------------------------------------
const root = path.join(import.meta.dirname, '../data/brands');
const FIELDS = ['name', 'module', 'ask', 'byte', 'length', 'scale', 'offset', 'signed', 'empty', 'min', 'max', 'years', 'tested_years', 'comment'];
for (const [name, s] of Object.entries(BRAND_DATA.sensors)) {
  if (!(s.label && s.text && s.normal && typeof s.unit === 'string' && Number.isInteger(s.decimals))) check(false, `sensors.json: ${name} is incomplete`);
}
for (const [folder, brand] of Object.entries(BRAND_DATA.brands)) {
  const files = fs.readdirSync(path.join(root, folder, 'models')).filter((f) => f.endsWith('.json'));
  check(brand.models.length === files.length && brand.makes.length && brand.wmi.every((w) => /^[A-Z0-9]{3}$/.test(w)), `${folder}: brand.json and all ${files.length} model file(s) load`);
  for (const m of brand.models) {
    const problems = m.sensors.flatMap((s) => [
      !BRAND_DATA.sensors[s.name] && 'not in sensors.json',
      !(Number.isInteger(s.byte) && s.byte >= 0) && 'byte',
      !(s.min < s.max) && 'min/max',
      s.years && !/^\d{4}(-\d{4})?$/.test(s.years) && 'years',
      ...Object.keys(s).filter((k) => !FIELDS.includes(k)).map((k) => `unknown field ${k}`),
    ].filter(Boolean).map((p) => `${s.name}: ${p}`));
    try { questionsFor(findCar({ make: brand.brand, model: m.names[0] }).car); } catch (e) { problems.push(e.message); }
    check(m.source && !problems.length, `${folder}/${m.model}: ${problems.join('; ') || 'every entry is valid'}`);

    // The replies recorded from real cars.
    const file = path.join(root, folder, 'recordings', `${m.names[0]}.json`);
    const recordings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    const { car } = findCar({ make: brand.brand, model: m.names[0] });
    const covered = new Set();
    for (const r of recordings) {
      // As the adapter prints it: the length, then numbered lines of 6 and 7 bytes.
      const b = r.reply.split(' ');
      const lines = [b.length.toString(16).padStart(3, '0'), `0: ${b.slice(0, 6).join(' ')}`];
      for (let i = 6, n = 1; i < b.length; i += 7, n++) lines.push(`${(n % 16).toString(16)}: ${b.slice(i, i + 7).join(' ')}`);
      const elm = { readModules: async (mods, [ask]) => [{ replies: { [ask]: lines.join('\n') } }] };
      const question = questionsFor(car).find((q) => q.module.tx === r.module && q.ask === r.ask);
      const got = await askQuestion(elm, question, car.info);
      const wrong = Object.entries(r.expected).filter(([n, v]) => (v === null ? got[n].value !== null : !(Math.abs(got[n].value - v) < 0.011)));
      if (wrong.length) check(false, `${m.model} ${r.ask} ${r.reply.slice(0, 40)}: ${wrong.map(([n, v]) => `${n} should be ${v}, got ${JSON.stringify(got[n])}`).join('; ')}`);
      else Object.keys(r.expected).forEach((n) => covered.add(n));
    }
    const missing = [...new Set(m.sensors.map((s) => s.name))].filter((n) => !covered.has(n));
    check(!missing.length, `${m.model}: ${recordings.length} recorded replies decode correctly (sensors without one: ${missing.join(', ') || 'none'})`);
  }
}

// ---- Finding the car ----------------------------------------------------------------------
const title = (v, vin) => findCar(v, vin).car?.title ?? null;
check(title({ make: 'Hyundai', model: 'i20', year: '2021' }) === 'Hyundai i20', 'make and model');
check(title({ description: '2021 Hyundai i20 1.0 T-GDI petrol' }) === 'Hyundai i20' && findCar({ description: '2021 Hyundai i20 1.0' }).car.year === 2021, 'a description, with the year');
check(title({ model: 'i20' }, 'NLHBN51GALZ000001') === 'Hyundai i20', 'the brand can come from the VIN');
check(title({ make: 'Hyundai', model: 'ix20' }) === null && title({ make: 'Hyundai', model: 'Tucson' }) === null, 'another model is not mistaken for an i20');
check(/There are no brand sensors for this car/.test(findCar({ description: '2015 VW Golf' }).reason), 'a car without a file gets a clear answer');
check(/Ask the user/.test(findCar(null, 'NLHBN51GALZ000001').reason), 'the model is never guessed from the VIN');
check(/belongs to Volkswagen/.test(findCar({ make: 'Hyundai', model: 'i20' }, 'WVWZZZ1KZ6W000001').reason), 'a VIN of another brand is noticed');

const y = (year) => testedNote(findCar({ make: 'Hyundai', model: 'i20', year }).car);
check(y('2021').tested && !y('2016').tested && /Not tested on a Hyundai i20 of 2016/.test(y('2016').note) && !y(undefined).tested, 'says whether the model year was tested');

// Two entries for one sensor, each with its own years.
const data = { sensors: {}, brands: { x: { brand: 'Hyundai', makes: ['hyundai'], wmi: [], modules: [], models: [{ model: 'T', names: ['t'], sensors: [
  { name: 'oil_temp', module: '7E0', ask: '22E001', byte: 0, years: '2018-2023' }, { name: 'oil_temp', module: '7E0', ask: '22ED02', byte: 0, years: '2010-2017' }] }] } } };
const asks = (year) => findCar({ make: 'Hyundai', model: 't', year }, null, data).car?.sensors.map((s) => s.ask) ?? null;
check(same(asks('2020'), ['22E001']) && same(asks('2015'), ['22ED02']) && asks('2005') === null, 'the entry for the model year is used');

// ---- Only questions that read ----------------------------------------------------------------
const bad = (ask, module = '7E0') => { try { questionsFor({ title: 'x', modules: [{ tx: '7E0' }], sensors: [{ name: 'a', module, ask }] }); return false; } catch { return true; } };
check(['2EF190', '31010203', '22E0', '22E001FF', '0100', 'ATZ', '14FFFFFF'].every((a) => bad(a)) && bad('22E001', '123') && !bad('22E001'), 'a data file cannot make it send anything but a "read data" question to a listed ECU');

// ---- Decoding ---------------------------------------------------------------------------------
const s = { byte: 0, min: 0, max: 100 };
check(decodeSensor(s, [200]).value === null && decodeSensor(s, []).value === null && decodeSensor({ ...s, empty: [0] }, [0]).value === null, 'impossible, missing and empty values are not shown as readings');
check(decodeSensor({ byte: 0, length: 2, signed: true, scale: 0.1, min: -1000, max: 1000 }, [0xff, 0xf6]).value === -1, 'negative numbers');
check(decodeSensor(s, [0]).value === 0, 'a real 0 stays 0');

// ---- On the simulated i20 ----------------------------------------------------------------------
const elm = new Elm327();
await elm.connect('sim:i20');
const i20 = findCar({ make: 'Hyundai', model: 'i20', year: '2021' }, await elm.readVin()).car;
const read = await readBrandSensors(elm, i20);
check(Object.keys(read).length === 11 && Object.values(read).every((r) => r.value !== null), `all 11 sensors are read (${Object.keys(read).length})`);
check(read.odometer.value === 98450 && read.tyre_pressure_front_right.value === 1.82 && read.battery_voltage.value > 13.5, 'with the right values');
check((await elm.readPid('rpm')).value > 0, 'the standard sensors still work afterwards');
const codes = await elm.readModuleDtcs(modulesFor(findMakeProfile(null, await elm.readVin()).profile));
check(codes.find((m) => m.tx === '7D1')?.codes?.[0]?.code === 'C0035-1C', 'its other modules can be read too (VIN prefix NLH)');

// A car whose ECUs don't answer, refuse, or answer another question.
await elm.connect('sim:kia');
const refused = await readBrandSensors(elm, i20);
check(Object.values(refused).every((r) => r.value === null && r.note), 'ECUs that refuse or stay silent give no value, with the reason');
check(/refused/.test(refused.odometer.note) && /no answer/.test(refused.tyre_pressure_front_left.note), `(${refused.odometer.note.slice(0, 40)}... / ${refused.tyre_pressure_front_left.note.slice(0, 20)}...)`);
const other = await askQuestion({ readModules: async () => [{ replies: { '22E001': '62 E0 02 01 02 03 04' } }] }, questionsFor(i20)[0], i20.info);
check(Object.values(other).every((r) => r.value === null), 'the reply to another question is not used');
await elm.disconnect();

const empty = loadBrandData(path.join(root, 'does-not-exist'));
check(same(empty.brands, {}), '(the "skipped" line above is expected) a missing data folder does not stop the server');

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall brand checks passed');
process.exitCode = failures ? 1 : 0;
