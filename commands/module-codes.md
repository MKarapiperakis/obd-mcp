---
description: Fault codes from every control module (ABS, airbag, gearbox, power steering, cluster, body), not only the engine
argument-hint: "[warning light or what you noticed, e.g. ABS light on — optional]"
---
Read the fault codes from all the control modules of my car, not only the engine, using the obd-diagnostics skill. What I noticed (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip; without the make only the engine and gearbox are read). If I answer, call `set_vehicle`.
2. Tell me in one sentence that this only reads data and changes nothing in the car. Then call `read_module_codes`.
3. Show one table: **Module**, **Code** (as returned, e.g. `C0035-1C`), **Meaning** (plain language, including the failure type after the dash, e.g. `1C` = circuit voltage out of range), **State** (active now / stored / pending, and whether the module has a warning light on for it). Group by module, the modules with codes active now first.
4. Below the table: which modules answered without codes (healthy), which refused (with the reason), and which gave no answer. If some modules answered in KWP2000 (`protocol`), say once that they are older modules whose codes have no failure type after the dash. Say clearly that "no answer" means the address isn't used on this car (or the module is asleep), not that the system is fault-free, and that the make-specific addresses come from community sources.
5. End with what needs attention, most important first. Airbag, ABS/brake and power steering faults come first: say whether it is safe to drive or should be checked before driving. For codes that are only stored and not active, explain they may be old (e.g. a past low battery) and that a garage can confirm whether they come back.

Read only: never suggest writing to a module, coding or resetting it. Never clear codes unless I explicitly confirm.
