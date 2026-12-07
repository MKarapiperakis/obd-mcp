#!/usr/bin/env node
// =====================================================================================
// plugin-start.js: how the Claude Code plugin starts the MCP server.
//
// Installing the plugin copies this repository WITHOUT node_modules (they're never in
// git), so src/index.js can't run yet: its imports (MCP SDK, zod, serialport) are
// missing. This launcher installs them the first time, then starts the server.
//
// The first start therefore takes a little longer (npm install, ~10-30 s). If Claude
// Code reports that the obd server failed to start, run `npm install` in the plugin
// folder once (`/plugin` shows where it is) and restart.
//
// Everything npm prints goes to stderr: stdout belongs to the MCP conversation, and
// one stray line there would break it (see the note at the top of index.js).
// =====================================================================================
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');

// Is the MCP SDK installed? It's the first thing index.js imports, so it's a good test.
if (!fs.existsSync(path.join(root, 'node_modules', '@modelcontextprotocol', 'sdk'))) {
  console.error('[obd-mcp] first start: installing dependencies (npm install)...');
  // --omit=dev skips the build tools (esbuild, postject) the server doesn't need.
  // stdio: [stdin ignored, stdout -> stderr (fd 2), stderr -> stderr].
  execSync('npm install --omit=dev --no-audit --no-fund', { cwd: root, stdio: ['ignore', 2, 2] });
}

// Dynamic import (a function call, not an `import` line at the top) so it runs only
// after the install above. Importing index.js starts the server.
await import(pathToFileURL(path.join(root, 'src', 'index.js')).href);
