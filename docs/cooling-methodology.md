# Cooling mode: methodology

How HeatLossJS will work out summer temperatures and cooling loads room by room, what that rests on, and how far to trust it.

**Status, December 2026.** The calculation is in `www/cooling/cooling_model.js`, `cooling_plan.js` beside it reads its input from a floor plan, and the Cooling tab of the floor plan builder shows the results. It came from a prototype built for one near-Passivhaus house in the western UK, called the *test house* below, and matches it within 0.00001 °C at every hour. Parts marked **[planned]** have not been built or tested. The build order is in [cooling-implementation-plan.md](cooling-implementation-plan.md).

## In short

- **Purpose:** to design active cooling for each room, after passive measures have been set for each window.
- **Method:** a heat balance of every room and surface every ten minutes, through real or design weather years.
- **Evidence:** on the ASHRAE Standard 140 test building, peak cooling is within 9% of the average of six established programs, and yearly cooling is inside their range in 17 of 19 cases.
- **Use peak loads for sizing, with a margin. Treat yearly cooling energy as good to a factor of about two in a low-energy house.**
- **Not a compliance tool.** TM59 and Approved Document O results are indications only.
- **Nothing has been compared with measurements** in a real house.

## Why an hourly model

Heating design asks for the steady loss on a cold day. Cooling cannot be done that way, because the load comes from sun that moves round the house, is stored in floors and walls and comes back hours later.

| Method | What it answers | What it cannot answer |
|---|---|---|
| Approved Document O, simplified | Are the glass and opening areas in a normal range? | Anything about temperature or cooling. It has no weather, insulation or heat storage |
| TM59 | Does each room pass a standard overheating test? | How large the cooling should be, or whether the model used is right |
| PHPP | How often is the whole house over 25 °C, and how much heat must be removed? | Which room, at what hour |
| This method | Temperature and cooling load of each room at each hour | Its own accuracy. That needs outside tests, below |

## Method

### Heat balance

- Ten-minute steps, solved implicitly, with 30 days of warm-up before the year starts.
- **Each room has two temperatures:** its air, and its surfaces and furniture as they radiate to each other. Thermostats act on the air. Reported temperatures are the mean of the two, the operative temperature that TM59 uses.
- **Walls, roofs and floors** are split into slices, up to six a layer, that conduct and store heat. Surface resistances are the usual U-value ones: inside 0.13 m²K/W for walls, 0.10 upwards and 0.17 downwards; outside 0.04.
- Inside surfaces exchange 5.13 W/m²K by radiation. The rest of each surface resistance is convection to the air.
- **Furniture** holds 20 kJ/K for each m² of floor and takes 20% of the sun.
- **Windows and thermal bridges** have no storage. Windows use their U-value.
- **The check on every run:** heat in must equal heat out plus heat stored. The prototype closes to 0.01 kWh a year. This shows that no heat is lost in the sums, not that the sums are right.

### Sun

| Step | How |
|---|---|
| Position of the sun | Spencer's series [1] |
| Light from the sky | Perez's model [2]: brighter round the sun and along the horizon |
| Ground | Reflects 10.6% (PHPP's figure) unless set |
| Glass at an angle | Fresnel's equations for three panes; 0.86 of the square-on figure for light from the sky and ground |
| Dirt | 5% off |
| Where it lands | After furniture: half on the floor, half on the other surfaces |
| Lost back out through the glass | Worked out for each room from its glass and surface areas, with finishes that soak up half. 1–3% in the test house |

Sun soaked up by outside walls and roofs is included: 60% for walls and 75% for roofs, with surroundings taken to hide 30% of the sun and sky.

### Heat lost to the sky

Walls, roofs and windows radiate to the cold sky as well as losing heat to the air. Clear-sky emissivity comes from the dew point [3], raised by cloud. Each window loses heat only to the open sky it faces. Glass roofs and canvas let light by but block this radiation.

### Shading from surroundings

The prototype traces rays from every window past the house, trees and hills, using a 3D model and a height map. HeatLossJS has neither, so the model also takes simpler inputs for each window:

- reveal depth, overhang and side fins. Overhangs and canopies end 0.3 m past the ends of the outside wall, however wide they are entered, unless a neighbour's house is there. Canopies on two walls that meet at an outside corner carry on round it. Awnings are as entered;
- the height of the horizon in degrees, for the whole house or for each side;
- an optional shading factor, if one is known from PHPP or a survey **[planned]**.

The overhang and fin sums are tested by the shaded ASHRAE cases below. Reveals and the horizon are checked only against hand formulas.

In the test house, these simple inputs gave a share of direct sun within about 0.1 of the traced one for most windows. The exception was a door behind a glass-roofed veranda: 0.85 against about 0.65 in summer, as the timbers of its roof were left out. Room peaks were within 0.9 °C of the traced model, and most rooms' peak loads within 16%. With defaults only, bedroom loads were up to 44% too low. **Enter the build-up and the horizon before relying on a load.**

**This matters.** In the test house the windows see about half the open sky a bare wall would, and almost none of the horizon to the south and west. Without surroundings entered, loads will be too high.

### Air

- **Open windows, one side:** de Gids and Phaff's formula [4], from wind speed, temperature difference and opening height.
- **Through the house:** the pressures of all rooms are solved together, so that as much air comes in as goes out. Wind pressures follow Swami and Chandra [5]. The weather file's wind is cut to 40% for shelter. An open rooflight sloped less than 60° has a fixed suction, −0.4 of the wind's pressure. **That figure is a typical value with no source yet; find one before release.**
- **Between rooms:** warm air leaves through the top of an open doorway and cool air returns below. Shut doors pass only leakage. Warm air rises up the stairs.
- **Ventilation unit:** balanced flows for each room, with heat recovery that is bypassed when it would warm the house.
- **Infiltration:** a steady rate from the air test.

How people open windows, and how sheltered the house is, are assumptions. Air movement is the least certain part of the method.

### Passive measures

Each window can have its own measures, and each measure has a rule for when it is used. The prototype has tested these:

| Measure | How it acts | When |
|---|---|---|
| Sail, awning or canopy | Rays traced past it; canvas lets 15% of light through | Heatwaves: two or more days running that reach 22 °C |
| Outside blind or cloth | Lets a set share of the sun's heat through, such as 20% | Heatwaves, any day reaching 20 °C, or May to September |
| Inside blind | Lets more through, such as 70%, as the heat is already indoors | As above, by day |
| Low-gain glass | Lower g-value all year | Always |
| Opening when warm | 100 mm | From 23 °C in the room by day, 22 °C in bedrooms at night |
| Opening on fine days | 100 mm, or 600 mm for sliding doors | Above 16 °C outside, but cooler than inside |
| Night opening | 200 mm | From 21 °C in the room |
| Inside doors | Open or shut | By hour |

Windows shut when it is warmer outside than in. In HeatLossJS, every measure can be set for each window separately, with defaults for the whole house.

### People and appliances

Two sets are needed, and results must say which was used:

- **Expected use:** for design and running cost. Either typical gains by room type, which average about 360 W in the test house, or a list of who and what is in each room (`cooling_gains.js`).
- **TM59 profiles:** deliberately severe, for the TM59 checks. In the test house these average 878 W. **Do not tune expected use to match them.**

A list puts each gain in its own room, as where heat is given off matters as well as how much:

- **People** give off 75 W of heat that is felt when awake and 70% of that asleep, as TM59. A child is taken as 56 W, a cat as 10 W. Damp from people is not counted.
- **Things** are entered as kWh a day, with the share that stays in the room. The rest of a dishwasher's or cooker's heat goes down the drain or into steam. The starting figures are estimates for efficient appliances, not measurements.
- **Lights** follow the year as in SAP 2012 (L10): about 1.5 times their average in January and half in July.
- **The ventilation unit** counts only for what its case gives off, as the heat of its fans is already in its rated heat recovery.
- The tab adds up the electricity and the people, to set beside a meter reading and who lives there.

The design heat loss for sizing radiators and the heat pump does not count any gains, as is usual. They count in the year's heating and cooling on the Cooling tab.

### Active cooling and sizing

A unit holds its room's air at the thermostat, up to what it can give. A fan coil that cannot hold its room runs flat out, and gives its W/K times the difference between the room's air and the mean water temperature, solved together with the room. If the heat pump cannot supply them all, every room gets the same, but none more than it needs. Cooling never runs while any room is heated, and stops while hot water is made. Rooms with no coil are cooled only by air from their neighbours.

A fan takes its power, 30 W where none is entered, whenever its room is cooled. The outlets of a ducted unit share one fan, which counts once while any of them cools. Each outlet still holds its own room, as if it had a damper and thermostat: a ducted unit with one thermostat holds rooms less evenly than shown.

Heating is run by one thermostat, in the living room at 20 °C unless set otherwise. While it calls, every heated room is held at its temperature on the plan; otherwise none is heated. Heating is also off when the last day averaged 14 °C or more outdoors, whenever it is above 15 °C outdoors, and for 24 hours after any cooling. A house can still be heated before dawn and cooled that afternoon: in the near-passivhaus example, cooled to 23 °C in 2022 weather, this happened on a few days of the year. With a thermostat in every room it was 42, and a few watts in a bathroom kept cooling off while other rooms overheated.

For design, HeatLossJS runs in two passes:

1. **Load:** hold each chosen room at its set temperature with unlimited cooling. Report its peak hour, and the load exceeded for only a few hours.
2. **Check:** put in real units with their limits. Report the temperatures reached in every room, including those with no unit.

Shown next to the result:

- **Room loads peak at different hours.** The heat pump is sized on the highest total, not the sum of the rooms.
- **A margin.** It starts at 20%, can be changed, and is shown. The heat pump is also given the share that goes into drying the air.
- **Output depends on water temperature.** HeatLossJS already stores fan coil output in W/K, which gives the dry cooling output at a given water temperature as a first estimate. Output is taken to follow that difference in a straight line, and the water's temperatures stay as entered whatever the load.
- **Humidity is not modelled.** The prototype assumes that 20% of cooling goes into drying the air. There is no moisture balance and no condensation check, so the method cannot yet support cooling through a floor. The dew point outdoors, set against the water's flow temperature, gives only a rough warning.

A heated room that its neighbours or its own gains keep above its setting is left to get warmer. Before 19 December 2026 it was held down at its setting, as if cooled for nothing. That moved the test house's yearly heating by 1%, and not its summer peaks.

In weather when heating may run, a room's windows are shut at 0.5 °C above its heating setting and opened only from 1 °C above. Without this, the rule for nights left windows open with the heating on, which doubled the yearly heating of one house.

### Weather

Hourly temperature, dew point, cloud, wind speed and direction, and direct and diffuse sun.

- **Source:** HeatLossJS reads real years from Open-Meteo, or a file the user supplies. The evidence here used PVGIS. The two give room peaks within 0.1 °C and peak loads within 4% for one place and year.
- **Real years:** the prototype uses the four hottest summers of 2005–2023 and one ordinary one, with a fixed number of degrees added for a warmer climate. Gridded weather smooths the hottest hours, so peaks may be understated.
- **Design years:** CIBSE's files are licensed, so users open their own, as EPW files. TM59 2017 uses the DSY1 file for the 2020s, high emissions, 50th percentile. TM59 2026 uses one for the 2050s.

## Standards

These notes paraphrase the documents. CIBSE's are copyright: get them from CIBSE and check against them before relying on a result.

### Approved Document O

Overheating in **new** homes, in separate versions for England [6] and Wales [7]. Both put passive measures first and allow mechanical cooling only where those cannot remove enough heat. **A cooling design should therefore show the passive case first.** HeatLossJS always reports the result with no active cooling beside the one with it.

| | England (2021) | Wales (2022) |
|---|---|---|
| Simple route | Limits on glass area and minimum opening area, by location, cross-ventilation and the most glazed side | A home with two or more parallel aspects is taken to comply, if it meets the ventilation and usability sections. Otherwise, area limits |
| Other route | Dynamic modelling to TM59, with limits on how windows may be used | TM59, to the stricter limit for vulnerable people |
| Internal blinds, trees, loose canvases | Not counted | Not counted |
| Usability | Noise, security, pollution, falls, reach of handles | The same subjects, with its own limits |

**What HeatLossJS works out:** glass and opening areas against both versions. The area that counts for a hinged window is its equivalent area at the angle it can reach (England, Appendix D; at most 60° in Wales). Unless entered, that angle is where the handle of a window opening outwards is 650 mm from the inside face of the wall. Noise, security, pollution, guarding and entrapment cannot be calculated and are listed as reminders.

Floor areas are those of the rooms drawn, without inside walls, so they are slightly smaller than the gross internal area the documents ask for. In the test house that was 4%.

### TM59 (2017), with TM52's comfort limit

The edition the regulations use [8]. For homes cooled mainly by opening windows:

- **Day:** from May to September, the operative temperature may be 1 °C or more above the limit for at most 3% of occupied hours. The limit is 0.33 × the running mean outdoor temperature + 21.8 °C, or 1 °C lower for vulnerable people [9].
- **Night:** bedrooms may be above 26 °C between 10pm and 7am for at most 32 hours a year.
- **Homes with little or no chance to open windows:** at most 3% of the year's occupied hours above 26 °C. Having a ventilation unit does not by itself put a home in this group.

### TM59 (2026)

Best practice, not yet what Document O calls for [10]. Main differences:

- **Bedrooms:** the 11pm–8am average may pass 27 °C, or 26 °C for vulnerable people, on at most four nights from May to September.
- **Windows** open in step with the room, from shut at 22 °C to fully open at 26 °C.
- **Outside shades worked by hand** may count, if simple to use and explained to the occupants.
- **Cooling** may be modelled only once passive measures and local limits have been shown not to be enough. Cooled homes are then held to a fixed 26 °C.

### What a TM59 result from HeatLossJS will mean

An indication. People, appliances, lights and window opening are those of the edition named, and not the household's. Inside blinds are left out, and the 2026 edition is also shown with them. Sails put up by hand are left out for Document O. Trees are left out only if the user enters the surroundings without them.

**Results near a limit can fall either side of it.** TM59's windows follow the room so closely that counts can shift by an hour or so for no real reason, and a different weather file will move them far more. A formal assessment also needs the right CIBSE weather file, a competent assessor, and software that meets CIBSE AM11. We have not tested against AM11: ASHRAE 140 is a different test. **A pass is also not evidence that the model is accurate**, because the same model produces it.

## Evidence

### ASHRAE Standard 140 (BESTEST)

ASHRAE 140 [11] gives a plain box in Denver, with 12 m² of glass in most cases. The model ran 25 variants: light and heavy, shaded and unshaded, south or east and west glass, night ventilation, thicker insulation, a sunspace, and no heating or cooling. The comparison is with six programs' published results (BSIMAC, CSE, DeST, EnergyPlus, ESP-r, TRNSYS), from the 2020 edition [12].

**The standard calls these example results, not limits to pass.** Being inside the range means "no further out than established programs are from each other".

| Result | Inside the range | Largest difference from the programs' average |
|---|---|---|
| Sun on open walls and level ground | 5 of 5 | −2% |
| Sun through the glass | 3 of 4 | −4% |
| Yearly heating | 17 of 17 | −27% (case 980, only 0.11 MWh) |
| Yearly cooling | 17 of 19 | +14% (case 950, a small load) |
| Peak heating | 16 of 17 | −12% |
| Peak cooling | 18 of 19 | −9% |
| Temperatures with no heating or cooling | 19 of 21 | +3.0 °C, on the peak of case 680 |

Run them with `node tools/ashrae140/run.js`. The test building, climate, gains and thermostats are the standard's. Surface resistances, sky model and sharing out of sun are the method's own. No setting was tuned to improve the match.

**What the tests changed.** Three faults were found and fixed: the sky was too dim near the horizon, no sun escaped back through the glass, and windows lost no heat to the cold sky. Together they moved the test house's cooling by 1–3 kWh a year.

**What is still wrong.** Very well insulated cases keep 38–56 W too much heat on average over the year. Their yearly cooling is 2–3% above the programs' average, and 10% in case 980. The cause is not known. The method will therefore tend to overstate yearly cooling slightly in very well insulated homes.

**What these tests do not cover:** rooflights, windows opened by people, air through the house, movable shades, shading by surroundings, limited cooling units, and humidity.

### Other checks

| Check | Result |
|---|---|
| Sun on unshaded walls, against PVGIS | Within 5% a year on east, south and west; about 15% high on north. Same source data, so this tests the geometry only |
| Sun on sloped glass, against PVGIS | Within 2.5% a year at five slopes and directions; the worst was 20° facing north |
| Airflow between openings, against textbook wind and stack cases | Exact |
| Test house yearly heating, against PHPP | 2–6% lower |
| Test house cooling held at 23 °C, against PHPP | Within 18%, over five summers |
| The same at 25 °C | A quarter to a half of PHPP's figure |

Agreement with PHPP at 23 °C is not proof. The gap at 25 °C is probably air passing through the house, which PHPP does not model, but that has not been shown.

### How sensitive the answer is

In a low-energy house, cooling is a small remainder between large gains and losses, so the yearly figure moves a lot when an assumption does.

| Change, test house | Effect |
|---|---|
| Correcting early faults in the prototype | Heat removed in 2022 fell from 207 to 108 kWh. Peaks mostly moved by 0.6 °C or less |
| Opening windows and doors on fine days, or not | 22–52 against 109–236 kWh of electricity a year |
| Wind shelter at 20% or 60%, not 40% | Peaks move by about 0.1 °C |
| Finishes that soak up 30% or 70%, not 50% | 43–48 kWh of electricity, against 46 (2022, before the last fix) |

So **temperatures and the ranking of rooms and measures are firmer than yearly energy**, and how the house is used matters more than any refinement of the physics.

## What every result should show

The report made by the Cooling tab has all of these.

1. Weather used, and whether it is a real or a design year.
2. Gains used: expected use or TM59.
3. Passive measures, window by window, and the result with no active cooling.
4. Peak load for each room, when it happens, and the highest total.
5. Whether surroundings were entered for shading.
6. Yearly energy rounded, and labelled as approximate.
7. That humidity is not modelled, and that TM59 and Document O results are indications.

## What would improve confidence

1. Compare a whole house, room by room, with an established program such as EnergyPlus, with the same weather, gains and window rules.
2. Compare with measurements: room temperatures, window opening and heat pump output in a monitored house.
3. Test against CIBSE AM11.
4. Add a moisture balance.

## References

1. J. W. Spencer, "Fourier series representation of the position of the sun", *Search* 2 (1971).
2. R. Perez, P. Ineichen, R. Seals, J. Michalsky, R. Stewart, "Modeling daylight availability and irradiance components from direct and global irradiance", *Solar Energy* 44 (1990).
3. P. Berdahl, M. Martin, "Emissivity of clear skies", *Solar Energy* 32 (1984).
4. W. de Gids, H. Phaff, "Ventilation rates and energy consumption due to open windows", *Air Infiltration Review* 4 (1982).
5. M. V. Swami, S. Chandra, "Correlations for pressure distribution on buildings and calculation of natural-ventilation airflow", *ASHRAE Transactions* 94 (1988).
6. HM Government, [*Approved Document O: Overheating*, England, 2021 edition](https://assets.publishing.service.gov.uk/media/6218c5aad3bf7f4f0b29b624/ADO.pdf).
7. Welsh Government, [*Approved Document O: Overheating*, Wales, 2022](https://www.gov.wales/sites/default/files/publications/2022-10/building-regulations-approved-document-o.pdf).
8. CIBSE, *TM59: Design methodology for the assessment of overheating risk in homes* (2017).
9. CIBSE, *TM52: The limits of thermal comfort: avoiding overheating in European buildings* (2013).
10. CIBSE, [*TM59: Overheating risk in dwellings: a design stage methodology* (2026)](https://www.cibse.org/knowledge-research/knowledge-portal/tm59-overheating-risk-in-dwellings-a-design-stage-methodology-2026/).
11. ANSI/ASHRAE Standard 140-2020, *Method of Test for Evaluating Building Performance Simulation Software*.
12. Example results and weather file as distributed with [BESTEST-GSR](https://github.com/NatLabRockies/BESTEST-GSR).

CIBSE AM11 is *Building performance modelling*.

**To confirm before release:** the formulas for air through doorways and up stairs are common textbook forms, but the prototype does not record their source.
