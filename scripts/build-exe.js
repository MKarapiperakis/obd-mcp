// =====================================================================================
// build-exe.js: packages the whole server into ONE executable file:
//   dist/obd-mcp.exe on Windows, dist/obd-mcp on macOS/Linux
//
// Run with: npm run build:exe
//
// Why? To run the server from source you need Node.js installed, plus `npm install`.
// The executable bundles Node itself, our code and every dependency, so you can copy
// a single file to any PC (same OS) and point Claude at it.
//
// How: Node's built-in "Single Executable Applications" (SEA) feature.
//   https://nodejs.org/api/single-executable-applications.html
// The idea is simple: take a copy of node.exe and glue our JavaScript onto the end of it.
// When the copy starts, Node notices the glued-on code and runs it instead of a REPL.
//
// The four stages below:
//   1. Find the serialport native addon (compiled C++ code, can't be bundled as JS)
//   2. Bundle all our JavaScript + dependencies into one file (esbuild)
//   3. Turn that file into a "blob" Node can embed, and inject it into a copy of node.exe
//   4. Clean up the temporary files
//
// The result only runs on the OS/CPU it was built on: build on Windows to get a
// Windows .exe, on a Mac to get a Mac binary.
// =====================================================================================

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadBrandData } from '../src/brand-data.js';

// import.meta.dirname = the folder this script is in (scripts/). The project root is one up.
const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const isWin = process.platform === 'win32';  // 'win32' even on 64-bit Windows
const isMac = process.platform === 'darwin';
const exe = path.join(dist, isWin ? 'obd-mcp.exe' : 'obd-mcp');
fs.mkdirSync(dist, { recursive: true });

// -------------------------------------------------------------------------------------
// 1. Find the serialport native addon.
//
// Talking to COM ports needs operating-system calls that JavaScript can't make, so the
// serialport package includes a compiled C++ file (".node" = a DLL that Node can load).
// It ships one per OS/CPU, in folders named like:
//   prebuilds/win32-x64/   prebuilds/darwin-x64+arm64/   prebuilds/linux-arm64/
// We pick the one matching this machine. ("+" means one file works for several CPUs.)
// -------------------------------------------------------------------------------------
const prebuilds = path.join(root, 'node_modules/@serialport/bindings-cpp/prebuilds');
const dir = fs.readdirSync(prebuilds).find((d) => {
  const [plat, archs] = d.split('-');                       // "darwin-x64+arm64" -> "darwin", "x64+arm64"
  return plat === process.platform && archs.split('+').includes(process.arch);
});
if (!dir) throw new Error(`No serialport prebuild for ${process.platform}-${process.arch}`);

// Linux has two C libraries: glibc (Ubuntu, Debian...) and musl (Alpine). The folder may
// contain one file for each; pick the one this machine uses. On Windows/macOS there's
// only one file, so `?? files[0]` takes it.
const files = fs.readdirSync(path.join(prebuilds, dir)).filter((f) => f.endsWith('.node'));
const isMusl = process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime;
const nodeFile = files.find((f) => f.includes(isMusl ? 'musl' : 'glibc')) ?? files[0];
const nativeAddon = path.join(prebuilds, dir, nodeFile);
console.log('native addon:', nativeAddon);

// -------------------------------------------------------------------------------------
// 2. Bundle everything into one JavaScript file with esbuild.
//
// Our code is spread over src/*.js and pulls in hundreds of files from node_modules.
// SEA can only run ONE file, so esbuild follows every import and concatenates it all
// into dist/bundle.cjs.
//
// format: 'cjs' (CommonJS, the older require() style) because SEA doesn't support ES
// modules (import/export) as its main file.
//
// The problem: serialport finds its .node file by searching folders on disk at runtime.
// Inside an executable there are no such folders. So we use an esbuild plugin to REPLACE
// serialport's loader file with our own few lines, which:
//   a) read the .node file we embedded in the executable (as an "asset", stage 3)
//   b) write it to the temp folder (Windows can only load a DLL from a real file)
//   c) load it from there with process.dlopen
// The file name includes a hash of the contents, so it's written once and reused on
// later runs, and a new version of the exe never loads an old file by mistake.
// -------------------------------------------------------------------------------------
const seaBindingLoader = {
  name: 'sea-serialport-binding',
  setup(b) {
    // When esbuild is about to read serialport's loader file, give it our code instead.
    // [\\/] matches both "\" (Windows paths) and "/" (macOS/Linux paths).
    b.onLoad({ filter: /bindings-cpp[\\/]dist[\\/]serialport-bindings\.js$/ }, () => ({
      loader: 'js',
      contents: `
        const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
        const sea = require('node:sea');
        const buf = Buffer.from(sea.getRawAsset('serialport.node'));                    // a) read it from inside the exe
        const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
        const file = path.join(os.tmpdir(), 'obd-mcp-serialport-' + hash + '.node');
        if (!fs.existsSync(file)) fs.writeFileSync(file, buf);                          // b) write to temp, once
        const mod = { exports: {} };
        process.dlopen(mod, file);                                                      // c) load the DLL
        exports.binding = mod.exports;
      `,
    }));
  },
};

// The same problem in the PDF report (pdfkit -> fontkit -> unicode-properties): its Node
// version reads a data file next to itself ("data.trie") when it starts, and that file
// isn't in the executable. The package also has a browser version that carries the same
// data inside the JavaScript (as base64), so we bundle that one instead.
const embeddedUnicodeData = {
  name: 'embedded-unicode-data',
  setup(b) {
    b.onResolve({ filter: /^#binary-trie$/ }, () => ({
      path: path.join(root, 'node_modules/unicode-properties/binaryTrie.browser.js'),
    }));
  },
};

// The brand sensors are files in data/brands, and the executable has no such folder: put
// their contents in the bundle instead.
const embeddedBrandData = {
  name: 'embedded-brand-data',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]brand-data\.js$/ }, () => ({
      loader: 'js',
      contents: `export const BRAND_DATA = ${JSON.stringify(loadBrandData(path.join(root, 'data/brands')))};`,
    }));
  },
};

const bundle = path.join(dist, 'bundle.cjs');
await build({
  entryPoints: [path.join(root, 'src/index.js')], // start here and follow every import
  bundle: true,                                   // include dependencies, not just our files
  platform: 'node',                               // keep Node built-ins (fs, net...) as require() calls
  format: 'cjs',
  target: 'node20',
  outfile: bundle,
  plugins: [seaBindingLoader, embeddedUnicodeData, embeddedBrandData],
  logLevel: 'warning',                            // only print problems
});

// -------------------------------------------------------------------------------------
// 3. Create the SEA blob and inject it into a copy of the node binary.
// -------------------------------------------------------------------------------------
const seaConfig = path.join(dist, 'sea-config.json');
const blob = path.join(dist, 'sea-prep.blob');

// The SEA configuration file:
//   main    - the script to run (our bundle)
//   output  - where to write the prepared blob
//   assets  - extra files to embed, read back at runtime with sea.getRawAsset(name)
//   disableExperimentalSEAWarning - don't print "SEA is experimental" on every start
//     (it would go to stderr and clutter Claude's logs)
//   useCodeCache / useSnapshot - startup optimisations; off, they only work in some setups
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundle,
  output: blob,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
  assets: { 'serialport.node': nativeAddon },
}));

// Ask Node to prepare the blob. process.execPath = the node.exe running this script.
// stdio: 'inherit' shows the command's output in our terminal.
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

// Copy node.exe itself; this copy becomes obd-mcp.exe.
fs.copyFileSync(process.execPath, exe);

// macOS refuses to run a signed binary that's been modified, so remove Apple's signature
// before injecting (and add our own "ad-hoc" one afterwards).
if (isMac) execFileSync('codesign', ['--remove-signature', exe]);

// postject glues the blob into the copy as a named resource ("NODE_SEA_BLOB").
// The "sentinel fuse" is a marker string compiled into every node binary; postject flips
// it so that, at startup, node knows to look for an embedded app. The value is fixed:
// it comes from the Node docs, not something we chose.
const postject = path.join(root, 'node_modules/postject/dist/cli.js');
execFileSync(process.execPath, [postject, exe, 'NODE_SEA_BLOB', blob,
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(isMac ? ['--macho-segment-name', 'NODE_SEA'] : [])], // macOS binaries need a segment name
  { stdio: 'inherit' });

if (isMac) execFileSync('codesign', ['--sign', '-', exe]); // "-" = ad-hoc signature
if (!isWin) fs.chmodSync(exe, 0o755);                     // mark as executable on macOS/Linux

// -------------------------------------------------------------------------------------
// 4. Clean up: only the executable is needed.
// -------------------------------------------------------------------------------------
for (const f of [bundle, seaConfig, blob]) fs.rmSync(f);
console.log('built:', exe);
