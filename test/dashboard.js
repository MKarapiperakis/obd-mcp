// =====================================================================================
// dashboard.js: tests of the live dashboard's server (src/dashboard.js), against the
// simulator. Run by `npm test`. No browser is opened.
// =====================================================================================
import http from 'node:http';
import net from 'node:net';
import { Elm327 } from '../src/elm327.js';
import { Dashboard } from '../src/dashboard.js';
import { DASHBOARD_HTML, inlineJson } from '../src/dashboard-page.js';
import { lanAddresses, qrImage } from '../src/phone.js';
import { HELP } from '../src/dashboard-help.js';
import { decodeMonitorStatus } from '../src/pids.js';

let failures = 0;
const check = (ok, message) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Wait until a condition holds, instead of guessing how long it takes.
async function until(fn, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (fn()) return true;
  return false;
}

const elm = new Elm327();
let reads = 0;
const readPid = elm.readPid.bind(elm);
elm.readPid = (n) => { reads++; return readPid(n); };

// Phone access is tested on 127.0.0.1, so that running the tests never opens anything to
// the network (and never makes the firewall ask).
let networks = [{ address: '127.0.0.1', name: 'Test' }];
let vehicle = null; // the car the user described
const dash = new Dashboard({ elm, getVehicle: () => vehicle, addresses: async () => networks, getContext: () => ({ vehicle: 'Test car', logging: false }) });
const url = new URL(await dash.start());
const at = (path, token = dash.token) => `${url.origin}${path}?token=${token}`;

// Subscribe like the page does and collect the events: [{ event, data }].
async function subscribe(from = at('/events')) {
  const abort = new AbortController();
  const res = await fetch(from, { signal: abort.signal });
  const events = [];
  (async () => {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body) {
      text += decoder.decode(chunk, { stream: true });
      const blocks = text.split('\n\n');
      text = blocks.pop();
      for (const b of blocks) {
        const [, event, data] = b.match(/^event: (.*)\ndata: (.*)$/);
        events.push({ event, data: JSON.parse(data) });
      }
    }
  })().catch(() => {}); // aborted
  return { events, of: (name) => events.filter((e) => e.event === name).map((e) => e.data), close: () => abort.abort() };
}

// ---- Access -------------------------------------------------------------------------
check(url.hostname === '127.0.0.1' && dash.server.address().address === '127.0.0.1', 'listens on this computer only');
check((await fetch(at('/'))).status === 200, 'the page opens with the token');
check((await fetch(at('/', 'wrong'))).status === 403 && (await fetch(`${url.origin}/events`)).status === 403, 'refused without the right token');
const foreign = await new Promise((r) => http.get(at('/'), { headers: { Host: 'evil.example' } }, (res) => { res.resume(); r(res.statusCode); }));
check(foreign === 403, 'refused for another Host name');
check((await fetch(at('/clear'), { method: 'POST' })).status === 404, 'no endpoint clears codes');
check(await dash.start() === url.href, 'a second start returns the same address');
check((() => { new Function(DASHBOARD_HTML.match(/<script>([\s\S]*)<\/script>/)[1]); return true; })(), 'the page script has no syntax errors');

// A path that isn't a valid address ("//") must not crash the server: it would take the
// adapter connection and a running drive log with it. Sent as raw text, because fetch
// refuses to send it. Resolves to the first line of the answer.
const raw = (address, port, path) => new Promise((resolve) => {
  const socket = net.connect(port, address, () => socket.write(`GET ${path} HTTP/1.1\r\nHost: ${address}:${port}\r\nConnection: close\r\n\r\n`));
  let text = '';
  socket.on('data', (d) => { text += d; }).on('error', () => resolve('no answer')).on('close', () => resolve(text.split('\r\n')[0]));
});
check(/ 400 /.test(await raw('127.0.0.1', url.port, '//')), 'a malformed address gets 400');
check((await fetch(at('/'))).status === 200, 'and the server keeps running');

const tricky = { a: '</script><b>' };
check(!inlineJson(tricky).includes('<') && JSON.parse(inlineJson(tricky)).a === tricky.a, 'texts put in the page cannot end its script');

// ---- Tooltips -------------------------------------------------------------------------
// Every self-test a petrol (B = 07) or diesel (B = 0F) car can report has a text.
const monitors = [0x07, 0x0f].flatMap((b) => decodeMonitorStatus([0, b, 0xff, 0])).flatMap((s) => s.monitors.map((m) => m.name));
const noText = monitors.filter((m) => !HELP.monitors[m]);
check(monitors.length > 15 && !noText.length, `every self-test has a tooltip text (missing: ${noText.join(', ') || 'none'})`);

// ---- Live data ----------------------------------------------------------------------
const page = await subscribe();
check(await until(() => page.of('init').length), 'the page gets a first message');
check(page.of('init')[0]?.status.connected === false, 'not connected yet, and says so');

await elm.connect('sim:drive');
const seen = () => new Set(page.of('sample').flatMap((s) => Object.keys(s.v)));
check(await until(() => seen().size === 11), `all 11 sensors arrive once connected (got ${seen().size})`);
const untold = [...seen()].filter((n) => !HELP.sensors[n]?.text || !HELP.sensors[n]?.normal);
check(!untold.length, `every sensor has a tooltip text (missing: ${untold.join(', ') || 'none'})`);
check(await until(() => page.of('codes').length), 'fault codes are read');
check(page.of('codes')[0]?.codes?.[0] === 'P0171' && page.of('codes')[0]?.readiness?.mil_on === true, 'codes and check-engine light are right');
check(page.of('status').at(-1)?.vehicle === 'Test car', 'the car is shown');

// ---- Sharing the adapter with Claude's tools ------------------------------------------
const [codes, vin] = await Promise.all([elm.readDtcs(), elm.readVin()]);
check(codes[0] === 'P0171' && vin === 'WVWZZZ1KZ6W000001', 'Claude can read the car while the page is open');
await elm.clearDtcs();
const before = page.of('codes').length;
check((await fetch(at('/codes'), { method: 'POST' })).status === 202, '"Read again" is accepted');
check(await until(() => page.of('codes').length > before) && page.of('codes').at(-1).codes.length === 0, '"Read again" shows that the codes were cleared');

// ---- Reconnecting and closing ---------------------------------------------------------
const second = await subscribe();
check(await until(() => second.of('init').length) && second.of('init')[0].history.length > 0, 'a reloaded page gets the recent history');
second.close();

const resets = page.of('reset').length;
await elm.connect('sim');
check(await until(() => page.of('reset').length > resets), 'a new connection starts from zero');
const n = page.of('sample').length;
check(await until(() => page.of('sample').length > n), 'and readings continue');

// ---- The brand's own sensors ------------------------------------------------------------
const brand = () => page.of('brand').at(-1);
await elm.connect('sim:i20');
await until(() => page.of('sample').length > n + 3);
check(!brand(), 'no brand sensors while the model is not known');
vehicle = { make: 'Hyundai', model: 'i20', year: '2021' };
check(await until(() => brand()?.sensors.every((s) => s.value != null)), `they appear once the user has told which car it is (${brand()?.sensors.filter((s) => s.value != null).length} of ${brand()?.sensors.length})`);
check(brand()?.title === 'Hyundai i20' && brand().tested && brand().sensors.length === 11 && brand().sensors.every((s) => s.label && s.unit && s.text && s.normal), 'with label, unit and tooltip texts');
const late = await subscribe();
check(await until(() => late.of('init').length) && late.of('init')[0].brand?.sensors.length === 11, 'a reloaded page has them at once');
late.close();
vehicle = { make: 'Hyundai', model: 'i20', year: '2016' };
check(await until(() => brand()?.tested === false), 'another model year is marked as not tested');
vehicle = { make: 'Volkswagen', model: 'Golf' };
check(await until(() => brand() === null), 'they disappear for a car without a data file');
const m = page.of('sample').length;
check(await until(() => page.of('sample').length > m + 2), 'the standard readings go on');
vehicle = null;

await elm.disconnect();
check(await until(() => page.of('status').at(-1)?.connected === false), 'a disconnect is shown');

await elm.connect('sim');
await until(() => dash.history.length > 2);
page.close();
check(await until(() => dash.loop === null), 'polling stops when the page is closed');
const count = reads;
await sleep(700);
check(reads === count, 'the car is not read while no page is open');

// ---- Phone access -----------------------------------------------------------------------
const pc = await subscribe();
await until(() => pc.of('init').length);
check(pc.of('init')[0].phone?.on === false && dash.phoneUrl === null, 'phone access is off at first');
check((await fetch(at('/phone'), { method: 'POST' })).status === 204, 'it can be turned on from the page');
check(await until(() => pc.of('phone').at(-1)?.on), 'the page gets the QR code');
const shown = pc.of('phone').at(-1);
check(shown.url === dash.phoneUrl && shown.qr.startsWith('data:image/'), 'with the link');
const phoneUrl = new URL(dash.phoneUrl);
const phoneAt = (path) => `${phoneUrl.origin}${path}${phoneUrl.search}`;
check(phoneUrl.searchParams.get('token') !== dash.token, 'the phone link has its own token');
check((await fetch(phoneAt('/'))).status === 200, 'the link opens the page');
check(/ 400 /.test(await raw('127.0.0.1', phoneUrl.port, '//')), 'a malformed address gets 400 there too');
check((await fetch(`${phoneUrl.origin}/?token=${dash.token}`)).status === 403 && (await fetch(at('/', phoneUrl.searchParams.get('token')))).status === 403, 'the tokens are not interchangeable');
check((await fetch(phoneAt('/phone'), { method: 'POST' })).status === 404 && (await fetch(phoneAt('/phone'), { method: 'DELETE' })).status === 404, 'a phone cannot manage phone access');

const phone = await subscribe(phoneAt('/events'));
check(await until(() => phone.of('sample').length), 'the phone gets live data');
check(phone.of('init')[0].on_phone === true && !phone.events.some((e) => JSON.stringify(e).includes(dash.token) || e.event === 'phone') && !phone.of('init')[0].phone, 'the phone is not told about the computer\'s link');
check(await until(() => pc.of('phone').at(-1).viewers === 1), 'the page shows that a phone is watching');
check(await dash.enablePhone() === phoneUrl.href, 'turning it on twice keeps the link');
phone.close();
check(await until(() => pc.of('phone').at(-1).viewers === 0), 'and that it left');

await dash.enablePhone('8.8.8.8').then(() => check(false, 'refuses an address of another computer'), () => check(!!dash.phone, 'refuses an address of another computer'));
await fetch(at('/phone'), { method: 'DELETE' });
check(await fetch(phoneAt('/')).then(() => false, () => true), 'turned off, the link is dead');
check((await fetch(at('/'))).status === 200 && pc.of('phone').at(-1).on === false, 'and the page on the computer stays open');
check(await dash.enablePhone() !== phoneUrl.href, 'turned on again, there is a new link');
await dash.disablePhone();
networks = [];
const offline = await fetch(at('/phone'), { method: 'POST' });
check(offline.status === 500 && /same WiFi/.test(await offline.text()), 'without a network it says what to do');
pc.close();

const found = await lanAddresses({
  'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1', internal: false }],
  'Wi-Fi': [{ family: 'IPv6', address: 'fe80::1', internal: false }, { family: 'IPv4', address: '192.168.77.5', internal: false }],
  Modem: [{ family: 'IPv4', address: '8.8.8.8', internal: false }],
  Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
});
check(found.map((a) => a.address).join() === '192.168.77.5,172.20.0.1', 'offers local addresses only, virtual network cards last');
check(qrImage('x'.repeat(120)).length > 100, 'a long link fits in a QR code');

// ---- An adapter that drops replies --------------------------------------------------------
// Real adapters miss a reply now and then. That must not be taken for "not supported".
let drop = () => false; // which readings get no reply
elm.readPid = async (name) => (drop(name) ? { name, value: null, note: 'not supported by this car' } : readPid(name));
const flaky = await subscribe();
const rpmCount = () => flaky.of('sample').filter((s) => 'rpm' in s.v).length;
await until(() => rpmCount() > 2);
let dropped = 0;
drop = (name) => name === 'rpm' && dropped++ === 0;
await until(() => dropped > 0);
const rpmBefore = rpmCount();
check(await until(() => rpmCount() > rpmBefore, 1500), 'after one missed reply the sensor is read again at once');

drop = (name) => name === 'rpm'; // for longer: it did work before, so it's not unsupported
await sleep(1500);
check(!flaky.of('status').some((s) => s.unsupported.includes('rpm') || s.problem), 'a sensor that worked is never called unsupported');
const rpmGone = rpmCount();
drop = () => false;
check(await until(() => rpmCount() > rpmGone, 6500), 'and it comes back within seconds');
flaky.close();
await until(() => dash.loop === null);

await elm.connect('sim'); // a new connection: nothing has been read yet
drop = (name) => name === 'speed';
const without = await subscribe();
check(await until(() => without.of('status').at(-1)?.unsupported.includes('speed')), 'a sensor that never answers is called unsupported');
drop = () => false;
without.close();
await until(() => dash.loop === null);

// ---- A car that gives no live data ------------------------------------------------------
elm.readPid = async (name) => ({ name, value: null, note: 'not supported by this car' });
const silent = await subscribe();
check(await until(() => /ignition/.test(silent.of('status').at(-1)?.problem ?? '')), 'a silent car is reported');
elm.readPid = readPid;
check(await until(() => silent.of('status').at(-1)?.problem === null, 4000), 'and recovers when the ignition is turned on');
silent.close();

await elm.disconnect();
dash.close();
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall dashboard checks passed');
process.exitCode = failures ? 1 : 0;
