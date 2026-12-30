---
description: Clear fault codes safely — record them, explain what clearing resets, confirm, clear, verify
---
I'd like to clear my fault codes. Follow this order exactly.

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Call `read_fault_codes`, `read_freeze_frame` and `read_readiness`; list each code with a one-line meaning so there's a record, with the freeze frame values (when the fault happened): clearing erases them.
3. Explain before doing anything: clearing turns off the light but doesn't fix the cause; the code returns if the fault is still there; readiness monitors reset to incomplete, so the car may fail an emissions inspection until it's been driven (often 50–150 km of mixed driving). Permanent codes, if any, stay until the car's own test passes. Engine OFF, ignition ON.
4. Ask me to confirm. Only after I say yes, call `clear_fault_codes` with `confirm: true`, then `read_fault_codes` and `read_readiness` again to verify. If this fault is in the car's history, or I said what was repaired, offer once to save that the codes were cleared (`/obd:remember`).
