---
description: Every live sensor the car reports, in one table with the value and a short explanation of each
argument-hint: "[adapter, e.g. COM5 — optional]"
---
Show me every sensor my car reports, using the obd-diagnostics skill. Adapter (may be empty): $ARGUMENTS

1. Call `get_status`. If not connected, connect (to the adapter above if given, otherwise `list_adapters` and ask me). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_all_sensors`. If the make and model are known, also call `read_brand_sensors`; if it isn't available for this car, just go on.
3. Show one table with a row per reading the car reported, grouped as engine, air and fuel, temperatures, electrical, then distance and time counters. Columns: **Sensor** (plain-language name, e.g. "Coolant temperature" for `coolant_temp`), **Value** (with unit), **Explanation** (one short sentence: what it measures and whether this value looks normal for the current state, e.g. engine off, idling or driving).
4. Below the table, list in one line the sensors this car doesn't support.
5. End with anything that looks abnormal, if any. Don't diagnose further unless I ask.

If a reading is not supported, say so and continue with the rest.
