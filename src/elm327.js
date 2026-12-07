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

import { openTransport } from './transports.js';
import { PIDS, PID_BY_NAME, decodeDtcBytes, decodeMonitorStatus } from './pids.js';

export class Elm327 {
  constructor() {
    this.transport = null;  // the open connection from step 3 (null = not connected)
    this.target = null;     // what we connected to: "sim", "COM5", "tcp://..."

    // A chain of promises that makes commands wait their turn (rule 3). See send().
    this.queue = Promise.resolve();

    this.buffer = '';       // text received so far that isn't a complete reply yet
    this.pending = null;    // the command currently waiting for its reply: { resolve, reject, timer }
    this.info = {};         // adapter version + protocol, filled in by connect()
  }

  // A "getter": used as elm.connected (no parentheses). True when a transport is open.
  // `!!x` turns any value into a plain true/false.
  get connected() { return !!this.transport; }

  // -----------------------------------------------------------------------------------
  // Open the connection and prepare the adapter for use.
  // -----------------------------------------------------------------------------------
  async connect(target, baudRate) {
    if (this.transport) await this.disconnect(); // reconnecting: close the old one first

    this.transport = await openTransport(target, baudRate);
    this.target = target;

    // Every piece of incoming text goes to #onData, which looks for the ">".
    this.transport.on('data', (chunk) => this.#onData(chunk));
    // If the connection breaks (cable unplugged...), fail the command that's waiting.
    // `?.` = "only if this.pending isn't null"
    this.transport.on('error', (e) => this.pending?.reject(e));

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
    this.transport?.close();
    this.transport = null;
    this.target = null;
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
  // -----------------------------------------------------------------------------------
  send(cmd, timeoutMs = 3000) {
    if (!this.transport) return Promise.reject(new Error('Not connected. Call connect first.'));

    // `run` actually sends the command. It isn't called here, only when its turn comes.
    const run = () =>
      new Promise((resolve, reject) => {
        this.buffer = ''; // throw away any leftover text from before

        // Fail if no ">" arrives in time (ignition off, wrong baud rate, adapter asleep...).
        const timer = setTimeout(() => {
          this.pending = null;
          reject(new Error(`Timeout waiting for reply to ${cmd}`));
        }, timeoutMs);

        // Tell #onData who to wake up when the reply is complete.
        this.pending = { resolve, reject, timer };
        this.transport.write(cmd + '\r'); // rule 1: commands end with a carriage return
      }).then((raw) =>
        // Clean up the raw reply, e.g. "SEARCHING...\r41 00 BE 3F B8 13\r\r":
        raw
          .split(/[\r\n]+/)                  // into lines: ["SEARCHING...", "41 00 BE 3F B8 13", ""]
          .map((l) => l.trim())              // strip spaces at either end
          .filter((l) => l && l !== cmd && !/^SEARCHING/i.test(l)) // drop empty lines, an echo of our command, and SEARCHING...
          .join('\n'),                       // -> "41 00 BE 3F B8 13"
      );

    // Chain after the previous command. Passing `run` twice means "run whether the previous
    // command succeeded or failed": one failed command mustn't block all the ones after it.
    const p = this.queue.then(run, run);
    // The next command waits for this one. .catch(() => {}) stops this command's error from
    // being passed down the chain (the caller still gets it through `p`).
    this.queue = p.catch(() => {});
    return p;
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
  // Read one live sensor (mode 01). Accepts a friendly name ("rpm") or a PID ("0C").
  // Returns { name, value, unit }, with value: null and a note if it can't be read.
  // -----------------------------------------------------------------------------------
  async readPid(nameOrPid) {
    // "rpm" -> "0C" via the lookup table; "0c" (already a PID) passes through `??` unchanged.
    const pid = (PID_BY_NAME[nameOrPid] ?? nameOrPid).toUpperCase();
    const def = PIDS[pid];
    if (!def) throw new Error(`Unknown PID "${nameOrPid}"`);

    const reply = await this.send('01' + pid);

    // Error replies an ELM327 can give. Not an exception: an unsupported sensor is normal,
    // and Claude should just be told it isn't available on this car.
    if (/NO DATA|\?|ERROR|UNABLE/i.test(reply)) {
      return { name: def.name, value: null, unit: def.unit, note: 'not supported by this car' };
    }

    // A car can have several ECUs (engine, gearbox...) and more than one may answer,
    // one per line. Use the first line that is really "41 <our pid> ...".
    for (const line of reply.split('\n')) {
      const b = Elm327.#bytes(line);
      if (b[0] === 0x41 && b[1] === parseInt(pid, 16)) {
        // Skip "41" and the PID echo, take exactly as many data bytes as this PID uses,
        // and decode them with the formula from pids.js.
        return { name: def.name, value: def.decode(b.slice(2, 2 + def.bytes)), unit: def.unit };
      }
    }
    // Got something, but not what we expected. Pass it on so it can be investigated.
    return { name: def.name, value: null, unit: def.unit, note: `unparsed reply: ${reply}` };
  }

  // -----------------------------------------------------------------------------------
  // Read stored fault codes (mode 03). Returns e.g. ['P0171'], or [] if there are none.
  // -----------------------------------------------------------------------------------
  async readDtcs() {
    const reply = await this.send('03', 5000);
    if (/NO DATA/i.test(reply)) return [];

    // A Set ignores duplicates: if two ECUs report the same code, we only list it once.
    const codes = new Set();
    for (const line of reply.split('\n')) {
      const b = Elm327.#bytes(line);
      const i = b.indexOf(0x43);       // find the "43" (= reply to mode 03)
      if (i === -1) continue;          // a line without it isn't a code line
      let data = b.slice(i + 1);       // everything after "43"

      // Newer cars (CAN protocol) put a "how many codes" byte first: "43 01 01 71".
      // Older protocols don't: "43 01 71". Codes are always pairs, so an odd number of
      // bytes means the count byte is there; drop it.
      if (data.length % 2 === 1) data = data.slice(1);

      decodeDtcBytes(data).forEach((c) => codes.add(c));
    }
    return [...codes]; // Set -> plain array
  }

  // -----------------------------------------------------------------------------------
  // Clear fault codes (mode 04). Also turns off the check-engine light and resets the
  // readiness monitors. Returns true if the car confirmed with "44".
  // -----------------------------------------------------------------------------------
  async clearDtcs() {
    const reply = await this.send('04', 5000);
    return /44/.test(reply);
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

    // flatMap = map each line to an array of bytes, then join all arrays into one.
    const bytes = reply.split('\n').flatMap((l) => {
      const b = Elm327.#bytes(l.replace(/^\d+:/, '')); // drop "0:", "1:" line numbers
      const i = b.indexOf(0x49);                       // "49" = reply to mode 09
      return i >= 0 ? b.slice(i + 3) : b;              // skip "49 02 01" when present
    });

    // Keep only bytes that are digits or capital letters (0x30 '0' to 0x5A 'Z'), then turn
    // the codes into characters. Safe because a VIN never contains I, O or Q, so a stray
    // 0x49 ('I') can't be part of a real VIN.
    const vin = String.fromCharCode(...bytes.filter((c) => c >= 0x30 && c <= 0x5a));

    // If extra characters slipped in at the start, the real VIN is the last 17.
    return vin.length >= 17 ? vin.slice(-17) : vin || null;
  }

  // Battery voltage as measured by the adapter itself (AT command, doesn't ask the car).
  // Works even when the car's ECU doesn't answer, e.g. "12.4V".
  async batteryVoltage() {
    return this.send('ATRV');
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
