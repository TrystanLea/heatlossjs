// =========================================
// Emitter sizing
// =========================================
// needs():   the heat each room's emitters have to give on the EN 12831 zone and room values
// required_flow(): the flow temperature the emitters need for those
// propose(): the cheapest radiators that meet the zone needs at a design flow temperature and fit on the walls
//
// Requires: calc.js (radiator_heat), ufh.js (ufh_heat), floorplan_model.js
var auto_sizer = (function() {

    var M = typeof floorplan_model!=='undefined' ? floorplan_model : require("./floorplan_model.js");

    var MAX_RADIATORS = 4;      // per room
    var NEAR_PRICE = 15;        // £, extra paid for a set that gives less output but still enough
    var END_GAP = 0.1;          // m, for the valves, each end of a radiator
    var BELOW = 0.1, ABOVE = 0.05;  // m, clear under a radiator and between it and a window sill
    var WINDOW_HEAD = 2.1;      // m, top of windows above the floor: the plan has their height but not their sill

    // Type 22 (K2). 600 mm: Flomasta output (the lowest of the common makes, so others also meet the
    // need), Toolstation Kudox prices up to 1600 and Screwfix Flomasta above. 450 mm: Stelrad output,
    // Screwfix prices. Inc VAT, December 2026
    var PRICES_DATE = "December 2026";
    var CATALOGUE = [
        [600, 400, 684, 47], [600, 600, 1025, 43], [600, 800, 1367, 56], [600, 1000, 1709, 60], [600, 1200, 2051, 73],
        [600, 1400, 2393, 170], [600, 1600, 2735, 184], [600, 1800, 3077, 199], [600, 2000, 3418, 242],
        [450, 800, 1097, 159], [450, 1000, 1371, 196], [450, 1200, 1645, 182], [450, 1400, 1919, 212], [450, 1600, 2194, 243]
    ];

    function catalogue() {
        return CATALOGUE.map(function(c) {
            return { type: "Type 22 (K2)", height: c[0], length: c[1], heat50k: c[2], price: c[3], use: true };
        });
    }

    function default_settings() {
        // flow: null until the sizer is first opened, rooms: { room id: false } to leave a room as it is,
        // catalogue: null for the standard sizes and prices
        return { flow: null, dT: 5, margin: 0, fitting: 100, rooms: {}, catalogue: null };
    }

    function radiator_name(c) { return (c.type ? c.type+" " : "")+c.length+"x"+c.height; }

    // ----------------------------------------------------------------------------------------
    // Heat needed from the emitters of each room, W: { room name: { zone, room } }
    // ----------------------------------------------------------------------------------------
    // The fabric loss with the zone or room ventilation value (the same without EN 12831). The need of
    // a room without emitters falls on the rooms next to it, shared by the conductance between them.
    function needs(calc, has_emitters) {
        var out = {}, without = [];
        for (var z in calc.rooms) {
            var rc = calc.rooms[z], en = calc.ventilation_method=="en12831" && rc.vent;
            var fabric = rc.heat - rc.infiltration_heat;
            var n = { zone: fabric + (en ? rc.vent.heat_zone : rc.infiltration_heat),
                      room: fabric + (en ? rc.vent.heat_room : rc.infiltration_heat) };
            if (has_emitters(z)) out[z] = n; else without.push({ name: z, need: n });
        }
        without.forEach(function(w) {
            var share = {}, total = 0;
            calc.rooms[w.name].elements.forEach(function(e) {
                if (!e || !out[e.boundary]) return;
                var wk = calc.elements[e.id].wk;
                share[e.boundary] = (share[e.boundary] || 0) + wk;
                total += wk;
            });
            for (var z in share) {
                out[z].zone += w.need.zone*share[z]/total;
                out[z].room += w.need.room*share[z]/total;
            }
        });
        return out;
    }

    function is_fan_coil(rad) { return rad.model=="fancoil"; }

    function output(radiators, ufh, MWT, temperature) {
        var sum = 0;
        if (MWT<=temperature) return 0;
        radiators.forEach(function(r) { sum += radiator_heat(r, MWT, temperature); });
        ufh.forEach(function(u) { sum += ufh_heat(u, MWT, temperature); });
        return sum;
    }

    // Mean water temperature at which the emitters give heat (W), null if over 90 C
    function required_MWT(radiators, ufh, heat, temperature) {
        var lo = temperature, hi = 90;
        if (heat<=0) return lo;
        if (output(radiators, ufh, hi, temperature)<heat) return null;
        for (var i=0; i<40; i++) {
            var mid = (lo+hi)/2;
            if (output(radiators, ufh, mid, temperature)<heat) lo = mid; else hi = mid;
        }
        return hi;
    }

    // Flow temperature each room needs for its zone and room heat loss, highest room value first.
    // rooms: [{ id, name (in calc), temperature, radiators, ufh }], those without emitters included
    function required_flow(calc, rooms, dT) {
        var by = {};
        rooms.forEach(function(r) { by[r.name] = r; });
        var need = needs(calc, function(z) { return by[z] && (by[z].radiators.length>0 || by[z].ufh.length>0); });
        var list = [];
        for (var z in need) {
            var r = by[z];
            var row = { id: r.id, zone_heat: need[z].zone, room_heat: need[z].room };
            ['zone','room'].forEach(function(basis) {
                var MWT = required_MWT(r.radiators, r.ufh, need[z][basis], r.temperature);
                row[basis] = MWT===null ? null : MWT + dT/2;
            });
            list.push(row);
        }
        function value(v) { return v===null ? Infinity : v; }
        list.sort(function(a, b) { return value(b.room)>value(a.room) ? 1 : (value(b.room)<value(a.room) ? -1 : 0); });
        function highest(basis) {
            return list.reduce(function(m, r) { return m===null || r[basis]===null ? null : Math.max(m, r[basis]); }, 0);
        }
        return { rooms: list, zone: highest('zone'), room: highest('room') };
    }

    // ----------------------------------------------------------------------------------------
    // Where radiators of a height can go in a room
    // ----------------------------------------------------------------------------------------
    // Lengths of wall clear of doors and of windows too low for it. outside: an external wall,
    // windows: centres of windows it fits under
    function wall_spaces(plan, room, height) {
        var others = plan.rooms.filter(function(r) { return r.level==room.level && r!==room; });
        var gap = plan.wall_gap || 0.35, list = [];
        M.edges(room.points).forEach(function(e) {
            if (e.len<0.3) return;
            var blocks = [], windows = [];
            plan.openings.forEach(function(op) {
                if (op.level!=room.level) return;
                // a door can have been drawn on the face of the room on the other side
                var t = M.opening_along(op, e, op.kind=="door" ? gap : 0);
                if (t===null || t+op.width/2<=e.lo || t-op.width/2>=e.hi) return;
                var sill = op.kind=="door" ? 0 : WINDOW_HEAD-op.height;
                if (sill < height/1000+BELOW+ABOVE-0.001) blocks.push([t-op.width/2, t+op.width/2]);
                else windows.push(t);
            });
            // fan coils stay where they are
            room.radiators.forEach(function(rad) {
                var at = is_fan_coil(rad) && M.radiator_edge(room, rad), half = (rad.length>0 ? rad.length : 1)/2;
                if (at && at.edge.i==e.i) blocks.push([at.t-half, at.t+half]);
            });
            blocks.sort(function(a, b) { return a[0]-b[0]; });
            var at = e.lo;
            blocks.concat([[e.hi, e.hi]]).forEach(function(b) {
                var lo = at, hi = Math.min(b[0], e.hi);
                at = Math.max(at, b[1]);
                if (hi-lo<0.3) return;
                var outside = [0.1, 0.5, 1].every(function(f) {
                    var q = M.line_point(e, (lo+hi)/2, gap*f);
                    return !others.some(function(r) { return M.point_in_polygon(q[0], q[1], r.points); });
                });
                list.push({ edge: e, lo: lo, hi: hi, outside: outside, windows: windows.filter(function(t) { return t>lo && t<hi; }) });
            });
        });
        return list;
    }

    // Places for the radiators (longest first), or null if they do not all fit: under windows first,
    // then external walls, then the longest space
    function place(spaces_of, radiators) {
        var steps = 0;
        function rank(s) { return (s.outside ? 100 : 0)+s.hi-s.lo; }
        function next(i, taken) {
            if (i==radiators.length) return [];
            if (++steps>400) return null;
            var length = radiators[i].length/1000, half = length/2+END_GAP;
            var options = [];
            spaces_of(radiators[i].height).forEach(function(s) {
                // clear parts of this space between the radiators already placed
                var parts = [[s.lo, s.hi]];
                taken.forEach(function(k) {
                    if (k.edge!=s.edge.i) return;
                    parts = parts.reduce(function(l, p) {
                        return l.concat([[p[0], Math.min(p[1], k.lo)], [Math.max(p[0], k.hi), p[1]]]);
                    }, []);
                });
                parts.forEach(function(p) {
                    if (p[1]-p[0]<2*half-0.001) return;
                    s.windows.forEach(function(t) {
                        if (t>p[0] && t<p[1]) options.push({ s: s, t: Math.max(p[0]+half, Math.min(p[1]-half, t)), score: 1000+rank(s) });
                    });
                    options.push({ s: s, t: (p[0]+p[1])/2, score: rank(s) });
                    options.push({ s: s, t: p[0]+half, score: rank(s)-0.01 });
                });
            });
            options.sort(function(a, b) { return b.score-a.score; });
            for (var j=0; j<options.length; j++) {
                var o = options[j];
                var rest = next(i+1, taken.concat([{ edge: o.s.edge.i, lo: o.t-half, hi: o.t+half }]));
                if (rest) return [{ edge: o.s.edge, t: o.t }].concat(rest);
            }
            return null;
        }
        return next(0, []);
    }

    function place_on_plan(p) {
        var e = p.edge, q = M.line_point(e, p.t);
        var pos = { x: M.round(q[0]), y: M.round(q[1]), axis: e.axis };
        if (e.axis=='h') pos.y = e.c;
        if (e.axis=='v') pos.x = e.c;
        if (e.axis=='d') pos.dir = [e.ax, e.ay];
        return pos;
    }

    // Every set of up to MAX_RADIATORS sizes, longest first in each
    function combinations(sizes) {
        var list = [];
        function add(from, set, heat50k, price) {
            for (var i=from; i<sizes.length; i++) {
                var s = set.concat([sizes[i]]), h = heat50k+sizes[i].heat50k, p = price+1*sizes[i].price;
                list.push({ set: s, heat50k: h, price: p });
                if (s.length<MAX_RADIATORS) add(i, s, h, p);
            }
        }
        add(0, [], 0, 0);
        return list;
    }

    // Cheapest set that gives heat50k and fits, with a place for each. If none does, the largest that fits
    function choose(plan, room, heat50k, combos, fitting) {
        var cache = {}, tried = {};
        function spaces_of(height) { return cache[height] || (cache[height] = wall_spaces(plan, room, height)); }
        function fit(c) {
            // only the lengths and heights matter, not which sets they came from
            var key = c.set.map(function(s) { return s.length+"x"+s.height; }).join();
            if (tried[key]===undefined) tried[key] = place(spaces_of, c.set);
            return tried[key];
        }
        function cost(c) { return c.price+fitting*c.set.length; }
        var enough = combos.filter(function(c) { return c.heat50k>=heat50k; }).sort(function(a, b) {
            return cost(a)-cost(b) || a.set.length-b.set.length || a.heat50k-b.heat50k;
        });
        for (var i=0; i<enough.length; i++) {
            var p = fit(enough[i]);
            if (!p) continue;
            // a smaller output for a little more, so that a room is not given far more than it needs
            // because a larger size happens to be cheaper
            var best = { set: enough[i].set, places: p, heat50k: enough[i].heat50k }, limit = cost(enough[i])+NEAR_PRICE;
            for (var k=i+1; k<enough.length && cost(enough[k])<=limit; k++) {
                if (enough[k].heat50k>=best.heat50k) continue;
                var pk = fit(enough[k]);
                if (pk) best = { set: enough[k].set, places: pk, heat50k: enough[k].heat50k };
            }
            return best;
        }
        var less = combos.filter(function(c) { return c.heat50k<heat50k; }).sort(function(a, b) { return b.heat50k-a.heat50k || cost(a)-cost(b); });
        for (var j=0; j<less.length; j++) {
            var q = fit(less[j]);
            if (q) return { set: less[j].set, places: q };
        }
        return { set: [], places: [] };
    }

    // Cupboards and the like without emitters are left without by default
    function is_included(settings, room, has_emitters) {
        if (settings.rooms[room.id]!==undefined) return settings.rooms[room.id];
        return has_emitters || !(M.area(room.points)<2 || /cupboard|store|storage|larder|pantry/i.test(room.name));
    }

    // Price of a radiator on the plan, from its size and type, or null
    function price_of(rad, list) {
        var spec = M.radiator_spec(rad.name);
        var c = list.filter(function(c) { return M.radiator_spec(radiator_name(c))==spec && c.price>0; })[0];
        return c ? 1*c.price : null;
    }

    // ----------------------------------------------------------------------------------------
    // Proposed schedule. names: { room id: name in calc }
    // ----------------------------------------------------------------------------------------
    // Sized on each room's share of the building heat loss (the EN 12831 zone value), which is what
    // the heat pump has to supply. required_flow() gives the uplift for the higher room values.
    function propose(plan, calc, names, settings) {
        var basis = "zone";
        var sizes = settings.catalogue || catalogue();
        var usable = sizes.filter(function(c) { return c.use && c.price>0 && c.heat50k>0 && c.length>0 && c.height>0; })
                          .sort(function(a, b) { return b.length-a.length || b.height-a.height; });
        var combos = combinations(usable);
        var MWT = settings.flow - settings.dT/2, fitting = Math.max(1*settings.fitting || 0, 0);

        var rooms = plan.rooms.filter(function(r) { return r.heated && calc.rooms[names[r.id]]; });
        var included = {}, has = {};
        rooms.forEach(function(r) {
            var emitters = r.radiators.length>0 || r.ufh.length>0;
            included[r.id] = is_included(settings, r, emitters);
            has[names[r.id]] = included[r.id] || emitters;
        });
        var need = needs(calc, function(z) { return has[z]; });

        var total = { output: 0, radiators: 0, price: 0, current_price: 0, current_radiators: 0, short: 0 };
        var rows = rooms.map(function(r) {
            var name = names[r.id], row = { room: r, included: included[r.id], radiators: r.radiators, need: need[name] ? need[name][basis] : 0 };
            if (row.included) {
                // fan coils and underfloor heating are kept, radiators make up the rest
                var coils = r.radiators.filter(is_fan_coil), added = [];
                var target = row.need*(1+(1*settings.margin || 0)/100) - output(coils, r.ufh, MWT, r.temperature);
                var dT = MWT-r.temperature;
                if (target>0.5 && dT>0) {
                    var c = choose(plan, r, target / Math.pow(dT/50, 1.3), combos, fitting);
                    added = c.set.map(function(s, i) {
                        return { name: radiator_name(s), heat50k: 1*s.heat50k, model: "pow", length: s.length/1000, place: place_on_plan(c.places[i]) };
                    });
                }
                row.radiators = coils.concat(added);
                row.price = added.reduce(function(sum, rad) { return sum+price_of(rad, sizes); }, 0);
                total.price += row.price;
                total.radiators += added.length;
                // what is there now, for comparison: null once one has no price
                var current = r.radiators.filter(function(rad) { return !is_fan_coil(rad); });
                current.forEach(function(rad) {
                    var p = price_of(rad, sizes);
                    total.current_price = p===null || total.current_price===null ? null : total.current_price+p;
                });
                total.current_radiators += current.length;
            }
            row.output = output(row.radiators, r.ufh, MWT, r.temperature);
            row.short = row.included && row.output<row.need-0.5;
            if (row.short) total.short++;
            total.output += row.output;
            return row;
        });

        total.cost = total.price+fitting*total.radiators;
        total.current_cost = total.current_price===null ? null : total.current_price+fitting*total.current_radiators;
        var flow = required_flow(calc, rows.map(function(row) {
            return { id: row.room.id, name: names[row.room.id], temperature: row.room.temperature, radiators: row.radiators, ufh: row.room.ufh };
        }), 1*settings.dT);

        // The sizes come in steps, so most rooms get more than they need and, all at the design flow
        // temperature, would run warm. Run at the flow temperature at which the emitters give the heat
        // loss of the whole house instead, if that is lower: a room left below its own loss
        // is made up by the warmer rooms around it. short stays as at the design flow temperature.
        var flow_temperature = 1*settings.flow, house = 0;
        rows.forEach(function(row) { house += row.need; });
        function house_output(m) {
            return rows.reduce(function(sum, row) { return sum + output(row.radiators, row.room.ufh, m, row.room.temperature); }, 0);
        }
        if (house>0 && total.output>house+0.5) {
            var lo = rows.reduce(function(t, row) { return Math.max(t, 1*row.room.temperature); }, 0), hi = MWT;
            for (var i=0; i<40; i++) {
                var mid = (lo+hi)/2;
                if (house_output(mid)<house) lo = mid; else hi = mid;
            }
            // rounded up to 0.1 C, so as not to fall short of the house heat loss
            flow_temperature = Math.min(flow_temperature, Math.ceil((hi+settings.dT/2)*10-1e-6)/10);
            MWT = M.round(flow_temperature - settings.dT/2, 2);
            total.output = 0;
            rows.forEach(function(row) {
                row.output = output(row.radiators, row.room.ufh, MWT, row.room.temperature);
                row.below = row.included && !row.short && row.output<row.need-0.5;
                total.output += row.output;
            });
        }
        total.need = house;
        return { rows: rows, total: total, MWT: MWT, flow: flow,
                 flow_temperature: flow_temperature, lowered: flow_temperature<1*settings.flow,
                 // L/min for the flow - return difference with every emitter at full output, as calc.js
                 flow_rate: settings.dT>0 ? total.output/settings.dT/4150*60 : null };
    }

    return {
        PRICES_DATE: PRICES_DATE, catalogue: catalogue, default_settings: default_settings,
        needs: needs, required_MWT: required_MWT, required_flow: required_flow, wall_spaces: wall_spaces, propose: propose
    };
})();

if (typeof module!=='undefined') module.exports = auto_sizer;
