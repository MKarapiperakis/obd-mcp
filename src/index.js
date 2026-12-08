#!/usr/bin/env node
// (The line above lets Linux/macOS run this file directly as a command: ./src/index.js)

// =====================================================================================
// index.js: the MCP server. This is the part Claude talks to.
//
// MCP (Model Context Protocol) is a standard way for an AI app (Claude Desktop, Claude
// Code...) to use outside programs. The app starts this file as a child process and
// exchanges JSON messages with it over stdin/stdout ("stdio"):
//
//   Claude app  --stdin-->  this server   "call tool read_fault_codes with {}"
//   Claude app  <--stdout-- this server   "{ count: 1, codes: ['P0171'] }"
//
// Our job here is mainly to declare TOOLS. Each tool has:
//   - a name           e.g. "read_fault_codes"
//   - a description    plain English. Claude reads it to decide WHEN to call the tool,
//                      so it matters as much as the code.
//   - an inputSchema   which arguments it takes, checked by zod before our code runs
//   - a handler        the function that does the work (using the driver from step 4)
//
// The server also offers PROMPTS: ready-made workflows the user can pick, such as
// "Why is the check-engine light on?". They live in prompts.js and are registered at the
// bottom of this file.
//
// Because stdout carries the MCP messages, never console.log() in this file: it would
// corrupt the conversation. Use console.error(), which goes to stderr (the app's log).
//
// Safety: everything is read-only, except clear_fault_codes, which needs confirm: true.
// =====================================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Elm327 } from './elm327.js';
import { listSerialPorts } from './transports.js';
import { PIDS, DEFAULT_SNAPSHOT } from './pids.js';
import { registerPrompts } from './prompts.js';

// One driver for the whole server: there's one adapter, and every tool shares it.
const elm = new Elm327();

// Where drive logs are saved. Override with the OBD_MCP_LOG_DIR environment variable;
// default is a folder in your home directory (C:\Users\<you>\obd-mcp-logs on Windows).
const LOG_DIR = process.env.OBD_MCP_LOG_DIR || path.join(os.homedir(), 'obd-mcp-logs');

// The drive log that's currently recording, or null. Shape: { timer, file, samples, pids, startedAt, busy }
let logger = null;

// A log that stopped because the connection dropped, kept so that stop_logging can still
// return what was recorded and get_status can say why it stopped. Shape: logger + stoppedAt.
let interruptedLog = null;

// The connection dropped by itself (WiFi / Bluetooth lost, adapter unplugged). Stop the
// drive log: otherwise its timer would keep running, every reading would fail silently,
// and get_status would still show it as recording.
elm.on('lost', () => {
  const done = stopLogging();
  if (!done) return;
  interruptedLog = { ...done, stoppedAt: new Date().toISOString() };
  console.error('[obd-mcp] connection to the adapter lost; drive log stopped'); // stderr, never stdout
});

// -------------------------------------------------------------------------------------
// Small helpers for building tool results.
// MCP results are a list of "content" items. We always return one text item containing
// pretty-printed JSON, which Claude reads easily.
// -------------------------------------------------------------------------------------
const json = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

// isError: true tells Claude the tool failed, so it can explain or try something else
// (e.g. "Not connected" -> Claude calls connect first).
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });

// Wraps a handler so any thrown error becomes a fail() result instead of crashing the
// server. `args ?? {}` because tools without inputs may receive undefined.
const guard = (fn) => async (args) => {
  try { return await fn(args ?? {}); } catch (e) { return fail(`Error: ${e.message}`); }
};

// The names in a list that aren't sensors this server knows (typos such as "rmp").
const unknownSensors = (names) => names.filter((n) => !Elm327.pidFor(n));

// Read several sensors one after another and return them keyed by name:
//   { rpm: { value: 790, unit: 'rpm' }, oil_temp: { value: null, note: 'not supported...' } }
// An unknown name gets a note instead of failing the whole reading, so one typo doesn't
// cost Claude the other sensors.
async function snapshot(names) {
  const out = {};
  for (const n of names) {
    if (!Elm327.pidFor(n)) {
      out[n] = { value: null, note: 'unknown sensor name; call list_sensors for the valid names' };
      continue;
    }
    const r = await elm.readPid(n);
    out[r.name] = r.value === null ? { value: null, note: r.note } : { value: r.value, unit: r.unit };
  }
  return out;
}

// The server itself. The name and version are shown to the Claude app on startup.
const server = new McpServer({ name: 'obd-mcp', version: '0.1.0' });

// =====================================================================================
// Connection tools
// =====================================================================================

// Helps the user (and Claude) find out what to connect to. WiFi adapters aren't serial
// ports, so they can't be listed; the hints tell Claude the usual address instead.
server.registerTool('list_adapters', {
  description: 'List serial ports where an OBD-II adapter may be connected (USB cable or paired Bluetooth ELM327). WiFi adapters are not listed; connect to them with tcp://host:port.',
}, guard(async () => json({
  serial_ports: await listSerialPorts(),
  hints: {
    simulator: 'sim',
    wifi_elm327: 'tcp://192.168.0.10:35000',
    windows_bluetooth: 'COMx (the outgoing port of the paired adapter)',
    linux_bluetooth: '/dev/rfcomm0 (bind with: sudo rfcomm bind 0 <MAC>)',
  },
})));

// inputSchema uses zod: z.string() = must be text, .optional() = may be left out,
// .describe() = extra help text Claude sees for that argument.
// If Claude sends the wrong type, the SDK rejects the call before our handler runs.
server.registerTool('connect', {
  description: 'Connect to the OBD-II adapter. target is "sim" for the simulator, "tcp://host:port" for WiFi adapters, or a serial path like COM5 or /dev/rfcomm0. The car ignition should be ON.',
  inputSchema: {
    target: z.string(),
    baud_rate: z.number().int().optional().describe('Serial only. Most ELM327 clones use 38400; some use 9600 or 115200.'),
  },
}, guard(async ({ target, baud_rate }) =>
  // `...` spreads the info object's fields into this one: { connected, adapter, protocol, target }
  json({ connected: true, ...(await elm.connect(target, baud_rate)) })));

server.registerTool('disconnect', { description: 'Disconnect from the adapter.' },
  guard(async () => {
    stopLogging(); // can't keep logging without a connection
    await elm.disconnect();
    return json({ connected: false });
  }));

server.registerTool('get_status', { description: 'Connection status, adapter info, and whether logging is running.' },
  guard(async () => json({
    connected: elm.connected,
    ...elm.info,
    logging: logger ? { file: logger.file, samples: logger.samples.length, since: logger.startedAt } : false,
    // Present only after a log was stopped by a dropped connection (until stop_logging collects it).
    ...(interruptedLog && {
      logging_stopped: {
        reason: 'connection to the adapter lost',
        at: interruptedLog.stoppedAt,
        file: interruptedLog.file,
        samples: interruptedLog.samples.length,
      },
    }),
  })));

// =====================================================================================
// Reading tools
// =====================================================================================

// Lets Claude discover valid sensor names before calling read_live_data.
server.registerTool('list_sensors', { description: 'List the sensor names this server can read.' },
  guard(async () => json(Object.values(PIDS).map((p) => ({ name: p.name, unit: p.unit })))));

server.registerTool('read_live_data', {
  description: 'Read current sensor values from the engine ECU. Omit sensors for a standard snapshot (rpm, speed, temps, load, fuel trims, voltage, fuel level).',
  inputSchema: {
    sensors: z.array(z.string()).optional().describe('Sensor names from list_sensors, e.g. ["rpm","coolant_temp"]'),
  },
}, guard(async ({ sensors }) => json({
  at: new Date().toISOString(), // timestamp, so Claude can compare readings over time
  // `sensors?.length` is falsy for both "not given" and "empty list" -> use the default set
  data: await snapshot(sensors?.length ? sensors : DEFAULT_SNAPSHOT),
})));

// The description tells Claude to explain the codes. The server only returns "P0171";
// the meaning comes from Claude's own knowledge.
server.registerTool('read_fault_codes', {
  description: 'Read stored diagnostic trouble codes (DTCs, e.g. P0171). Explain each code to the user in plain language. To know whether the check-engine light is on, use read_readiness.',
}, guard(async () => {
  const codes = await elm.readDtcs();
  return json({ count: codes.length, codes });
}));

// Mode 01 PID 01: check-engine light, code count and readiness monitors (self-tests).
// Answers "is the light on?", "will it pass an emissions inspection?" and, for a used
// car, "were the codes cleared recently?" (everything incomplete = recently cleared).
server.registerTool('read_readiness', {
  description: 'Read whether the check-engine light (MIL) is on, how many codes are stored, and the emissions readiness monitors: self-tests the car runs while driving. Incomplete monitors mean the codes were cleared or the battery was disconnected recently; most emissions inspections reject a car with more than one incomplete.',
}, guard(async () => {
  const status = await elm.readMonitorStatus();
  if (!status) throw new Error('The car did not answer the readiness request (mode 01 PID 01).');
  return json(status);
}));

// The only tool that changes anything in the car, so it has two safety nets:
// 1. The description tells Claude to only use it when the user explicitly asks.
// 2. z.literal(true) means the call is rejected unless confirm is exactly `true`.
//    Claude can't call it "by accident" with no arguments.
server.registerTool('clear_fault_codes', {
  description: 'Clear stored fault codes and turn off the check-engine light. This also resets emissions readiness monitors. Only call after the user explicitly asks, and pass confirm: true. Engine should be OFF, ignition ON.',
  inputSchema: { confirm: z.literal(true) },
}, guard(async () => json({ cleared: await elm.clearDtcs() })));

// The VIN read is allowed to fail (some cars don't support it) without losing the voltage.
server.registerTool('read_vehicle_info', { description: 'Read the VIN and battery voltage at the OBD port.' },
  guard(async () => json({
    vin: await elm.readVin().catch(() => null),
    battery_voltage: await elm.batteryVoltage(),
  })));

// =====================================================================================
// Drive logging: record sensors every N seconds while you drive, review it parked.
//
// Format: JSONL ("JSON Lines") = one JSON object per line. Easy to append to while
// recording, and a crash only loses the last line, not the whole file:
//   {"t":"2026-12-06T10:00:00.000Z","rpm":790,"speed":0,...}
//   {"t":"2026-12-06T10:00:02.000Z","rpm":1850,"speed":32,...}
// =====================================================================================

// Stop the timer and return the finished log (or null if none was running).
function stopLogging() {
  if (!logger) return null;
  clearInterval(logger.timer);
  const done = logger;
  logger = null;
  return done;
}

server.registerTool('start_logging', {
  description: 'Record sensor values to a JSONL file at a fixed interval, for analysing a drive later.',
  inputSchema: {
    // Between 0.5 s and 60 s. Faster than 0.5 s and the adapter can't keep up.
    interval_seconds: z.number().min(0.5).max(60).default(2),
    sensors: z.array(z.string()).optional(),
  },
}, guard(async ({ interval_seconds = 2, sensors }) => {
  if (!elm.connected) throw new Error('Not connected.');
  const pids = sensors?.length ? sensors : DEFAULT_SNAPSHOT;
  // Check the names now. A typo would otherwise make every reading fail silently, and the
  // user would only find an empty log after the drive.
  const unknown = unknownSensors(pids);
  if (unknown.length) {
    throw new Error(`Unknown sensor name(s): ${unknown.join(', ')}. Call list_sensors for the valid names.`);
  }
  stopLogging(); // only one log at a time
  interruptedLog = null; // a new log replaces any interrupted one

  fs.mkdirSync(LOG_DIR, { recursive: true }); // create the folder if it doesn't exist
  const startedAt = new Date().toISOString();
  // File names can't contain ":" on Windows, so "10:00:00.000" becomes "10-00-00-000".
  const file = path.join(LOG_DIR, `drive-${startedAt.replace(/[:.]/g, '-')}.jsonl`);
  // `log` is THIS recording. The timer below uses `log`, never the global `logger`: if the
  // log is stopped and a new one started while a reading is in progress, that reading
  // must not end up in the new log.
  const log = { file, samples: [], pids, startedAt, busy: false };
  logger = log;

  // setInterval runs the function every interval_seconds * 1000 milliseconds.
  log.timer = setInterval(async () => {
    // If the previous snapshot is still running (slow adapter), skip this tick
    // instead of piling up requests.
    if (log.busy) return;
    log.busy = true;
    try {
      const data = await snapshot(pids);
      // Stopped while we were reading: stop_logging has already returned its summary,
      // so drop this reading rather than add it afterwards.
      if (logger !== log) return;
      // Flatten { rpm: { value: 790, unit: 'rpm' } } to { rpm: 790 } to keep the file small.
      const row = {
        t: new Date().toISOString(),
        ...Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.value])),
      };
      log.samples.push(row);                               // keep in memory for stop_logging's summary
      fs.appendFileSync(file, JSON.stringify(row) + '\n'); // and save to disk
    } catch {
      // A single failed read (bumpy connection) shouldn't end the whole recording.
    } finally {
      log.busy = false;
    }
  }, interval_seconds * 1000);

  return json({ logging: true, file, sensors: pids, interval_seconds });
}));

// Turn a list of samples into min/max/average per sensor, which is what Claude needs to
// spot problems ("coolant peaked at 112 °C") without reading thousands of rows.
function summarise(samples) {
  // The sensor names are the keys of the first sample, except "t" (the timestamp).
  const keys = Object.keys(samples[0] ?? {}).filter((k) => k !== 't');
  const stats = {};
  for (const k of keys) {
    // Ignore nulls (unsupported sensor or failed read).
    const vals = samples.map((s) => s[k]).filter((v) => typeof v === 'number');
    if (!vals.length) continue;
    stats[k] = {
      min: Math.min(...vals),
      max: Math.max(...vals),
      // reduce adds them all up; * 100 / 100 with Math.round keeps 2 decimals
      avg: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100,
    };
  }
  // .at(-1) = last item of the array
  return { samples: samples.length, from: samples[0]?.t, to: samples.at(-1)?.t, stats };
}

server.registerTool('stop_logging', { description: 'Stop recording and return min/max/avg for each sensor.' },
  guard(async () => {
    const done = stopLogging();
    if (done) return json({ file: done.file, ...summarise(done.samples) });

    // The log already stopped because the connection dropped: return what it recorded.
    if (interruptedLog) {
      const log = interruptedLog;
      interruptedLog = null;
      return json({
        file: log.file,
        note: `Logging stopped at ${log.stoppedAt} because the connection to the adapter was lost. The summary covers the drive up to then.`,
        ...summarise(log.samples),
      });
    }
    return json({ logging: false, note: 'No log was running.' });
  }));

// Works on any saved log, even from an earlier session, because it reads the file from disk.
server.registerTool('analyse_log', {
  description: 'Summarise a saved drive log (min/max/avg per sensor). file is a log file name (or path) in the drive-log folder; omit it to use the most recent log.',
  inputSchema: { file: z.string().optional() },
}, guard(async ({ file }) => {
  if (!file) {
    // The file names start with an ISO timestamp, so alphabetical order = time order
    // and the last one is the newest.
    const files = fs.existsSync(LOG_DIR) ? fs.readdirSync(LOG_DIR).filter((f) => f.endsWith('.jsonl')).sort() : [];
    if (!files.length) throw new Error(`No logs in ${LOG_DIR}`);
    file = path.join(LOG_DIR, files.at(-1));
  }
  // Only drive logs: a .jsonl file inside LOG_DIR. A bare name ("drive-....jsonl") is
  // looked up in LOG_DIR. Anything else is refused, so the tool can't be used to read
  // other files on the computer.
  file = path.resolve(LOG_DIR, file);
  const rel = path.relative(path.resolve(LOG_DIR), file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !file.endsWith('.jsonl')) {
    throw new Error(`Only drive logs (.jsonl files in ${LOG_DIR}) can be analysed.`);
  }
  // Read the file, split into lines, skip empty ones, and parse each line as JSON.
  // A line that isn't valid JSON (usually the last one, cut off by a crash while it was
  // being written) is skipped and counted, so the rest of the drive can still be used.
  let skipped = 0;
  const samples = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).flatMap((l) => {
    try {
      const row = JSON.parse(l);
      if (row && typeof row === 'object' && !Array.isArray(row)) return [row];
    } catch { /* counted below */ }
    skipped++;
    return [];
  });
  return json({ file, ...summarise(samples), ...(skipped && { skipped_lines: skipped }) });
}));

// =====================================================================================
// Startup
// =====================================================================================

// Optional auto-connect: set OBD_TARGET (e.g. "COM5" or "sim") in the Claude app's config,
// and the server connects on its own at startup, so Claude doesn't have to call connect.
// Not awaited: the server starts answering Claude right away while the adapter warms up.
if (process.env.OBD_TARGET) {
  elm.connect(process.env.OBD_TARGET, Number(process.env.OBD_BAUD) || undefined)
    .catch((e) => console.error(`[obd-mcp] auto-connect failed: ${e.message}`));
}

// The ready-made workflows from prompts.js (check_engine, health_check...).
registerPrompts(server);

// Start listening for MCP messages on stdin. From here on the Claude app is in charge.
server.connect(new StdioServerTransport()).then(() => console.error('[obd-mcp] ready on stdio'));
