---
description: Battery and charging check — voltage with the engine off and running
argument-hint: "[engine on/off — optional]"
---
Check my battery and charging system, using the obd-diagnostics skill. Notes (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Unless my notes say so, ask whether the engine is running. Then read `read_vehicle_info` (battery_voltage) and `read_live_data` with `["control_module_voltage", "rpm"]`.
3. Interpret against the voltage ranges in the skill.
4. If only one state was measured, ask me to start (or stop) the engine and read again, then compare both.
