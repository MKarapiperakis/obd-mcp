---
description: Save what happened to your car (fault, readings, repair, did it work) in its history, so a later chat can find it. Needs Meko; asks before saving
argument-hint: "[what happened, e.g. cleaning the air flow sensor fixed it; optional]"
---
Save an event in my car's history, using the "Car history" section of the obd-diagnostics skill. What happened (may be empty): $ARGUMENTS

1. Check that the Meko tools are available. If not, tell me that the car history needs Meko, point me to "Car history" in the README, and stop. Don't save the event anywhere else.
2. Collect the event from this conversation: the date, fault codes, key readings, likely cause, repair, whether the codes were cleared after it, and whether it worked. Don't connect and don't take new readings. If nothing about the car was read or told in this conversation, say so and stop. Never invent a missing detail: write "unknown", or ask me once about the repair and its result.
3. Ask me for the car's nickname (such as "blue i20") if I haven't given one in this conversation. If its history already uses a nickname that looks like the same car, ask which one to use.
4. If this event continues a saved one (for example the repair of a fault saved earlier), offer to update that one instead of adding a second.
5. Show me the exact text you will save, say that it goes to my Meko account in the cloud, and ask me to confirm. **Save only after I say yes to that text.** If I change something, show it again. End that message with a line of its own: "Not saved yet. Reply yes to save it."
6. Save it, then tell me in one line what was saved and that `/obd:car-history` finds it.
