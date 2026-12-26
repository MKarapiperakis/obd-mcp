// =====================================================================================
// brand-data.js: loads the files in data/brands (see the README there).
//
// On its own, because the single executable has no data folder: scripts/build-exe.js
// replaces this file with one that already contains the data.
// =====================================================================================

import fs from 'node:fs';
import path from 'node:path';

// Returns { sensors: { name: {...} }, brands: { hyundai: { ...brand.json, models: [...] } } }.
// A file with a mistake is skipped with a message, so it can't stop the whole server.
export function loadBrandData(dir) {
  const read = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      console.error(`[obd-mcp] skipped ${file}: ${e.message}`); // stderr, never stdout
      return null;
    }
  };
  const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };

  const brands = {};
  for (const { name } of list(dir).filter((e) => e.isDirectory())) {
    const brand = read(path.join(dir, name, 'brand.json'));
    if (!brand) continue;
    const models = path.join(dir, name, 'models');
    brands[name] = { ...brand, models: list(models).filter((e) => e.name.endsWith('.json')).map((e) => read(path.join(models, e.name))).filter(Boolean) };
  }
  return { sensors: read(path.join(dir, 'sensors.json')) ?? {}, brands };
}

export const BRAND_DATA = loadBrandData(path.join(import.meta.dirname, '../data/brands'));
