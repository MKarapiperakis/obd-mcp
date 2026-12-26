// =====================================================================================
// transports.js: the "cable" between our code and the ELM327 adapter.
//
// An ELM327 can be reached in three ways, and each needs different Node.js code:
//
//   USB cable / Bluetooth Classic  ->  a serial port   (COM5, /dev/rfcomm0, /dev/tty.OBDII)
//   WiFi adapter                   ->  a TCP socket    (usually 192.168.0.10:35000)
//   no adapter at all              ->  the simulator   (step 2)
//
// This file hides those differences. Whatever the connection, you get an object with
// the same four things:
//
//   write(text)          send text to the adapter, e.g. "010C\r"
//   on('data', cb)       cb(text) is called whenever text arrives from the adapter
//   on('close', cb)      cb() is called when the connection ends (also after close())
//   close()              hang up
//
// The driver in step 4 only uses those, so it works with any adapter type.
//
// Important: a transport only moves raw text. It doesn't know what "010C" means and
// doesn't wait for complete replies. Text can arrive in pieces ("41 0C" then " 0C 68\r>"),
// and putting the pieces back together is the driver's job.
// =====================================================================================

import net from 'node:net';                    // Node's built-in TCP networking
import { EventEmitter } from 'node:events';    // gives our classes .on() and .emit()
import { Simulator } from './simulator.js';

// Why EventEmitter? Incoming data doesn't arrive when we ask for it; it arrives whenever
// the adapter sends it. EventEmitter is Node's standard way to say "call me when X happens":
//   transport.on('data', (text) => ...)   <- the driver subscribes
//   this.emit('data', text)                <- the transport notifies
//
// Why 'latin1'? Data travels as raw bytes (a Buffer). latin1 converts each byte to exactly
// one character and back, with no surprises. The ELM327 only speaks plain ASCII anyway.

// -------------------------------------------------------------------------------------
// WiFi adapters: the adapter creates its own WiFi network. You join it, then open a
// TCP connection to it, the same kind of connection a web browser uses.
// -------------------------------------------------------------------------------------
class TcpTransport extends EventEmitter {
  // "static async open" is a factory: call TcpTransport.open(...) instead of `new`,
  // because connecting takes time and a constructor can't wait for it.
  static async open(host, port) {
    const t = new TcpTransport();

    // Wrap the connection in a Promise so the caller can `await` it.
    // resolve() = connected, reject() = failed. Whichever happens first wins.
    await new Promise((resolve, reject) => {
      t.sock = net.createConnection({ host, port }, resolve);
      t.sock.once('error', reject); // e.g. ECONNREFUSED, or the wrong WiFi network
      // Don't hang forever if the adapter doesn't answer. Destroy the socket too: if it
      // kept trying and connected late, it would hold the adapter's only connection
      // (most WiFi adapters accept one client) and block the user's next attempt.
      t.sock.setTimeout(10000, () => {
        t.sock.destroy();
        reject(new Error(`Timed out connecting to ${host}:${port}`));
      });
    });

    t.sock.setTimeout(0); // connected: turn the timeout off again (0 = no timeout)

    // Forward everything the socket receives, converted from bytes to text.
    t.sock.on('data', (d) => t.emit('data', d.toString('latin1')));
    t.sock.on('error', (e) => t.emit('error', e));
    // The adapter hung up, or the WiFi dropped. The driver listens for this.
    t.sock.on('close', () => t.emit('close'));
    return t;
  }

  write(s) { this.sock.write(s, 'latin1'); }
  close() { this.sock.destroy(); }
}

// -------------------------------------------------------------------------------------
// USB and Bluetooth Classic adapters: the operating system shows them as a serial port.
// - Windows: COM3, COM5, ... (Device Manager -> Ports). For Bluetooth, pair first and
//   use the "outgoing" port.
// - Linux: /dev/ttyUSB0 (USB) or /dev/rfcomm0 (Bluetooth, after `rfcomm bind`)
// - macOS: /dev/tty.usbserial-XXXX or /dev/tty.OBDII
//
// Serial ports need a baud rate: the speed both ends agree to talk at. Most ELM327
// clones use 38400; some use 9600 or 115200. If the speeds don't match you get garbage
// or nothing at all.
// -------------------------------------------------------------------------------------
class SerialTransport extends EventEmitter {
  static async open(path, baudRate) {
    // Imported only when needed: serialport contains compiled native code, and loading it
    // lazily means TCP and simulator users never pay the cost (or hit its errors).
    const { SerialPort } = await import('serialport');
    const t = new SerialTransport();

    // autoOpen: false so we can open it ourselves and wait for success or failure.
    t.port = new SerialPort({ path, baudRate, autoOpen: false });

    // port.open uses an old-style callback: (err) => ... where err is null on success.
    // Wrapping it in a Promise lets us `await` it like everything else.
    await new Promise((res, rej) => t.port.open((e) => (e ? rej(e) : res())));

    t.port.on('data', (d) => t.emit('data', d.toString('latin1')));
    t.port.on('error', (e) => t.emit('error', e));
    // The USB adapter was unplugged, or the Bluetooth link dropped. The driver listens for this.
    t.port.on('close', () => t.emit('close'));
    return t;
  }

  write(s) { this.port.write(s, 'latin1'); }
  close() { if (this.port.isOpen) this.port.close(); }
}

// -------------------------------------------------------------------------------------
// The simulator, wrapped so it behaves like a real connection:
// - a real adapter ends every reply with "\r\r>" (">" = the prompt: "ready for the next
//   command"), so we add that too
// - a real adapter takes time to answer, so we reply after 15 ms instead of immediately.
//   This makes sure the driver handles replies arriving later, as they do for real.
// -------------------------------------------------------------------------------------
class SimTransport extends EventEmitter {
  static async open(car) {
    const t = new SimTransport();
    t.sim = new Simulator({ car });
    return t;
  }

  write(s) {
    // Like a real adapter, collect text until the "\r" that ends a command. (The driver
    // sometimes sends a lone space to interrupt a slow command; see elm327.js. The
    // simulator is never slow, so the space just becomes part of the next command.)
    this.input = (this.input ?? '') + s;
    const end = this.input.indexOf('\r');
    if (end === -1) return;
    const cmd = this.input.slice(0, end);
    this.input = this.input.slice(end + 1);

    const reply = this.sim.handle(cmd.trim()); // trim() removes spaces around the command
    setTimeout(() => this.emit('data', `${reply}\r\r>`), 15);
  }

  close() { this.emit('close'); }
}

// -------------------------------------------------------------------------------------
// List the serial ports on this computer, to help find which COM port is the adapter.
// Returns an error object instead of throwing, so Claude can show the message to the user.
// -------------------------------------------------------------------------------------
export async function listSerialPorts() {
  try {
    const { SerialPort } = await import('serialport');
    const ports = await SerialPort.list();
    // `??` = "use the right side if the left is null/undefined"
    return ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer ?? null }));
  } catch (e) {
    return { error: `Serial support unavailable: ${e.message}` };
  }
}

// -------------------------------------------------------------------------------------
// The single entry point: pick the right transport from a "target" string.
//   "sim"                       -> simulator (a VW whose modules speak UDS)
//   "sim:kia"                   -> simulator playing a 2013 Kia (modules speak KWP2000)
//   "sim:drive"                 -> simulator playing the VW on the road (for the dashboard)
//   "sim:i20"                   -> simulator playing a 2021 Hyundai i20 on the road (brand sensors)
//   "tcp://192.168.0.10:35000"  -> WiFi (port defaults to 35000 if left out)
//   anything else               -> serial port path ("COM5", "/dev/rfcomm0")
// -------------------------------------------------------------------------------------
export async function openTransport(target, baudRate = 38400) {
  if (target === 'sim') return SimTransport.open('vw');
  if (target === 'sim:kia') return SimTransport.open('kia');
  if (target === 'sim:drive') return SimTransport.open('drive');
  if (target === 'sim:i20') return SimTransport.open('i20');

  if (target.startsWith('tcp://')) {
    // "tcp://192.168.0.10:35000" -> remove "tcp://" -> split at ":" -> ["192.168.0.10", "35000"]
    const [host, port] = target.slice(6).split(':');
    return TcpTransport.open(host, Number(port || 35000));
  }

  return SerialTransport.open(target, baudRate);
}
