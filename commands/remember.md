---
description: Save a fault or repair in your car's history on this computer, so a later chat can find it. Asks before saving
argument-hint: "[what happened, e.g. cleaning the air flow sensor fixed it]"
---
Remember this about my car, using the obd-diagnostics skill (section "Car history").

What happened (may be empty): $ARGUMENTS

1. Take the facts from what I wrote and from this conversation. Don't take new readings just for this. If neither says what happened, ask me.
2. Call `read_history` for this car. If it isn't connected, ask me which car it is, then pass its nickname. If the same fault is already saved, update that event instead of adding a second one. If the car has no history yet, ask me for a short nickname. If a saved name is similar, ask whether it is the same car.
3. Show me exactly what you will save: car, date, codes, mileage, key readings, symptoms, likely cause, repair, status (open, fixed or came back) and whether the codes were cleared. Leave out what isn't known; don't guess. Use status "fixed" only if I said it worked or the readings show it. End with: "Not saved yet. Reply yes to save it."
4. Only after I say yes, call `save_event` with `confirm: true`. Then tell me in one line that it is saved, on this computer.

Leave out the VIN, number plate, names, addresses and places.
