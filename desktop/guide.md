# Designing a heating system with heatlossjs: guide for AI agents

You draw the house as a plan in a JSON file. heatlossjs works out the walls, floors and roofs from it, and the heat loss of each room. The person you are working with sees the plan in a window and can change it there too. Your part is to get the house right, say what you assumed, and then size the emitters.

## Commands

    heatlossjs new house.json           make a file with an empty plan
    heatlossjs house.json               open a window on it for the user, and return
    heatlossjs calc house.json          heat loss, emitters and warnings 
        -rooms                          with what each room loses heat through
        -json                           all the figures
    heatlossjs image house.json         picture of every floor, to house-plan.png
        -floor "Ground floor"           one floor, larger
        -edges                          with the number of every wall

Use the same path to the program that you ran this guide with.

## Order of work

1. **Read everything the user gave you** before drawing: every sheet, notes, schedules and existing heat loss reports. Turn PDFs into images of 200 dpi or more and look at them in parts, as an overview hides the dimensions. Extract their text too, it has the notes. Window heights are usually on the elevations, and titles such as "East elevation" may be the only sign of north. Where drawings disagree with each other or with the user, note it and say which you used.
2. **Work out the scale** from a printed dimension, then check it against another one, in the other direction if you can. Do not rely on a stated scale such as 1:50, pictures and PDFs are often resized. Check each sheet.
3. **Ask** about what the drawings do not show and matters most, see *What matters most*. Ask a few questions together, and carry on with stated assumptions if the answers can wait.
4. **Make the file and open the window**, so that the user can watch.
5. **Draw one floor at a time.** After each floor run `calc` and `image`, look at the picture, and compare it with the drawing: shape, room positions, windows, north, and floor areas if the drawing gives them. Fix every warning or know why it is there.
6. **Set the constructions**, temperatures and ventilation.
7. **Report the heat loss** with its assumptions and agree it, before sizing emitters.
8. **Size the emitters**, then `calc` again.

Figures come from `calc`. Do not work out heat losses yourself, other than as a rough check.

## Editing the file

- Read the file again before each change, the user may have changed it in the window. Change only what you mean to.
- Write the whole file at once, as valid JSON. A script is easier than editing by hand for a whole floor: keep the measurements in the script and convert them to metres there.
- Changes show in the window straight away and the user can undo them.
- Everything is under the key `floorplan`. If `calc` says that the file has settings outside it, do as it says first, or your changes will have no effect.

## The plan

All lengths are metres and areas m². `x` goes right and `y` goes **down**. All floors share the same coordinates, so a room goes directly above what it is above.

```json
{
  "floorplan": {
    "project_name": "Example",
    "north": 0,
    "degreedays": 2228,
    "T": { "external": -3, "ground": 10, "unheated": 10, "neighbour": 18, "inside wall": 20 },
    "wall_gap": 0.35,
    "wall_thickness": { "external": 0.3, "party": 0.2 },
    "element_type": {
      "Wall:CavityFilled": { "uvalue": 0.55 },
      "Wall:Internal": { "uvalue": 1.7 },
      "Wall:Party": { "uvalue": 0.5 },
      "Window:Double": { "uvalue": 2.8 },
      "Door": { "uvalue": 2.0 },
      "Door:Internal": { "uvalue": 2.0 },
      "Floor:Solid": { "uvalue": 0.7 },
      "Floor:Intermediate": { "uvalue": 1.7 },
      "Floor:Exposed": { "uvalue": 0.5 },
      "Roof:Loft270": { "uvalue": 0.16 }
    },
    "defaults": {
      "wall_external": "Wall:CavityFilled",
      "wall_internal": "Wall:Internal",
      "wall_party": "Wall:Party",
      "window": "Window:Double",
      "door": "Door",
      "floor_ground": "Floor:Solid",
      "floor_intermediate": "Floor:Intermediate",
      "floor_exposed": "Floor:Exposed",
      "roof": "Roof:Loft270"
    },
    "levels": [
      { "id": "L1", "name": "Ground floor", "height": 2.4 },
      { "id": "L2", "name": "First floor", "height": 2.4 }
    ],
    "rooms": [
      { "id": "r1", "name": "Living room", "level": "L1", "temperature": 21, "ach": 0.5,
        "points": [[0, 0], [5, 0], [5, 4], [0, 4]],
        "edges": { "3": { "boundary": "neighbour", "ext_type": "Wall:Party", "thickness": 0.2 } },
        "radiators": [
          { "name": "Type 22 (K2) 1200x600", "heat50k": 2051, "length": 1.2, "place": { "x": 2, "y": 0, "axis": "h" } }
        ] },
      { "id": "r2", "name": "Hall", "level": "L1", "temperature": 18, "ach": 0.5,
        "points": [[5.1, 0], [7, 0], [7, 4], [5.1, 4]] },
      { "id": "r3", "name": "Bedroom", "level": "L2", "temperature": 18, "ach": 0.5,
        "points": [[0, 0], [7, 0], [7, 4], [0, 4]],
        "edges": { "3": { "boundary": "neighbour", "ext_type": "Wall:Party", "thickness": 0.2 } } }
    ],
    "openings": [
      { "id": "o1", "level": "L1", "kind": "window", "x": 2, "y": 0, "axis": "h", "width": 1.8, "height": 1.2 },
      { "id": "o2", "level": "L1", "kind": "door", "x": 7, "y": 2, "axis": "v", "width": 0.9, "height": 2.1 },
      { "id": "o3", "level": "L2", "kind": "window", "x": 3.5, "y": 4, "axis": "h", "width": 1.8, "height": 1.2 },
      { "id": "o4", "level": "L1", "kind": "door", "x": 5, "y": 2, "axis": "v", "width": 0.8, "height": 2.0, "type": "Door:Internal" }
    ],
    "assumptions": [
      "Outside walls: cavity, taken as filled (0.55). Not confirmed, about 1.5 if it is not filled"
    ]
  }
}
```

**north** is the direction of north on the plan, in degrees clockwise from up: 0 up, 90 to the right. It only labels the orientation of walls, it does not change the heat loss.

**levels** go from the bottom up. `height` is floor to ceiling, and a room can have its own `height`.

**rooms**
- `points` are the corners of the **inside** faces of the walls, clockwise as seen on the plan. Any shape, with walls at any angle, but walls must not cross.
- The gap between two rooms is the wall between them. Rooms whose facing walls are up to `wall_gap` apart share that wall. Set it just above the thickest wall between two rooms, which in an extended house may be an old outside wall of 0.35 or more. Do not close gaps by making rooms larger. Rooms can also touch with no gap, for one space drawn as two.
- Rooms on one floor must not overlap. Give every space a room, with landings, cupboards and stairs: draw stairs on both floors.
- `"heated": false` for a garage, porch or lobby without heating. Rooms next to it then lose heat to the `unheated` temperature in `T`, through walls of their `ext_type`. That is one temperature for all of them: the 10 in the example suits a space within the house, a garage with several outside walls is nearer 5 when it is -3 outside. Only draw these where they touch heated rooms.
- `temperature` is the design temperature and `ach` the air changes per hour.
- Names should be unique, and not the same as a name in `T`.

**edges** hold settings for single walls of a room. They are numbered from 0: edge 0 is from point 0 to point 1. `image -edges` shows the numbers. If you add or remove points, renumber them.
- `ext_type`: construction where it is an outside wall, or next to an unheated room. `int_type`: where it is shared with a heated room. `thickness`: of an outside wall, for the drawing only.
- `boundary`: what is on the other side, a name in `T`, for parts of the wall with no room behind them. Leave it out for outside. You can add names to `T`. It is safe on an edge that is partly shared, the shared part is not affected.
- A party wall needs both `"boundary": "neighbour"` and `"ext_type": "Wall:Party"`. With the boundary alone it keeps the U-value of an outside wall.

**Floors and ceilings** come from the overlap between floors: ground under the lowest, shared with the rooms above and below, and roof or exposed floor over what is left. Floor over an unheated room is `floor_exposed` too, at the `unheated` temperature. To change them for a room use `"floor": { "type": "...", "boundary": "..." }` and `"ceiling": { ... }`, both keys optional. They do not apply to parts with a heated room below or above, so for an extension that is half under bedrooms and half under a flat roof just set the flat roof as the ceiling type. There is one type for each. If a room has two, e.g. part old and part new slab, use the area weighted average U-value, in a type named for it.

**openings**: `x`, `y` is the middle of the window or door and has to be **on the inside face of the wall**, the line between two `points` of the room. Put in the middle of an outside wall, it is ignored with a warning. For a wall between two rooms either face will do. `axis` is `"h"` for a wall along x and `"v"` for a wall along y. For a wall at an angle leave out `axis` and give `"dir": [dx, dy]`, a vector of length 1 along it. `type` is a key of `element_type`, or leave it out for the default. Use a window type for glazed doors. Include internal doors where the drawings show them, with a `type` of their own as in the example: the heat through them is small, but radiators must not go across them, and *Auto size radiators* keeps clear of them. The opening's area is taken off its wall.

**extra** on a room is for what the plan can't show: `[{ "type": "Rooflight", "area": 1.2, "boundary": "external" }]`. It is added to the heat loss without reducing anything, so for a roof light use the difference between its U-value and the roof's.

**Sloping ceilings**: there is no slope. Use the average height of the room for `height`, and multiply the U-value of the ceiling by the sloping area divided by the floor area. Where a high room is next to a low one, the part of its wall above the low room is not counted: add it as `extra` if it is large. Draw an open space with very different ceiling heights as two rooms that touch.

**Solid parts**, e.g. a chimney breast: draw rooms around them. `calc` and `image` point out walls that are closed in. Give those edges a `boundary` at the temperature of the room, such as `"inside wall"` in the example, and do it for every room around the solid part. If the rooms differ by a few degrees add a name in `T` for each temperature.

## What matters most

Ask the user about these, or look for them in the documents, roughly in this order:

- **Outside walls**: construction, and whether a cavity is filled. Often the largest uncertainty of all.
- **Windows**: age and glazing, and whether any are to be replaced. Which parts are existing and which are new.
- **Loft, roof and ground floor** insulation.
- **Air changes**, or an air permeability test result. As large as the walls in many houses. The 0.5 here is only a starting point: tables by room type and age, such as the one used for MCS, give much higher figures for older houses. Ask which basis the user wants, and say what doubling it would add.
- **Outside design temperature and degree days** for the location. The defaults of -3°C and 2228 are not for any particular place.
- Room temperatures the user wants, what is on the other side of party walls, and which rooms are unheated.

Typical U-values in W/m²K, when there is nothing better. Drawings, building regulations notes or a survey come first:

| Construction | U | Construction | U |
|---|---|---|---|
| Solid brick wall 225 mm | 2.1 | Single glazing | 4.8 |
| Solid stone wall 500 mm | 1.7 | Double glazing, older | 2.8 |
| Cavity wall, unfilled | 1.5 | Double glazing, modern | 1.4 |
| Cavity wall, filled | 0.55 | Triple glazing | 0.8 |
| Insulated timber frame | 0.3 | Loft, 100 mm insulation | 0.35 |
| Internal brick wall | 2.0 | Loft, 270 mm insulation | 0.16 |
| Internal stud wall | 1.7 | Ground floor, uninsulated | 0.7 |
| New cavity wall | 0.18 | New ground floor | 0.18 |
| New roof, or flat roof with 150 mm rigid insulation | 0.15 | Roof light, modern | 1.6 |
| Single brick or block wall to a garage | 1.7 to 2 | Outside door, modern | 1.4 |

## Assumptions

Keep a list called `assumptions` in the plan, as in the example. heatlossjs keeps it in the file but does not use or show it. Add a line for each value that is not from the user or the documents, and for each dimension you had to guess: what you used, why, and what it would change. Update it when an answer comes in.

For those that could change the heat loss a lot, find out by how much: copy the file, change the value in the copy and run `calc` on it.

Never present an assumed value as if it was read from a drawing.

## Ventilation

By default each room has its own `ach`. With an air permeability test result, EN 12831 can be used instead: `"ventilation_method": "en12831"` and `"ventilation": { "q50": 5 }` in the plan (m³/h per m² at 50 Pa). Do not guess a q50. With mechanical ventilation set `heat_recovery` (%) in `ventilation`, and the flows `qv_sup` and `qv_exh` (m³/h) of each room.

## Emitters

Use the emitters on the drawings if they show any, e.g. underfloor heating, or ask if they should be replaced.

Emitters are sized at the mean water temperature. These keys go directly in `floorplan`:

- `"heating_MWT": 40`: the mean water temperature, °C
- `"heatpump_flow_rate": 10`: litres a minute
- `"heatpump_size": "auto"`: or a size in kW, 3.5, 5, 7, 10 or 12. The performance figures are for a Vaillant aroTHERM plus.

You can't set the flow temperature itself. It is the mean plus half the difference between flow and return, and that difference is the **output of all the emitters** (not the heat loss) in W, divided by 69 × the flow rate. For a given flow temperature, e.g. 45: set the mean 2.5 lower and the flow rate to output / 345, for a 5 K difference. Run `calc` after choosing the emitters, put in the output it shows, and run it again.

Lower temperatures need larger emitters but give a better SCOP.

- **Radiators**: `heat50k` is the output in W at a difference of 50 K between water and room, the usual datasheet figure. `length` is in metres. `place` is the middle of it on the inside face of a wall. Left out, it is drawn at an assumed place. Below a low window is usual. The program knows nothing of fittings: check each place against the drawing for baths, showers, kitchen units, wardrobes and the swing of doors.
- **Underfloor heating**: `"ufh": [{ "name": "UFH", "area": 20, "flooring": 0.05, "spacing": 150, "slab": 65, "pipe_height": 0 }]` on the room, for pipes in screed or concrete. `area` is the heated area, `flooring` the resistance of the floor covering in m²K/W (tiles 0.01, engineered wood 0.1, carpet and underlay 0.15). `spacing` between pipes, `slab` thickness and `pipe_height` (bottom of the slab to the bottom of the pipe) are in mm. Also `pipe_diameter` (16 mm), `slab_conductivity` (1.2 W/mK for screed, about 1.6 for structural concrete) and `insulation`, the resistance under the slab (5 m²K/W). Those left out get the values shown here, except `flooring`, which is then 0. Pipes between joists or in spreader plates are not covered.
- **Fan coils**: a radiator with `"model": "fancoil"`, `"speed": "low"` and `"wk": { "low": 65, "medium": 95, "high": 116 }`, the output in W for each K between the mean water and the room. `"fan": { "low": 7, "medium": 11, "high": 20 }` is the fan's power in W, used for cooling (30 W if left out). For a ducted unit, put a fan coil in each room that has an outlet, with that outlet's share of the output in `wk`, and the same name in `"unit"` on each, such as `"unit": "Loft"`. They then share one fan: give each the same `speed`, and the whole unit's power in `fan`.

Typical `heat50k` of type 22 (K2) radiators 600 mm high, by length in mm: 400: 684, 600: 1025, 800: 1367, 1000: 1709, 1200: 2051, 1400: 2393, 1600: 2735, 1800: 3077, 2000: 3418. 450 mm high, for below windows: 800: 1097, 1000: 1371, 1200: 1645, 1400: 1919, 1600: 2194. Give towel rails their datasheet output. Output at a smaller difference is `heat50k × (difference / 50)^1.3`.

`calc` lists what each room needs and has. Rooms without emitters, such as a landing, are heated by those next to them, and their loss is in the needed figure of those rooms. *Flow C* is the flow temperature each room would need: the highest one sets the system. The user can also use *Auto size radiators* under *Emitters* in the window, which finds the lowest cost set that fits the walls. If they do, read the file again.

## Before you say it is done

- `calc` gives no warnings that you can't explain.
- You have looked at the latest `image` of every floor, against the drawings.
- The total is plausible: in W/m², very roughly 80 to 120 for an uninsulated old house, 40 to 70 for a typical improved one and 10 to 30 for a new or very well insulated one. If it is not, look for the reason.
- The areas and U-values in the *Building* table of `calc` are what you meant: total window area, roof and ground floor area, and nothing left on a default you did not choose.
- No room stands out from similar ones without a reason.

Then tell the user the heat loss and flow temperature, the rooms that set it, the assumptions that matter most with their effect in W, and the questions still open. This is a design aid: the installer is responsible for checking it against the building.
