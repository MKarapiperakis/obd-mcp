---
description: What happened to this car before? Past faults and repairs you saved, and whether they worked. Also deletes them
argument-hint: "[nickname, code or symptom, or: delete golf]"
---
Look in my car's history, using the obd-diagnostics skill (section "Car history").

What I'm looking for (may be empty): $ARGUMENTS

If I asked to delete or forget something:
1. Call `read_history`, show me the events that would be deleted, say that it can't be undone, and ask.
2. Only after I say yes, call `delete_history` with `confirm: true` and those ids, or with the car for its whole history. Tell me what was deleted.

Otherwise:
1. Call `read_history`: with the nickname if I gave one, else for the connected car. If no car is connected, use the only saved car or ask me which one. No adapter is needed for this.
2. Start with a direct answer: has this happened before, and what fixed it? Then a table, newest first: date, mileage, codes, cause, repair, status.
3. If the car is connected, also call `read_fault_codes`, and compare the old readings with today's when they help. The history is a hint: the same code can have another cause this time, and a code that wasn't cleared after a repair stays stored.
4. If there is nothing, say so. Never present another car's history as this one's.
