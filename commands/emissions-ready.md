---
description: Would the car pass an emissions (OBD) inspection right now?
argument-hint: "[country — optional]"
---
Will my car pass an emissions (OBD) inspection right now? Use the obd-diagnostics skill. Country (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed).
2. Call `read_readiness` and `read_fault_codes`.
3. Rules of thumb: light off and no stored codes; most inspections accept at most one incomplete monitor for cars from 2001 on (often the evaporative system). Rules vary by country, so tell me to check the local ones.
4. For each incomplete monitor, explain what driving completes it.
5. Verdict: ready / not yet, and what to do.
