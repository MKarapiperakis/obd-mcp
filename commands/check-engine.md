---
description: Why is the check-engine light on? Read the codes, check the related live data, explain causes and next steps
argument-hint: "[what you noticed, e.g. rough idle when cold]"
---
My check-engine light is on. Please diagnose it, using the obd-diagnostics skill.

What I noticed (may be empty): $ARGUMENTS

1. Call `get_status`. If not connected, call `list_adapters` and connect; ask me which port if it's unclear. Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_readiness` (is the light really on, how many codes) and `read_fault_codes`. If there is a stored or pending code, also call `read_freeze_frame`.
3. Say when the fault happened, from the freeze frame (cold or warm, idling or at speed). For each code, explain what it means, then read the live data that confirms or rules out the usual causes (fuel trims, `maf_rate` and `intake_air_temp` for lean/rich codes; `coolant_temp` for thermostat codes; `rpm` and `engine_load` for misfires).
4. If the result has a `history` with the same codes, say what happened last time and whether it worked, and compare the old readings with today's. It's a hint, not the answer.
5. Give the most likely causes in order, what I can check myself, how urgent it is, and when to see a mechanic. Then offer once to save this in the car's history (`/obd:remember`).

Never clear codes unless I explicitly confirm.
