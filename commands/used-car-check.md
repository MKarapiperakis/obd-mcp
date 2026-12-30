---
description: Used-car inspection — VIN, codes, readiness and signs that faults were recently hidden
argument-hint: "[asking price, model, anything the seller said — optional]"
---
I'm inspecting a used car before buying it, using the obd-diagnostics skill. Context (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_vehicle_info`, `read_fault_codes`, `read_readiness`, and `read_live_data` with `["distance_since_codes_cleared", "distance_with_mil_on", "run_time_since_start", "coolant_temp", "rpm", "control_module_voltage", "short_term_fuel_trim_b1", "long_term_fuel_trim_b1"]`.
   Also read `odometer` and `engine_run_time_total`, ask me for the dashboard odometer reading, and apply the mileage checks from the skill (`/obd:mileage-check` gives the full table).
3. Red flags: several monitors incomplete, or `distance_since_codes_cleared` under ~100 km, means codes were cleared or the battery disconnected recently, possibly to hide a fault. A permanent code without the same stored code means a fault was cleared and the car hasn't confirmed the repair. Pending codes are faults on their way. `distance_with_mil_on` above 0 means it was driven with the light on.
4. Decode what the VIN tells you and ask me to compare it with the documents and the VIN plate.
5. Verdict: looks clean / ask the seller about X / walk away, with reasons.
