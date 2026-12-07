---
description: Record a drive, then analyse it once parked
argument-hint: "[what to look for, e.g. hesitates when accelerating]"
---
I want to record a drive and have you analyse it, using the obd-diagnostics skill. What to look for (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed).
2. Call `start_logging` with `interval_seconds: 2`; add sensors from `list_sensors` if my description suggests some.
3. Tell me to drive normally, NOT to use the chat while driving, and to come back once parked.
4. When I return, call `stop_logging` (or `analyse_log` if the session restarted) and `read_fault_codes`. Point out peaks, drops and out-of-range values, and relate them to what I described.
