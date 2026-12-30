---
description: Would the car pass an emissions (OBD) inspection right now?
argument-hint: "[country — optional]"
---
Will my car pass an emissions (OBD) inspection right now? Use the obd-diagnostics skill. Country (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_readiness` and `read_fault_codes`.
3. Rules of thumb: light off and no stored codes; a permanent code fails the inspection in some places; a pending code can turn the light on soon; most inspections accept at most one incomplete monitor for cars from 2001 on (often the evaporative system). Rules vary by country, so tell me to check the local ones.
4. For each incomplete monitor, explain what driving completes it.
5. Verdict: ready / not yet, and what to do.
