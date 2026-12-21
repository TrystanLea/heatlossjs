// =========================================
// From a floor plan to the input of cooling_model.js
// =========================================
// read(plan, weather): { input, design, names, uses, types, leaks, assumed, notes }. plan: from plan_file.read(), and not changed
//   leaks:   { room id: air changes an hour from the air test }, part of its infiltration
//   input:   for cooling_model.run(), with cooling that has no limit, to find the loads
//   design:  { units: [{ room, setpoint, wk: W/K of its fan coils on the plan, gives: W at the setpoint, fans: [{ id, power: W }] }], system, cooling }
//            cooling: to put in input.cooling to check the units on the plan. Rooms with no unit are left without
//   fans:    { fan coil id: { id, power: W, typical } }, the fan it has or shares, in heated rooms
//   names:   { room id: name }
//   uses:    { room id: use }
//   sleeping: { bedroom id: people }
//   types:   { element type that stores heat: kind, as in house.build }
//   assumed: what the plan does not say and was filled in: [{ what, value, where: [names] }], for the user to check
//   notes:   things in the plan that could not be modelled as drawn
//
// What the heating calculation has no need for is kept under plan.cooling, all of it optional but the place:
//   site:    { lat, lon, horizon, ground: { mean, swing, warmest_day } }
//   house:   { horizon, reveal, frame, people_home, open, measures, build: { wall, roof, floor, inside, upper }, insulation, ventilation_rate, bedroom_doors, setpoint }
//   rooms:   { room id: { use, people, items, gains, cooled, setpoint, roof: { tilt, azimuth } } }
//            items: who and what gives off heat in it, see cooling_gains.js. gains: W for each hour instead. With neither, typical for its use
//   windows: { opening id: { g, panes, glass, frame, opening, open, shading, measures } }
//            rooflights are extra areas under a room, with the id "room id/place in the list": also { width, height, count, tilt, azimuth }
//            opening: "fixed" or { kind, width, height, z, hung: "side" or "top", angle }, angle: the most it opens, for the checks
//            a shade in measures can say inside: true or false, and a canopy loose: true if it is taken down by hand. open: names from OPEN, or rules as in cooling_model.js
//   doors:   { opening id: { kind: "door", "open" or "shut", open: [from, to] } }, between rooms
//   types:   { element type: { build: "light", "medium" or "heavy", insulation, layers, g, panes, rooflight: true } }
//            insulation: one of INSULATION, as dense ones store heat too
//   stairs:  [{ a, b, area }], by room id
//   heating: { thermostat: room id, setpoint }, the one thermostat that runs the heating. Other rooms get the temperatures on the plan while it calls
//   checks:  see cooling_checks.js
//   system:  { flow, back, pump, hot_water: [from, to], margin, basis }, water in C, pump: most cooling it gives in W
//            what cools a room is its fan coils, kept with its radiators in the plan. margin and basis are for the page
//   setpoint: C that cooled rooms are held at, the house's for rooms without their own
// Settings of a window or room are used over those of its type, and those over the house's.
//
// Requires: floorplan_model.js, cooling_gains.js
var cooling_plan = (function() {

    var M = typeof floorplan_model!=="undefined" ? floorplan_model : require('../floorplan/floorplan_model.js');
    var G = typeof cooling_gains!=="undefined" ? cooling_gains : require('./cooling_gains.js');

    var HOUSE = {
        horizon: 10,                // degrees up that surroundings hide, all round
        reveal: null,               // m the glass is set back, null for half the wall's thickness up to 0.25
        frame: 0.1,                 // m of frame all round the glass
        open: ["warm"], measures: [],
        build: { wall: "medium", roof: "light", floor: "medium", inside: "light", upper: "light" },
        insulation: "mineral",
        ventilation_rate: 1,        // mechanical ventilation in use, over that entered for heating design
        bedroom_doors: [7, 22]      // hours that doors of bedrooms and bathrooms stand open. Others always do
    };
    var SETPOINT = 25;
    var FAN = 30;                   // W of a fan coil's fan, where not entered
    var SYSTEM = { flow: 10, back: 15, pump: null, hot_water: null, margin: 0.2, basis: "peak" };
    var STAIRS = 3;                 // m2 of opening round a flight of stairs
    var WIND_EXPOSURE = 0.07;       // infiltration through the year over that at 50 Pa, as PHPP

    // Heating is off above 15 C outdoors, and for a day after any cooling, so the house does not go from one to the other and back
    var HEATING = { setpoint: 20, off_above: 15, rest: 24 };

    // The room with the heating thermostat: as set, or the largest living room, or the largest heated room. null if none is heated
    function thermostat_room(rooms, uses, chosen) {
        var heated = rooms.filter(function(r) { return r.heated; }), living = heated.filter(function(r) { return uses[r.id]==="living"; });
        var set = heated.filter(function(r) { return r.id===chosen; })[0];
        return set || (living.length ? living : heated).reduce(function(a, r) { return !a || r.area>a.area ? r : a; }, null);
    }

    // The house's set temperature. Plans from before it had one gave it to every cooled room: theirs if they agree
    function house_setpoint(c) {
        var own = ((c || {}).house || {}).setpoint, rooms = (c || {}).rooms || {};
        if (own>0) return 1*own;
        var list = Object.keys(rooms).filter(function(id) { return rooms[id].cooled; }).map(function(id) { return 1*rooms[id].setpoint; });
        return list[0]>0 && list.every(function(t) { return t===list[0]; }) ? list[0] : SETPOINT;
    }

    // Ways of working a window
    var OPEN = {
        shut: [],
        warm: [{ width: 0.1, above: 23, hours: [7, 22] }, { width: 0.1, above: 22, hours: [22, 7], only: "bedroom" }],
        fine: [{ width: 0.1, wide: 0.6, above: 21.5, hours: [8, 21], outdoor_above: 16 }],
        night: [{ width: 0.2, above: 21, hours: [22, 7] }]
    };

    // Build-ups from inside to outside, with insulation to make up the U-value: [m, W/mK, kJ/m3K]
    var PLASTERBOARD = [0.0125, 0.19, 700], PLASTER = [0.0125, 0.57, 1300], BLOCK = [0.1, 0.3, 1000], BRICK = [0.1, 0.77, 1400], CONCRETE = [0.15, 1.7, 2300];
    var LOOSE = [0.04, 80], BOARD = [0.035, 40];        // insulation: W/mK, kJ/m3K. LOOSE is between timbers
    // and kJ/m3K of the kinds that go there, with a tenth of it timber
    var INSULATION = { mineral: 80, cellulose: 160, "wood fibre": 220, foam: 100 };
    var BUILDS = {
        wall:   { light: [[PLASTERBOARD], LOOSE, [[0.012, 0.13, 1000]]], medium: [[PLASTER, BLOCK], LOOSE, [BRICK]], heavy: [[PLASTER, [0.215, 0.77, 1400]], BOARD, [[0.01, 0.8, 1500]]] },
        roof:   { light: [[PLASTERBOARD], LOOSE, [[0.018, 0.13, 1000]]], medium: [[PLASTERBOARD, [0.05, 0.13, 800]], LOOSE, [[0.018, 0.13, 1000]]], heavy: [[PLASTER, CONCRETE], BOARD, [[0.01, 0.2, 1500]]] },
        floor:  { light: [[[0.02, 0.13, 900]], LOOSE, []], medium: [[[0.075, 1.4, 2000]], BOARD, []], heavy: [[[0.01, 1, 2000], [0.2, 1.7, 2300]], BOARD, []] },
        inside: { light: [[PLASTERBOARD], [0.04, 50], [PLASTERBOARD]], medium: [[PLASTER, BLOCK, PLASTER], LOOSE, []], heavy: [[PLASTER, [0.215, 0.77, 1400], PLASTER], LOOSE, []] },
        upper:  { light: [[PLASTERBOARD], [0.04, 50], [[0.022, 0.13, 900]]], medium: [[PLASTERBOARD], [0.04, 50], [[0.05, 1.4, 2000]]], heavy: [[PLASTER, CONCRETE], LOOSE, [[0.05, 1.4, 2000]]] }
    };
    // Surface resistances that are part of the U-value, as in cooling_model.js
    var FILMS = { wall: 0.17, roof: 0.14, floor: 0.17, inside: 0.26, upper: 0.27 };
    var TYPES = { wall: "wall", roof: "roof", floor: "floor", inside: "inside wall", upper: "upper floor" };

    // Glass by number of panes: g-value, and the sun let through at an angle (Fresnel, with a little soaked up)
    var GLASS = {
        1: { g: 0.85, by_angle: [0, 0.302, 0.551, 0.728, 0.843, 0.913, 0.954, 0.978, 0.991, 0.997, 1] },
        2: { g: 0.63, by_angle: [0, 0.193, 0.419, 0.63, 0.787, 0.885, 0.941, 0.971, 0.987, 0.996, 1] },
        3: { g: 0.5, by_angle: null }       // the model's own
    };

    function guess_use(name) {
        var n = (name || "").toLowerCase();
        if (/bath|shower|en.?suite|wc|toilet|cloak/.test(n)) return "bathroom";
        if (/hall|landing|stair|corrid|porch|lobby|passage/.test(n)) return "circulation";
        if (/kitchen/.test(n)) return "kitchen";
        if (/bed|nursery/.test(n)) return "bedroom";
        if (/living|lounge|sitting|dining|family|play/.test(n)) return "living";
        if (/study|office|snug/.test(n)) return "study";
        if (/util|plant|laundry/.test(n)) return "utility";
        return "other";
    }

    // Shades saved before they said which side of the glass they are on are told by how much sun they let through
    function is_inside(m) { return m.kind==="shade" && (m.inside!==undefined ? m.inside : m.share>0.45); }

    function between(h, a, z) { return a<z ? h>=a && h<z : h>=a || h<z; }

    // Typical heat from people and appliances, W for each hour of the day. count: rooms of this use in the house
    function typical_gains(use, people, count) {
        var list = [];
        for (var h=0; h<24; h++) {
            var w = 10;
            if (use==="kitchen") w = 45 + ((between(h, 7, 9) ? 190 : 0) + (h===12 ? 130 : 0) + (between(h, 17, 19) ? 480 : 0))/count;
            if (use==="living") w = 10 + (between(h, 19, 22) ? 230 : 0)/count;
            if (use==="study") w = 5 + (between(h, 9, 12) || between(h, 13, 17) ? 120 : 0)/count;
            if (use==="bedroom") w = 5 + (between(h, 22, 7) ? 60*people : 0);
            if (use==="bathroom") w = 5 + (h===7 ? 150 : 0)/count;
            if (use==="utility") w = 60;            // hot water store, ventilation unit, laundry
            list.push(w);
        }
        return list;
    }

    // Layers of a kind of element that give it its U-value, or null if it is higher than surfaces alone allow
    function layers_for(kind, build, U, insulation) {
        var b = BUILDS[kind][build], R = 1/U - FILMS[kind];
        if (!(R>0.005)) return null;
        function made(l) { return { d: l[0], k: l[1], c: l[2] }; }
        var inner = b[0].map(made), outer = b[2].map(made), have = inner.concat(outer).reduce(function(a, l) { return a + l.d/l.k; }, 0);
        if (R-have>0.1) return inner.concat({ d: (R-have)*b[1][0], k: b[1][0], c: b[1]===LOOSE && INSULATION[insulation] || b[1][1] }, outer);
        return inner.concat(outer).map(function(l) { return { d: l.d, k: l.k*have/R, c: l.c }; });
    }

    function bearing(nx, ny, north) { return ((Math.atan2(nx, -ny)*180/Math.PI - (north || 0))%360 + 360)%360; }

    // ---------------------------------------------------------------------

    function read(plan, weather) {
        var c = plan.cooling || {}, house = Object.assign({}, HOUSE, c.house), a = M.analyse(plan), config = a.config;
        house.build = Object.assign({}, HOUSE.build, (c.house || {}).build);
        var assumed = {}, notes = [], T = plan.T || {}, set = { rooms: c.rooms || {}, windows: c.windows || {}, doors: c.doors || {}, types: c.types || {} };
        if (!c.site || typeof c.site.lat!=="number" || typeof c.site.lon!=="number") throw new Error("The cooling calculation needs the latitude and longitude of the house");
        function assume(what, value, where) {
            var k = what+"|"+value, q = assumed[k] = assumed[k] || { what: what, value: String(value), where: [] };
            if (where && q.where.indexOf(where)<0) q.where.push(where);
        }
        function name(id) { return a.names[id]; }
        function first() { for (var i=0; i<arguments.length; i++) if (arguments[i]!==undefined && arguments[i]!==null) return arguments[i]; }

        // ---- rooms
        var levels = {}, z = 0, by_id = {}, uses = {}, counts = {}, sleeping = {}, i;
        plan.levels.forEach(function(l) { levels[l.id] = z; z += 1*l.height + 0.25; });
        plan.rooms.forEach(function(r) {
            by_id[r.id] = r;
            uses[r.id] = first((set.rooms[r.id] || {}).use, r.heated ? guess_use(r.name) : "unheated");
            if (!(set.rooms[r.id] || {}).use && r.heated) assume("Use of room", uses[r.id], name(r.id));
            counts[uses[r.id]] = (counts[uses[r.id]] || 0)+1;
        });
        var bedrooms = plan.rooms.filter(function(r) { return uses[r.id]==="bedroom"; }).sort(function(p, q) { return a.info[q.id].area-a.info[p.id].area; });
        var en = plan.ventilation_method==="en12831", vent = plan.ventilation || {}, q50 = 1*vent.q50 || 0;
        var rooms = {}, list = plan.rooms.filter(function(r) { return levels[r.level]!==undefined; }).map(function(r) {
            var s = set.rooms[r.id] || {}, info = a.info[r.id], people = s.people;
            if (uses[r.id]==="bedroom" && people===undefined) { people = r===bedrooms[0] ? 2 : 1; if (!s.items && s.gains===undefined) assume("People sleeping", people, name(r.id)); }
            if (uses[r.id]==="bedroom") sleeping[r.id] = people;
            return rooms[r.id] = {
                id: r.id, z: levels[r.level], area: info.area, volume: info.area*info.height, heated: !!r.heated, heat_to: r.heated ? 1*r.temperature : undefined,
                gains: s.gains!==undefined ? s.gains : s.items ? G.read(s.items).gains : r.heated ? typical_gains(uses[r.id], people || 0, counts[uses[r.id]]) : 0,
                supply: en ? (1*r.qv_sup || 0)/3.6*house.ventilation_rate : 0, extract: en ? (1*r.qv_exh || 0)/3.6*house.ventilation_rate : 0,
                infiltration: en ? 0 : 1*r.ach || 0, bridges: 0, ground_bridges: 0
            };
        });
        plan.rooms.forEach(function(r) {
            var s = set.rooms[r.id] || {};
            if (r.heated && s.gains===undefined && !s.items) assume("Heat from people and appliances", "typical for each use of room", name(r.id));
        });
        if (!en) assume("Fresh air in summer, before windows are opened", "the air change rates entered for heating");
        else if (!(q50>0)) assume("Infiltration", "none, as there is no air test result");
        if (en && house.ventilation_rate===1 && list.some(function(r) { return r.supply || r.extract; })) assume("Mechanical ventilation", "runs at the flows entered for heating design");

        // ---- elements
        var types = {}, extra_at = {}, elements = [], made_of = [], extras = [], windows = [], links = [], envelope = {}, plain = {};
        function build_of(type, kind) {
            var s = set.types[type] || {};
            if (!s.insulation && !(c.house || {}).insulation && (kind==="wall" || kind==="roof")) assume("Insulation between timbers or in cavities", house.insulation, type);
            if (!s.build && !s.layers && !((c.house || {}).build || {})[kind]) assume({ wall: "Build-up of outside walls", roof: "Build-up of roofs", floor: "Build-up of floors", inside: "Build-up of inside walls", upper: "Build-up of upper floors" }[kind], house.build[kind], type);
            return s.build || house.build[kind];
        }
        function U_of(type) { return 1*config.element_type[type].uvalue; }
        // an element that stores heat. b: a room id, "air", "ground", "below" or "neighbour"
        function add(kind, from, to, area, type, azimuth, tilt, U) {
            if (!(area>0.001)) return;
            if (U===undefined) U = U_of(type);
            var own = (set.types[type] || {}).layers, layers = own || layers_for(kind, build_of(type, kind), U, (set.types[type] || {}).insulation || house.insulation);
            if (!layers) {
                // a U-value higher than surfaces allow stands for something else, such as moving air
                if (rooms[to]) link({ a: from, b: to, kind: "open", width: Math.sqrt(area/2), height: Math.sqrt(area*2) }, type);
                else { rooms[from][to==="ground" ? "ground_bridges" : "bridges"] += U*area; plain[type] = true; }
                return;
            }
            types[type] = kind;
            elements.push({ type: TYPES[kind], a: from, b: to, area: area, azimuth: azimuth || 0, tilt: tilt || 0, layers: layers });
            made_of.push(type);
        }
        function link(l, why) { links.push(l); if (why) notes.push(name(l.a)+" and "+name(l.b)+" are taken as open to each other, as \""+why+"\" has a U-value too high for a wall"); }
        // Plans can have temperatures of their own, such as "outside -2" for a sheltered side: what each most likely is
        function kind_of(boundary) {
            if (/^(external|ground|neighbour|unheated)$/.test(boundary) || T[boundary]===undefined) return boundary;
            var t = 1*T[boundary], is = /ground/i.test(boundary) ? "ground" : /outside|external/i.test(boundary) || t<=1*T.external+3 ? "external" : t>=15 ? "neighbour" : "unheated";
            assume("\""+boundary+"\" in the plan", { ground: "the ground", external: "outdoors", neighbour: "at the same temperature as the house", unheated: "an unheated space" }[is]);
            return is;
        }
        function far(boundary, kind, who) {
            if (boundary==="ground") return "ground";
            if (boundary==="neighbour") return "neighbour";
            if (boundary==="external") return kind==="floor" ? "below" : "air";
            assume("Unheated spaces that are not drawn", "at the temperature outdoors, out of the sun", who);
            return "below";
        }

        // windows and doors to the outside, or to a room
        var sides = {};                             // size of the house along and across each direction of wall
        function wall_ratio(w) {
            var k = w.ax.toFixed(3)+"|"+w.ay.toFixed(3);
            if (!sides[k]) {
                var u = [], v = [];
                plan.rooms.forEach(function(r) { r.points.forEach(function(p) { u.push(p[0]*w.ax+p[1]*w.ay); v.push(p[0]*w.mx+p[1]*w.my); }); });
                sides[k] = (Math.max.apply(null, u)-Math.min.apply(null, u))/(Math.max.apply(null, v)-Math.min.apply(null, v));
            }
            return sides[k];
        }
        var canopies = {};                          // those fixed to the house, as one may go on round a corner
        for (var id in set.windows) { var fixed = set.windows[id].shading; if (fixed && !fixed.sun && fixed.canopy) canopies[id] = fixed.canopy; }
        function window_of(op, w, room, type) {
            var s = set.windows[op.id] || {}, t = set.types[type] || {}, U = U_of(type), W = 1*op.width, H = 1*op.height, where = name(room)+", "+type+" ("+op.id+")", use = uses[room];
            var slide = /slid|patio|french|bi.?fold/i.test(type) || op.kind==="door" && W>=1.4, solid = op.kind==="door" && !slide;
            var panes = first(s.panes, t.panes, U>=4 ? 1 : U>=1.3 ? 2 : 3), glass = GLASS[panes], frame = first(s.frame, house.frame);
            if (first(s.panes, t.panes, s.g, t.g)===undefined && !solid) assume("Glass, from the U-value", panes+" pane"+(panes>1 ? "s" : "")+", g "+glass.g, where);
            var out = { id: op.id, room: room, azimuth: bearing(w.nx, w.ny, plan.north), width: W, height: H, area: W*H, u: U, g: first(s.g, t.g, glass.g),
                        glass: first(s.glass, solid ? 0 : Math.max(0, W-(slide ? 4 : 2)*frame)*Math.max(0, H-2*frame)), wall_ratio: wall_ratio(w), measures: s.measures || house.measures };
            if (solid && s.glass===undefined) assume("Doors outside", "solid and kept shut", where);
            else if (s.glass===undefined && s.frame===undefined) assume("Frame", Math.round(frame*1000)+" mm round the glass"+(slide ? " of each of two leaves" : ""), where);
            if (glass.by_angle) out.glazing = { by_angle: glass.by_angle };

            var opening = s.opening;
            if (opening===undefined && !solid) {
                opening = slide ? { kind: "slide", width: W/2, height: H, z: H/2 } : { kind: "hinged", width: (W>1.2 ? W/2 : W)-0.1, height: H-0.1, z: 1.6 };
                assume("Part that opens", slide ? "half of a slider" : W>1.2 ? "half of the window, hinged" : "the whole window, hinged", where);
            }
            if (opening && opening!=="fixed") {
                var rules = [], ways = s.open || house.open;
                ways.forEach(function(q) {
                    if (typeof q!=="string") { rules.push(q); return; }
                    if (!OPEN[q]) throw new Error("No way of opening windows is called "+q);
                    OPEN[q].forEach(function(o) {
                        if (o.only && o.only!==use || slide && !o.wide) return;
                        var rule = Object.assign({}, o, { width: slide ? o.wide : o.width });
                        delete rule.only; delete rule.wide;
                        rules.push(rule);
                    });
                });
                out.opening = { kind: opening.kind, width: opening.width, height: opening.height, z: opening.z, rules: rules, hung: opening.hung, angle: opening.angle, wall: w.thick || 0.3 };
                if (!s.open && !(c.house || {}).open) assume("Windows opened", "100 mm when the room is warm, sliding doors kept shut", where);
            }
            var reveal = first(house.reveal, Math.min(0.25, (w.thick || 0.3)/2));
            out.shading = s.shading && s.shading.sun ? s.shading : Object.assign({ reveal: reveal, horizon: first((c.site || {}).horizon, house.horizon) }, s.shading);
            if (!(s.shading && s.shading.sun)) {
                ["overhang", "canopy"].forEach(function(part) {     // they end where the wall does. Awnings, in measures, are as entered
                    var over = out.shading[part];
                    if (!over) return;
                    var room_for = M.overhang_room(op, w, a.walls, plan, part==="canopy" ? canopies : null), l = Math.min(1*over.left || 0, room_for.left), r = Math.min(1*over.right || 0, room_for.right);
                    if (l<(1*over.left || 0) || r<(1*over.right || 0)) assume("Overhangs and canopies wider than the wall", "end 0.3 m past it", where);
                    out.shading[part] = Object.assign({}, over, { left: l, right: r });
                });
                if ((s.shading || {}).reveal===undefined && house.reveal===null) assume("Glass set back from the wall's face", Math.round(reveal*1000)+" mm", where);
                if ((s.shading || {}).horizon===undefined && (c.site.horizon===undefined) && (c.house || {}).horizon===undefined) assume("Surroundings", "hide the lowest "+house.horizon+"° of sky all round", where);
                if (!s.shading) assume("Overhangs, canopies and fins", "none", where);
            }
            windows.push(out);
        }
        // Rooflights, entered as an extra area under a room. They are taken as panes of about 0.9 m2, that slope as the roof does
        function rooflight_of(x) {
            var s = set.windows[x.id] || {}, t = set.types[x.type] || {}, U = U_of(x.type), where = name(x.room)+", "+x.type+" ("+x.id+")", roof = (set.rooms[x.room] || {}).roof || {};
            var count = s.count || (s.width>0 && s.height>0 ? x.area/s.width/s.height : Math.max(1, Math.round(x.area/0.9))), side = Math.sqrt(x.area/count);
            var W = s.width || side, H = s.height || side, frame = first(s.frame, house.frame), panes = first(s.panes, t.panes, U>=4 ? 1 : U>=1.3 ? 2 : 3), glass = GLASS[panes];
            var tilt = first(s.tilt, roof.tilt), azimuth = first(s.azimuth, roof.azimuth);
            if (!(s.width>0 && s.height>0)) assume("Rooflights", Math.round(count)+" of "+W.toFixed(2)+" x "+H.toFixed(2)+" m", where);
            if (tilt===undefined) assume("Slope of rooflights", "flat", where);
            else if (tilt>0 && azimuth===undefined) throw new Error("The rooflight "+x.id+" slopes, so it needs the direction it faces (azimuth)");
            if (first(s.panes, t.panes, s.g, t.g)===undefined) assume("Glass, from the U-value", panes+" pane"+(panes>1 ? "s" : "")+", g "+glass.g, where);
            if (s.glass===undefined && s.frame===undefined) assume("Frame", Math.round(frame*1000)+" mm round the glass", where);
            var out = { id: x.id, room: x.room, azimuth: azimuth || 0, tilt: tilt || 0, width: W, height: H, area: x.area, u: U, g: first(s.g, t.g, glass.g),
                        glass: first(s.glass, count*Math.max(0, W-2*frame)*Math.max(0, H-2*frame)), measures: s.measures || [],
                        shading: s.shading && s.shading.sun ? s.shading : Object.assign({ horizon: first(c.site.horizon, house.horizon) }, s.shading) };
            if (glass.by_angle) out.glazing = { by_angle: glass.by_angle };
            if (s.opening && s.opening!=="fixed") {
                if (!Array.isArray(s.opening.rules)) throw new Error("The rooflight "+x.id+" opens, so it needs rules for when");
                out.opening = s.opening;
            } else if (s.opening===undefined) assume("Rooflights opened", "never", where);
            if (!s.measures) assume("Blinds on rooflights", "none", where);
            windows.push(out);
        }
        function door_between(op, from, to, type) {
            var s = set.doors[op.id] || {}, open = s.kind ? s.kind==="open" : /open|arch/i.test(type), private_ = [from, to].some(function(id) { return uses[id]==="bedroom" || uses[id]==="bathroom"; });
            var l = { a: from, b: to, kind: open ? "open" : "door", width: 1*op.width, height: 1*op.height };
            if (s.kind==="shut") l.open = [0, 0];
            else if (!open) {
                l.open = first(s.open, private_ ? house.bedroom_doors : undefined);
                if (!l.open) delete l.open;
                if (!s.open) assume("Inside doors stand open", l.open ? "from "+l.open[0]+":00 to "+l.open[1]+":00" : "always", name(from)+" to "+name(to));
            }
            link(l);
        }

        var net = config.elements.map(function(el) { return el.area!==undefined ? 1*el.area : el.width*el.height; });
        config.elements.forEach(function(el, i) { if (el.subtractfrom!==undefined) net[el.subtractfrom] -= net[i]; });
        config.elements.forEach(function(el, i) {
            var q = a.sources[i], from = q.rooms[0], to = q.rooms[1], A = net[i], ref = config.rooms[a.names[from]].elements.find(function(e) { return 1*e.id===i; }), boundary = to ? ref.boundary : kind_of(ref.boundary);
            if (boundary==="external" || boundary==="ground") envelope[from] = (envelope[from] || 0)+Math.max(0, A);
            if (A<-0.001) { notes.push("Windows and doors are larger than their wall in "+name(from)); return; }
            if (q.part==="wall") {
                if (to) add("inside", from, to, A, el.type);
                else add("wall", from, far(boundary, "wall", name(from)), A, el.type, bearing(q.wall.nx, q.wall.ny, plan.north), 90);
            } else if (q.part==="opening") {
                if (to && rooms[to].heated && q.opening.kind==="door") door_between(q.opening, from, to, el.type);
                else if (to) add("inside", from, to, A, el.type, 0, 0, Math.min(3, U_of(el.type)));
                else if (boundary==="external") window_of(q.opening, q.wall, from, el.type);
                else rooms[from].bridges += boundary==="neighbour" ? 0 : A*U_of(el.type);
            } else if (q.part==="floor") {
                if (to) add("upper", to, from, A, el.type); else add("floor", from, far(boundary, "floor", name(from)), A, el.type);
            } else if (q.part==="ceiling") {
                var slope = (set.rooms[from] || {}).roof;
                if (to) add("upper", from, to, A, el.type);
                else {
                    add("roof", from, far(boundary, "roof", name(from)), A, el.type, slope && slope.azimuth, slope && slope.tilt);
                    if (!slope && boundary==="external") assume("Roofs", "flat", name(from));
                }
            } else {
                var nth = extra_at[from] = (extra_at[from]===undefined ? -1 : extra_at[from])+1;
                if (boundary!=="neighbour" && A>0) extras.push({ id: from+"/"+nth, room: from, type: el.type, area: A, ground: boundary==="ground", outside: boundary==="external" });
            }
        });
        // Extra areas under a room: of a wall, roof or floor that the room also has drawn, they are more of the same and
        // face the same ways. Anything else, such as thermal bridges, loses heat but stores none and has no sun on it
        extras.forEach(function(x) {
            if (x.outside && ((set.types[x.type] || {}).rooflight || /roof.?light|roof.?window|sky.?light|velux|lantern/i.test(x.type))) { rooflight_of(x); return; }
            var same = elements.filter(function(e, i) { return e.a===x.room && made_of[i]===x.type && (e.b==="ground")===x.ground && (e.b==="air" || e.b==="below" || e.b==="ground"); });
            var drawn = same.reduce(function(s, e) { return s+e.area; }, 0);
            if (drawn>0) same.forEach(function(e) { e.area *= 1+x.area/drawn; });
            else { rooms[x.room][x.ground ? "ground_bridges" : "bridges"] += x.area*U_of(x.type); plain[x.type] = true; }
        });
        if (Object.keys(plain).length) notes.push("Heat loss with no storage or sun, as it has no direction: "+Object.keys(plain).join(", ")+" added under rooms");

        // ---- unheated rooms, left to float: the sides that heated rooms do not share
        plan.rooms.forEach(function(r) {
            if (r.heated || !rooms[r.id]) return;
            var d = plan.defaults, li = plan.levels.findIndex(function(l) { return l.id===r.level; }), A = a.info[r.id].area;
            a.walls.forEach(function(w) {
                if (w.room!==r.id || w.kind!=="unheated_external") return;
                var area = w.len*a.info[r.id].height;
                plan.openings.forEach(function(op) {
                    if (op.level!==r.level) return;
                    var t = M.opening_along(op, w, 0);
                    if (t===null || t<w.lo || t>w.hi) return;
                    area -= op.width*op.height;
                    window_of(op, w, r.id, config.element_type[op.type] ? op.type : op.kind==="door" ? d.door : d.window);
                });
                add("wall", r.id, "air", area, d.wall_external, bearing(w.nx, w.ny, plan.north), 90);
            });
            function shared(level, any) { return plan.rooms.reduce(function(s, o) { return s + (level && o.level===level.id && (any || !o.heated) ? M.intersection_area(r.points, o.points) : 0); }, 0); }
            var under = li>0 ? A-shared(plan.levels[li-1], true) : A, over = A-shared(plan.levels[li+1], true);
            if (under>0.05) add("floor", r.id, li>0 ? "below" : "ground", under, li>0 ? d.floor_exposed : d.floor_ground);
            if (over>0.05) add("roof", r.id, "air", over, d.roof);
            assume("Walls, floor and roof of unheated rooms", "as the usual types", name(r.id));
        });

        // ---- stairs, and rooms with no way in drawn
        var stairs = c.stairs;
        if (!stairs) {
            stairs = [];
            for (i=0; i<plan.levels.length-1; i++) {
                var best = null;
                plan.rooms.forEach(function(p) { plan.rooms.forEach(function(q) {
                    if (!p.heated || !q.heated || p.level!==plan.levels[i].id || q.level!==plan.levels[i+1].id) return;
                    var s = (/stair/i.test(p.name) ? 2 : 0)+(/stair/i.test(q.name) ? 2 : 0)+(uses[p.id]==="circulation" ? 1 : 0)+(uses[q.id]==="circulation" ? 1 : 0), over = M.intersection_area(p.points, q.points);
                    if (over>1 && s>=2 && (!best || s>best.s || s===best.s && over>best.over)) best = { s: s, over: over, a: p.id, b: q.id };
                }); });
                if (best) { stairs.push({ a: best.a, b: best.b, area: Math.min(STAIRS, best.over) }); assume("Stairs", "an opening of "+Math.min(STAIRS, best.over).toFixed(1)+" m²", name(best.a)+" to "+name(best.b)); }
                else notes.push("No stairs were found from "+plan.levels[i].name+" to "+plan.levels[i+1].name+", so no air moves between them");
            }
        }
        stairs.forEach(function(s) { link({ a: s.a, b: s.b, kind: "stairs", area: s.area }); });
        // every room must be reached from the rest of the house: join up those that are not, by their longest shared wall
        function reached(from) {
            var seen = {}, next = [from];
            while (next.length) {
                var id = next.pop();
                if (seen[id]) continue;
                seen[id] = true;
                links.forEach(function(l) { if (l.a===id) next.push(l.b); if (l.b===id) next.push(l.a); });
            }
            return seen;
        }
        var heated = plan.rooms.filter(function(r) { return r.heated && rooms[r.id]; }), groups = heated.map(function(r) { return Object.keys(reached(r.id)).length; });
        var start = heated[groups.indexOf(Math.max.apply(null, groups))];
        while (start) {
            var seen = reached(start.id), way = null;
            a.walls.forEach(function(w) {
                if (!seen[w.room] || !w.other || seen[w.other] || !by_id[w.other].heated || !by_id[w.room].heated) return;
                var s = w.len + (uses[w.room]==="circulation" ? 100 : 0);
                if (!way || s>way.s) way = { s: s, a: w.other, b: w.room };
            });
            if (!way) {
                var left = heated.filter(function(r) { return !seen[r.id]; });
                if (left.length) notes.push("No way in was found for "+left.map(function(r) { return name(r.id); }).join(", ")+", so no air moves between there and the rest of the house");
                break;
            }
            var l = { a: way.a, b: way.b, kind: "door", width: 0.8, height: 2 };
            if ([way.a, way.b].some(function(id) { return uses[id]==="bedroom" || uses[id]==="bathroom"; })) l.open = house.bedroom_doors;
            link(l);
            assume("Doors that are not drawn", "one of 0.8 x 2 m", name(way.a)+" to "+name(way.b));
        }

        // ---- infiltration from the air test, and where ventilation air goes between rooms
        var all = list.filter(function(r) { return r.heated; });
        if (en && q50>0) all.forEach(function(r) { r.infiltration = q50*(envelope[r.id] || 0)*WIND_EXPOSURE/r.volume; });
        var surplus = all.reduce(function(s, r) { return s + r.supply - r.extract; }, 0), volume = all.reduce(function(s, r) { return s+r.volume; }, 0);
        if (surplus<-0.5) {
            all.forEach(function(r) { r.infiltration += -surplus*3.6/volume; });
            notes.push("More air is extracted than supplied: "+(-surplus).toFixed(0)+" l/s is taken to come in from outside, spread over the rooms");
        }
        var leaks = {};
        if (en && q50>0) all.forEach(function(r) { leaks[r.id] = q50*(envelope[r.id] || 0)*WIND_EXPOSURE/r.volume; });
        var transfers = transfer_air(all, links, surplus/volume);

        // ---- cooling, and what is under the floor
        var units = [], design = [], system = Object.assign({}, SYSTEM, c.system), water = (system.flow+system.back)/2, house_set = house_setpoint(c);
        var fan_of = fans_of(all.map(function(r) { return by_id[r.id]; }));
        all.forEach(function(r) {
            var s = set.rooms[r.id] || {};
            if (!s.cooled) return;
            if (!(s.setpoint>0) && !(house.setpoint>0)) assume("Cooling set to", house_set+" °C", name(r.id));
            units.push({ room: r.id, setpoint: s.setpoint>0 ? 1*s.setpoint : house_set });
            // what its fan coils take from the air: W/K as entered for heating, over the difference between room and water
            var setpoint = units[units.length-1].setpoint, coils = by_id[r.id].radiators.reduce(function(sum, q) { return sum + (q.model==="fancoil" ? 1*(q.wk || {})[q.speed || "low"] || 0 : 0); }, 0);
            design.push({ room: r.id, setpoint: setpoint, wk: coils, gives: coils*Math.max(0, setpoint-water),
                          fans: by_id[r.id].radiators.filter(function(q) { return q.model==="fancoil"; }).map(function(q) { return fan_of[q.id]; }) });
        });
        var heating = Object.assign({}, HEATING), caller = thermostat_room(list, uses, (c.heating || {}).thermostat);
        if (caller) {
            heating.thermostat = caller.id;
            if ((c.heating || {}).setpoint>0) heating.setpoint = 1*c.heating.setpoint;
            caller.heat_to = heating.setpoint;
            if (!c.heating) assume("Heating", "run by one thermostat at "+heating.setpoint+" °C, and off above "+heating.off_above+" °C outdoors", name(caller.id));
        }
        var ground = c.site.ground;
        if (!ground) {
            var mean = weather && weather.T.length>=8760 ? weather.T.reduce(function(s, x) { return s+x; }, 0)/weather.T.length : 1*T.ground;
            ground = { mean: Math.round((mean+2)*10)/10, swing: 2.5, warmest_day: 250 };
            if (elements.some(function(e) { return e.b==="ground"; })) assume("Ground under the floors", ground.mean+" °C through the year, 2.5 °C warmer in September");
        }
        if (all.some(function(r) { return !set.rooms[r.id]; })) assume("Surroundings of walls and roofs", "hide 30% of the sun and sky");

        return {
            input: { site: Object.assign({ lat: c.site.lat, lon: c.site.lon, ground: ground }, c.site.wind_share!==undefined && { wind_share: c.site.wind_share }), weather: weather, rooms: list, elements: elements, windows: windows, links: links,
                     ventilation: { recovery: en ? Math.min(1, Math.max(0, (1*vent.heat_recovery || 0)/100)) : 0, transfers: transfers },
                     heating: heating, cooling: Object.assign({ units: units }, c.cooling) },
            design: { units: design, system: Object.assign({ water: water }, system),
                      cooling: Object.assign({ units: design.filter(function(u) { return u.gives>0; }).map(function(u) { return { room: u.room, setpoint: u.setpoint, wk: u.wk, water: water, fans: u.fans }; }) },
                                             c.cooling, { pump: system.pump>0 ? 1*system.pump : null, blocked_hours: system.hot_water }) },
            fans: fan_of, names: a.names, uses: uses, sleeping: sleeping, types: types, leaks: leaks, assumed: Object.keys(assumed).map(function(k) { return assumed[k]; }), notes: a.warnings.concat(notes)
        };
    }

    // The fan of each fan coil, at its speed: { coil id: { id, power: W, typical: true if not entered } }. Outlets of one ducted unit,
    // with the same name in `unit`, share a fan: it takes the most entered for any of them
    function fans_of(rooms) {
        var fans = {}, out = {};
        rooms.forEach(function(r) {
            r.radiators.forEach(function(q) {
                if (q.model!=="fancoil") return;
                var id = q.unit ? "unit "+q.unit : q.id, w = (q.fan || {})[q.speed || "low"], f = fans[id] = fans[id] || { id: id, power: FAN, typical: true };
                if (w!==undefined && w!==null && w!=="" && 1*w>=0) { f.power = f.typical ? 1*w : Math.max(f.power, 1*w); f.typical = false; }
                out[q.id] = f;
            });
        });
        return out;
    }

    // Flows between rooms that carry supplied air to where it is taken out, shared among ways by the size of their gaps.
    // spare: l/s for each m3 of room that leaves through the outside, or comes in if below nothing
    function transfer_air(rooms, links, spare) {
        var n = rooms.length, ix = {}, A = [], x = [], i, j, k;
        rooms.forEach(function(r, i) { ix[r.id] = i; A.push(new Array(n).fill(0)); A[i][i] = 1e-9; x.push(r.supply-r.extract-spare*r.volume); });
        if (x.every(function(v) { return Math.abs(v)<1e-6; })) return [];
        var ways = links.filter(function(l) { return ix[l.a]!==undefined && ix[l.b]!==undefined; }).map(function(l) {
            var g = l.kind==="stairs" ? l.area : l.kind==="open" ? l.width*l.height : 0.02;     // an inside door lets by air when shut too
            i = ix[l.a]; j = ix[l.b];
            A[i][i] += g; A[j][j] += g; A[i][j] -= g; A[j][i] -= g;
            return { a: l.a, b: l.b, g: g };
        });
        for (i=0; i<n; i++) for (j=i+1; j<n; j++) {
            var f = A[j][i]/A[i][i];
            for (k=i; k<n; k++) A[j][k] -= f*A[i][k];
            x[j] -= f*x[i];
        }
        for (i=n-1; i>=0; i--) { for (k=i+1; k<n; k++) x[i] -= A[i][k]*x[k]; x[i] /= A[i][i]; }
        return ways.map(function(w) {
            var q = w.g*(x[ix[w.a]]-x[ix[w.b]]);
            return q>=0 ? { a: w.a, b: w.b, flow: q } : { a: w.b, b: w.a, flow: -q };
        }).filter(function(t) { return t.flow>0.01; });
    }

    return { read: read, house_setpoint: house_setpoint, guess_use: guess_use, is_inside: is_inside, typical_gains: typical_gains, layers_for: layers_for, FAN: FAN, HOUSE: HOUSE, SYSTEM: SYSTEM, OPEN: OPEN, BUILDS: BUILDS, INSULATION: INSULATION, GLASS: GLASS };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_plan;
