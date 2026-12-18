---
description: Module overview: fault-code count per control module and how many of its self-tests haven't run since its codes were cleared
argument-hint: "[module address to list every code it supports, e.g. 713 — optional]"
---
Give me an overview of all the control modules of my car, using the obd-diagnostics skill. Module address (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip; without the make only the engine and gearbox are read). If I answer, call `set_vehicle`.
2. Tell me in one sentence that this only reads data and changes nothing in the car. Then call `read_module_summary` (with `module` set to the address above, if one was given).
3. Show one table, one row per module that answered: **Module**, **Fault codes**, **Faults it can detect** (`supported_codes`), **Self-tests not run since last clear** (count and %), and a short **Comment**. Modules with fault codes first. If a module address was given, also list every code it supports with its status.
4. Interpret the self-test column: a module with most of its tests not run (roughly above 50 %) had its codes cleared recently or was replaced, unless the car has only been driven a few minutes since; some modules (e.g. parking aid, climate) only test under specific conditions, so a moderate share is normal there. If one module is much higher than the others, point it out. Modules that answered in KWP2000 (`protocol`) only give the code count: show "n/a (KWP2000)" in the self-test column.
5. Below the table, list in one line the modules that refused and the ones that didn't answer ("no answer" is not "no fault"; the make-specific addresses come from community sources).
6. If any module has fault codes, offer to read them in detail (`/obd:module-codes`).

Read only: never suggest writing to a module, coding or resetting it. Never clear codes unless I explicitly confirm.
