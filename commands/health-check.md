---
description: Full health check — fault codes, readiness, every live sensor and battery, with anything abnormal flagged
argument-hint: "[adapter, e.g. COM5 — optional]"
---
Give my car a full health check, using the obd-diagnostics skill. Adapter (may be empty): $ARGUMENTS

1. Call `get_status`. If not connected, connect (to the adapter above if given, otherwise `list_adapters` and ask me). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_fault_codes`, `read_readiness`, `read_vehicle_info`, and `read_live_data` with no sensors. If there is a stored or pending code, also call `read_freeze_frame`.
3. Report as a table: reading, value, normal range, status (OK / watch / problem).
4. End with a short summary of anything that needs attention, most important first.
