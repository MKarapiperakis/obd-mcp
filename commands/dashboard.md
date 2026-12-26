---
description: Open a live dashboard in the browser — gauges, charts, fault codes and readiness, also on your phone
argument-hint: "[adapter, e.g. COM5 or sim:drive] [phone] — both optional"
---
Open the live dashboard for my car. Adapter, and "phone" if I want it on my phone too (may be empty): $ARGUMENTS

1. Call `get_status`. If not connected, or connected to another adapter than the one above, connect (to the adapter above if given, otherwise `list_adapters` and ask me). Then, if `get_status` reports no vehicle, the adapter isn't a simulator and I haven't said which car this is, ask me once for the make, model, year and engine (optional: I can skip); if I answer, call `set_vehicle`. With the simulator `sim:i20`, call `set_vehicle` with Hyundai, i20, 2021, so its brand sensors appear.
2. Call `open_dashboard`. Only if I ask for it on my phone, pass `phone_access: true` and tell me to scan the QR code on the page.
3. Give me the link and one line on what the page shows. Don't read the sensors yourself unless I ask: the page does it.
4. If I am going to drive, remind me that a passenger should watch the page, not me.
