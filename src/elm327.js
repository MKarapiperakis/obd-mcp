// =====================================================================================
// elm327.js: the driver. It understands the ELM327's conversation rules and turns them
// into simple calls:
//
//   await elm.connect('sim')        -> resets and configures the adapter
//   await elm.readPid('rpm')        -> { name: 'rpm', value: 828, unit: 'rpm' }
//   await elm.readDtcs()            -> ['P0171']
//
// How it fits with the earlier steps:
//
//   elm327.js (this file)  - what to send, when a reply is complete, what it means
//        |  uses
//   transports.js (step 3) - moves raw text over serial / TCP / simulator
//   pids.js (step 1)       - turns data bytes into values and fault codes
//
// The three rules of talking to an ELM327:
//   1. Send a command ending with "\r".
//   2. The reply may arrive in several pieces. It's complete when you see ">"
//      (the prompt: "ready for the next command").
//   3. Only ONE command at a time. Sending a second one before the ">" confuses it.
// =====================================================================================

import { EventEmitter } from 'node:events';
import { openTransport } from './transports.js';
import { PIDS, PID_BY_NAME, FREEZE_FRAME_PIDS, decodeDtcBytes, decodeMonitorStatus } from './pids.js';
import { checkRequest } from './safety.js';
import {
  decodeUdsDtcs, decodeDtcCount, summariseSupported, decodeKwpDtcs, decodeModuleVin, NEGATIVE_REPLIES, FAULT_MASK_HEX,
  KWP_DTC_REQUESTS, VIN_REQUESTS,
} from './modules.js';

// After a command times out, how long the next command waits for the adapter's late ">"
// before going ahead anyway. See #drainLateReply().
const LATE_REPLY_GRACE_MS = 2000;

// Elm327 is an EventEmitter so it can tell the server about one event:
//   'lost'  the connection dropped by itself (not after disconnect()). index.js uses it to
//           stop a running drive log instead of letting it fail silently every few seconds.
export class Elm327 extends EventEmitter {
  // `open` is the function that opens a transport. It's only replaced in tests
  // (test/driver.js), which pass a fake adapter instead of a real one.
  constructor({ open = openTransport } = {}) {
    super(); // sets up the EventEmitter part
    this.open = open;
    this.transport = null;  // the open connection from step 3 (null = not connected)
    this.target = null;     // what we connected to: "sim", "COM5", "tcp://..."

    // A chain of promises that makes commands wait their turn (rule 3). See send().
    this.queue = Promise.resolve();
    // The same idea for connect(): a second connect waits until the first has finished.
    this.connecting = Promise.resolve();

    this.buffer = '';       // text received so far that isn't a complete reply yet
    this.pending = null;    // the command currently waiting for its reply: { resolve, reject, timer }
    this.lateReply = null;  // set after a timeout: a promise that settles once the late ">" is gone
    this.info = {};         // adapter version + protocol, filled in by connect()
  }

  // A "getter": used as elm.connected (no parentheses). True when a transport is open.
  // `!!x` turns any value into a plain true/false.
  get connected() { return !!this.transport; }

  // -----------------------------------------------------------------------------------
  // Open the connection and prepare the adapter for use.
  //
  // Connect calls run one after the other. Two can overlap for real: with OBD_TARGET set,
  // the server connects by itself at startup, and Claude may call connect during that
  // time. If the second call closed the connection the first was still setting up, both
  // would fail. Instead the second waits, then reconnects as asked.
  // -----------------------------------------------------------------------------------
  connect(target, baudRate) {
    const attempt = this.connecting.then(() => this.#connect(target, baudRate));
    this.connecting = attempt.catch(() => {}); // a failed attempt mustn't block the next one
    return attempt;
  }

  async #connect(target, baudRate) {
    if (this.transport) await this.disconnect(); // reconnecting: close the old one first

    const t = await this.open(target, baudRate);
    this.transport = t;
    this.target = target;
    this.info = {};

    // Each handler first checks `this.transport === t`: after a reconnect, the OLD
    // connection may still deliver a last event, and it mustn't disturb the new one.
    //
    // Every piece of incoming text goes to #onData, which looks for the ">".
    t.on('data', (chunk) => { if (this.transport === t) this.#onData(chunk); });
    // A transport error (cable unplugged...) fails the command that's waiting.
    t.on('error', (e) => { if (this.transport === t) this.#failPending(e); });
    // The connection closed by itself (WiFi or Bluetooth dropped, adapter unplugged).
    // Without this, we'd think we're still connected and every command would just time out.
    t.on('close', () => {
      if (this.transport !== t) return;
      this.#reset(new Error('Connection to the adapter was lost. Call connect again.'));
      this.emit('lost', target); // tell the server (see the note above the class)
    });

    // If the setup below fails (usually: the port opened but the adapter doesn't answer,
    // e.g. wrong baud rate), close the connection again. Otherwise get_status would say
    // "connected" for an adapter that never answered.
    try {
      return await this.#setup(target);
    } catch (e) {
      // Close only the connection THIS call opened. If disconnect() was called meanwhile,
      // it's already closed, and this.transport may even be a newer connection.
      if (this.transport !== t) throw new Error(`Connecting to ${target} was interrupted by a disconnect.`);
      await this.disconnect();
      throw new Error(`The adapter on ${target} did not respond correctly (${e.message}). ` +
        'Check that it is plugged in and the ignition is on; for a serial adapter, try another baud rate.');
    }
  }

  // Reset the adapter and configure it. Only called by connect().
  async #setup(target) {
    // ATZ = full reset. It prints the adapter's version ("ELM327 v1.5"). Slow on real
    // hardware, so we allow 5 s instead of the default 3 s.
    const version = await this.send('ATZ', 5000);

    // Configure the adapter so its replies are easy to parse:
    //   ATE0  echo off      - otherwise it repeats our command back before the answer
    //   ATL0  linefeeds off - lines end with "\r" only, not "\r\n"
    //   ATS1  spaces on     - "41 0C 0C F2" instead of "410C0CF2"
    //   ATH0  headers off   - hide the CAN address bytes in front of each reply
    //   ATSP0 protocol auto - let the adapter work out which OBD protocol the car speaks
    for (const c of ['ATE0', 'ATL0', 'ATS1', 'ATH0', 'ATSP0']) await this.send(c);

    // The first real request makes the adapter try each protocol until the car answers
    // ("SEARCHING..."). That can take 10+ seconds on cheap clones, so do it now with a long
    // timeout instead of letting the user's first request time out. Errors are ignored
    // (.catch(() => {})): with the ignition off this fails, but the connection itself is fine.
    await this.send('0100', 15000).catch(() => {});

    // ATDPN = "which protocol did you pick?" e.g. "A6" = auto, CAN 11-bit 500 kbaud.
    const protocol = await this.send('ATDPN').catch(() => 'unknown');

    // Tidy the version text (collapse line breaks and spaces) and remember it all.
    this.info = { adapter: version.replace(/\s+/g, ' ').trim(), protocol, target };
    return this.info;
  }

  async disconnect() {
    const t = this.transport;
    this.#reset(new Error('Disconnected.'));
    t?.close();
  }

  // Forget the connection and everything we knew about it. Any command still waiting
  // fails with `reason` right away instead of waiting for its timeout.
  #reset(reason) {
    this.transport = null;
    this.target = null;
    this.info = {};
    this.buffer = '';
    this.#failPending(reason);
  }

  // Fail the command that's waiting for a reply (if any).
  #failPending(err) {
    if (!this.pending) return;
    const { reject, timer } = this.pending;
    clearTimeout(timer);
    this.pending = null;
    reject(err);
  }

  // -----------------------------------------------------------------------------------
  // Called when a command timed out. The adapter may still be working on it (common
  // during the slow SEARCHING... phase) and answer a moment later. If the next command
  // were sent straight away, it would receive that late answer as its own reply:
  // a coolant reading would come back with the RPM reply.
  //
  // So we:
  //   1. send a space: any character interrupts an ELM327 that is busy. It stops,
  //      prints "STOPPED" and a ">". (If it was idle, the space just sits in front of
  //      the next command, and the ELM327 ignores spaces.)
  //   2. make the next command wait until that ">" (or the late answer) has arrived and
  //      been thrown away, or LATE_REPLY_GRACE_MS has passed if the adapter is silent.
  // -----------------------------------------------------------------------------------
  #drainLateReply() {
    this.lateReply = new Promise((done) => {
      const finish = () => {
        clearTimeout(drain.timer);
        if (this.pending === drain) this.pending = null;
        this.buffer = '';
        this.lateReply = null;
        done();
      };
      // Pretend to be a waiting command, so #onData hands the late reply to us.
      const drain = { resolve: finish, reject: finish, timer: setTimeout(finish, LATE_REPLY_GRACE_MS) };
      this.pending = drain;
    });
    this.transport?.write(' ');
  }

  // -----------------------------------------------------------------------------------
  // Called for every piece of text from the transport. Collects pieces until a ">"
  // arrives, then hands the complete reply to the waiting command (rule 2).
  //
  // The "#" makes this method private: it can only be called from inside this class.
  //
  // Example: pieces "41 0C" + " 0C F2\r" + "\r>" arrive separately.
  //   buffer after each: "41 0C" -> "41 0C 0C F2\r" -> "41 0C 0C F2\r\r>"  <- ">" found
  //   reply = everything before ">" = "41 0C 0C F2\r\r"
  // -----------------------------------------------------------------------------------
  #onData(chunk) {
    this.buffer += chunk;
    const idx = this.buffer.indexOf('>');
    if (idx === -1 || !this.pending) return;      // no ">" yet, or nobody is waiting: keep collecting

    const raw = this.buffer.slice(0, idx);        // the complete reply
    this.buffer = this.buffer.slice(idx + 1);     // keep anything after ">" (normally nothing)

    const { resolve } = this.pending;
    clearTimeout(this.pending.timer);             // it arrived in time: cancel the timeout
    this.pending = null;
    resolve(raw);                                 // wake up the `await` in send()
  }

  // -----------------------------------------------------------------------------------
  // Send one command and get its reply as clean text.
  //
  // How "one at a time" (rule 3) works: this.queue is the promise of the last command.
  // Each new command is chained after it with .then(), so it only starts when the previous
  // one has finished. If the code does
  //     elm.send('010C'); elm.send('0105');     (without awaiting the first)
  // the second still waits for the first's ">" before being sent.
  //
  // Every command first passes the read-only guard (safety.js). A refused command never
  // reaches the adapter. `allowClear` is only passed by clearDtcs().
  // -----------------------------------------------------------------------------------
  send(cmd, timeoutMs = 3000, { allowClear = false } = {}) {
    const verdict = checkRequest(cmd, { allowClear });
    if (!verdict.ok) return Promise.reject(new Error(`Blocked by the read-only guard: ${verdict.reason}`));
    if (!this.transport) return Promise.reject(new Error('Not connected. Call connect first.'));
    return this.#enqueue(() => this.#transmit(cmd, timeoutMs, { allowClear }));
  }

  // -----------------------------------------------------------------------------------
  // Run several commands as one block that nothing else can interrupt. `fn` receives a
  // `tx(cmd, timeoutMs)` function that sends without queueing (it already holds the
  // queue). Used when commands only make sense together: talking to another module
  // means changing the adapter's header first and restoring it after, and a drive-log
  // reading slipped in between would otherwise go to the wrong module.
  // -----------------------------------------------------------------------------------
  exclusive(fn) {
    if (!this.transport) return Promise.reject(new Error('Not connected. Call connect first.'));
    return this.#enqueue(() => fn((cmd, timeoutMs = 3000) => this.#transmit(cmd, timeoutMs)));
  }

  // Chain a job after the previous one. Passing `run` twice means "run whether the
  // previous job succeeded or failed": one failed command mustn't block all the ones after it.
  #enqueue(run) {
    const p = this.queue.then(run, run);
    // The next job waits for this one. .catch(() => {}) stops this job's error from
    // being passed down the chain (the caller still gets it through `p`).
    this.queue = p.catch(() => {});
    return p;
  }

  // Actually send one command and wait for its reply. Only called when its turn has
  // come (from the queue). Checks the read-only guard again, so commands sent inside an
  // exclusive() block are checked too.
  async #transmit(cmd, timeoutMs, { allowClear = false } = {}) {
    const verdict = checkRequest(cmd, { allowClear });
    if (!verdict.ok) throw new Error(`Blocked by the read-only guard: ${verdict.reason}`);
    // If the previous command timed out, first get rid of its late reply.
    if (this.lateReply) await this.lateReply;
    // The connection may have dropped while this command was waiting its turn.
    if (!this.transport) throw new Error('Not connected. Call connect first.');

    const raw = await new Promise((resolve, reject) => {
      this.buffer = ''; // throw away any leftover text from before

      // Fail if no ">" arrives in time (ignition off, wrong baud rate, adapter asleep...).
      const timer = setTimeout(() => {
        this.pending = null;
        this.#drainLateReply(); // the adapter may still answer later: see above
        reject(new Error(`Timeout waiting for reply to ${cmd}`));
      }, timeoutMs);

      // Tell #onData who to wake up when the reply is complete.
      this.pending = { resolve, reject, timer };
      this.transport.write(cmd + '\r'); // rule 1: commands end with a carriage return
    });

    // Clean up the raw reply, e.g. "SEARCHING...\r41 00 BE 3F B8 13\r\r":
    return raw
      .split(/[\r\n]+/)                  // into lines: ["SEARCHING...", "41 00 BE 3F B8 13", ""]
      .map((l) => l.trim())              // strip spaces at either end
      .filter((l) => l && l !== cmd && !/^SEARCHING/i.test(l)) // drop empty lines, an echo of our command, and SEARCHING...
      .join('\n');                       // -> "41 00 BE 3F B8 13"
  }

  // -----------------------------------------------------------------------------------
  // Turn a reply line into numbers: "41 0C 0C F2" -> [0x41, 0x0C, 0x0C, 0xF2] = [65, 12, 12, 242]
  // Anything that isn't exactly two hex digits (like "0:" line prefixes) is ignored.
  // `static` = belongs to the class, not to one connection; called as Elm327.#bytes(...).
  // -----------------------------------------------------------------------------------
  static #bytes(line) {
    return line
      .split(/\s+/)                               // split at spaces
      .filter((x) => /^[0-9A-F]{2}$/i.test(x))    // keep only 2-hex-digit pieces
      .map((x) => parseInt(x, 16));               // hex text -> number
  }

  // -----------------------------------------------------------------------------------
  // Split a reply into messages, each as an array of bytes.
  //
  // Usually every line is one message (one per answering ECU). But on CAN cars a CAN
  // frame holds at most 7 bytes, so a longer message (3+ fault codes, the VIN) is split
  // over several lines:
  //   00A                       <- total length in bytes (hex): 0x00A = 10
  //   0: 43 04 01 71 03 00      <- frame 0
  //   1: 04 20 04 43 00 00 00   <- frame 1; the bytes past the length are padding
  // Those lines are joined back into one message of exactly `length` bytes.
  //
  // Returns [{ bytes: [...], multiFrame: true/false }, ...]
  // -----------------------------------------------------------------------------------
  static #messages(reply) {
    const msgs = [];
    let multi = null; // the multi-frame message being collected, if any
    for (const line of reply.split('\n')) {
      if (/^[0-9A-F]{3}$/i.test(line)) {          // "00A": a multi-frame message starts
        multi = { length: parseInt(line, 16), bytes: [], multiFrame: true };
        msgs.push(multi);
        continue;
      }
      const frame = line.match(/^[0-9A-F]:\s*(.*)$/i); // "1: 04 20 ...": one of its frames
      if (frame && multi) {
        multi.bytes.push(...Elm327.#bytes(frame[1]));
        continue;
      }
      multi = null;                                 // anything else: a one-line message
      msgs.push({ bytes: Elm327.#bytes(line), multiFrame: false });
    }
    for (const m of msgs) if (m.multiFrame) m.bytes = m.bytes.slice(0, m.length); // drop padding
    return msgs;
  }

  // -----------------------------------------------------------------------------------
  // Find the PID for a sensor name ("rpm" -> "0C") or a PID ("0c" -> "0C").
  // Returns null if it's neither. Object.hasOwn checks only the table's own entries, so
  // a name such as "constructor" or "toString" (built into every JS object) isn't found.
  // -----------------------------------------------------------------------------------
  static pidFor(nameOrPid) {
    if (typeof nameOrPid !== 'string') return null;
    if (Object.hasOwn(PID_BY_NAME, nameOrPid)) return PID_BY_NAME[nameOrPid];
    const pid = nameOrPid.toUpperCase();
    return Object.hasOwn(PIDS, pid) ? pid : null;
  }

  // -----------------------------------------------------------------------------------
  // Read one live sensor (mode 01). Accepts a friendly name ("rpm") or a PID ("0C").
  // Returns { name, value, unit }, with value: null and a note if it can't be read.
  // -----------------------------------------------------------------------------------
  async readPid(nameOrPid) {
    const pid = Elm327.pidFor(nameOrPid);
    if (!pid) throw new Error(`Unknown sensor "${nameOrPid}". Call list_sensors for the valid names.`);
    const def = PIDS[pid];

    const reply = await this.send('01' + pid);

    // Error replies an ELM327 can give. Not an exception: an unsupported sensor is normal,
    // and Claude should just be told it isn't available on this car.
    if (/NO DATA|\?|ERROR|UNABLE/i.test(reply)) {
      return { name: def.name, value: null, unit: def.unit, note: 'not supported by this car' };
    }

    // A car can have several ECUs (engine, gearbox...) and more than one may answer,
    // one message each. Use the first message that is really "41 <our pid> ...".
    // #messages joins a long reply split over several lines (PID 7F, engine run time).
    for (const { bytes: b } of Elm327.#messages(reply)) {
      // The message must also hold all the data bytes this PID uses. A cut-off reply
      // ("41 0C 1A" for RPM, which needs 2) would otherwise decode to NaN.
      if (b[0] === 0x41 && b[1] === parseInt(pid, 16) && b.length >= 2 + def.bytes) {
        // Skip "41" and the PID echo, take exactly as many data bytes as this PID uses,
        // and decode them with the formula from pids.js.
        const value = def.decode(b.slice(2, 2 + def.bytes));
        // A decoder returns null when the car answered but says the value isn't available
        // (PID 7F: the "total run time supported" bit is off).
        if (value === null) return { name: def.name, value: null, unit: def.unit, note: 'not reported by this car' };
        return { name: def.name, value, unit: def.unit };
      }
    }
    // Got something, but not what we expected. Pass it on so it can be investigated.
    return { name: def.name, value: null, unit: def.unit, note: `unparsed reply: ${reply}` };
  }

  // -----------------------------------------------------------------------------------
  // Read stored fault codes (mode 03). Returns e.g. ['P0171'], or [] if there are none.
  // Throws if the car didn't answer, so "no answer" is never reported as "no codes".
  // -----------------------------------------------------------------------------------
  async readDtcs() {
    const reply = await this.send('03', 5000);
    const codes = Elm327.#codeList(reply, 0x43);
    if (!codes) {
      // Some cars say "no codes stored" with NO DATA instead of "43 00".
      if (/NO DATA/i.test(reply)) return [];
      // Anything else (UNABLE TO CONNECT, CAN ERROR, BUS INIT: ...ERROR, ?, STOPPED...)
      // means the car never answered. That must be an error: returning [] would make
      // Claude tell the user "no fault codes", a wrong diagnosis.
      throw new Error(`The car did not answer the fault-code request (reply: ${reply || 'empty'}). ` +
        'Check that the ignition is on, then try again.');
    }
    return codes;
  }

  // -----------------------------------------------------------------------------------
  // Two more lists of engine codes, in the same format as mode 03:
  //   pending (mode 07)     noticed in this or the last drive, not confirmed yet
  //   permanent (mode 0A)   emissions faults that clearing doesn't remove: only the car
  //                         does, once its own self-test has passed. About 2010 on.
  // Returns { codes: [...] }, or { codes: null, note } when the car gives no list. That is
  // not the same as "no codes", so it is never reported as an empty list.
  // -----------------------------------------------------------------------------------
  readPendingDtcs() { return this.#extraDtcs('07', 0x47); }
  readPermanentDtcs() { return this.#extraDtcs('0A', 0x4a); }

  async #extraDtcs(request, replyByte) {
    let reply;
    try { reply = await this.send(request, 5000); } catch (e) {
      if (!this.connected) throw e; // the adapter is gone: a real error
      return { codes: null, note: e.message };
    }
    const codes = Elm327.#codeList(reply, replyByte);
    if (codes) return { codes };
    return { codes: null, note: /NO DATA|^7F/im.test(reply)
      ? 'The car gave no answer to this request: it has none, or it does not support the request.'
      : `Unexpected reply: ${reply || 'empty'}` };
  }

  // The codes in the reply to mode 03, 07 or 0A, or null when no message is such a reply.
  static #codeList(reply, replyByte) {
    // A reply STARTS with this byte (43 for mode 03). Only look at the first byte: a code
    // such as P0443 contains the byte 43 too, and mustn't be mistaken for a new reply.
    const messages = Elm327.#messages(reply).filter((m) => m.bytes[0] === replyByte);
    if (!messages.length) return null;

    // A Set ignores duplicates: if two ECUs report the same code, we only list it once.
    const codes = new Set();
    for (const { bytes, multiFrame } of messages) {
      let data = bytes.slice(1);       // everything after the reply byte

      // Newer cars (CAN protocol) put a "how many codes" byte first: "43 01 01 71".
      // Older protocols don't: "43 01 71". Codes are always pairs, so an odd number of
      // bytes means the count byte is there. A multi-frame message is always CAN, so it
      // always has one. Keep exactly `count` codes, so leftover bytes can't become codes.
      if (multiFrame || data.length % 2 === 1) {
        const count = data[0];
        data = data.slice(1, 1 + count * 2);
      }

      decodeDtcBytes(data).forEach((c) => codes.add(c));
    }
    return [...codes]; // Set -> plain array
  }

  // -----------------------------------------------------------------------------------
  // Read the freeze frame (mode 02): the sensor values the engine computer saved at the
  // moment it stored a fault. Usually there is one, for one code.
  //
  // The request is like mode 01 with a frame number added, "02 0C 00" = rpm in frame 0
  // (the only frame every car has). The reply repeats both: "42 0C 00 24 B8".
  // PID 02 is special: the code that caused the frame, 00 00 when there is none.
  //
  // Returns { code, readings: { rpm: { value, unit }, ... }, note? }, or { code: null, note }.
  // -----------------------------------------------------------------------------------
  async readFreezeFrame() {
    // The data bytes of every ECU that answered this PID, frame number removed.
    const ask = async (pid) => {
      const reply = await this.send(`02${pid}00`, 5000);
      const data = Elm327.#messages(reply).map((m) => m.bytes)
        .filter((b) => b[0] === 0x42 && b[1] === parseInt(pid, 16) && b[2] === 0x00).map((b) => b.slice(3));
      return { reply, data };
    };

    const first = await ask('02');
    const triggers = first.data.filter((d) => d.length >= 2);
    if (!triggers.length) {
      if (/NO DATA|^7F/im.test(first.reply)) return { code: null, note: 'The car gave no freeze frame: none is stored, or it does not support this.' };
      throw new Error(`The car did not answer the freeze-frame request (reply: ${first.reply || 'empty'}). Check that the ignition is on, then try again.`);
    }
    const codes = [...new Set(triggers.flatMap((d) => decodeDtcBytes(d.slice(0, 2))))];
    if (!codes.length) return { code: null, note: 'No freeze frame is stored.' };

    // Which PIDs are in the frame: PIDs 00, 20 and 40 each answer with 32 yes/no bits for the
    // next 32 PIDs. A block without an answer is unknown, so its PIDs are simply asked.
    const inFrame = {};
    for (const block of ['00', '20', '40']) {
      const data = await ask(block).then((r) => r.data, (e) => { if (!this.connected) throw e; return []; });
      for (const d of data.filter((x) => x.length >= 4)) {
        for (let i = 0; i < 32; i++) {
          const pid = (parseInt(block, 16) + i + 1).toString(16).toUpperCase().padStart(2, '0');
          inFrame[pid] ||= ((d[i >> 3] >> (7 - (i % 8))) & 1) === 1;
        }
      }
    }

    const readings = {};
    const differs = [];
    for (const pid of FREEZE_FRAME_PIDS) {
      if (inFrame[pid] === false) continue;
      const def = PIDS[pid];
      let answers;
      try { answers = (await ask(pid)).data; } catch (e) {
        if (!this.connected) throw e;
        continue; // one slow sensor shouldn't cost the rest
      }
      const values = [...new Set(answers.filter((d) => d.length >= def.bytes).map((d) => def.decode(d.slice(0, def.bytes))))];
      // Two ECUs (engine and gearbox) can each hold a frame, and without the sender it isn't
      // known which value belongs to which. Leave the value out rather than mix two moments.
      if (values.length === 1) readings[def.name] = { value: values[0], unit: def.unit };
      else if (values.length) differs.push(def.name);
    }
    const notes = [];
    if (codes.length > 1) notes.push(`More than one control module holds a freeze frame (${codes.join(', ')}); it is not known which one each value belongs to.`);
    if (differs.length) notes.push(`Left out, because two modules gave different values: ${differs.join(', ')}.`);
    return { code: codes[0], readings, ...(notes.length && { note: notes.join(' ') }) };
  }

  // -----------------------------------------------------------------------------------
  // Clear fault codes (mode 04). Also turns off the check-engine light and resets the
  // readiness monitors. Returns true if the car confirmed with "44".
  // -----------------------------------------------------------------------------------
  async clearDtcs() {
    const reply = await this.send('04', 5000, { allowClear: true });
    // A line that STARTS with 44. (Just "contains 44" would also accept an unrelated
    // reply such as "41 0C 0C 44".)
    return reply.split('\n').some((l) => Elm327.#bytes(l)[0] === 0x44);
  }

  // -----------------------------------------------------------------------------------
  // Send UDS requests to several control modules. `modules` is a list of { tx, rx, name }
  // (see modules.js), `requests` the UDS requests to send to each, e.g. ['19 02 AF'],
  // or a function `async (ask) => replies` that decides what to ask next from the
  // replies so far (the KWP2000 fallback). Returns one entry per module:
  // { ...module, replies: { '19 02 AF': '<raw reply>' } } (a timeout gives 'NO DATA').
  //
  // Only on CAN cars with 11-bit IDs (protocols 6 and 8), which is almost every car from
  // about 2008 on. For each module:
  //   ATSH <tx>      send to this module
  //   ATCRA <rx>     only listen to its replies
  //   ATFCSH <tx>    send the "go on" frames of long replies to it too (ISO-TP flow
  //                  control; ELM327 would otherwise use "reply ID - 8", which is only
  //                  right for the OBD range)
  // Everything runs as one exclusive block and the default settings are restored at the
  // end, even after an error, so the next OBD request goes to the engine as usual.
  // Each request still passes the read-only guard (see #transmit).
  // -----------------------------------------------------------------------------------
  async readModules(modules, requests, timeoutMs = 8000) {
    const protocol = String(this.info.protocol ?? '');
    if (!/^A?[68]$/i.test(protocol)) {
      throw new Error(`Reading other modules needs a CAN car with 11-bit addresses (protocol 6 or 8); this car uses protocol ${protocol || 'unknown'}.`);
    }
    return this.exclusive(async (tx) => {
      const results = [];
      try {
        for (const m of modules) {
          await tx(`ATSH ${m.tx}`);
          await tx(`ATCRA ${m.rx}`);
          // Flow control: header = this module, data "30 00 00" = send everything, no
          // pause, mode 1 = use our header and data (the adapter wants the header first).
          // Some clones answer "?": then only short replies (one frame) come through,
          // which is still useful.
          await tx(`ATFCSH ${m.tx}`);
          await tx('ATFCSD 30 00 00');
          await tx('ATFCSM 1');
          // A request that times out counts as "no answer".
          const ask = (r) => tx(r, timeoutMs).catch(() => 'NO DATA');
          let replies = {};
          if (typeof requests === 'function') {
            replies = await requests(ask);
          } else {
            for (const r of requests) {
              replies[r] = await ask(r);
              if (/NO DATA/i.test(replies[r])) break; // nobody there: skip its other requests
            }
          }
          results.push({ ...m, replies });
        }
      } finally {
        // Back to the defaults: broadcast header 7DF, automatic reply filter, automatic
        // flow control. Each one on its own, so one failure doesn't skip the others.
        for (const c of ['ATFCSM 0', 'ATCRA', 'ATSH 7DF']) await tx(c).catch(() => {});
      }
      return results;
    });
  }

  // -----------------------------------------------------------------------------------
  // Read the fault codes of several modules: UDS 19 02 AF (codes with a fault-related
  // status, see FAULT_MASK in modules.js). A module that refuses UDS is asked again in
  // KWP2000 (18 02 FF 00, then 18 00 FF 00), the older protocol. One entry per module:
  //   { ..., answered: true,  protocol: 'UDS', codes: [{ code: 'C0035-1C', active_now, ... }] }
  //   { ..., answered: true,  note: 'refused: ...' }
  //   { ..., answered: false, note: 'no answer ...' }
  // -----------------------------------------------------------------------------------
  async readModuleDtcs(modules) {
    const udsReq = `19 02 ${FAULT_MASK_HEX}`;
    const results = await this.readModules(modules, (ask) => this.#askWithKwpFallback(ask, udsReq, 0x02));
    return results.map(({ replies, ...m }) => {
      const uds = Elm327.udsReply(replies[udsReq], 0x19, 0x02);
      if (uds.bytes) return { ...m, answered: true, protocol: 'UDS', codes: decodeUdsDtcs(uds.bytes) };
      const kwp = Elm327.#kwpResult(replies);
      if (kwp?.bytes) return { ...m, answered: true, protocol: 'KWP2000', codes: decodeKwpDtcs(kwp.bytes) };
      return { ...m, ...uds, ...(kwp ? { note: `${uds.note}; KWP2000 ${kwp.note}` } : {}) };
    });
  }

  // Ask in UDS; if the module answers but refuses (7F ...), ask in KWP2000. Only the read
  // requests in KWP_DTC_REQUESTS are tried, and only on a module that answered.
  async #askWithKwpFallback(ask, udsReq, udsSub) {
    const replies = { [udsReq]: await ask(udsReq) };
    const uds = Elm327.udsReply(replies[udsReq], 0x19, udsSub);
    if (uds.bytes || !uds.answered || uds.nrc === 0x78) return replies; // fine, nobody there, or busy
    for (const r of KWP_DTC_REQUESTS) {
      replies[r] = await ask(r);
      const kwp = Elm327.udsReply(replies[r], 0x18);
      if (kwp.bytes || !kwp.answered) break;
    }
    return replies;
  }

  // The KWP2000 reply among the replies: the first positive one, else the last refusal.
  static #kwpResult(replies) {
    let last = null;
    for (const r of KWP_DTC_REQUESTS) {
      if (!(r in replies)) continue;
      last = Elm327.udsReply(replies[r], 0x18);
      if (last.bytes) return last;
    }
    return last;
  }

  // -----------------------------------------------------------------------------------
  // A short summary per module:
  //   19 01 AF  how many fault codes it has now (one short reply, fast)
  //   19 0A     every code it can report, each with its status byte. Counted, not listed
  //             (a module can support hundreds): how many self-tests have not run since
  //             its codes were last cleared, a per-module "readiness".
  // listCodes: also return the full supported list (only sensible for one module).
  // -----------------------------------------------------------------------------------
  async readModuleSummary(modules, { listCodes = false } = {}) {
    const countReq = `19 01 ${FAULT_MASK_HEX}`;
    const supportedReq = '19 0A';
    const results = await this.readModules(modules, async (ask) => {
      const replies = await this.#askWithKwpFallback(ask, countReq, 0x01);
      // The supported list is UDS only: ask for it if the module speaks UDS.
      if (Elm327.udsReply(replies[countReq], 0x19, 0x01).bytes) replies[supportedReq] = await ask(supportedReq);
      return replies;
    });
    return results.map(({ replies, ...m }) => {
      const count = Elm327.udsReply(replies[countReq], 0x19, 0x01);
      if (!count.bytes) {
        // KWP2000 module: the number of codes comes with the code list; there is no
        // standard "every supported code" request, so no self-test share.
        const kwp = Elm327.#kwpResult(replies);
        if (kwp?.bytes) {
          return { ...m, answered: true, protocol: 'KWP2000', fault_codes: decodeKwpDtcs(kwp.bytes).length,
            supported_note: 'not available: this module speaks KWP2000, which has no standard list of supported codes' };
        }
        if (!count.answered) return { ...m, ...count };
        return { ...m, answered: true, fault_codes: null, count_note: kwp ? `${count.note}; KWP2000 ${kwp.note}` : count.note };
      }
      const out = { ...m, answered: true, protocol: 'UDS', fault_codes: decodeDtcCount(count.bytes) };
      const sup = Elm327.udsReply(replies[supportedReq], 0x19, 0x0a);
      if (sup.bytes) {
        Object.assign(out, summariseSupported(sup.bytes));
        if (listCodes) out.supported_list = decodeUdsDtcs(sup.bytes, { faultsOnly: false });
      } else {
        out.supported_note = sup.note;
      }
      return out;
    });
  }

  // -----------------------------------------------------------------------------------
  // Read the VIN each module stores: UDS 22 F1 90; a module that doesn't speak UDS
  // (refuses with "service not supported") is asked again in KWP2000 (1A 90). One entry
  // per module:
  //   { ..., answered: true,  protocol: 'UDS', vin: 'WVWZZZ1KZ6W000001' }   ('' = blank)
  //   { ..., answered: true,  note: 'refused: request out of range' }  (stores no VIN)
  //   { ..., answered: false, note: 'no answer ...' }
  // -----------------------------------------------------------------------------------
  async readModuleVins(modules) {
    const { uds: udsReq, kwp: kwpReq } = VIN_REQUESTS;
    const results = await this.readModules(modules, async (ask) => {
      const replies = { [udsReq]: await ask(udsReq) };
      // Only "service not supported" means "try the older protocol". Other refusals
      // (31 out of range, 12 not supported) mean the module just doesn't store a VIN.
      if (Elm327.udsReply(replies[udsReq], 0x22, 0xf1).nrc === 0x11) replies[kwpReq] = await ask(kwpReq);
      return replies;
    });
    return results.map(({ replies, ...m }) => {
      const uds = Elm327.udsReply(replies[udsReq], 0x22, 0xf1);
      if (uds.bytes) return { ...m, answered: true, protocol: 'UDS', vin: decodeModuleVin(uds.bytes, 3) };
      if (kwpReq in replies) {
        const kwp = Elm327.udsReply(replies[kwpReq], 0x1a, 0x90);
        if (kwp.bytes) return { ...m, answered: true, protocol: 'KWP2000', vin: decodeModuleVin(kwp.bytes, 2) };
        return { ...m, answered: true, note: `${uds.note}; KWP2000 ${kwp.note}` };
      }
      return { ...m, ...uds };
    });
  }

  // -----------------------------------------------------------------------------------
  // Classify a reply to a UDS request (service `sid`, sub-function `sub`):
  //   { answered: true,  bytes: [...] }          positive reply (0x40 + sid, sub)
  //   { answered: true,  note: 'refused: ...' }  negative reply 7F <sid> <reason>
  //   { answered: false, note: '...' }           nobody answered / adapter error
  // -----------------------------------------------------------------------------------
  static udsReply(reply = 'NO DATA', sid, sub) {
    if (/NO DATA/i.test(reply)) return { answered: false, note: 'no answer (no module at this address on this car, or it is asleep)' };
    if (/BUFFER FULL/i.test(reply)) return { answered: true, note: 'reply too long for this adapter (BUFFER FULL)' };
    if (/\?|ERROR|UNABLE|STOPPED/i.test(reply)) return { answered: false, note: `adapter error: ${reply.replace(/\n/g, ' ')}` };
    const msgs = Elm327.#messages(reply);
    // A positive reply is 0x40 + the service, then (UDS) the sub-function echoed back.
    // KWP2000 service 18 has no sub-function echo: pass `sub` undefined.
    const ok = msgs.find((m) => m.bytes[0] === sid + 0x40 && (sub === undefined || m.bytes[1] === sub));
    if (ok) return { answered: true, bytes: ok.bytes };
    const neg = msgs.find((m) => m.bytes[0] === 0x7f && m.bytes[1] === sid);
    if (neg) {
      const nrc = neg.bytes[2];
      return { answered: true, nrc, note: `refused: ${NEGATIVE_REPLIES[nrc] ?? `negative reply 0x${(nrc ?? 0).toString(16).toUpperCase()}`}` };
    }
    return { answered: false, note: `unparsed reply: ${reply.replace(/\n/g, ' ')}` };
  }

  // -----------------------------------------------------------------------------------
  // Read the VIN (mode 09, PID 02). It's 17 ASCII characters, often split across several
  // lines on CAN cars:
  //   014                      <- total length (hex), not data
  //   0: 49 02 01 57 56 57     <- "0:" = line number, then "49 02 01" header, then data
  //   1: 5A 5A 5A 31 4B 5A 36
  //   2: 57 30 30 30 30 30 31
  // -----------------------------------------------------------------------------------
  async readVin() {
    const reply = await this.send('0902', 5000);

    // Use only messages that really are a VIN reply ("49 02 ..."); #messages has already
    // joined CAN multi-frame lines. Older protocols send the VIN as several one-line
    // messages ("49 02 01 00 00 00 57", "49 02 02 ..."), so take the data from each.
    // flatMap = map each message to an array of bytes, then join all arrays into one.
    const bytes = Elm327.#messages(reply)
      .filter((m) => m.bytes[0] === 0x49 && m.bytes[1] === 0x02)
      .flatMap((m) => m.bytes.slice(3));              // skip "49 02" and the message number

    // Keep only bytes that are digits or capital letters (0x30 '0' to 0x5A 'Z'), which
    // drops the 00 padding, then turn the codes into characters.
    const vin = String.fromCharCode(...bytes.filter((c) => c >= 0x30 && c <= 0x5a));

    // If extra characters slipped in at the start, the real VIN is the last 17.
    return vin.length >= 17 ? vin.slice(-17) : vin || null;
  }

  // Battery voltage as measured by the adapter itself (AT command, doesn't ask the car).
  // Works even when the car's ECU doesn't answer, e.g. "12.4V".
  // The reply is checked, so that anything other than a voltage is never passed on as one.
  async batteryVoltage() {
    const reply = await this.send('ATRV');
    const m = reply.match(/^(\d+(?:\.\d+)?)\s*V$/im);
    if (!m) throw new Error(`Unexpected reply to ATRV: ${reply}`);
    return `${m[1]}V`;
  }

  // -----------------------------------------------------------------------------------
  // Mode 01 PID 01: check-engine light, code count and readiness monitors.
  // Same request/reply shape as readPid ("0101" -> "41 01 A B C D"), but the 4 bytes are
  // flags, so they go to decodeMonitorStatus instead of a formula.
  // Returns null if the car doesn't answer (very old or non-standard cars).
  // -----------------------------------------------------------------------------------
  async readMonitorStatus() {
    const reply = await this.send('0101');
    for (const line of reply.split('\n')) {
      const b = Elm327.#bytes(line);
      if (b[0] === 0x41 && b[1] === 0x01 && b.length >= 6) return decodeMonitorStatus(b.slice(2, 6));
    }
    return null;
  }
}
