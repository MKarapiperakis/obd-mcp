---
description: Fuel mixture analysis — are the fuel trims lean or rich, and why
argument-hint: "[what you noticed — optional]"
---
Analyse my engine's fuel mixture, using the obd-diagnostics skill. What I noticed (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_live_data` with `["short_term_fuel_trim_b1", "long_term_fuel_trim_b1", "maf_rate", "rpm", "engine_load", "coolant_temp", "intake_manifold_pressure"]` three times a few seconds apart, and `read_fault_codes`.
3. Interpret the combined trim (short + long) as described in the skill; trims only mean something once coolant is above ~70 °C.
4. If useful, ask me to hold about 2500 rpm and read again: a vacuum leak improves at higher rpm, a fuel-delivery problem gets worse.
