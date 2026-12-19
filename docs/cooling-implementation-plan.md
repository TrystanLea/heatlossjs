# Cooling mode: implementation plan

For whoever builds it, including Claude sessions starting fresh. Read [cooling-methodology.md](cooling-methodology.md) first: it has the method, evidence and limits. Update both as decisions change.

**Status, 19 December 2026:** all six stages are done: the model, reading it from a floor plan with real weather, a Cooling tab in the floor plan builder, sizing of fan coils and heat pump, TM59 and Document O checks, and a report to print. What is left is under "Not there yet" in each stage, and "To confirm before release" in the methodology.

To try it: open `floorplan.html` and its Cooling tab, or `node tools/cooling_report.js house.json --at 52.45,-1.74 --year 2022 --cool 25 --checks wales`

## Rules

1. **The cooling calculation lives in one file of its own**, `www/cooling/cooling_model.js`. It has no DOM, Vue, network or knowledge of floor plans. It takes plain data and returns plain data.
2. **The mode is a module.** Everything is in `www/cooling/`. Take the folder and its script tag away, and HeatLossJS works as it does now.
3. **Do not change heating results.** `calc.js` is not touched, and the cooling model does not call it.
4. **Do not tune the physics to match a test.** If ASHRAE 140 gets worse, find out why.
5. **No private house data in this repository.** Test houses go in `projects/`, which git ignores. Do not commit CIBSE documents or weather files.

## Files

| File | Job | May use |
|---|---|---|
| `www/cooling/cooling_model.js` | Sun, storage, airflow, heat balance, loads | Nothing |
| `www/cooling/cooling_plan.js` | Turns a floor plan into the model's input | `floorplan_model` |
| `www/cooling/cooling_weather.js` | Fetches, reads and checks weather | Nothing |
| `www/cooling/cooling_checks.js` | TM59 scenarios and tests, Document O areas | `cooling_plan`, and the model's output |
| `www/cooling/cooling_worker.js` | Runs the model away from the page | `cooling_model` |
| `www/cooling/cooling_report.js` | The report, as one page of HTML | `cooling_plan`, `floorplan_model` |
| `www/cooling/cooling_panel.js`, `.css` | The Cooling tab | All of the above |
| `tools/ashrae140/` | Standard test cases. Downloads its weather and reference figures, which have their own licence and are not committed | `cooling_model` |

**Style:** plain scripts with one global each and `module.exports` at the end, as in `floorplan_model.js`. The desktop version runs the shared files in goja, so check that any newer syntax works there.

**One hook.** `floorplan.html` loads `cooling_panel.js`, which registers itself. `floorplan.js` offers the mode only if it is there. The panel loads the other files when first opened.

**Desktop:** `www/cooling/*` is in `embed.go`, and the tab works there as on the web. A command such as `heatlossjs cooling house.json` can come later. goja takes about 2 minutes for a year of 9 rooms, against 1.2 s in Node, so it would need to run one summer or a faster engine.

## The model's interface

`cooling_model.run(input)` takes and returns plain data. **The input is described at the top of `cooling_model.js`**, and every default is in `DEFAULTS` there and returned with the results as `settings`.

- **Measures belong to the window.** A `shade` lets a share of the sun's heat through. A `canopy` brings its own shading. Each can have months, an outdoor temperature to reach, a number of hot days running, and hours.
- **Window opening is a list of rules** for each window. The first that fits the hour and weather is used.
- **Rules are data, not functions**, so that they can be saved in a plan and sent to a worker.
- **Shading** is either a shape (reveal, overhang, canopy, fins, horizon) or figures from a 3D model. Left and right are as seen looking out.
- **Wrong input stops the run** with a message. Doubtful input, such as ventilation that does not balance, comes back in `notes`.
- **Set by the caller, with no default:** ground temperature (`site.ground`) if a floor is on the ground, and the flows of air from room to room (`ventilation.transfers`).

- **Rooflights** are windows with a `tilt`: 90 is upright and the default, 0 is flat.

- **Two kinds of window rule are there for TM59:** `full` opens a window in step with the room's temperature. `if_warm_at` keeps it open through the hours of the rule if the room was warm at a set hour.

## What to port

The prototype is in `/var/www/parametric` on the author's machine, and is not a git repository. Copy from it, do not import.

| Prototype | Goes to | What is tied to the one house |
|---|---|---|
| `src/rooms/simulate.js` | `cooling_model.js` | `FLOWS`, `gains`, `MEASURES`, `mix`; wall names starting `main` or `wing` in the wind pressures; a storey height of 2.6 m; summer days fixed for a 365-day year; a ground temperature fitted to its PHPP slab loss |
| `src/rooms/tm59.js` | `cooling_checks.js` | `OCCUPIED`, `BEDS` and gains, keyed by room name |
| `docO` in `tools/compare-data.mjs` | `cooling_checks.js` | Room list, sides |
| `tools/bestest.mjs`, `bestest-reference.json` | `tools/ashrae140/` | Uses the 3D tracer for overhangs; replace with the new shading sums |
| `src/phpp/shading.js` | Reference only | Needs three.js, the 3D house and a height map |
| `src/rooms/building.js` | Reference only | Shows the form of input the model needs |

`phpp/compliance-notes.md` there has the full history of checks.

## Getting the model's input from a plan

HeatLossJS already has room shapes and heights, window places and sizes, wall directions, floors over and under each other, ventilation flows and fan coils. What is missing:

| Needed | Where it goes | Default |
|---|---|---|
| Latitude, longitude | `plan.cooling.site` | Asked for |
| Room use (bedroom, living, kitchen, study, bathroom, circulation) | By room | Guessed from the name, as `guess_temperature` does |
| Number of people | By room | By use |
| Heat storage | By element type | Light, medium or heavy build-up, scaled to keep the entered U-value; layers optional |
| g-value, share of frame | By window type | By U-value: single, double or triple |
| Opening: kind, size, limit, sill height | By window | Openable, limited to 100 mm; flagged as assumed |
| Overhang, fins, reveal | By window | Reveal from wall thickness |
| Horizon | House, or by side | 10° all round; flagged as assumed |
| Passive measures | By window, with a house default | None |
| Set temperature | House, or by room | 25 °C |
| Cooled or not | By room | Not cooled |
| Heating thermostat | House: its room and temperature | Largest living room, 20 °C |

**Traps**

- **Keep exact angles.** `orientation_name` rounds to eight directions. The model needs the bearing from the wall's normal and `plan.north`.
- **Some "elements" are not walls.** Plans may give open-plan openings and inside doors a high U-value (15 or 35 W/m²K) to stand in for air movement. These must become `links`, or the air is counted twice.
- **`extra` items** have an area and a boundary but no direction, and are also used for thermal bridges, where the area is really W/K. Where the type is one the room also has drawn, they are more of the same wall, roof or floor, and are spread over it. Anything else has no storage or sun, and is listed to the user.
- **Rooflights** are often entered as `extra` areas. Those to the outside whose type is named as one (rooflight, roof window, skylight, Velux, lantern), or is marked `rooflight` in `plan.cooling.types`, are read as windows. Their id is `room id/place in the list`. If not entered, they are panes of about 0.9 m² at the slope of the room's roof, or flat, never opened and without blinds. All of this is listed as assumed.
- **Plans can have boundaries of their own**, such as "outside -2" for a sheltered side or "ground 5". What each stands for is guessed from its name and temperature, and listed.
- **Unheated rooms** have no elements in the generated calculation. Take them from the plan, as rooms that float.
- **Most plans have no inside doors drawn.** Rooms with no way in are joined to the rest by an assumed door.
- **Party walls:** take the neighbour as the same temperature as the room.
- **Roofs** are drawn flat. Ask for pitch and direction, or treat as flat and say so.
- **Room temperatures in the plan are for heating.** Do not reuse them as cooling settings.

Everything is saved under `plan.cooling`, keyed by room, opening and element type. Plans that have never used the mode do not get the key.

## Weather

- **Open-Meteo's archive can be read from a browser** (checked December 2026). It has every variable needed, including direct-normal sun. Its sun is the average of the hour before the time given (checked against the sun's height).
- **Open-Meteo is free for non-commercial use only**, up to 10,000 requests a day, and asks for credit (CC BY 4.0). Installers working for customers need a paid plan or a file of their own.
- **PVGIS cannot be read from a browser**, as it does not send the header that allows it. The desktop version could fetch it.
- A request sends the house's location to an outside service. Say so first, round it to about 1 km, and send nothing else.
- Read EPW files too, for design years that the user supplies.
- The prototype's evidence used PVGIS sun. Compared for Birmingham Airport in 2022, Open-Meteo has 31% more direct and 16% less diffuse sun from May to September, and 5% more in all. Room peaks in the example house differ by up to 0.1 °C, and peak loads by up to 4%. One place and one year only.

## Stages

Each ends with something that works and has been checked.

### 1. The model on its own

Port the calculation to `cooling_model.js`, with nothing about one house left in it. Move the ASHRAE 140 cases.

- **Done, 19 December 2026.**

- **Done when:** `node tools/ashrae140/run.js` gives the results in the methodology, or differences that are explained.
- **And:** with the test house's own input, saved once from the prototype to `projects/`, hourly temperatures match the prototype within 0.01 °C. Port first and improve later, so that any difference is a mistake.
- **And:** heat unaccounted for is under 1 kWh in every run.

| Result | |
|---|---|
| ASHRAE 140 | The same number of results inside the range as the prototype, for every kind of result |
| Test house, 19 runs over five years | Within 0.00001 °C of the prototype at every hour, in every room |
| Heat unaccounted for | Under 0.00001 kWh |
| Time for one year, 9 rooms | 1.2 s in Node. 2 minutes in goja, with the same answer |
| June to August alone | Within 0.05 °C of the full year after the first 30 days, but up to 2.5 °C off before that |

- The prototype's wind bearings were 0.33° off those of its sun. They were made the same before comparing.
- For summer alone, start the weather a month early and leave that month out of the results.
- `run.js` compares with `expected.json`, the last results accepted, and fails if any has moved. Do not use `--accept` without knowing why.

### 2. From a plan to the model

`cooling_plan.js` and `cooling_weather.js`, with the simple shading and the defaults above.

**Done, 19 December 2026**, but for one room's load.

- **Done when:** the near-Passivhaus example runs from its plan, areas and volumes match `floorplan_model`, and every assumed input is listed.
- **And:** results are set beside the prototype's for the test house, with the differences put down to shading, storage or areas. Agree what is close enough before running it.
- **And:** overhang sums match ASHRAE cases 610, 630, 910 and 930. *Done in stage 1, as the test cases needed them.*

The example is a drawing of the test house, so it was set beside the prototype over five summers, with people using the house in two ways and with cooling. Agreed beforehand: peak temperatures within 1 °C, peak loads within 20%.

| Largest difference from the prototype | Peak temperature | Room's peak load | House's peak load |
|---|---|---|---|
| **What a careful user would enter:** build-ups, horizon by compass direction, eaves, canopies, roof slope | 0.9 °C | 16%, but the living room 14–37% too high | 2% |
| **Defaults only** | 1.7 °C | Bedrooms up to 44% too low | 8% |

- **The living room** is behind a glass-roofed veranda. It was entered as letting 80% of light through, without its rafters, beam and posts. It was left so, and not adjusted to fit.
- **Defaults are not good enough to size cooling on**, and for bedrooms they err the wrong way. The tab asks for build-up and horizon before it shows loads.
- **Three faults were found by comparing the inputs** and fixed: extra areas had no storage, all insulation was taken as mineral wool, and sliding doors had the frame of one leaf. Before that, peaks were up to 2.6 °C too high. The insulation type (cellulose) was entered after seeing this, so it is not an independent test.
- **Yearly heating is 11–25% above the prototype**, as the plan's room temperatures are higher than its 20 °C. With 20 °C in both, the gap closed to about 1% in the one year tried (2022).
- **Heat loss** to outside and ground is the same as the plan's own U-values give, in five real plans.
- **`floorplan_model.js`** now also returns `sources`, what each generated element was made from. Heating results are unchanged in nine plans.

### 3. Interface and passive measures

A cooling mode in the floor plan: choose a window to set its glass, opening, shade and measures, with "apply to all" and house defaults. Show room temperatures and the case with no active cooling.

- **Done when:** measures can differ between two windows of one room, and compare side by side.
- **And:** with `www/cooling/` removed, the page loads without errors and heating results are unchanged.

**Done, 19 December 2026.** Checked in Chrome at desktop and phone size, by script:

- Two windows of one room were given different shades, and the results set beside those from before.
- The tab's room peaks are the same as the report tool's.
- Without the folder and its script tag, the page loads with no errors and the example's heat loss is the same.

How it works:

- **What is selected on the plan is set at the top of the tab.** Settings of the house are below, and windows with none of their own follow them. Glass, opening and shades can be copied to all windows; overhangs and surroundings cannot.
- **Loads are hidden until every build-up and the surroundings are set**, for the reason found in stage 2. Temperatures are shown before that.
- **Each change runs the year again in a worker**, up to four times: without cooling, with every cooled room held, with the fan coils on the plan, and with no shades and all windows shut, for the report. The results at the top are with all that is set in place, fan coils too. Comparing with no shades, or with results kept from before, was in the tab at first and was taken out to keep it simple.
- **The plan is coloured by each room's hottest hour** while the tab is open. The tab hands the page a value and a text for each room, so the page knows nothing of cooling.
- **Weather is asked for only when the button is pressed.** The last year fetched is kept in the browser. Files opened by the user are not kept.
- **Hooks in `floorplan.js`:** where `cooling` is used. Besides the tab, they keep settings with a construction that is renamed, and with rooflights when one before them in the list is removed.

Not in the tab yet: fin heights, rooflights that open, roofs of two slopes, stairs, ground temperature, gains of one's own, ventilation in summer, warmer climates, and choosing more than one year at a time. Those that `cooling_plan.js` reads can be set in the file.

### 4. Active cooling design

Loads for each room, then units: fan coils from their W/K, water temperature, heat pump limit and hot water breaks. Show peak hour, highest total, rooms not met, and warnings on humidity.

- **Done when:** room loads add up to the total at each hour, and a unit of just the peak load holds its room.

**Done, 19 December 2026**, for the near-Passivhaus example in 2022 (Birmingham), six rooms held at 25 °C:

| Check | Result |
|---|---|
| Room loads, added up, against the total | Within 0.0002 W at every hour |
| Each room's unit of just its peak load | Air within 0.01 °C of what unlimited cooling gives |
| Heat pump of just the highest total | Every room held |
| Heat pump of half that | Rooms reach 26.0–28.5 °C, over for 15–64 hours |
| Stop for hot water, 13:00 to 14:30, with units 20% over | Rooms reach 26.0–26.6 °C, over for 4–16 hours |

- **The model shared a short heat pump badly, and was changed.** It gave each room an equal share and did not pass on what small rooms left, so a heat pump of the right size looked too small. Now no room is given more than it needs, and the rest goes to those still short. Only runs with a heat pump that is short change: of the 19 saved ones, one, by up to 0.3 °C. The other 18 and ASHRAE 140 are as before.
- **Two passes:** `input` from `cooling_plan.read()` has no limits, for the loads. `design.cooling` has the units on the plan, for the check.
- **A unit's output follows the room and the water.** It was fixed at first at that for the room's setting. The plan and chart show rooms with the units entered, or held at their settings while there are none.
- **Margin starts at 20%.** Peak cooling was up to 9% from the average of the ASHRAE programs, and room loads up to 16% from the prototype (one room more) with build-up and surroundings entered.
- **Fan coils are those on the plan for heating**, at their fan speed there. They are the only source: sizes could at first be typed over them in the tab, which hid what a room really had.
- **One table for cooling:** each room's tick, set temperature, need, fan coil and the temperature it reaches. The tick is kept apart from having a fan coil, as the need has to be known before one is chosen, and a fan coil may be for heating only.

Not there yet: makers' cooling tables, heat pump output that changes with the weather, and extra checks for a stop longer than the choices offered.

### 5. TM59 and Document O

TM59 2017 and 2026, and the Document O sums for England and Wales, each labelled with its edition and as an indication.

- **Done when:** results for the test house match the prototype's, using the same input.
- **And:** each rule in the code names the clause it comes from, checked against the document.

**Done, 19 December 2026.** The test house was run in 2017, 2018 and 2022, five ways each: Wales, England, Wales with bedroom windows shut at night, and the 2026 edition with and without cooling.

| Check | Result |
|---|---|
| Counts of hours and nights over each limit, against the prototype | All the same but one, which differs by one hour (23, not 22) |
| Rooms within or over their limits | All the same |
| Hourly temperatures | Within 0.42 °C, not the 0.01 °C of stage 1. See below |
| Equivalent areas, against all 495 values in England's Tables D1 to D9 | Within 0.02 m² |
| The tab, against the same run in Node | The same |
| ASHRAE 140, and the runs saved in stages 1 and 4 | Unchanged |

- **Temperatures cannot match more closely.** TM59's windows react to the room at each step, so tiny differences grow. Warming the weather by 0.0000001 °C moves this model's own hours by 0.2 to 0.45 °C, and by up to 6 °C on a night when the 11pm rule falls the other way. Counts move by an hour or so. Opening windows more gradually was tried: it did not cure this, and changed no verdict.
- **Set to the prototype's way for that comparison**, and different in HeatLossJS on purpose:
  - Hours of the 2017 edition are GMT, as the note to its Table 2 says. The prototype used clock time. This matters most: up to 20 more hours over the limit in a bedroom, though in the years looked at only the study's verdict changed.
  - England's rule for nights applies to every upstairs window, as paragraph 2.6b is worded, and not only to bedrooms.
  - A cooled room's windows are shut while it is warmer outdoors (2026, 2.3 and 3.5).
  - The reach of a window's handle, and how much of its opening counts, are worked out from its own size.
  - Heat from a hot water store is counted only in a utility room.
- **Not tested against any approved TM59 software.**

How it works:

- **Settings are in `plan.cooling.checks`**, described at the top of `cooling_checks.js`.
- **Areas are shown at once. TM59 runs only when asked**, two to five runs at a time in a worker of its own, and only once build-up and surroundings are set.
- **Shades now say which side of the glass they are on** (`inside`), and canopies whether they are put up by hand (`loose`), as the documents treat them differently. Older files without this are told by how much sun a shade lets through.
- **The wording is "within limits" or "over limits"**, never "complies".
- **Files of the folder are run in order.** This one needs two others before it.

Choices of ours, shown to the user: a bedroom of 9 m² or more has room for a double bed, unless set otherwise; every living room gets all the people; a study in the 2017 edition has one person from 9:00 to 18:00.

Not there yet: ceiling fans, corridors and shared areas, studio flats, the 2026 edition's test of whether a home counts as mechanically ventilated, England's 4.5 m limit on the depth of open-plan rooms, and overhangs as a means to comply.

### 6. Report

A printable summary with the seven items listed in the methodology under "What every result should show".

**Done, 19 December 2026.** "Report to print" in the tab opens the report in a browser tab of its own, with a button to print it or save it as a PDF. Where the browser does not allow that, it is downloaded as a page. The example house takes seven A4 pages.

Checked in Chrome: the report opens, prints on A4 and fits a phone; text from a plan that holds HTML is shown as text; and it can be made with build-up and surroundings not set.

- **It works nothing out.** The tab hands it what it shows.
- **What the tab holds back, the report does too:** no loads until build-up and surroundings are set, and no TM59 results that are older than the design.
- **It contains the latitude and longitude as entered.** It is made on the page and sent nowhere.

Not there yet: the report from the command line, and a choice of sections.

## To decide

| Question | Suggestion |
|---|---|
| Which years to design on? | The hottest recent summers for the place, plus a warmer-climate option |
| Which peak to size on? | Both are offered, the highest hour and the load exceeded for 10 hours a year. No evidence yet for choosing one, so it starts on the highest |
| Safety margin? | Set by the user and always shown. It starts at 20%: see stage 4 |
| Floor cooling? | Not until humidity is modelled |
| How long to wait for results? | Run in a worker, show one summer first, then the rest |
