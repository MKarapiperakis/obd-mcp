---
description: VIN stored in every control module, compared with the car's own VIN, to spot replaced or second-hand modules
argument-hint: "[anything you know, e.g. accident history or a part replaced — optional]"
---
Check whether the control modules of my car carry the car's own VIN, using the obd-diagnostics skill. What I know (may be empty): $ARGUMENTS

1. Make sure the adapter is connected (`get_status`, then `connect` if needed). Then, if `get_status` reports no vehicle and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip; without the make only the engine and gearbox are read). If I answer, call `set_vehicle`.
2. Tell me in one sentence that this only reads data and changes nothing in the car. Then call `read_module_vins`.
3. Show the car's VIN first (`car_vin`), and ask me to compare it with the registration documents and the VIN plate or stamping on the car.
4. Show one table: **Module**, **VIN stored**, **Result** (matches / partial match / DIFFERENT / blank). Modules with a different or blank VIN first.
5. Explain each finding: a different VIN means the module was coded to, or comes from, another car (a second-hand part after a repair or an accident, or a swapped module); for airbag or ABS modules that deserves a question to the seller or a garage. A blank VIN usually means a new replacement module that was never coded to this car. A partial match is normal (some modules keep only the last characters).
6. Below the table, list in one line the modules that store no VIN (normal for many modules) and those that didn't answer ("no answer" is not "no module"; the make-specific addresses come from community sources).
7. Verdict: all modules match / some modules were replaced (which) / possible parts from another car (which). Describe what the data shows; don't accuse anyone.

Read only: never suggest writing a VIN into a module or recoding it (changing a module's VIN is not allowed by this tool and is illegal in many countries when it hides a part's origin).
