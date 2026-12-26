// The live dashboard on its own, without Claude. Stop it with Ctrl+C.
//
//   npm run dashboard                  -> simulator, driving
//   npm run dashboard -- sim           -> simulator, idling
//   npm run dashboard -- sim:i20       -> simulator, a 2021 Hyundai i20 with its brand sensors
//   npm run dashboard -- COM5          -> real adapter (ignition ON)
import { Elm327 } from '../src/elm327.js';
import { Dashboard, openInBrowser } from '../src/dashboard.js';

const target = process.argv[2] ?? 'sim:drive';
const elm = new Elm327();
const car = process.env.OBD_VEHICLE || (target === 'sim:i20' ? '2021 Hyundai i20' : null);
const dashboard = new Dashboard({ elm, getContext: () => ({ vehicle: car, logging: false }), getVehicle: () => car && { description: car } });

const url = await dashboard.start(Number(process.env.OBD_DASHBOARD_PORT) || 0);
console.log(`dashboard: ${url}\nCtrl+C to stop`);
if (!process.env.OBD_NO_BROWSER) await openInBrowser(url);

console.log(`connecting to ${target} ...`);
await elm.connect(target, Number(process.env.OBD_BAUD) || undefined);
console.log('connected');
