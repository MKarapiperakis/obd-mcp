---
description: What happened to this car before — finds past faults and repairs that match today's codes, or shows or deletes its history. Needs Meko
argument-hint: "[car nickname, a symptom, or: forget ...; optional]"
---
Look in my car's history, using the "Car history" section of the obd-diagnostics skill. What I want (may be empty): $ARGUMENTS

1. Check that the Meko tools are available. If not, tell me that the car history needs Meko, point me to "Car history" in the README, and stop.
2. Ask me for the car's nickname (such as "blue i20") if I haven't given one in this conversation. If there is a history but not for that nickname, say so and list the nicknames that exist. If only a similar one exists ("my test car" for "test car"), ask whether it is the same car, and use the saved spelling. Never show another car's events as this car's.
3. If I asked to forget an event or a car, follow "Forgetting" in the skill and stop.
4. If `get_status` shows a connected car, call `read_fault_codes`. If not, don't connect unless I ask: show the history alone.
5. Search the history for today's codes and for the symptoms I described.
6. Answer first: has this happened before, what was done, and did it work? Then a short table of this car's events, newest first: Date, Codes, Cause, Repair, Worked.
7. The history is a hint, not a diagnosis: today's readings always win. The same code can have another cause this time. If a repair is marked as worked but the code is there, say so clearly: it came back, or it was never cleared after the repair. Suggest which reading would confirm or rule out the old cause.
