# Brand sensors

Sensors that only one brand or model has, such as tyre pressures or the mileage in the
instrument cluster. The server reads these files when it starts: adding a car needs no code.

```
sensors.json                    what each sensor is: label, unit, tooltip texts
hyundai/brand.json              what the brand shares: names, VIN prefixes, ECU addresses
hyundai/models/i20.json         one file per model: what to ask, and how to read the answer
```

## Adding a model

1. Copy an existing model file. `names` are the words that identify the model in the car the user describes.
2. Add its sensors. Use the names in `sensors.json`; add a name there if you need a new one.
3. Run `npm test`. It checks every file.

| Field | Meaning |
|---|---|
| `name` | The sensor, as in `sensors.json` |
| `module` | Request address of the ECU: `7E0` (engine), `7E1` (gearbox) or one listed in `brand.json` |
| `ask` | The question: `22` and a 4-digit identifier. Anything else is refused |
| `byte`, `length` | Where the value is. Counted from 0, **after** the 3 bytes that repeat the question (`62 E0 01`). `length` is 1 if left out |
| `scale`, `offset` | Value = raw number x scale + offset |
| `signed` | `true` if the raw number can be negative |
| `empty` | Raw numbers that mean "no value" |
| `min`, `max` | Anything outside is rejected as implausible |
| `years` | Only for these model years, e.g. `"2015-2019"`. Left out = any year |
| `tested_years` | Years on which someone has seen it work. Users are told when theirs isn't one |

If the question or formula changed over the years, add a second entry with the same `name`
and other `years`. When several entries fit, the first one that gives a value is used.

Only add what you can back up: a recorded reply, or a source you name in `source`.

## Licence and credit

The files in this folder are **not** under the project's MIT licence, but under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

Vehicle signal definitions adapted from the OBDb (https://github.com/OBDb),
by OBDb contributors, licensed under CC BY-SA 4.0
(https://creativecommons.org/licenses/by-sa/4.0/).

Changes: another file format, pressures in bar, mileage in km, stricter limits, and the
position of the i20's rear left tyre pressure corrected (byte 14 instead of 12).
