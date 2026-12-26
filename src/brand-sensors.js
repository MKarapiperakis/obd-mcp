// =====================================================================================
// brand-sensors.js: sensors that only some brands or models have (tyre pressures, the
// mileage in the instrument cluster...). Every car has the standard ones of pids.js; these
// differ per model and year, so they come from the files in data/brands.
//
//   question to one ECU   22 E0 01                  "read data E001"
//   reply                 62 E0 01 F9 BD FB E0 B3   62 E0 01 repeats the question
//   byte 4 after that     B3 = 179                  179 x 0.0681 = 12.2 V
//
// Read-only, twice: only questions that are in the data files can be sent, and only
// service 22 (read data), on top of the guard in safety.js.
// =====================================================================================

import { BRAND_DATA } from './brand-data.js';
import { findMakeProfile } from './modules.js';
import { Elm327 } from './elm327.js';

export const CREDIT = 'Sensor definitions adapted from the OBDb (https://github.com/OBDb), by OBDb contributors, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)';
const READ_REQUEST = /^22[0-9A-F]{4}$/;

// The engine and gearbox have the same address on every car, so brand.json leaves them out.
const STANDARD = [{ tx: '7E0', rx: '7E8', name: 'Engine (ECM)' }, { tx: '7E1', rx: '7E9', name: 'Gearbox (TCM)' }];
const modulesOf = (brand) => [...STANDARD, ...brand.modules];

// Whole words only: "i20" is not in "ix20".
const mentions = (text, words) => words.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(text));

const inYears = (range, year) => {
  if (!range || !year) return true;
  const [from, to = from] = range.split('-').map(Number);
  return year >= from && year <= to;
};

// The models we have a file for, e.g. ["Hyundai i20"].
export const supportedModels = (data = BRAND_DATA) => Object.values(data.brands).flatMap((b) => b.models.map((m) => `${b.brand} ${m.model}`));

// -------------------------------------------------------------------------------------
// Which model file fits this car?
//   vehicle  the car the user described: { make, model, year, ... } or { description }, or null
//   vin      the car's VIN, or null. It tells the brand, but not reliably the model or year,
//            so the model always comes from the user: a guess would give wrong values.
// Returns { car: { title, year, tested, sensors, modules } } or { car: null, reason }.
// -------------------------------------------------------------------------------------
export function findCar(vehicle, vin = null, data = BRAND_DATA) {
  const known = supportedModels(data).join(', ');
  const makeText = [vehicle?.make, vehicle?.description].filter(Boolean).join(' ');
  const modelText = [vehicle?.model, vehicle?.description].filter(Boolean).join(' ');
  if (!modelText) return { car: null, reason: `The model is not known. Ask the user once for the make, model and year, and call set_vehicle. Brand sensors exist for: ${known}.` };

  const all = Object.values(data.brands);
  const wmi = String(vin ?? '').slice(0, 3).toUpperCase();
  const brand = all.find((b) => mentions(makeText, b.makes)) ?? (vehicle?.make ? null : all.find((b) => b.wmi.includes(wmi)));
  const model = brand?.models.find((m) => mentions(modelText, m.names));
  if (!model) return { car: null, reason: `There are no brand sensors for this car yet. They exist for: ${known}. Everything else works as usual.` };

  // The adapter may be in another car than the one described: its bytes would then be read
  // with the wrong formulas.
  const title = `${brand.brand} ${model.model}`;
  const fromVin = findMakeProfile(null, vin).profile;
  if (fromVin && !brand.wmi.includes(wmi) && fromVin.id !== findMakeProfile({ make: brand.brand }, null).profile?.id) {
    return { car: null, reason: `The car was described as a ${title}, but its VIN (${wmi}...) belongs to ${fromVin.label}. Ask the user which car it is, and call set_vehicle.` };
  }

  const year = Number(/\b(?:19|20)\d\d\b/.exec(vehicle.year ?? vehicle.description ?? '')?.[0]) || null;
  const sensors = model.sensors.filter((s) => inYears(s.years, year));
  if (!sensors.length) return { car: null, reason: `There are no brand sensors for a ${title} of ${year} yet.` };
  return { car: { title, year, sensors, modules: modulesOf(brand), info: data.sensors } };
}

// What to tell the user about how far the values can be trusted.
export function testedNote({ title, year, sensors }) {
  const years = [...new Set(sensors.flatMap((s) => s.tested_years ?? []))].sort();
  if (year && sensors.every((s) => s.tested_years?.includes(year))) return { tested: true, note: `Tested on a ${title} of ${year}.` };
  return { tested: false, note: `${year ? `Not tested on a ${title} of ${year}` : 'The model year is not known'}: these sensors were tested on ${years.length ? years.join(', ') : 'no year yet'}. Compare them with the car's own display before relying on them.` };
}

// The questions to ask, one entry each: { module: { tx, rx, name }, ask, sensors }.
export function questionsFor(car) {
  const out = new Map();
  for (const s of car.sensors) {
    const module = car.modules.find((m) => m.tx === s.module);
    if (!module || !READ_REQUEST.test(s.ask)) throw new Error(`Bad entry in the data file of the ${car.title}: ${s.name} (${s.module} ${s.ask})`);
    const key = `${s.module} ${s.ask}`;
    if (!out.has(key)) out.set(key, { module, ask: s.ask, sensors: [] });
    out.get(key).sensors.push(s);
  }
  return [...out.values()];
}

// -------------------------------------------------------------------------------------
// Get one sensor's value out of a reply. `bytes` starts after "62 E0 01".
// Returns { value } or { value: null, note }.
// -------------------------------------------------------------------------------------
export function decodeSensor(s, bytes, info = {}) {
  const length = s.length ?? 1;
  const part = bytes.slice(s.byte, s.byte + length);
  if (part.length < length) return { value: null, note: 'the reply is shorter than expected: this car probably uses another format' };
  let raw = part.reduce((n, b) => n * 256 + b, 0);
  if (s.signed && raw >= 2 ** (8 * length - 1)) raw -= 2 ** (8 * length);
  if (s.empty?.includes(raw)) return { value: null, note: info.when_empty ?? 'the car has no value for it right now' };
  const value = Number((raw * (s.scale ?? 1) + (s.offset ?? 0)).toFixed(2));
  if (value < s.min || value > s.max) return { value: null, note: 'the car sent an impossible value' };
  return { value };
}

// -------------------------------------------------------------------------------------
// Ask one question and decode its sensors. Returns { name: { value } | { value: null, note } }.
// Switching to another ECU and back is one uninterrupted block in the driver, so asking one
// question at a time lets the dashboard's other readings go in between.
// -------------------------------------------------------------------------------------
export async function askQuestion(elm, { module, ask, sensors }, info) {
  const [{ replies }] = await elm.readModules([module], [ask], 3000);
  const id = [parseInt(ask.slice(2, 4), 16), parseInt(ask.slice(4), 16)];
  const reply = Elm327.udsReply(replies[ask], 0x22, id[0]);
  const ok = reply.bytes?.[2] === id[1];
  const out = {};
  for (const s of sensors) {
    if (out[s.name] && out[s.name].value !== null) continue; // an earlier entry gave a value
    const r = ok ? decodeSensor(s, reply.bytes.slice(3), info[s.name]) : { value: null, note: reply.note ?? 'unexpected reply' };
    if (!out[s.name] || r.value !== null) out[s.name] = r;
  }
  return out;
}

// All brand sensors of the car, once.
export async function readBrandSensors(elm, car) {
  const out = {};
  for (const q of questionsFor(car)) {
    for (const [name, r] of Object.entries(await askQuestion(elm, q, car.info))) {
      if (!out[name] || out[name].value === null) out[name] = r;
    }
  }
  return out;
}
