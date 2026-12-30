# obd-mcp

An MCP server that lets Claude read your car's sensors and fault codes through a cheap ELM327 OBD-II adapter. Ask in plain language ("is my coolant temperature normal?", "why is the check-engine light on?") and Claude calls the right tools, reads the car, and explains the result.

Use it in three ways, all at the same time:

- **Ask anything in your own words**: "my car shakes at idle, what could it be?"
- **Pick a ready-made workflow** for the common cases: `/obd:check-engine`, `/obd:health-check`, `/obd:used-car-check`, `/obd:mileage-check`... (see [Workflows](#ready-made-workflows))
- **Hand a hard case to the `mechanic` agent**, which takes several rounds of readings and returns a diagnosis

You can also watch the car live on a [dashboard](#live-dashboard) in your browser or on your phone: `/obd:dashboard`.

It's read-only by design. The only thing it can change is clearing fault codes, and that tool refuses to run without explicit confirmation.

For a full technical walkthrough (architecture, protocols, byte-level decoding, message traces and diagrams), see the Word document [`docs/obd-mcp-technical-guide.docx`](docs/obd-mcp-technical-guide.docx).

<img src="assets/system-overview.png" alt="Health check summary of items needing attention" width="700">

## What you need

- **Node.js 20.11 or newer** to run from source or build. Check with `node --version`.
- **An ELM327 adapter** for a real car (not needed to try it, there's a built-in simulator):
  - **USB or Bluetooth Classic**: appears as a serial port (`COM5` on Windows, `/dev/rfcomm0` on Linux, `/dev/tty.OBDII` on macOS)
  - **WiFi**: usually reachable at `tcp://192.168.0.10:35000` once you join the adapter's WiFi network
  - BLE-only adapters (some iPhone-focused models) are **not** supported
- **Ignition ON** (or the engine running) when reading a real car

## Quick start (no car needed)

```bash
git clone https://github.com/MKarapiperakis/obd-mcp.git
cd obd-mcp
npm install
npm test
```

`npm test` first runs the driver tests (`test/driver.js`): long multi-line fault-code replies, late replies after a timeout, an adapter that never answers, a car that doesn't answer the fault-code request, cut-off sensor replies, unknown sensor names, the mileage counters (including a multi-frame engine run time and what clearing codes resets), two overlapping connects and a dropped connection, all against a fake adapter. Then the brand sensor tests (`test/brand.js`): every file in `data/brands`, checked against replies recorded from real cars. Next come the dashboard tests (`test/dashboard.js`): who can open the page, live data, phone access, malformed requests and an adapter that drops replies. They never open anything to the network. Then it starts the server exactly the way Claude does, connects to the simulator, calls every tool, checks the workflow prompts and checks the results, including setting the car model and exporting a PDF report (in English and in another language, with and without the readings appendix, and that a file name can't escape the report folder). It also checks that misspelled sensor names are caught, that a log stopped mid-reading doesn't leak into the next one, that a log with a cut-off last line can still be analysed, and that `analyse_log` refuses files outside the log folder. Last, it connects over TCP to a fake WiFi adapter and cuts the connection during a drive log. It should end with `all checks passed`.

The simulator is a fake idling engine that warms up over about two minutes, has one stored fault code (`P0171`, system too lean), one unfinished readiness self-test and a consistent mileage history (98,450 km on the ECU odometer, 2,140 engine hours), so every feature can be tried at a desk. It answers the way a modern CAN car does, including long replies split over several lines (the VIN, three or more fault codes, or the engine run time). `sim` plays a VW whose control modules (ABS, airbag...) speak UDS; `sim:kia` plays a 2013 Kia whose modules only speak KWP2000, the older protocol, to try the module commands on an older car; `sim:drive` plays the VW on the road, in a one-minute loop of pulling away, cruising, overtaking and stopping, to try the live dashboard; `sim:i20` plays a 2021 Hyundai i20 on the road, to try the [brand sensors](#brand-sensors).

## Connect it to Claude

### Claude Code: install as a plugin (recommended)

The repository is also a Claude Code plugin. One command installs the MCP server together with the workflow commands, the diagnostics skill and the mechanic agent:

```
/plugin install obd --marketplace MKarapiperakis/obd-mcp
```

(On Claude Code versions before 2.1.275: `/plugin marketplace add MKarapiperakis/obd-mcp`, then `/plugin install obd@obd-mcp`.)

Claude Code asks for the optional **Adapter** setting (`COM5`, `tcp://192.168.0.10:35000`, `sim`...). Leave it empty and Claude will find the adapter and ask you when needed. Change it later with `claude plugin configure obd`.

The first start installs the server's dependencies (`npm install`, about 20 seconds). If Claude Code reports that the obd server failed to start, run `npm install` once in the plugin folder and restart.

To try the plugin from a local clone without installing it: `claude --plugin-dir /path/to/obd-mcp`.

**Getting new versions.** Plugins from this marketplace don't update on their own by default. Either turn on automatic updates once: type `/plugin`, open **Marketplaces**, select **obd-mcp** and choose **Enable auto-update** (Claude Code then checks at startup and asks you to restart when there's a new version). Or update by hand whenever you like:

```
claude plugin marketplace update obd-mcp
claude plugin update obd@obd-mcp
```

Then restart Claude Code. `claude plugin list` shows the installed version.

### Claude Code: server only

```bash
claude mcp add obd -e OBD_TARGET=sim -- node /full/path/to/obd-mcp/src/index.js
```

On Windows, for example:

```powershell
claude mcp add obd -e OBD_TARGET=sim -- node C:\Users\you\Desktop\obd-mcp\src\index.js
```

This adds the tools and the server's workflow prompts (as `/mcp__obd__check_engine` etc.), without the plugin's skill and agent. Start a new Claude Code session and ask *"any fault codes on my car?"*. Replace `sim` with your adapter (`COM5`, `tcp://192.168.0.10:35000`) when you're ready for the real thing. Remove it again with `claude mcp remove obd`.

### Claude Desktop

Open **Settings → Developer → Edit Config** and add the server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "obd": {
      "command": "node",
      "args": ["C:\\Users\\you\\Desktop\\obd-mcp\\src\\index.js"],
      "env": { "OBD_TARGET": "sim" }
    }
  }
}
```

Restart Claude Desktop. The tools appear under the tools icon in the chat box, and the ready-made workflows under the **+** menu → **obd**.

`OBD_TARGET` is optional. Without it, Claude calls the `connect` tool itself when needed (you can tell it "connect to COM5").

## Ready-made workflows

Common diagnostic tasks, each a fixed sequence of readings plus what "normal" looks like. Free-text questions work just as well; these make the common cases quick and complete.

| Claude Code plugin | Server prompt (Claude Desktop **+** menu, or `/mcp__obd__<name>`) | What it does |
|---|---|---|
| `/obd:check-engine [symptoms]` | `check_engine` | Reads the codes, the freeze frame (when it happened) and the live data that confirm or rule out the usual causes; ranks causes, urgency, next steps |
| `/obd:health-check` | `health_check` | Codes, readiness, all sensors and battery in one table with OK / watch / problem |
| `/obd:all-sensors` | `all_sensors` | Every sensor the car reports in one table: sensor, value and a short explanation of what it means and whether it looks normal; lists the sensors the car doesn't support |
| `/obd:dashboard [adapter] [phone]` | `dashboard` | Opens a [live dashboard](#live-dashboard) in your browser: gauges, charts, fault codes and readiness. With `phone`, also shows a QR code to open it on your phone |
| `/obd:module-codes [warning light]` | `module_codes` | Fault codes from every control module, not only the engine: ABS, airbag, gearbox, power steering, cluster, body (VW group, Ford, Hyundai/Kia, Toyota/Lexus; engine and gearbox on other makes). Read-only |
| `/obd:module-summary [module address]` | `module_summary` | One line per control module: number of fault codes, faults it can detect, and how many of its self-tests haven't run since its codes were cleared (spots modules cleared recently, e.g. before a sale). With an address, lists every code that module supports. Read-only |
| `/obd:module-vins [what you know]` | `module_vins` | The VIN stored in each control module, compared with the car's own VIN: a different or blank VIN shows a module that was replaced or comes from another car. Read-only |
| `/obd:battery-check` | `battery_check` | Battery voltage engine off vs running: weak battery or charging fault |
| `/obd:warm-up-test [minutes]` | `warm_up_test` | Logs coolant while warming up: thermostat stuck open, overheating |
| `/obd:fuel-trims [symptoms]` | `fuel_trims` | Lean / rich analysis from fuel trims and air flow |
| `/obd:drive-log [what to look for]` | `drive_log` | Records a drive, analyses it once you're parked |
| `/obd:clear-codes` | `clear_codes` | Records the codes, explains what clearing resets, asks for confirmation, clears and verifies |
| `/obd:used-car-check [context]` | `used_car_check` | VIN, codes, readiness, distance since codes were cleared and a quick mileage check: spots recently hidden faults |
| `/obd:mileage-check [dashboard km]` | `mileage_check` | Every distance and engine-time counter the car reports (ECU odometer, engine hours, counters since codes were cleared) in one table, each source explained, checked against the dashboard odometer for signs of a rollback |
| `/obd:emissions-ready [country]` | `emissions_ready` | Would it pass an OBD/emissions inspection now, and how to get the monitors ready |
| `/obd:remember [what happened]` | `remember` | Saves a fault or repair in the car's [history](#car-history), after showing you the text |
| `/obd:history [nickname, code or symptom]` | `history` | Has this happened before, and what fixed it? Also deletes events: `/obd:history delete golf` |
| `/obd:export-report [file name / focus]` | `export_report` | Saves the conversation as a PDF report: every question you asked with the answer, a findings table with OK / watch / problem, actions taken, next steps, plus an appendix with the raw readings of the session. Default folder `~/obd-mcp-reports` |

Text after a command is passed along, so `/obd:check-engine rough idle when cold` combines the workflow with your own description.

**The car model (optional).** Knowing the make, model, year and engine helps Claude read manufacturer-specific codes, use diesel or petrol ranges and check a model's known weak points first. If the car isn't known yet, every workflow asks for it once at the start and you can skip it. To avoid the question, set it once: the plugin's **Car** setting (`claude plugin configure obd`), `OBD_VEHICLE` for the server, or the `vehicle` argument of the server prompts. Leave it empty if you check different cars (e.g. used cars before buying).

## Live dashboard

`/obd:dashboard` (or just *"open the live dashboard"*) opens a page in your browser with gauges, charts of up to the last 10 minutes, fault codes and readiness. The readings go straight from the car to the page, so watching it uses no tokens, and you can keep asking Claude questions while it is open.

<img src="assets/dashboard.png" alt="Live dashboard with gauges, fault codes and charts, and a tooltip explaining the long-term fuel trim" width="700">

To try it without a car, connect to `sim:drive`, a simulated car being driven: `/obd:dashboard sim:drive`. Or without Claude, from a clone: `npm run dashboard`.

- **Tooltips.** Hover over anything (or reach it with Tab, or tap it) to see what it means in plain words, what is normal, and what the current value says. The ranges are for petrol engines, the same ones Claude uses.
- **Charts.** Move the mouse over a chart, or tap it or slide a finger along it, to see the values at that moment in all charts. **Pause** holds them still; **Show as table** gives the lowest, average and highest value of each sensor.
- **Old readings are marked.** If the car stops sending a value, its gauge turns grey and shows when it was last read.
- **Speed.** An OBD adapter reads one sensor at a time. Rpm, speed, load and throttle are read in every round and the other sensors in turn. While Claude scans all the modules, the page waits.
- **Private.** The page is served on `127.0.0.1` only, with a random token in its address, and loads nothing from the internet.
- **Read-only.** There is no button to clear codes; that stays in the chat, with your confirmation.
- The car is only read while the page is open, and the page works as long as the Claude session runs. Don't watch it while driving: leave that to a passenger.

- **Your model's own sensors.** For supported models a section with [brand sensors](#brand-sensors) appears, such as tyre pressures.

### On your phone

<img src="assets/dashboard-phone.png" alt="The dashboard on a phone" width="240">

1. Connect the phone to the same network as the computer: your WiFi, or the phone's own hotspot when you're in the car.
2. Click **Open on phone** on the dashboard, or type `/obd:dashboard phone`.
3. Scan the QR code with the phone's camera and open the link.

The first time, Windows may ask whether Node.js may use the network: allow it. If Windows has marked your network as **public**, allow it on public networks too, or better, mark your home network as **private** in Settings → Network & internet.

Phone access is **off until you turn it on**, and ends when you turn it off or close the Claude session. Each time gives a new link; the old one stops working. The phone can watch and re-read the fault codes, but not clear them. The link isn't encrypted, so others in the same network could see the readings: use it on your own WiFi or hotspot, not on public WiFi. The QR code is made on your computer, not by an online service.

## What the Claude Code plugin contains

Installing the `obd` plugin adds all of the following at once. Each part also has its own file in this repository, listed in the last column.

| Part | Name | How you use it | File |
|---|---|---|---|
| MCP server | `obd` | Started automatically; gives Claude the [25 tools](#tools-claude-can-use). See them with `/mcp` | `.claude-plugin/plugin.json`, `scripts/plugin-start.js`, `src/` |
| Commands (18) | `/obd:check-engine`, `/obd:health-check`, `/obd:all-sensors`, `/obd:dashboard`, `/obd:module-codes`, `/obd:module-summary`, `/obd:module-vins`, `/obd:battery-check`, `/obd:warm-up-test`, `/obd:fuel-trims`, `/obd:drive-log`, `/obd:clear-codes`, `/obd:used-car-check`, `/obd:mileage-check`, `/obd:emissions-ready`, `/obd:remember`, `/obd:history`, `/obd:export-report` | Type `/obd:` to see the list, with a short description and argument hint for each | `commands/*.md` |
| MCP prompts (18) | `check_engine`, `health_check`, `all_sensors`, `dashboard`, `module_codes`, `module_summary`, `module_vins`, `battery_check`, `warm_up_test`, `fuel_trims`, `drive_log`, `clear_codes`, `used_car_check`, `mileage_check`, `emissions_ready`, `remember`, `history`, `export_report` | The same workflows, served by the MCP server itself, so clients without plugins (Claude Desktop) get them too. In Claude Code: `/mcp__obd__check_engine` | `src/prompts.js` |
| Skill | `obd-diagnostics` | Loaded automatically when you ask about your car in your own words | `skills/obd-diagnostics/SKILL.md` |
| Agent | `mechanic` | Ask for it by name, or Claude hands it a complex case. Listed under `/agents` | `agents/mechanic.md` |
| Settings | Adapter (`target`), Car (`vehicle`, optional) | Asked at install; change with `claude plugin configure obd`. Passed to the server as `OBD_TARGET` and `OBD_VEHICLE` | `.claude-plugin/plugin.json` |
| Marketplace | `obd-mcp` | Lets `/plugin install` find the plugin in this repository | `.claude-plugin/marketplace.json` |

The plugin has no hooks, output styles or other components: nothing runs unless you or Claude call it.

**Commands** are the ready-made workflows in the table above. Each is a Markdown file whose text becomes your message to Claude, with `$ARGUMENTS` replaced by whatever you typed after the command. They all start by making sure the adapter is connected, and they all follow the `obd-diagnostics` skill.

**The `obd-diagnostics` skill** is Claude's reference for car questions. It contains:
- the diagnostic method: connect first, ask (optionally, once) which car it is, start with readiness and fault codes, then read only the live data that tests a hypothesis, and combine readings rather than trusting one value
- normal ranges for coolant, idle rpm, fuel trims, battery and charging voltage, engine load, intake air temperature, air flow and manifold pressure
- how to read fault codes (P/C/B/U, generic vs manufacturer-specific, the common code families), stored, pending and permanent codes, and the freeze frame
- what readiness monitors mean, and why "all incomplete" is a red flag on a used car
- how to check the mileage: compare the ECU's odometer and engine hours with the dashboard, and which counters can never exceed the total
- how to use the car's history: as a hint, saved and deleted only after your yes
- safety rules: never clear codes without your explicit confirmation, never use it while driving, and stop driving for brakes, steering, airbags, overheating or a flashing check-engine light

Claude loads it on its own whenever you ask about a warning light, a code, a noise, a smell, poor fuel economy, an inspection, a used car or its mileage, even if you don't mention OBD. Free-text questions therefore follow the same method as the commands.

**The `mechanic` agent** handles complex cases (an intermittent fault, several codes at once, symptoms without codes) in its own context, so your conversation only receives the conclusion. It forms hypotheses, chooses the readings that tell them apart, repeats readings cold and warm or at idle and 2500 rpm, and lists physical checks when the data can't decide. It never clears fault codes. It finishes with a short report: verdict and confidence, evidence with values, other possibilities, and next steps with urgency. Ask *"use the mechanic agent to find out why my car hesitates"*.

## Using a real car

1. Plug the adapter into the OBD-II port (under the dashboard, usually near the steering column) and turn the ignition ON.
2. Find the adapter:
   - **USB**: run `npm run try:transport` and look at the serial ports list for the new one.
   - **Bluetooth (Windows)**: pair it in Settings (PIN is usually `1234` or `0000`), then open Device Manager → Ports (COM & LPT) and use the **outgoing** COM port.
   - **Bluetooth (Linux)**: `sudo rfcomm bind 0 <adapter-MAC>`, then use `/dev/rfcomm0`.
   - **WiFi**: join the adapter's WiFi network, then use `tcp://192.168.0.10:35000`.
3. Check it works before involving Claude:

   ```bash
   npm run try:driver -- COM5
   ```

   This connects, reads a few sensors, the fault codes and the VIN, and prints the results. It never clears codes on a real car.
4. Set `OBD_TARGET` to the same value in your Claude config.

## Build a single executable (optional)

To run the server on a machine without Node.js, package it into one file:

```bash
npm run build:exe                      # -> dist/obd-mcp.exe (Windows) or dist/obd-mcp
node test/smoke.js dist/obd-mcp.exe    # run the same test against the built file
```

Then point Claude at the executable instead of `node`:

```json
{ "mcpServers": { "obd": { "command": "C:\\Tools\\obd-mcp.exe", "env": { "OBD_TARGET": "COM5" } } } }
```

Notes:
- **Build on the OS you'll run it on.** A Windows build gives a Windows `.exe` only.
- The `warning: The signature seems corrupted!` message during the build is expected. Windows SmartScreen may warn the first time you run the exe, because it isn't code-signed.
- The serial-port driver is embedded in the exe and extracted to your temp folder on first run.

## Brand sensors

Every car reports the same standard sensors. Many cars know more, such as tyre pressures, but where to ask and how to read the answer differs per model and year. The files in [`data/brands`](data/brands) hold that information, one file per model.

| Model | Sensors | Tested on |
|---|---|---|
| Hyundai i20 | Mileage in the instrument cluster, 4 tyre pressures, 4 wheel speeds, engine oil temperature, battery voltage | 2021 (recorded replies) |

Tell Claude the make, model and year, then ask for example *"what are my tyre pressures?"*, or open the dashboard. On a model year that wasn't tested, the values are still read, with a warning. To try it without a car: *"connect to sim:i20, my car is a 2021 Hyundai i20"*, or from a clone `npm run dashboard -- sim:i20`.

To add a model you add a file, no code: see [`data/brands/README.md`](data/brands/README.md).

Vehicle signal definitions adapted from the [OBDb](https://github.com/OBDb), by OBDb contributors, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## Car history

Normally every chat starts from zero. If you save what happened to your car, a later chat can find it: *"P0171 is back. In October, cleaning the air flow sensor fixed it."*

1. After a diagnosis or a repair, type `/obd:remember cleaning the air flow sensor fixed it`, or say yes when Claude offers to save it. The first time, Claude asks for a nickname for the car, such as "golf".
2. Claude shows the exact text. It is saved only after you say yes.
3. Next time the same fault code appears, Claude sees the old event together with the code and tells you. You can also ask: `/obd:history`, *"has this happened before?"* or *"it came back"*.

There is nothing to set up, and no account. To try it without a car: *"connect to sim"*, then `/obd:check-engine`.

- **Where it is.** In files on your computer, in `~/obd-mcp-history`, one small file per event. Claude Code and Claude Desktop on the same computer share it. It doesn't sync to other computers; to move it, copy the folder.
- **What is saved.** Date, codes, mileage, key readings, symptoms, likely cause, repair, whether the codes were cleared, the car's model and nickname, and a status: open, fixed or came back.
- **Private.** The VIN is not stored, only a code made from it that recognises the same car. That code isn't encryption: someone who already has your VIN could check whether it matches. Claude is told to leave out number plates, names and places. As with every reading, what Claude reads from the history becomes part of your chat with Claude.
- **Cars don't mix.** Each car has its own history, and simulated cars are kept apart from real ones. A car that doesn't report its VIN is found by its nickname, so then you say which car it is. The same goes for the first save if the car isn't connected; Claude links the two once you confirm.
- **A hint, not a diagnosis.** The same code can have another cause this time. Claude compares the old readings with today's.
- **Deleting.** `/obd:history delete golf` deletes a car's events after you confirm. Nothing changes on the car. You can also delete the files yourself.

## npm scripts

| Command | What it does |
|---|---|
| `npm start` | Run the MCP server on stdio (normally Claude starts it for you) |
| `npm test` | Driver tests, brand sensor tests, car history tests, dashboard tests, then an end-to-end test of every tool against the simulator |
| `npm run build:exe` | Build `dist/obd-mcp(.exe)` |
| `npm run check:pids` | Check the byte-to-value formulas against hand-worked examples |
| `npm run try:sim` | Talk to the simulator directly and see raw vs decoded replies |
| `npm run try:transport -- <target>` | Send raw commands to an adapter and print exactly what comes back |
| `npm run try:driver -- <target>` | Use the driver: sensors, fault codes, VIN, battery voltage |
| `npm run dashboard -- <target>` | Open the live dashboard without Claude (default: `sim:drive`) |

`<target>` is `sim` (the default), a serial port such as `COM5`, or `tcp://host:port`.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `OBD_TARGET` | none | Connect automatically on start: `sim`, `sim:kia`, `sim:drive`, `sim:i20`, `COM5`, `/dev/rfcomm0`, `tcp://192.168.0.10:35000` |
| `OBD_BAUD` | `38400` | Serial speed. Try `9600` or `115200` if connecting times out |
| `OBD_MCP_LOG_DIR` | `~/obd-mcp-logs` | Where drive logs (`.jsonl`) are saved |
| `OBD_MCP_REPORT_DIR` | `~/obd-mcp-reports` | Where exported conversation reports (`.pdf`) are saved |
| `OBD_MCP_HISTORY_DIR` | `~/obd-mcp-history` | Where the [car history](#car-history) is saved |
| `OBD_MCP_PDF_FONT` / `OBD_MCP_PDF_FONT_BOLD` | a system font | A `.ttf` font for the PDF reports. By default Arial or Segoe UI (Windows), Arial (macOS), DejaVu / Liberation / Noto Sans (Linux) is embedded, so Greek and other non-Latin text prints correctly. Without any of them the report falls back to Helvetica, which only covers Western European letters |
| `OBD_DASHBOARD_PORT` | any free port | Fixed port for the live dashboard |
| `OBD_VEHICLE` | none | The car, in free text, e.g. `2015 VW Golf 1.4 TSI petrol`. Without it, Claude asks once (optional) |

## Tools Claude can use

| Tool | What it does |
|---|---|
| `list_adapters` | Lists serial ports, plus connection hints for WiFi and Bluetooth |
| `connect` / `disconnect` / `get_status` | Manage the adapter connection |
| `list_sensors` | The sensor names this server can decode |
| `read_live_data` | Current values: rpm, speed, temperatures, load, fuel trims, voltage, fuel level (or the sensors you name). A misspelled name gets a note; the other sensors are still read |
| `read_all_sensors` | Every sensor the server knows, read once: the ones the car reports (value and unit) and a list of the ones it doesn't support |
| `read_brand_sensors` | The sensors of this brand and model beyond the standard ones (UDS `22`): see [Brand sensors](#brand-sensors). Needs the make, model and year; says which models are supported and whether the year was tested |
| `open_dashboard` | Start the live dashboard and open it in the browser. With `phone_access: true`, also make it reachable from a phone in the same network and show a QR code; `false` turns that off |
| `read_fault_codes` | The engine's stored codes such as `P0171`, plus pending codes (noticed, not confirmed yet) and permanent codes (emissions faults that clearing doesn't remove, about 2010 on). Claude explains what they mean. If you saved events with the same codes, they are included (also in `read_module_codes`) |
| `read_freeze_frame` | The sensor values the engine computer saved when it stored a fault (OBD mode `02`): speed, rpm, temperature, load, fuel trims and more, as far as the car stores them. Shows when the fault happens. Clearing the codes erases it |
| `read_module_codes` | Fault codes from every control module the server knows for the car's make (UDS `19 02`, fault statuses only; older modules that refuse UDS are asked again in KWP2000, `18`): engine, gearbox, ABS, airbag, power steering, cluster, body. Make from `set_vehicle` or the VIN. CAN cars only. Module addresses: `src/modules.js` |
| `read_module_summary` | Per module: number of fault codes (UDS `19 01`), number of faults it can detect and how many of its self-tests haven't run since its codes were cleared (`19 0A`). With `module`, also every code that module supports |
| `read_module_vins` | The VIN each module stores (UDS `22 F190`, KWP2000 `1A 90`), compared with the car's own: matches, partial, blank or different |
| `read_readiness` | Check-engine light on/off, code count, and emissions readiness monitors (self-tests) |
| `clear_fault_codes` | Clears codes and the check-engine light. Requires `confirm: true`; also resets readiness monitors |
| `read_vehicle_info` | VIN and battery voltage |
| `start_logging` / `stop_logging` | Record a drive to a JSONL file and get min/max/average per sensor. Unknown sensor names are refused at the start |
| `set_vehicle` | Remember the car (make, model, year, engine, fuel...) the user described. Shown by `get_status` and in reports |
| `save_report` | Save a PDF report of the conversation. Claude fills in the summary, questions and answers, findings, actions and next steps; the server adds a header (date, car, VIN, adapter) and an appendix of every reading taken in the session. Only writes `.pdf` files in the report folder |
| `save_event` | Save a fault or repair in the [car's history](#car-history), or update a saved one. Requires `confirm: true`, after showing you the text |
| `read_history` | Past events of the connected car, or of a car by nickname. Works without an adapter |
| `delete_history` | Delete events, or a car's whole history. Requires `confirm: true` |
| `analyse_log` | Summarise a saved log (the most recent by default). Only reads `.jsonl` files in the log folder; a line cut off by a crash is skipped and counted in `skipped_lines` |

## Project layout

```
src/pids.js          OBD-II formulas: raw bytes -> values, and fault-code decoding
src/simulator.js     fake ELM327 + idling engine with a P0171 code
src/transports.js    byte connections: serial (USB/Bluetooth), TCP (WiFi), simulator
src/elm327.js        adapter driver: command queue, setup, reply parsing
src/safety.js        read-only guard: every command is checked before it is sent
src/modules.js       control-module addresses per make, UDS fault-code decoding
src/brand-sensors.js brand sensors: finds the car's data file, asks its ECUs, applies the formulas
src/brand-data.js    loads the files in data/brands
src/index.js         MCP server and tool definitions
src/prompts.js       ready-made workflows offered as MCP prompts
src/report.js        PDF layout of the conversation report (pdfkit)
src/history.js       car history: one file per event, on this computer
src/dashboard.js     live dashboard: local web server and polling loop
src/dashboard-page.js  the dashboard page (HTML, CSS, browser JavaScript)
src/dashboard-help.js  texts of the dashboard's tooltips
src/phone.js         phone access: this computer's network address and the QR code
test/driver.js       driver tests against a fake adapter (multi-line replies, timeouts, drops)
test/brand.js        brand sensor tests, against replies recorded from real cars
test/history.js      car history tests: recognising cars, updates, damaged files
test/dashboard.js    dashboard tests: access checks, live data, phone access, dropped replies
test/smoke.js        end-to-end test through a real MCP client
scripts/build-exe.js single-executable build
scripts/plugin-start.js  starts the server for the Claude Code plugin (installs dependencies on first run)
scripts/try-*.js     small scripts for exploring each layer
.claude-plugin/      Claude Code plugin and marketplace manifests
commands/            the /obd:* workflow commands (same workflows as src/prompts.js)
skills/              obd-diagnostics skill: method, normal ranges, safety rules
agents/              mechanic agent
data/brands/         brand sensors: one file per model (CC BY-SA 4.0)
docs/                technical guide (Word document)
```

## Adding a workflow

Add an entry to `PROMPTS` in `src/prompts.js` (for every MCP client) and a matching `commands/<name>.md` (for the Claude Code plugin), then update the prompt count in `test/smoke.js`. Check the plugin with `claude plugin validate .`.

## Adding a sensor

Add an entry to `PIDS` in `src/pids.js` with the formula from the [OBD-II PID list](https://en.wikipedia.org/wiki/OBD-II_PIDs). To test it without a car, add a matching line in `src/simulator.js` that encodes a value the opposite way. Not every car supports every PID; unsupported ones come back as `null` with a note.

To show it on the live dashboard too, add its name to `FAST` or `SLOW` in `src/dashboard.js`, its label, decimals and place to `src/dashboard-page.js`, and its tooltip to `src/dashboard-help.js`. The normal ranges in the tooltips are those of `skills/obd-diagnostics/SKILL.md`: change them in both places.

## Troubleshooting

| Problem | Try |
|---|---|
| `The adapter on COM5 did not respond correctly (Timeout waiting for reply to ATZ)` | Wrong port or wrong baud rate. Try `OBD_BAUD=9600` or `115200`. The server stays disconnected, so just call `connect` again |
| `Connection to the adapter was lost` | The WiFi or Bluetooth link dropped, or the USB adapter was unplugged. Reconnect (rejoin the adapter's WiFi if needed) and call `connect` again. A running drive log stops at that moment; `get_status` shows why, and `stop_logging` still returns what was recorded |
| `The car did not answer the fault-code request` | The adapter answered but the car didn't (`UNABLE TO CONNECT`, `CAN ERROR`...), usually because the ignition is off. Turn it on and ask again. This is reported as an error on purpose: "no answer" must never look like "no fault codes" |
| One request timed out, the next is a few seconds slow | Expected: after a timeout the server stops the adapter and throws away its late answer (up to 2 s), so it can't be mistaken for the next reply |
| `Unknown sensor name(s): ...` from `start_logging`, or `unknown sensor name` notes in live data | A misspelled sensor. `list_sensors` shows the valid names (`rpm`, `coolant_temp`...) |
| `Only drive logs (.jsonl files in ...) can be analysed` | `analyse_log` only reads logs in the log folder (`~/obd-mcp-logs`, or `OBD_MCP_LOG_DIR`). Pass the file name, or omit it for the newest log |
| A value is `null` with `unparsed reply: ...` | The car's answer was cut short or not in the expected format. Read it again; if it keeps happening, that sensor isn't reliable on this car |
| Connects, but every value is `null` | Turn the ignition ON. Some older or non-EU cars use protocols cheap clones handle poorly |
| First reading is very slow | Normal: the adapter is detecting the car's protocol, which can take 10+ seconds on clones |
| `ECONNREFUSED` / timeout on `tcp://` | Make sure your computer is on the adapter's WiFi network |
| Port is busy | Close other OBD apps (Torque, OBD Auto Doctor...) that hold the port open |
| The phone can't open the dashboard | Check that both are in the same network (guest WiFi often keeps devices apart) and that the Windows firewall allows Node.js on this type of network. See [On your phone](#on-your-phone) |
| `This link is no longer valid` on the dashboard | The link changes each time the server starts or phone access is turned on. Ask for the dashboard again, or scan the new QR code |
| A gauge is grey with `Last read ...` | The car or adapter stopped answering for that sensor. It comes back by itself with the next reply; if all of them are grey, check the ignition and the adapter |
| Tools don't appear in Claude | Check the path in the config, then fully restart the app. Claude Desktop logs are under Settings → Developer |

## Safety

> **Disclaimer: read-only by design.** obd-mcp only **reads** data from your car. It never writes, codes, calibrates, reprograms or runs tests on any control module. The one exception is clearing fault codes, and only after you confirm it. Readings and Claude's interpretation are a well-informed starting point, **not a substitute for a professional inspection**, especially for brakes, steering, airbags or overheating. You use this tool at your own risk.

**Don't use it while driving.** Start a log, drive, and review it once you're parked.

**Why read-only.** Modern cars have many control modules (engine, gearbox, ABS, airbag, body...) that speak a diagnostic language called UDS. Besides reading, UDS can write settings, run actuator tests and reprogram modules. Done wrong, those can disable safety systems, damage a module or move parts while someone is working on the car, and some (changing the mileage or VIN, defeating emissions systems) are illegal. Those jobs belong in a garage or a dedicated tool for your make, so obd-mcp leaves them out entirely.

**How it's enforced.** Every command passes a guard in the driver (`src/safety.js`) before it is sent. Only read services are allowed:

| Allowed | What it does |
|---|---|
| OBD modes `01`, `02`, `03`, `06`, `07`, `09`, `0A` | Live data, freeze frames, fault codes, test results, vehicle info |
| UDS `19`, `22` | Read fault code information, read data by identifier |
| KWP2000 `17`, `18`, `1A`, `21` | The same reads on older modules (KWP2000, the protocol before UDS): fault codes, ECU identification, data |
| UDS `10 01`, `10 03`, `3E` | Default and extended diagnostic session (needed by some reads), keep-alive |
| OBD `04`, UDS `14` | Clear fault codes: **only** through `clear_fault_codes` with `confirm: true` |

Everything else is refused before it reaches the adapter, including writes (`2E`, KWP2000 `3B`), KWP2000 actuator control and routines (`30`, `31`–`33`), actuator control (`2F`), routines (`31`), security access (`27`), ECU reset (`11`), reprogramming (`34`–`38`, `3D`), the programming session (`10 02`), raw CAN mode (`ATCAF0`) and OBDLink raw-frame commands (`ST...`). Claude is also told (server instructions, skill, workflows) never to recommend such actions with any tool, and to point to a garage instead.

## Live Demo

The extension was tested live using a **Vgate iCar Pro 2S OBD2 Bluetooth adapter** on a **2014 diesel** vehicle.

<img src="assets/vgate-icar-pro-2s-adapter.png" alt="Vgate iCar Pro 2S OBD2 Bluetooth adapter" width="300">

> **Note:** Newer vehicles (roughly 2019 and later) usually support more OBD-II parameters, so they can return more data.

## Setup (Windows - Bluetooth)

1. **Plug in the adapter.** Connect the OBD-II adapter to your car's diagnostic port. It's usually under the dashboard, near the steering column.

<img src="assets/obd-port-plug-in.png" alt="Adapter plugged into the OBD-II port" width="500">

2. **Pair over Bluetooth.** Open **Settings → Bluetooth & devices** and select **Add device**.

<img src="assets/bluetooth-add-device.png" alt="Windows Bluetooth &amp; devices, Add device" width="500">

3. **Choose the adapter.** You may see more than one option. In the demo, two showed up: `Android-Vlink` and `IOS-Vlink`. Select **`Android-Vlink`**.

<img src="assets/bluetooth-select-adapter.png" alt="Selecting the Android-Vlink adapter" width="500">

4. **Enter the PIN.** If you're asked for a PIN, try `1234`. If that doesn't work, try `0000`.

<img src="assets/bluetooth-enter-pin.png" alt="Entering the Bluetooth PIN" width="500">

5. **Find the COM port.**
   - Scroll down and open **More Bluetooth settings → COM Ports**.
   - Find the entry whose direction is **Outgoing** for the adapter (in the demo it was `COM4`).
   - **Write this port down.** Claude will need it in a later step.

<img src="assets/bluetooth-com-ports.png" alt="Bluetooth COM Ports with the outgoing port" width="500">

6. **Open Claude Code.** Start Claude Code in a terminal. If you've installed the extension as described above, type `/obd:` to see all the available commands.

<img src="assets/claude-obd-commands.png" alt="Available /obd: commands in Claude Code" width="700">

7. **Run a command.** For example:
   ```
   /obd:health-check
   ```
   The first time you run a command, Claude tries to connect to the adapter and lists every port it finds. **Select the port you noted in step 5** (e.g. `COM4`).

<img src="assets/select-com-port.png" alt="Selecting the COM port in Claude Code" width="700">

8. **Enter your car model (optional).** Claude will ask for your car's details, for example `Toyota Yaris 2015 1.33 petrol`. This helps it look up model-specific information when needed.

<img src="assets/enter-car-model.png" alt="Entering the car model" width="700">

9. **Review the results.** The results appear in a table with these columns:

   | Parameter | Value | Normal Range | Status |
   |-----------|-------|--------------|--------|

   Only parameters your vehicle supports are shown. A short summary follows the table.

<img src="assets/health-check-results-table.png" alt="Health check results table" width="700">

<img src="assets/health-check-summary.png" alt="Health check summary of items needing attention" width="700">


10. **Export a report.** Once you've run the checks you need, create a PDF report of all findings with:
    ```
    /obd:export-report
    ```


## License

MIT, see [LICENSE](LICENSE). The files in `data/brands` are adapted from the [OBDb](https://github.com/OBDb) and licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) instead: see [`data/brands/README.md`](data/brands/README.md).
