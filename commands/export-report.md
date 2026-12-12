---
description: Export a report of this conversation (questions, answers, findings, next steps) as a PDF file, with the raw readings attached
argument-hint: "[file name or what to emphasise, e.g. for my mechanic; optional]"
---
Export a report of this conversation about my car, using the obd-diagnostics skill. Extra wishes (may be empty): $ARGUMENTS

1. Don't take new readings and don't connect: summarise what already happened in this conversation. If nothing about the car has been discussed yet, tell me so and stop.
2. If you don't know the car yet (`get_status` shows no vehicle and I never said), ask me once, optionally, for the make, model, year and engine and call `set_vehicle` if I answer, so the report header names the car. If I skip, continue.
3. Prepare the report content (plain sentences; **bold** is fine, no other Markdown):
   - **Summary** (summary): 3-5 sentences a non-mechanic understands: what was checked, what was found, how urgent it is.
   - **Questions and answers** (qa): every question or request I made, in order, numbered. For each: my question (quoted or closely paraphrased) and your answer in short, with the key values (codes with their meaning, readings with units and whether they are normal).
   - **Findings** (findings): one entry per finding with finding, evidence (values), status (ok / watch / problem), urgency.
   - **Actions taken** (actions): anything that changed the car or the session, e.g. codes cleared (and which codes they were), drive logs recorded (file names).
   - **Next steps** (next_steps): what I should do or check, cheapest and most likely first, and when to see a mechanic.
   - **Open questions** (open_questions): anything left undecided or not checked.

   Report facts as they were found; don't add new conclusions that weren't discussed.
   Write the whole report in the language I have been using in this conversation, or in the one I ask for. If that isn't English, also pass language (e.g. "de") and labels with every fixed text translated, so nothing in the report is left in English.
4. Call `save_report` with those fields. If my extra wishes above look like a file name, pass it as `file_name`. Keep `include_readings` true unless I asked for a short report.
5. Tell me the path of the PDF, and show me the summary.
