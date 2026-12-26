// =====================================================================================
// dashboard-help.js: the texts of the dashboard's tooltips, for people who aren't
// mechanics. dashboard-page.js puts them in the page.
//
// `text` = what it is, `normal` = what to expect. The "Right now" line of a tooltip depends
// on the current readings, so it's worked out in the page (verdict() in dashboard-page.js).
//
// The normal ranges are the ones in skills/obd-diagnostics/SKILL.md, so the page and
// Claude say the same thing. Change them in both places.
// =====================================================================================

export const HELP = {
  // ---- Sensors (names from pids.js) ---------------------------------------------------
  sensors: {
    rpm: {
      text: 'How fast the engine is turning, in revolutions per minute.',
      normal: '600 to 1,000 when standing still with a warm engine. Higher for the first minutes after a cold start, and when you accelerate.',
    },
    speed: {
      text: 'The speed the engine computer sees. The speedometer usually shows a little more, on purpose.',
      normal: '0 when standing still.',
    },
    coolant_temp: {
      text: 'Temperature of the liquid that cools the engine. It shows whether the engine is cold, warm or overheating.',
      normal: '85 to 105 °C once warm. If it is still below 70 °C after 15 minutes of driving, the thermostat may be stuck open.',
    },
    engine_load: {
      text: 'How hard the engine is working, compared with the most it could do at this moment.',
      normal: '15 to 40 % when standing still with the engine running. High when accelerating or going uphill.',
    },
    throttle_position: {
      text: 'How far the air valve of the engine is open. It follows your right foot.',
      normal: 'Rarely 0: many cars show 10 to 20 % with the pedal released. It should rise and fall smoothly with the pedal.',
    },
    control_module_voltage: {
      text: 'The voltage of the car\'s electrical system. With the engine running it shows whether the alternator is charging the battery.',
      normal: '13.5 to 14.8 V with the engine running, 12.4 to 12.7 V with it off. Some newer cars lower it for a while on purpose, to save fuel.',
    },
    fuel_level: {
      text: 'How full the tank is, as the car\'s sensor reports it.',
      normal: 'It moves a little in bends and on hills, because the fuel moves.',
    },
    intake_air_temp: {
      text: 'Temperature of the air going into the engine. Cooler air holds more oxygen, so the engine adjusts the fuel to it.',
      normal: 'From the outside temperature to about 20 °C above it. Higher after standing still with a hot engine.',
    },
    maf_rate: {
      text: 'How much air the engine breathes in, in grams per second. The engine uses it to work out how much fuel to add.',
      normal: 'About 2 to 7 g/s when standing still with the engine running. It rises with speed and load.',
    },
    short_term_fuel_trim_b1: {
      text: 'The correction the engine is making to the fuel right now. Plus means it adds fuel, minus means it takes fuel away.',
      normal: 'It moves up and down all the time. Together with the long-term trim it should stay within ±10 %, once the engine is warm.',
    },
    long_term_fuel_trim_b1: {
      text: 'The fuel correction the engine has learned over time. It shows a lasting problem better than the short-term trim does.',
      normal: 'Together with the short-term trim within ±10 %. Higher means too little fuel or too much air (lean), lower means too much fuel (rich).',
    },
  },

  // ---- Charts with two lines ----------------------------------------------------------
  charts: {
    'Load and throttle': {
      text: 'How far the throttle is open, and how hard the engine works as a result.',
      normal: 'The two lines should rise and fall together. If the throttle opens and the load doesn\'t follow, the engine may not be getting enough air.',
    },
    'Fuel trims': {
      text: 'The corrections the engine makes to its fuel. Plus means adding fuel, minus means taking it away.',
      normal: 'The short-term line moves a lot, the long-term line hardly at all. Added together they should stay within ±10 %, once the engine is warm.',
    },
  },

  // ---- Emissions self-tests (names from decodeMonitorStatus in pids.js) ----------------
  monitors: {
    misfire: 'Checks that every cylinder burns its fuel properly.',
    fuel_system: 'Checks that the engine can keep the right mix of fuel and air.',
    components: 'Checks the engine\'s sensors and electrical parts.',
    catalyst: 'Checks that the catalytic converter still cleans the exhaust gas.',
    heated_catalyst: 'Checks that the catalytic converter\'s heater works.',
    evaporative_system: 'Checks that no fuel vapour escapes from the tank and its pipes. Often the last test to finish: it usually needs a cold start and a partly filled tank. A loose fuel cap can make it fail.',
    secondary_air: 'Checks the pump that blows air into the exhaust after a cold start.',
    ac_refrigerant: 'Checks the air conditioning for leaks. Very few cars have this test.',
    oxygen_sensor: 'Checks the sensors that measure the oxygen in the exhaust.',
    oxygen_sensor_heater: 'Checks the heaters that bring the oxygen sensors to working temperature.',
    egr_system: 'Checks the valve that sends some exhaust gas back into the engine to reduce pollution.',
    nmhc_catalyst: 'Checks the diesel catalytic converter that removes unburnt fuel.',
    nox_scr: 'Checks the system that removes nitrogen oxides, on many diesels with AdBlue.',
    boost_pressure: 'Checks that the turbo gives the right pressure.',
    exhaust_gas_sensor: 'Checks the sensors in the exhaust.',
    particulate_filter: 'Checks the filter that catches diesel soot.',
    egr_vvt: 'Checks the exhaust gas valve and the variable valve timing.',
  },

  // ---- Fault codes: the common ones; the rest get a text for their family (below) --------
  codes: {
    P0101: 'The air flow sensor reports a value that doesn\'t fit. Often a dirty sensor or an air leak.',
    P0113: 'The intake air temperature sensor gives too high a signal. Often a loose plug or a broken wire.',
    P0128: 'The engine takes too long to warm up. Often a thermostat stuck open.',
    P0130: 'The first oxygen sensor gives a wrong signal.',
    P0133: 'The first oxygen sensor reacts too slowly. Often an ageing sensor.',
    P0171: 'The mixture is too lean: too much air or too little fuel. Often an air leak, a dirty air flow sensor or a weak fuel pump.',
    P0172: 'The mixture is too rich: too much fuel or too little air. Often a leaking injector, high fuel pressure or a wrong sensor reading.',
    P0174: 'The mixture is too lean on the second bank of cylinders. Often an air leak, a dirty air flow sensor or a weak fuel pump.',
    P0175: 'The mixture is too rich on the second bank of cylinders. Often a leaking injector or high fuel pressure.',
    P0300: 'Several cylinders misfire: their fuel doesn\'t burn properly. If the check-engine light flashes, stop when it is safe.',
    P0401: 'Too little exhaust gas flows back into the engine. Often a clogged EGR valve.',
    P0420: 'The catalytic converter cleans less than it should. It can also be an exhaust leak or an oxygen sensor.',
    P0430: 'The catalytic converter of the second bank cleans less than it should. It can also be an exhaust leak or an oxygen sensor.',
    P0442: 'A small leak in the fuel vapour system. Check the fuel cap first.',
    P0455: 'A large leak in the fuel vapour system. Often a loose or missing fuel cap.',
    P0500: 'The car\'s speed signal is missing or wrong.',
    P0505: 'The engine can\'t control its idle speed properly.',
    P0562: 'The car\'s voltage is too low. Often the battery, the alternator or a bad connection.',
    P0700: 'The gearbox computer has stored a fault. Its own codes say more.',
  },
  // For any other P code: by its third character.
  code_families: {
    0: 'the fuel and air supply', 1: 'the fuel and air supply', 2: 'the fuel injection', 3: 'the ignition, or cylinders that misfire',
    4: 'the exhaust and emissions systems', 5: 'the speed signal or idle control', 6: 'the engine computer',
    7: 'the gearbox', 8: 'the gearbox', 9: 'the gearbox',
  },
  code_systems: { P: 'engine or gearbox', C: 'chassis, such as brakes and steering', B: 'body, such as airbags and comfort functions', U: 'communication between the car\'s computers' },

  // ---- Everything else on the page ------------------------------------------------------
  ui: {
    conn: ['Connection', 'Shows whether this page is receiving data from the car. Green means live. "Simulator" means the values are made up, for trying things out.'],
    car: ['Your car', 'The car you told Claude about. It helps Claude judge the readings. To set it, tell Claude the make, model, year and engine.'],
    recording: ['Recording', 'Claude is saving the readings to a file, to analyse them after the drive.'],
    phone: ['Open on phone', 'Shows a QR code to open this page on a phone in the same network. Phone access is off until you turn it on here or ask Claude.'],
    phoneqr: ['QR code', 'Contains the link to this page with a secret key. Anyone in your network who scans it can watch the readings, so don\'t share it. You get a new code each time you turn phone access on.'],
    phonecount: ['Phones watching', 'How many pages opened from the QR code are connected right now.'],
    phoneaddr: ['Network', 'This computer is in more than one network. Choose the one your phone is in. The QR code changes with it.'],
    phoneoff: ['Turn off phone access', 'Disconnects the phones and makes the QR code useless. This page stays open.'],
    codes: ['Fault codes', 'When a check in the car fails, it stores a code. The code says which check failed, not which part is broken. Hover over a code to see what it means.'],
    mil: ['Check-engine light', 'The orange engine symbol on your dashboard. On: have it checked soon. Flashing: the engine is misfiring badly, so stop when it is safe.'],
    reread: ['Read again', 'Reads the fault codes and self-tests now. They are also read every 30 seconds. This never clears codes.'],
    readat: ['Last read', 'When the page last read the fault codes and self-tests from the car.'],
    tests: ['Emissions self-tests', 'Checks the car runs by itself while you drive. They start again after codes are cleared or the battery is disconnected. Many inspections accept at most one unfinished test. On a used car, all of them unfinished means the codes were cleared recently.'],
    brand: ['Your model\'s own sensors', 'Sensors that not every car has. Which ones there are, and how to read them, differs per model, so this appears only for models we have data for. They are read about every 10 seconds.'],
    history: ['History', 'The readings since this page was opened, up to 10 minutes. Move the mouse over a chart, or tap it, to see the values at that moment in all charts.'],
    window: ['Time span', 'How far back the charts and the table go.'],
    pause: ['Pause', 'Stops the charts and the table so you can look at them calmly. The gauges stay live and nothing is lost: press Resume to catch up.'],
    table: ['Charts or table', 'Switches between the charts and a table with the lowest, average and highest value of each sensor.'],
    now: ['Now', 'The most recent reading, or the last one before you pressed Pause.'],
    low: ['Lowest', 'The lowest value in the chosen time span.'],
    avg: ['Average', 'The average over the chosen time span.'],
    high: ['Highest', 'The highest value in the chosen time span.'],
  },
};
