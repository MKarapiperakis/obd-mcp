// =====================================================================================
// phone.js: helpers for opening the dashboard on a phone in the same network: which
// address of this computer the phone can reach, and the QR code for the link.
//
// The QR code is made here, on this computer: the link contains a secret token, so it
// must not be sent to an online QR service.
// =====================================================================================

import dgram from 'node:dgram';
import os from 'node:os';
import qrcode from 'qrcode-generator';

// Addresses used inside homes, offices and phone hotspots. The dashboard is never offered
// on a public internet address.
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// Network cards that only exist in software (virtual machines, VPNs): a phone can't reach them.
const VIRTUAL = /vethernet|virtual|vmware|vmnet|vbox|wsl|docker|hyper-v|tailscale|zerotier|wireguard|vpn|^(br-|veth|virbr|utun|tun|tap)/i;

// The address this computer uses to go out, or null. "Connecting" a UDP socket sends
// nothing: it only makes the operating system choose the network card.
function outgoingAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const done = (ip) => { socket.close(); resolve(ip); };
    socket.once('error', () => done(null));
    socket.connect(53, '192.0.2.1', () => done(socket.address().address)); // an address reserved for examples
  });
}

// The addresses a phone could use, the most likely first: [{ address, name }].
export async function lanAddresses(interfaces = os.networkInterfaces()) {
  const outgoing = await outgoingAddress();
  const score = (a) => (VIRTUAL.test(a.name) ? 2 : 0) + (a.address === outgoing ? 0 : 1);
  return Object.entries(interfaces)
    .flatMap(([name, list]) => list.filter((a) => a.family === 'IPv4' && !a.internal && isPrivate(a.address))
      .map((a) => ({ address: a.address, name })))
    .sort((a, b) => score(a) - score(b));
}

// A QR code as an image the page can show directly (a data: URL). Type 0 = as small as
// fits; M = still readable with 15% of it damaged; margin = the white edge scanners need.
export function qrImage(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const cell = 6;
  return qr.createDataURL(cell, cell * 4);
}
