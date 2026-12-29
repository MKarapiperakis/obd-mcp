// =====================================================================================
// history.js: what happened to each car before. Faults, readings and repairs that the
// user chose to save, so that a later chat can say "P0171 again: in October, cleaning the
// air flow sensor fixed it".
//
// Everything stays on this computer: one small JSON file per event, in the history folder
// (index.js decides which; default ~/obd-mcp-history). One file per event, so two Claude
// apps that save at the same time can't overwrite each other's events, and a damaged file
// costs one event, not the whole history.
//
// Which car an event belongs to:
//   - car_key: made from the VIN (a hash). It recognises the same car again without
//     storing the VIN itself. It is not encryption: who already has a VIN can check it.
//   - car: a nickname the user chose ("golf"). For people, and for cars without a VIN.
// A nickname belongs to one car. Simulated cars are marked, so they never mix with real ones.
//
// This file knows nothing about MCP or the adapter: index.js reads the VIN and passes it in.
// =====================================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const STATUSES = ['open', 'fixed', 'came_back'];

// Event ids are also file names, so only this exact format is ever used in a path.
export const ID_FORMAT = /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/;

const VIN_FORMAT = /^[A-HJ-NPR-Z0-9]{17}$/; // 17 characters, never I, O or Q

// The same car gives the same key every time; null when the VIN is missing or cut short.
export function carKey(vin) {
  if (!VIN_FORMAT.test(vin ?? '')) return null;
  return crypto.createHash('sha256').update(`obd-mcp car ${vin}`).digest('hex').slice(0, 24);
}

// "My  Golf " -> "Golf". Without this, "my golf" and "golf" would be two cars.
export const cleanName = (name) => name.normalize('NFC').trim().replace(/\s+/g, ' ').replace(/^(my|our|the) (?=\S)/i, '');
const sameName = (a, b) => cleanName(a).toLowerCase() === cleanName(b).toLowerCase();

// "C0035-1C" -> "C0035": the same fault, whichever tool read it.
const baseCode = (code) => code.toUpperCase().split('-')[0];

// Free text must not contain a VIN, whatever the user or Claude wrote.
const withoutVin = (text) => text.replace(/\b[A-HJ-NPR-Z0-9]{17}\b/gi, (m) => (/\d/.test(m) ? '(VIN left out)' : m));

// Today as YYYY-MM-DD in the user's own time zone (toISOString would give the UTC date).
export function localDate(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function checkDate(date) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`"${date}" is not a valid date (YYYY-MM-DD).`);
  if (date > localDate()) throw new Error(`The date ${date} is in the future.`);
}

export class History {
  constructor(dir) { this.dir = dir; }

  // Every event, newest first, plus the number of files that couldn't be read.
  load() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch (e) {
      if (e.code === 'ENOENT') return { events: [], unreadable: 0 }; // nothing saved yet
      throw e;
    }
    const events = [];
    let unreadable = 0;
    for (const name of names) {
      const id = name.replace(/\.json$/, '');
      if (id === name || !ID_FORMAT.test(id)) continue; // not one of ours
      try {
        const e = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
        if (typeof e?.car !== 'string' || typeof e.date !== 'string' || !Array.isArray(e.codes)
          || !e.codes.every((c) => typeof c === 'string') || !STATUSES.includes(e.status)) throw new Error('not an event');
        events.push({ ...e, id });
      } catch { unreadable++; }
    }
    events.sort((a, b) => b.date.localeCompare(a.date) || String(b.saved_at).localeCompare(String(a.saved_at)));
    return { events, unreadable };
  }

  // Write to a temporary file and rename it: a crash halfway can't leave half an event.
  #write(event) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); // only this user (macOS, Linux)
    const file = path.join(this.dir, `${event.id}.json`);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(event, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  // The events of the connected car.
  forCar({ key, simulator }) {
    return key ? this.load().events.filter((e) => e.car_key === key && !!e.simulator === simulator) : [];
  }

  // The events of the car with this nickname.
  forName(name) { return this.load().events.filter((e) => sameName(e.car, name)); }

  // Cars that so far were only saved by nickname, while not connected (or without a VIN).
  unlinked() { return this.cars().filter((c) => !c.recognised); }

  // One line per car, for "which cars do I have?".
  cars() {
    const cars = new Map();
    for (const e of this.load().events) { // newest first, so the first one seen is the last event
      const k = cleanName(e.car).toLowerCase();
      const c = cars.get(k) ?? { car: e.car, model: e.model ?? null, simulator: !!e.simulator, events: 0, not_fixed: 0, last_event: e.date, recognised: false };
      c.events++;
      if (e.car_key) c.recognised = true; // found by itself when the car is connected
      if (e.status !== 'fixed') c.not_fixed++;
      cars.set(k, c);
    }
    return [...cars.values()];
  }

  // Save a new event. `connected` is the car on the adapter ({ key, simulator }), or null
  // when there is none. Nicknames and cars must keep matching, or histories would mix.
  add({ car, connected, ...fields }) {
    const name = car && cleanName(car);
    const { events } = this.load();
    const named = name ? events.filter((e) => sameName(e.car, name)) : [];
    const own = connected?.key ? events.filter((e) => e.car_key === connected.key && !!e.simulator === connected.simulator) : [];

    if (own.length && name && !sameName(own[0].car, name)) {
      throw new Error(`The connected car is already saved as "${own[0].car}". Leave car out to save for it. To save something about another car, disconnect first.`);
    }
    if (!own.length && !name) {
      throw new Error('This car has no history yet, or it could not be recognised. Ask the user for a short nickname, such as "golf", and pass it as car.');
    }
    if (connected && named.length) {
      const other = named.find((e) => !!e.simulator !== connected.simulator || (connected.key && e.car_key && e.car_key !== connected.key));
      if (other) throw new Error(`"${other.car}" is already the nickname of another ${other.simulator ? 'simulated ' : ''}car. Ask the user for a different one.`);
    }
    const key = connected?.key ?? named.find((e) => e.car_key)?.car_key ?? null;
    const now = new Date();
    const event = this.#clean({
      ...fields,
      id: `${localDate(now)}-${crypto.randomBytes(4).toString('hex')}`,
      car: own[0]?.car ?? named[0]?.car ?? name,
      car_key: key,
      simulator: connected ? connected.simulator : !!named[0]?.simulator,
      date: fields.date ?? localDate(now),
      codes: fields.codes ?? [],
      status: fields.status ?? 'open',
      saved_at: now.toISOString(),
    });
    event.status_history = [{ date: event.date, status: event.status }];
    this.#write(event);
    // Events saved by nickname before this car was ever connected: now we know which car it is.
    if (key) for (const e of named) if (!e.car_key) this.#write({ ...e, car_key: key });
    return event;
  }

  // The user says that a car saved by nickname is the one connected now: remember its key,
  // so that it is recognised from now on.
  link(name, connected) {
    const named = this.forName(name);
    if (!named.length) throw new Error(`Nothing is saved under "${name}".`);
    if (!connected?.key) throw new Error('No car connected, or it gave no VIN, so it can\'t be recognised later. Its history stays available by nickname.');
    const own = this.forCar(connected);
    if (own.length && !sameName(own[0].car, name)) throw new Error(`The connected car is already saved as "${own[0].car}".`);
    if (named.some((e) => e.car_key && (e.car_key !== connected.key || !!e.simulator !== connected.simulator))) {
      throw new Error(`"${named[0].car}" is another car: its VIN is different from the connected one.`);
    }
    for (const e of named) if (!e.car_key) this.#write({ ...e, car_key: connected.key, simulator: connected.simulator });
    return this.forCar(connected);
  }

  // Change the given fields of a saved event, e.g. status "came_back". The rest stays.
  update(id, fields) {
    const old = this.#get(id);
    const changed = this.#clean({ ...old, ...fields });
    if (changed.status !== old.status) {
      changed.status_history = [...(old.status_history ?? []), { date: localDate(), status: changed.status }];
    }
    changed.updated_at = new Date().toISOString();
    this.#write(changed);
    return changed;
  }

  // Delete events by id. All ids are checked first, so a wrong one deletes nothing.
  remove(ids) {
    const events = [...new Set(ids)].map((id) => this.#get(id));
    for (const e of events) fs.unlinkSync(path.join(this.dir, `${e.id}.json`));
    return events;
  }

  #get(id) {
    const event = this.load().events.find((e) => e.id === id);
    if (!event) throw new Error(`There is no saved event with id "${id}". Call read_history for the ids.`);
    return event;
  }

  #clean(event) {
    checkDate(event.date);
    const out = {};
    for (const [k, v] of Object.entries(event)) {
      if (v !== undefined) out[k] = typeof v === 'string' ? withoutVin(v) : v;
    }
    out.codes = [...new Set(event.codes.map((c) => c.toUpperCase()))];
    if (!out.codes.length && !['symptoms', 'likely_cause', 'repair'].some((k) => out[k])) {
      throw new Error('Nothing to remember: give at least a fault code, a symptom, a cause or a repair.');
    }
    return out;
  }
}

// The events that had at least one of these codes, and how many others the car has.
export function matching(events, codes) {
  const now = new Set(codes.map(baseCode));
  const same = events.filter((e) => e.codes.some((c) => now.has(baseCode(c))));
  return { same, others: events.length - same.length };
}

// An event as Claude sees it: without the car key, which means nothing to a person.
export function view({ car_key, saved_at, updated_at, status_history, simulator, ...e }) {
  return {
    ...e,
    ...(simulator && { simulator: true }),
    ...(status_history?.length > 1 && { status_history }),
  };
}
