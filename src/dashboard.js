// =====================================================================================
// dashboard.js: the live dashboard, a local web page with gauges and charts.
//
//   browser  <--HTTP, 127.0.0.1 only-->  this file  -->  elm327.js  -->  adapter / simulator
//
// It runs INSIDE the MCP server because the adapter accepts a single connection. The page
// and Claude share the same driver, whose queue sends one command at a time, so both can
// read the car at once. Readings go straight to the browser: Claude isn't involved and no
// tokens are used.
//
// The server pushes data with Server-Sent Events (SSE): one long HTTP response that the
// page reads with the browser's built-in EventSource, which also reconnects on its own.
//
// Good to know:
// - The car is only read while a page is open. Close the tab and the polling stops.
// - Read-only: there is no endpoint that clears codes. That stays in the chat, behind the
//   confirmation of clear_fault_codes.
// - Only this computer can reach it (127.0.0.1), and only with the random token in the
//   address. The Host check stops other web sites from reaching it through DNS tricks.
// - Phone access is off until the user asks for it. It is a second web server, on this
//   computer's network address and with its own token, so it can be turned off without
//   touching the page on this computer. A phone can watch, but not manage phone access.
// =====================================================================================

import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { PIDS, PID_BY_NAME } from './pids.js';
import { DASHBOARD_HTML } from './dashboard-page.js';
import { lanAddresses, qrImage } from './phone.js';
import { findCar, questionsFor, askQuestion, testedNote } from './brand-sensors.js';

// Sensors are read one by one (50-200 ms each on a real adapter), so they can't all be
// fresh. The fast ones are read in every round; of the slow ones, two per round.
const FAST = ['rpm', 'speed', 'engine_load', 'throttle_position'];
const SLOW = ['coolant_temp', 'short_term_fuel_trim_b1', 'long_term_fuel_trim_b1', 'control_module_voltage',
  'intake_air_temp', 'maf_rate', 'fuel_level'];
const SLOW_PER_ROUND = 2;

const MIN_ROUND_MS = 250;             // at most 4 rounds per second, even if the adapter is faster
const HISTORY_MS = 10 * 60 * 1000;    // kept here so that reloading the page keeps the charts
const CODES_EVERY_MS = 30 * 1000;     // fault codes and readiness: also picks up codes cleared in the chat
// An adapter misses a reply now and then, and that looks the same as "this car doesn't have
// the sensor". So a sensor is only left alone after several misses in a row, and not for
// long if it has worked before on this connection.
const MISSES = 3;
const RETRY_UNSUPPORTED_MS = 30 * 1000;
const RETRY_WORKED_BEFORE_MS = 5 * 1000;
const SILENT_ROUNDS = 2;              // rounds without any reading before the page says so

// The brand's own sensors. Asking another ECU keeps the adapter busy for a moment, so they
// are read one question at a time, each about every 10 seconds. One that never answers is
// tried less often.
const BRAND_EVERY_MS = 10 * 1000;
const BRAND_RETRY_MS = 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const newToken = () => crypto.randomBytes(24).toString('hex');

export class Dashboard {
  // elm: the shared driver. getContext(): { vehicle, logging }, shown in the page header.
  // getVehicle(): the car the user described, to find its brand sensors.
  // addresses is only replaced in tests, which must not open anything to the network.
  constructor({ elm, getContext = () => ({}), getVehicle = () => null, addresses = lanAddresses }) {
    this.elm = elm;
    this.getVehicle = getVehicle;
    this.addresses = addresses;
    this.getContext = getContext;
    this.token = newToken();
    this.phone = null;         // { server, token, address, options } while phone access is on
    this.phoneJob = Promise.resolve(); // makes turning it on and off wait their turn
    this.server = null;
    this.clients = new Set();  // the open SSE responses, one per page
    this.loop = null;          // the polling loop, or null when no page is open
    this.session = null;       // elm.info of the connection the data below belongs to
    this.#forget();
  }

  get url() { return this.server ? `http://127.0.0.1:${this.server.address().port}/?token=${this.token}` : null; }
  get phoneUrl() { return this.phone && `http://${this.phone.address}:${this.phone.server.address().port}/?token=${this.phone.token}`; }

  // Start the web server (once) and return the page's address. Port 0 = any free port.
  async start(port = 0) {
    this.starting ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.#handle(req, res, { server, token: this.token, hosts: ['127.0.0.1', 'localhost'], phone: false }));
      server.once('error', (e) => { this.starting = null; reject(e); });
      server.listen(port, '127.0.0.1', () => { this.server = server; resolve(); });
    });
    await this.starting;
    return this.url;
  }

  close() {
    this.#closePhone();
    for (const res of this.clients) res.end();
    this.clients.clear();
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.starting = null;
  }

  // ---- Phone access ---------------------------------------------------------------------

  // Open the page to the local network and return its address. Each time gets a new token,
  // so an old link or a photo of an old QR code no longer works.
  // address: one of this computer's addresses; without it, the most likely one.
  enablePhone(address) {
    return this.#phoneTask(async () => {
      const options = await this.addresses();
      const chosen = address ? options.find((o) => o.address === address) : options[0];
      if (!chosen) {
        throw new Error(address ? `${address} is not an address of this computer in a local network.`
          : 'This computer is not in a local network. Connect it to the same WiFi as the phone, or to the phone\'s hotspot.');
      }
      if (this.phone?.address === chosen.address) { // already on: keep the link that is in use
        this.phone.options = options;
        return this.phoneUrl;
      }
      this.#closePhone();
      const token = newToken();
      const server = http.createServer((req, res) => this.#handle(req, res, { server, token, hosts: [chosen.address], phone: true }));
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, chosen.address, resolve); // this address only, not every network card
      });
      this.phone = { server, token, address: chosen.address, options };
      return this.phoneUrl;
    });
  }

  disablePhone() { return this.#phoneTask(async () => this.#closePhone()); }

  #phoneTask(fn) {
    const job = this.phoneJob.then(fn);
    this.phoneJob = job.catch(() => {});
    return job.finally(() => this.#sendPhone());
  }

  #closePhone() {
    this.phone?.server.close();
    this.phone?.server.closeAllConnections(); // also ends the pages open on phones
    this.phone = null;
  }

  // What the page on this computer shows about phone access. Never sent to a phone.
  #phoneState() {
    if (!this.phone) return { on: false };
    const { address, options } = this.phone;
    return { on: true, url: this.phoneUrl, qr: qrImage(this.phoneUrl), address, options,
      viewers: [...this.clients].filter((c) => c.phone).length };
  }

  #sendPhone() {
    const state = this.#phoneState();
    for (const c of this.clients) if (!c.phone) this.#write(c, 'phone', state);
  }

  // ---- HTTP ---------------------------------------------------------------------------

  // "access" is the web server the request came in on: its token, the names it may be
  // called by, and whether it is the one for phones.
  #handle(req, res, access) {
    const port = access.server.address()?.port;
    const send = (status, body, type = 'text/plain; charset=utf-8', headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff', ...headers });
      res.end(body);
    };

    // Browsers leave the port out when it is 80.
    if (!access.hosts.some((h) => req.headers.host === `${h}:${port}` || (port === 80 && req.headers.host === h))) return send(403, 'Forbidden');

    // Anyone who can reach the port can send anything, also something that isn't an address
    // ("//"). An error thrown here would end the whole MCP server.
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return send(400, 'Bad request'); }
    if (url.searchParams.get('token') !== access.token) {
      return send(403, access.phone ? 'This link is no longer valid. Scan the new QR code on the computer.'
        : 'This link is no longer valid. Ask Claude to open the dashboard again.');
    }

    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /') {
      return send(200, DASHBOARD_HTML, 'text/html; charset=utf-8', {
        // The page is one self-contained file: nothing may be loaded from anywhere else.
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
    }
    if (route === 'GET /events') return this.#subscribe(req, res, access.phone);
    if (route === 'POST /codes') { // "Read again": the loop does it in its next round
      this.codesDue = 0;
      return send(202, '');
    }
    if (url.pathname === '/phone' && !access.phone) { // only from this computer
      const task = req.method === 'POST' ? this.enablePhone(url.searchParams.get('address') || undefined)
        : req.method === 'DELETE' ? this.disablePhone() : null;
      if (task) {
        task.then(() => send(204, ''), (e) => send(500, e.message));
        return;
      }
    }
    return send(404, 'Not found');
  }

  #subscribe(req, res, phone) {
    res.phone = phone;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    this.#checkSession();
    const units = Object.fromEntries([...FAST, ...SLOW].map((n) => [n, PIDS[PID_BY_NAME[n]].unit]));
    this.#write(res, 'init', { now: Date.now(), units, history: this.history, codes: this.codes, brand: this.#brandState(), status: this.#status(), on_phone: phone,
      ...(!phone && { phone: this.#phoneState() }) });
    this.clients.add(res);
    if (phone) this.#sendPhone(); // the number of phones changed
    res.on('close', () => { this.clients.delete(res); if (phone) this.#sendPhone(); });
    this.#startLoop();
  }

  #write(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
  #broadcast(event, data) { for (const res of this.clients) this.#write(res, event, data); }

  // ---- Reading the car ----------------------------------------------------------------

  #forget() {
    this.history = [];          // [{ t: ms, v: { rpm: 790, ... } }], the last HISTORY_MS
    this.codes = null;          // { at, codes, readiness } or null
    this.codesDue = 0;          // when to read them next (0 = now)
    this.worked = new Set();    // sensors that have given a value on this connection
    this.misses = new Map();    // sensor -> missed replies in a row
    this.retryAt = new Map();   // sensor left alone for now -> when to try it again
    this.silentRounds = 0;
    this.nextSlow = 0;
    this.problem = null;        // why there are no readings, in words for the user
    this.vin = undefined;       // read when first needed; null = the car doesn't tell
    this.brandCar = null;       // the model's sensors (brand-sensors.js), or null
    this.brandFor = null;       // the described car that brandCar was looked up for
    this.brandAsk = [];         // its questions: { question, due, misses, worked }
    this.brandValues = {};      // sensor -> { value, t } or { value: null, note }
  }

  // A new connection may be another car: start from zero. The driver makes a new `info`
  // object for each connection, so comparing the object is enough.
  #checkSession() {
    if (this.elm.info === this.session) return false;
    this.session = this.elm.info;
    this.#forget();
    return true;
  }

  // `info.adapter` is only known once the driver has finished setting up the adapter.
  // Before that, a reading could land in the middle of the setup commands.
  get #ready() { return this.elm.connected && !!this.elm.info.adapter; }

  #status() {
    return {
      connected: this.#ready,
      connecting: this.elm.connected && !this.#ready,
      target: this.elm.target,
      adapter: this.elm.info.adapter ?? null,
      problem: this.problem,
      unsupported: [...this.retryAt.keys()].filter((n) => !this.worked.has(n)),
      ...this.getContext(),
    };
  }

  #sendStatus() {
    const status = this.#status();
    const text = JSON.stringify(status);
    if (text === this.lastStatus) return; // only when something changed
    this.lastStatus = text;
    this.#broadcast('status', status);
  }

  #startLoop() {
    this.loop ??= this.#run().finally(() => {
      this.loop = null;
      if (this.clients.size) this.#startLoop(); // a page opened just as the loop was ending
    });
  }

  async #run() {
    while (this.clients.size) {
      const started = Date.now();
      try {
        if (this.#checkSession()) this.#broadcast('reset', {});
        if (this.#ready) await this.#round();
      } catch (e) {
        this.problem = `The car is not answering (${e.message})`;
      }
      this.#sendStatus();
      // Wait longer when there is nothing to read, so a silent car isn't hammered.
      const pause = this.#ready && !this.problem ? MIN_ROUND_MS : 1000;
      await sleep(Math.max(10, pause - (Date.now() - started)));
    }
  }

  // One round: the fast sensors, the next few slow ones, and sometimes the fault codes.
  async #round() {
    const session = this.session;
    const names = [...FAST];
    for (let i = 0; i < SLOW_PER_ROUND; i++) names.push(SLOW[this.nextSlow++ % SLOW.length]);

    const values = {};
    let asked = 0;
    let error = null;
    for (const name of names) {
      if (!this.clients.size) return;
      if ((this.retryAt.get(name) ?? 0) > Date.now()) continue;
      asked++;
      let r;
      try { r = await this.elm.readPid(name); } catch (e) { error = e; break; } // keep what this round already has
      if (this.elm.info !== session) return; // reconnected meanwhile: maybe another car
      if (r.value !== null) {
        values[name] = r.value;
        this.worked.add(name);
        this.misses.delete(name);
        this.retryAt.delete(name);
      } else {
        const misses = (this.misses.get(name) ?? 0) + 1;
        this.misses.set(name, misses);
        if (misses >= MISSES) this.retryAt.set(name, Date.now() + (this.worked.has(name) ? RETRY_WORKED_BEFORE_MS : RETRY_UNSUPPORTED_MS));
      }
    }

    if (Object.keys(values).length) {
      this.problem = null;
      this.silentRounds = 0;
      const sample = { t: Date.now(), v: values };
      this.history.push(sample);
      while (this.history[0].t < sample.t - HISTORY_MS) this.history.shift();
      this.#broadcast('sample', sample);
    } else if (asked && ++this.silentRounds >= SILENT_ROUNDS) {
      this.problem = error ? `The car is not answering (${error.message})` : 'The car reports no live data. Is the ignition on?';
      this.misses.clear(); // it's the car that is silent, not these sensors: keep asking
      this.retryAt.clear();
    }

    if (!error) await this.#readBrand(session);
    if (this.elm.info !== session) return;

    if (!error && Date.now() >= this.codesDue) {
      this.codesDue = Date.now() + CODES_EVERY_MS;
      await this.#readCodes(session);
    }
  }

  // ---- The brand's own sensors --------------------------------------------------------

  // At most one question per round, so the gauges keep moving.
  async #readBrand(session) {
    const vehicle = this.getVehicle();
    const key = JSON.stringify(vehicle);
    if (key !== this.brandFor) { // the user told Claude which car it is, or changed it
      let { car } = findCar(vehicle);
      if (car || vehicle) {
        if (this.vin === undefined) this.vin = await this.elm.readVin().catch(() => null);
        if (this.elm.info !== session) return;
        ({ car } = findCar(vehicle, this.vin));
      }
      this.brandFor = key;
      this.brandCar = car;
      this.brandValues = {};
      this.brandAsk = car ? questionsFor(car).map((question, i) => ({ question, due: Date.now() + i * 500, misses: 0, worked: false })) : [];
      this.#broadcast('brand', this.#brandState());
    }

    const next = this.brandAsk.filter((a) => a.due <= Date.now()).sort((a, b) => a.due - b.due)[0];
    if (!next) return;
    let result;
    try { result = await askQuestion(this.elm, next.question, this.brandCar.info); } catch (e) {
      // Not a car this works on (no CAN bus), or the connection dropped.
      result = Object.fromEntries(next.question.sensors.map((s) => [s.name, { value: null, note: e.message }]));
    }
    if (this.elm.info !== session) return;
    const t = Date.now();
    for (const [name, r] of Object.entries(result)) {
      if (r.value !== null) this.brandValues[name] = { value: r.value, t };
      else if (this.brandValues[name]?.value == null) this.brandValues[name] = r; // else keep the last value: the page shows its age
    }
    const answered = Object.values(result).some((r) => r.value !== null);
    next.worked ||= answered;
    next.misses = answered ? 0 : next.misses + 1;
    next.due = t + (next.misses >= MISSES && !next.worked ? BRAND_RETRY_MS : BRAND_EVERY_MS);
    this.#broadcast('brand', this.#brandState());
  }

  // What the page shows: { title, tested, note, sensors: [{ name, label, unit, ..., value, t, note }] }.
  #brandState() {
    if (!this.brandCar) return null;
    const { title, info, sensors } = this.brandCar;
    const names = [...new Set(sensors.map((s) => s.name))];
    return { title, ...testedNote(this.brandCar), sensors: names.map((name) => ({ name, ...info[name], note: null, ...this.brandValues[name] })) };
  }

  async #readCodes(session) {
    const result = { at: Date.now() };
    // Each on its own, so one the car refuses doesn't hide the other.
    try { result.codes = await this.elm.readDtcs(); } catch (e) { result.error = e.message; }
    try { result.readiness = await this.elm.readMonitorStatus(); } catch { /* shown as unknown */ }
    if (this.elm.info !== session) return;
    this.codes = result;
    this.#broadcast('codes', result);
  }
}

// Open an address in the default browser. Returns false if that isn't possible (e.g. a
// computer without a screen); the user can still click the link.
export function openInBrowser(url) {
  const [cmd, args] = {
    win32: ['rundll32', ['url.dll,FileProtocolHandler', url]],
    darwin: ['open', [url]],
  }[process.platform] ?? ['xdg-open', [url]];
  return new Promise((resolve) => {
    // stdio 'ignore': a child writing to our stdout would corrupt the MCP messages.
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}
