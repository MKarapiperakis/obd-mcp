---
description: Why is the check-engine light on? Read the codes, check the related live data, explain causes and next steps
argument-hint: "[what you noticed, e.g. rough idle when cold]"
---
My check-engine light is on. Please diagnose it, using the obd-diagnostics skill.

What I noticed (may be empty): $ARGUMENTS

1. Call `get_status`. If not connected, call `list_adapters` and connect; ask me which port if it's unclear.
2. Call `read_readiness` (is the light really on, how many codes) and `read_fault_codes`.
3. For each code, explain what it means, then read the live data that confirms or rules out the usual causes (fuel trims, `maf_rate` and `intake_air_temp` for lean/rich codes; `coolant_temp` for thermostat codes; `rpm` and `engine_load` for misfires).
4. Give the most likely causes in order, what I can check myself, how urgent it is, and when to see a mechanic.

Never clear codes unless I explicitly confirm.
