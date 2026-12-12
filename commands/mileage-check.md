---
description: Mileage check: every distance and engine-time counter the car reports, in one table with each source explained, checked against the dashboard odometer
argument-hint: "[dashboard odometer reading, e.g. 98500 km or 61200 miles; optional]"
---
I want to check whether this car's mileage is genuine, using the obd-diagnostics skill. Dashboard odometer reading (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`, and take the car into account throughout.
2. If no dashboard reading was given above, ask me to read the odometer on the dashboard (and whether it shows km or miles) before going on. If I can't, continue and mark that row "not given".
3. Call `read_vehicle_info` (the VIN's model year tells which counters this car can be expected to have), `read_readiness`, and `read_live_data` with `["odometer", "engine_run_time_total", "distance_since_codes_cleared", "time_since_codes_cleared", "warm_ups_since_codes_cleared", "distance_with_mil_on", "time_with_mil_on"]`.
4. Print a table with one row per source, **including the ones this car doesn't report** (value: "not reported by this car"). Columns: **Source**, **Value**, **Stored in**, **What it tells you**. OBD always reports km; if the dashboard is in miles, convert it (1 mile = 1.609 km) and show both.
   - **Dashboard odometer** (from me). Stored in the instrument cluster. The number the buyer sees, and the one a rollback changes.
   - **ECU odometer** (`odometer`, PID A6). Stored in the engine computer, separately from the dashboard. Mostly cars from about 2019 on report it.
   - **Total engine run time** (`engine_run_time_total`, PID 7F). Lifetime hours the engine has run, in the engine computer. Not reset by clearing codes.
   - **Distance / time / warm-ups since codes cleared** (PIDs 31, 4E, 30). Reset whenever codes are cleared or the battery is disconnected. They show how long ago that happened.
   - **Distance / time with the check-engine light on** (PIDs 21, 4D). How long the car was driven with the light on.
   - **Readiness monitors** (`read_readiness`). How many self-tests are incomplete. All or most incomplete means a recent clear or battery disconnect.
5. Print a second table of consistency checks. Columns: **Check**, **Result** (with the numbers), **Status** (OK / suspicious / can't check):
   - **ECU odometer vs dashboard.** A difference of more than about 1 % (at least 100 km) is a strong sign that one of them was changed. A match is not proof: on some cars the ECU copies the value from the dashboard, and tampering tools can change both.
   - **Average speed** = total km ÷ engine run time. Typical lifetime averages are about 20 to 60 km/h. Below about 15 km/h means far more engine hours than the distance explains (the km may have been reduced), unless the car idled a lot (taxi, delivery, police). Above about 90 km/h is also implausible.
   - **No partial counter exceeds the total.** Distance since codes cleared and distance with the light on must be smaller than the odometer.
   - **The "since codes cleared" counters agree with each other.** For example distance ÷ time since cleared should also give a plausible average speed.
   - **Recent clear.** Distance since codes cleared under about 100 km, or most monitors incomplete: the history was reset recently. That is common before a sale and also hides earlier faults.
6. Verdict, in one of three forms: **no inconsistencies found**, **inconsistencies found, possible tampering** (say which ones), or **not enough data** (too few counters reported). Always add that OBD data can't prove the mileage is genuine, and list the checks outside the car: service book and invoices with mileage, official inspection records, a vehicle-history report for the VIN, and wear (pedal rubbers, steering wheel, driver's seat bolster, gear knob) compared with the claimed mileage.

Describe what the data shows; don't accuse the seller. Never call `clear_fault_codes`.
