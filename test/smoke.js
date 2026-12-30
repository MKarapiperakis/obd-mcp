// =====================================================================================
// smoke.js: end-to-end test. Starts the MCP server the same way Claude does and calls
// every tool against the simulator, checking the important results. It also checks the
// ready-made workflows (prompts).
//
//   npm test                              -> tests the source (node src/index.js)
//   node test/smoke.js dist/obd-mcp.exe   -> tests the built executable (step 7)
//
// "Smoke test" = turn it on and see if smoke comes out. It doesn't test every detail;
// it proves all the layers work together:
//
//   this test (acting as Claude)
//     -> index.js (MCP tools, step 5)
//       -> elm327.js (driver, step 4)
//         -> transports.js (simulator transport, step 3)
//           -> simulator.js (fake car, step 2)
//         <- pids.js decodes the replies (step 1)
//
// No car or adapter is needed. Exit code 0 = passed, 1 = something failed (that's what
// CI systems and `npm test` look at).
// =====================================================================================

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Simulator } from '../src/simulator.js';

// Optional first argument: path to a built executable. Without it, run the source.
const exe = process.argv[2];

// A new, empty folder for the car history of this run; deleted at the end.
const historyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obd-mcp-test-history-'));

// Start the server as a child process and talk MCP over its stdin/stdout, which is
// exactly what Claude Desktop / Claude Code do.
const transport = new StdioClientTransport({
  command: exe ? path.resolve(exe) : process.execPath, // process.execPath = the node.exe running this test
  args: exe ? [] : ['src/index.js'],
  env: {
    ...process.env,
    // Write test logs to the temp folder, not your real ~/obd-mcp-logs.
    OBD_MCP_LOG_DIR: path.join(os.tmpdir(), 'obd-mcp-test-logs'),
    OBD_TARGET: '', // ignore any auto-connect setting you might have; the test connects itself
    OBD_VEHICLE: '', // and any car setting: the test sets the car itself
    OBD_MCP_REPORT_DIR: path.join(os.tmpdir(), 'obd-mcp-test-reports'),
    OBD_MCP_HISTORY_DIR: historyDir, // never your real car history
  },
});
const client = new Client({ name: 'smoke-test', version: '1' });
await client.connect(transport);

// The server tells every client up front that it is read-only (safety.js).
check(/READ-ONLY/.test(client.getInstructions() ?? '') && /Never recommend/.test(client.getInstructions() ?? ''),
  'server instructions should state the read-only rules');

let failures = 0;

// Record a failed check without stopping, so one run shows every problem at once.
function check(ok, message) {
  if (!ok) {
    failures++;
    console.log(`   FAIL: ${message}`);
  }
}

// Call a tool, print its result, and check that it succeeded (or failed, if we expect it to).
// Returns the parsed JSON so the caller can check the content.
async function call(name, args = {}, { expectError = false } = {}) {
  let result;
  try {
    result = await client.callTool({ name, arguments: args });
  } catch (e) {
    // Input-validation failures (wrong arguments) can arrive as an exception instead of a
    // result with isError, depending on the SDK version. Treat both the same way.
    result = { isError: true, content: [{ type: 'text', text: e.message }] };
  }
  const text = result.content[0].text;
  console.log(`\n== ${name} ${JSON.stringify(args)}${result.isError ? ' (error)' : ''}\n${text}`);
  check(!!result.isError === expectError,
    expectError ? `${name} should have failed` : `${name} failed unexpectedly`);
  try { return JSON.parse(text); } catch { return null; } // error messages are plain text
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. The server lists all its tools ----------------------------------------------
const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => t.name).join(', '));
check(tools.length === 25, `expected 25 tools, got ${tools.length}`);

// ...and its ready-made workflows (prompts.js). Fetch one to check it builds a message
// that includes the argument we pass.
const { prompts } = await client.listPrompts();
console.log('prompts:', prompts.map((p) => p.name).join(', '));
check(prompts.length === 18, `expected 18 prompts, got ${prompts.length}`);
const prompt = await client.getPrompt({ name: 'check_engine', arguments: { details: 'rough idle when cold' } });
const promptText = prompt.messages[0]?.content?.text ?? '';
check(promptText.includes('rough idle when cold') && promptText.includes('read_fault_codes'),
  'check_engine prompt should include the details and the tools to call');
check(promptText.includes('set_vehicle') && promptText.includes('optional'),
  'without a car, the prompt should ask for it once, as optional');
const carPrompt = await client.getPrompt({ name: 'health_check', arguments: { vehicle: '2015 VW Golf 1.4 TSI' } });
const carText = carPrompt.messages[0]?.content?.text ?? '';
check(carText.includes('2015 VW Golf 1.4 TSI') && !carText.includes('ask me once'),
  'with a car given, the prompt should use it and not ask for it');
const reportPrompt = await client.getPrompt({ name: 'export_report', arguments: { file_name: 'golf-report' } });
const reportText = reportPrompt.messages[0]?.content?.text ?? '';
check(reportText.includes('save_report') && reportText.includes('golf-report') && reportText.includes('Questions and answers'),
  'export_report prompt should ask for the Q&A and call save_report with the file name');
const mileagePrompt = await client.getPrompt({ name: 'mileage_check', arguments: { dashboard: '98500 km' } });
const mileageText = mileagePrompt.messages[0]?.content?.text ?? '';
check(mileageText.includes('98500 km') && mileageText.includes('engine_run_time_total') && !mileageText.includes('Ask me to read the odometer'),
  'mileage_check prompt should use the dashboard reading given and read the lifetime counters');

// ---- 2. Reading before connecting must fail with a helpful message --------------------
await call('read_live_data', {}, { expectError: true });

// ---- 3. Connect to the simulator ---------------------------------------------------
const conn = await call('connect', { target: 'sim' });
check(conn?.adapter?.includes('ELM327'), 'adapter version missing');
check(conn?.vehicle === null && /optional/i.test(conn?.vehicle_hint ?? ''), 'connect should say the car is unknown, with a hint to ask');

// ---- 3b. The car model (optional) ---------------------------------------------------
await call('set_vehicle', {}, { expectError: true }); // nothing given
await call('set_vehicle', { make: 'Volkswagen', model: 'Golf', year: '2015', engine: '1.4 TSI', fuel: 'petrol' });
const withCar = await call('get_status');
check(withCar?.vehicle?.model === 'Golf' && withCar?.vehicle?.source === 'user' && !withCar?.vehicle_hint,
  'get_status should report the car once set_vehicle was called');

// ---- 4. Live data -------------------------------------------------------------------
const live = await call('read_live_data');
const rpm = live?.data?.rpm?.value;
check(rpm > 600 && rpm < 1000, `idle rpm should be 600-1000, got ${rpm}`);

// oil_temp isn't supported by the simulator: it must come back as null with a note,
// not as an error, so Claude can say "your car doesn't report that".
const some = await call('read_live_data', { sensors: ['rpm', 'oil_temp'] });
check(some?.data?.oil_temp?.value === null, 'oil_temp should be null (unsupported)');

// read_all_sensors: every reported sensor with a value, the rest listed as not supported.
const all = await call('read_all_sensors');
check(all?.readings?.rpm?.value > 0 && all?.readings?.coolant_temp?.unit === '°C'
  && all?.not_supported?.includes('oil_temp') && !('oil_temp' in (all?.readings ?? {}))
  && Object.values(all?.readings ?? {}).every((r) => r.value !== null),
  'read_all_sensors should split reported sensors from unsupported ones');

// read_module_codes: the simulator is a VW (set_vehicle above): ABS and airbag codes,
// with the state of each, and the engine still answers normal OBD requests afterwards.
const mods = await call('read_module_codes');
const abs = mods?.modules?.find((m) => m.address === '713/77D');
const airbag = mods?.modules?.find((m) => m.address === '715/77F');
check(/Volkswagen/.test(mods?.make?.profile ?? '') && abs?.codes?.[0]?.code === 'C0035-1C' && abs.codes[0].active_now
  && abs.codes[0].warning_light && airbag?.codes?.[0]?.code === 'B0001-13' && !airbag.codes[0].active_now,
  'read_module_codes should read ABS and airbag codes with their state');
check(mods?.refused?.some((m) => m.address === '7E2/7EA') && mods?.no_answer?.some((m) => m.includes('712/77C')),
  'modules that refuse or do not answer are listed separately');
const summary = await call('read_module_summary');
const sumAirbag = summary?.modules?.find((m) => m.address === '715/77F');
check(sumAirbag?.fault_codes === 1 && sumAirbag?.percent_not_run === 67 && !sumAirbag.supported_list,
  'read_module_summary gives counts and the share of tests not run, without the full lists');
const oneModule = await call('read_module_summary', { module: '715' });
check(oneModule?.modules?.length === 1 && oneModule.modules[0].supported_list?.length === 30
  && oneModule.modules[0].supported_list[0].status === 'stored fault', 'with module, it lists every code that module supports');
await call('read_module_summary', { module: '7A3' }, { expectError: true });
const vins = await call('read_module_vins');
const vinStatus = Object.fromEntries((vins?.modules ?? []).map((m) => [m.address, m.status]));
check(vins?.car_vin?.vin === 'WVWZZZ1KZ6W000001' && vinStatus['7E0/7E8'] === 'matches' && vinStatus['715/77F'] === 'different'
  && vinStatus['714/77E'] === 'blank' && vins?.summary?.different === 1 && vins?.no_vin_stored?.some((m) => m.address === '7E1/7E9'),
  'read_module_vins compares each module\'s VIN with the car\'s');

// Brand sensors: the car here is a VW Golf, which has none. Not an error.
const noBrand = await call('read_brand_sensors');
check(noBrand?.available === false && /Hyundai i20/.test(noBrand?.reason ?? ''), 'read_brand_sensors says which cars are supported');

// The same tools on an older car (sim:kia) whose modules only speak KWP2000.
await call('connect', { target: 'sim:kia' });
await call('set_vehicle', { make: 'Kia', model: 'Ceed', year: '2013' });
const kiaCodes = await call('read_module_codes');
const kiaAirbag = kiaCodes?.modules?.find((m) => m.address === '7D2/7DA');
check(/Hyundai/.test(kiaCodes?.make?.profile ?? '') && kiaAirbag?.protocol === 'KWP2000' && kiaAirbag.codes?.[0]?.code === 'B1620',
  'read_module_codes falls back to KWP2000 on the Kia');
const kiaSum = await call('read_module_summary');
check(kiaSum?.modules?.find((m) => m.address === '7D2/7DA')?.fault_codes === 1, 'read_module_summary counts KWP2000 codes');
const kiaVins = await call('read_module_vins');
check(kiaVins?.summary?.matches >= 4 && kiaVins?.summary?.different === 0 && kiaVins.modules.every((m) => m.protocol === 'KWP2000'),
  'read_module_vins reads KWP2000 modules on the Kia');
// A 2021 Hyundai i20: brand sensors, and what it says when the car doesn't match.
await call('connect', { target: 'sim:i20' });
const mismatch = await call('read_brand_sensors'); // still set to the Kia Ceed
check(mismatch?.available === false && !!mismatch?.reason, 'read_brand_sensors reads nothing for a car it has no file for');
await call('set_vehicle', { make: 'Hyundai', model: 'i20', year: '2021' });
const i20 = await call('read_brand_sensors');
check(i20?.tested === true && i20?.readings?.odometer?.value === 98450 && i20?.readings?.tyre_pressure_front_right?.value === 1.82
  && Object.keys(i20?.readings ?? {}).length === 11 && /CC BY-SA/.test(i20?.source ?? ''), 'read_brand_sensors reads the i20');
await call('connect', { target: 'sim' });
await call('set_vehicle', { make: 'Volkswagen', model: 'Golf', year: '2015', engine: '1.4 TSI', fuel: 'petrol' });
const afterModules = await call('read_live_data', { sensors: ['rpm'] });
check(afterModules?.data?.rpm?.value > 0, 'OBD reads go to the engine again after reading modules');

// A misspelled name gets a note; the other sensors are still read.
const typo = await call('read_live_data', { sensors: ['rpm', 'rmp'] });
check(typo?.data?.rpm?.value > 0 && /unknown sensor/.test(typo?.data?.rmp?.note ?? ''),
  'a misspelled sensor should get a note without losing the others');

// The counters the mileage check compares: the simulator's ECU odometer and engine hours
// (98,450 km in 2,140 h = 46 km/h on average), and its "since codes cleared" counters.
const mileage = await call('read_live_data', { sensors: ['odometer', 'engine_run_time_total', 'distance_since_codes_cleared', 'time_since_codes_cleared'] });
check(mileage?.data?.odometer?.value === 98450.3 && mileage?.data?.engine_run_time_total?.value >= 2140
  && mileage?.data?.distance_since_codes_cleared?.value === 4210 && mileage?.data?.time_since_codes_cleared?.value === 5520,
  'mileage counters should be read through the server');

// ---- 5. Fault codes and vehicle info -------------------------------------------------
const dtcs = await call('read_fault_codes');
check(dtcs?.codes?.includes('P0171'), 'expected the simulator\'s P0171 code');

check(dtcs?.pending_codes?.join() === 'P0101' && dtcs?.permanent_codes?.join() === 'P0171', 'pending and permanent codes are listed apart');
const frame = await call('read_freeze_frame');
check(frame?.available && frame.code === 'P0171' && frame.readings?.speed?.value === 64 && frame.readings?.rpm?.value === 2350, 'the freeze frame shows when the fault happened');
check(!('history' in (dtcs ?? {})), 'without a saved history, the codes come without one');

// ---- 5b. The car's history (test/history.js tests it in depth) -------------------------
await call('save_event', { car: 'golf', codes: ['P0171'] }, { expectError: true }); // no confirm
await call('save_event', { confirm: true, codes: ['P0171'] }, { expectError: true }); // first time: needs a nickname
const event = await call('save_event', { confirm: true, car: 'my Golf', codes: ['p0171'], readings: 'before the repair: long-term fuel trim +9.4 %',
  likely_cause: 'dirty air flow sensor', repair: 'cleaned it, car WVWZZZ1KZ6W000001', status: 'fixed', codes_cleared: false });
check(event?.saved?.car === 'Golf' && event.saved.simulator === true && event.saved.codes[0] === 'P0171' && /Volkswagen Golf/.test(event.saved.model ?? ''), 'save_event keeps the event');
const historyFiles = fs.readdirSync(historyDir);
check(historyFiles.length === 1 && !fs.readFileSync(path.join(historyDir, historyFiles[0]), 'utf8').includes('WVWZZZ1KZ6W000001'), 'the VIN is never written to the history');
const seenAgain = await call('read_fault_codes');
check(seenAgain?.codes?.includes('P0171') && seenAgain?.history?.car === 'Golf' && seenAgain.history.same_codes_before?.[0]?.repair?.startsWith('cleaned it'),
  'read_fault_codes reports that the code was there before');
const modsAgain = await call('read_module_codes');
check(Array.isArray(modsAgain?.history?.same_codes_before), 'read_module_codes looks in the history too');
const cameBack = await call('save_event', { confirm: true, id: event?.saved?.id, status: 'came_back' });
check(cameBack?.updated?.status === 'came_back' && cameBack.updated.status_history?.length === 2 && cameBack.updated.repair, 'an update changes one field and keeps the rest');
await call('connect', { target: 'sim:kia' });
const kiaHistory = await call('read_fault_codes');
check(!('history' in (kiaHistory ?? {})), 'another car does not get this car\'s history');
await call('save_event', { confirm: true, car: 'golf', codes: ['P0300'] }, { expectError: true }); // nickname of another car
await call('disconnect');
const offline = await call('read_history');
check(offline?.saved_cars?.length === 1 && offline.saved_cars[0].car === 'Golf', 'without a car, read_history lists the saved cars');
const byName = await call('read_history', { car: 'the golf', code: 'P0171' });
check(byName?.events?.length === 1, 'the history can be read by nickname, without an adapter');
await call('save_event', { confirm: true, car: 'old kia', codes: ['P0171'] }); // not connected: by nickname only
await call('connect', { target: 'sim:kia' });
const unlinked = await call('read_fault_codes');
check(/old kia/.test(unlinked?.history?.note ?? '') && !unlinked.history.same_codes_before, 'a car saved by nickname only is offered, not assumed');
await call('save_event', { confirm: true, car: 'old kia' });
const linked = await call('read_fault_codes');
check(linked?.history?.car === 'old kia', 'once linked, the car is recognised');
await call('delete_history', { confirm: true, car: 'old kia' });
await call('disconnect');
await call('delete_history', { car: 'golf' }, { expectError: true }); // no confirm
await call('delete_history', { confirm: true, ids: ['../../x'] }, { expectError: true });
const gone = await call('delete_history', { confirm: true, car: 'golf' });
check(gone?.deleted?.length === 1 && fs.readdirSync(historyDir).length === 0, 'delete_history deletes the files');
await call('connect', { target: 'sim' });

// The simulator's light is on with 1 code; all self-tests done except the evap system.
const ready = await call('read_readiness');
check(ready?.mil_on === true && ready?.dtc_count === 1, 'readiness: light should be on with 1 code');
check(ready?.incomplete?.length === 1, 'readiness: exactly one monitor should be incomplete');

const info = await call('read_vehicle_info');
check(info?.vin?.length === 17, 'VIN should be 17 characters');

// ---- 6. Drive logging: record ~2.5 s at 0.5 s intervals, then summarise -----------
await call('start_logging', { interval_seconds: 0.5 });
await sleep(2600);
const log = await call('stop_logging');
check(log?.samples >= 3, `expected at least 3 samples, got ${log?.samples}`);
check(log?.stats?.rpm?.min > 0, 'log summary should include rpm stats');

const fromDisk = await call('analyse_log'); // reads the same log back from disk
check(fromDisk?.samples === log?.samples, 'analyse_log should read back the same number of samples');

// A misspelled sensor must be refused at the start, not produce an empty log.
await call('start_logging', { sensors: ['rpm', 'rmp'] }, { expectError: true });
check((await call('get_status'))?.logging === false, 'a refused start_logging should not leave a log running');

// Stop a log while a reading is in progress, then start another right away. The reading
// in progress must not end up in the new log. The new log reads only speed, every 60 s,
// so it has no samples of its own yet.
await call('start_logging', { interval_seconds: 0.5, sensors: ['rpm', 'speed', 'coolant_temp', 'fuel_level', 'engine_load'] });
await sleep(560); // the first reading (5 sensors) has started
await call('stop_logging');
await call('start_logging', { interval_seconds: 60, sensors: ['speed'] });
await sleep(300);
const fresh = await call('stop_logging');
check(fresh?.samples === 0, `the new log should be empty, got ${fresh?.samples} sample(s)`);

// A log whose last line was cut off (crash while writing) is still analysed.
const logDir = path.join(os.tmpdir(), 'obd-mcp-test-logs');
const cut = path.join(logDir, 'cut-off-test.jsonl');
fs.writeFileSync(cut, '{"t":"a","rpm":800}\n{"t":"b","rpm":900}\n{"t":"c","rp');
const cutLog = await call('analyse_log', { file: 'cut-off-test.jsonl' }); // a bare name is looked up in the log folder
check(cutLog?.samples === 2 && cutLog?.skipped_lines === 1 && cutLog?.stats?.rpm?.max === 900,
  'a cut-off last line should be skipped and counted, not fail the analysis');
fs.rmSync(cut);

// analyse_log only reads drive logs, not other files on the computer.
// The outside file is a valid log, so only the folder check can refuse it.
const outside = path.join(logDir, '..', 'obd-mcp-outside-test.jsonl');
fs.writeFileSync(outside, '{"t":"a","rpm":800}\n');
await call('analyse_log', { file: outside }, { expectError: true });
await call('analyse_log', { file: '../obd-mcp-outside-test.jsonl' }, { expectError: true });
fs.rmSync(outside);
await call('analyse_log', { file: path.resolve('package.json') }, { expectError: true });

// ---- 7. Clearing codes: the safeguard, then the real thing --------------------------
// Without confirm: true, the call must be rejected before it reaches the car.
await call('clear_fault_codes', {}, { expectError: true });
const cleared = await call('clear_fault_codes', { confirm: true });
check(cleared?.cleared === true, 'clear should report success');
const after = await call('read_fault_codes');
check(after?.count === 0 && after?.pending_codes?.length === 0, 'no codes should remain after clearing');
check(after?.permanent_codes?.join() === 'P0171', 'except the permanent ones');
const noFrame = await call('read_freeze_frame');
check(noFrame?.available === false && !!noFrame.note, 'clearing erases the freeze frame: not an error, but a clear answer');
// Clearing resets the self-tests, like on a real car: light off, every monitor incomplete.
const readyAfter = await call('read_readiness');
check(readyAfter?.mil_on === false && readyAfter?.incomplete?.length === readyAfter?.monitors?.length,
  'after clearing, the light should be off and every monitor incomplete');

// ---- 8. Disconnect ------------------------------------------------------------------
await call('disconnect');

// ---- 8b. Export a PDF report of the session (after disconnecting: still has the adapter) --
const reportDir = path.join(os.tmpdir(), 'obd-mcp-test-reports');
const reportBody = {
  summary: 'The engine runs **lean** (P0171). Safe to drive; get it checked soon.',
  qa: [
    { question: 'Why is the check-engine light on?', answer: 'Code **P0171**, system too lean (bank 1). Long-term fuel trim +9.4 %.' },
    { question: 'Is the battery OK?', answer: '14.1 V running: the alternator is charging.' },
  ],
  findings: [
    { finding: 'Lean mixture', evidence: 'P0171, LTFT +9.4 %', status: 'watch', urgency: 'get it checked soon' },
    { finding: 'Charging', evidence: '14.1 V running', status: 'ok', urgency: 'none' },
  ],
  actions: ['Fault code P0171 cleared after confirmation.'],
  next_steps: ['Listen for a vacuum hiss at idle.', 'Clean the MAF sensor.'],
};
// A file name with a folder part must stay inside the report folder.
const saved = await call('save_report', { ...reportBody, file_name: '../escape-test.md' });
check(saved?.file === path.join(reportDir, 'escape-test.pdf'), `report should be saved as escape-test.pdf in the report folder, got ${saved?.file}`);
check(saved?.readings_included > 5 && saved?.pages >= 2, 'the report should include the readings of the session, on extra pages');
const pdf = saved?.file && fs.existsSync(saved.file) ? fs.readFileSync(saved.file) : Buffer.alloc(0);
check(pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 5000, 'the report should be a PDF file');
if (process.platform === 'win32') check(!/Helvetica/.test(saved?.font ?? ''), `on Windows a system font should be embedded, got ${saved?.font}`);
const short = await call('save_report', { ...reportBody, file_name: 'short-test', include_readings: false });
check(short?.readings_included === 0 && short?.pages === 1, 'include_readings: false should leave out the appendix');
check(fs.readFileSync(short.file, 'latin1').includes('/Lang (en)'), 'a report without a language should be marked English');

// The report follows the user's language: Claude passes the language and the translated
// fixed texts (here German). The language is recorded in the PDF.
const german = await call('save_report', {
  ...reportBody, file_name: 'german-test', include_readings: false, language: 'de',
  labels: { title: 'Fahrzeug-Diagnosebericht', summary: 'Zusammenfassung', qa: 'Fragen und Antworten', page_of: 'Seite {n} von {total}' },
});
check(german?.pages === 1 && fs.readFileSync(german.file, 'latin1').includes('/Lang (de)'), 'a German report should be marked as German');
await call('save_report', { ...reportBody, language: 'not a language' }, { expectError: true });
await call('save_report', { qa: [] }, { expectError: true }); // the summary is required
fs.rmSync(reportDir, { recursive: true, force: true });
// ---- 9. A WiFi adapter that drops while a drive log is running -----------------------
// A fake WiFi adapter on a local TCP port, answering through the simulator. The server
// connects with tcp://, starts a log, then the "adapter" hangs up. The log must stop,
// get_status must say why, and stop_logging must still return what was recorded.
const sockets = [];
const wifi = net.createServer((sock) => {
  sockets.push(sock);
  const sim = new Simulator();
  let input = '';
  sock.on('data', (d) => {
    input += d.toString('latin1');
    let end;
    while ((end = input.indexOf('\r')) !== -1) {
      const cmd = input.slice(0, end).trim();
      input = input.slice(end + 1);
      sock.write(`${sim.handle(cmd)}\r\r>`, 'latin1');
    }
  });
  sock.on('error', () => {});
});
await new Promise((r) => wifi.listen(0, '127.0.0.1', r));
const port = wifi.address().port;

await call('connect', { target: `tcp://127.0.0.1:${port}` });
await call('start_logging', { interval_seconds: 0.5 });
await sleep(1600);
sockets.forEach((s) => s.destroy()); // the adapter hangs up
await sleep(300);

const status = await call('get_status');
check(status?.connected === false, 'after the drop, get_status should say not connected');
check(status?.logging === false && status?.logging_stopped?.reason?.includes('lost'),
  'after the drop, the log should be stopped, with the reason');
const dropped = await call('stop_logging');
check(dropped?.samples >= 2 && /lost/.test(dropped?.note ?? ''),
  'stop_logging should return the samples recorded before the drop, with a note');
const statusAfter = await call('get_status');
check(!statusAfter?.logging_stopped, 'once collected, the interrupted log is no longer reported');
wifi.close();

// ---- The live dashboard (test/dashboard.js tests it in depth) -------------------------
const dash = await call('open_dashboard', { open_browser: false });
check(dash?.browser_opened === false && (await fetch(dash.url)).status === 200, 'open_dashboard should serve the page');

const serverPid = transport.pid;
await client.close(); // also stops the server process
let running = true;
try { process.kill(serverPid, 0); } catch { running = false; } // signal 0 = only check that it exists
check(!running, 'the server should exit with the client, also with the dashboard started');

fs.rmSync(historyDir, { recursive: true, force: true });

// ---- Result -------------------------------------------------------------------------
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
