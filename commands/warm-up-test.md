---
description: Engine warm-up test — log coolant temperature to spot a stuck-open thermostat or overheating
argument-hint: "[minutes, default 10]"
---
Test how my engine warms up, using the obd-diagnostics skill. Duration in minutes (default 10 if empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. Read `coolant_temp` and tell me the starting temperature.
3. Call `start_logging` with `interval_seconds: 5` and sensors `["coolant_temp", "rpm", "engine_load", "intake_air_temp"]`. Tell me to idle or drive gently for that long and to come back when the time is up.
4. When I return, call `stop_logging`. Healthy: 80–90 °C within about 5–15 minutes, then steady. Stuck well below 80 °C = thermostat probably stuck open. Above 105 °C = overheating: tell me to stop and check the coolant.
