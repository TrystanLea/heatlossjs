// =========================================
// Plan files: reading, checking and writing, and a summary of the results
// =========================================
// Shared by the floor plan page and the desktop version's commands (desktop/engine.go), so no DOM.
//
// Files come in two forms:
//   - from Save: the generated config that the table view uses, with the plan under "floorplan".
//     Settings, temperatures and radiators may have been edited in the table view since, so those
//     in the config are used over those in the plan.
//   - files the desktop version works on: the plan under "floorplan" and nothing generated, so
//     that there is one place to edit each value.
//
// Requires: ufh.js, calc.js, floorplan_model.js, auto_sizer.js, ufh_designer.js, wall_check.js
var plan_file = (function() {

    var M = floorplan_model;

    // Settings that are both in the config and the plan
    var SETTINGS = ['project_name','degreedays','heating_MWT','heatpump_flow_rate','heatpump_size','hot_water_kwh',
                    'hot_water_temperature','ventilation_method','ventilation','T','element_type'];
    // Keys of a file that are generated from the plan
    var GENERATED = SETTINGS.concat(['rooms','elements','house','JK','heatpump_flow_temperature','solver_running']);

    // Fill in anything missing from older or hand edited plans
    function normalize(plan) {
        var d = M.default_plan();
        for (var z in d) if (plan[z]===undefined) plan[z] = d[z];
        for (var z in d.defaults) if (plan.defaults[z]===undefined) plan.defaults[z] = d.defaults[z];
        plan.sizing = Object.assign(auto_sizer.default_settings(), plan.sizing);
        plan.ufh_design = ufh_designer.settings(plan.ufh_design);
        var max_id = 0;
        function track(id) { var n = parseInt(String(id).replace(/\D/g,"")); if (n>max_id) max_id = n; }
        plan.levels.forEach(function(l) { track(l.id); });
        plan.rooms.forEach(function(r) {
            track(r.id);
            if (r.heated===undefined) r.heated = true;
            if (r.temperature===undefined) r.temperature = 20;
            if (r.ach===undefined) r.ach = plan.default_ach;
            if (r.height===undefined) r.height = null;
            if (!r.edges || Array.isArray(r.edges)) r.edges = {};
            if (r.floor===undefined) r.floor = null;
            if (r.ceiling===undefined) r.ceiling = null;
            if (!r.extra) r.extra = [];
            if (!r.radiators) r.radiators = [];
            if (!r.ufh) r.ufh = [];
            r.ufh.forEach(function(u) { for (var k in UFH_DEFAULTS) if (u[k]===undefined || u[k]===null) u[k] = UFH_DEFAULTS[k]; });
        });
        // EN 12831 ventilation settings and room inputs (calc.js)
        ventilation_defaults(plan);
        plan.openings.forEach(function(op) { track(op.id); });
        plan.rooms.forEach(function(r) { r.radiators.forEach(function(rad) { if (rad.id) track(rad.id); }); });
        if (!(plan.next_id>max_id)) plan.next_id = max_id+1;
        plan.rooms.forEach(function(r) {
            if (!r.id) r.id = "r"+(plan.next_id++);
            r.radiators.forEach(function(rad) {
                if (rad.model=='fancoil') {
                    if (FAN_SPEEDS.indexOf(rad.speed)==-1) rad.speed = "low";
                    rad.wk = Object.assign({ low: 0, medium: 0, high: 0 }, rad.wk);
                }
                if (!rad.id) rad.id = "q"+(plan.next_id++);
                if (!(rad.length>0)) rad.length = M.radiator_length(rad.name);
            });
        });
        plan.openings.forEach(function(op) { if (!op.id) op.id = "o"+(plan.next_id++); });
        return plan;
    }

    function is_object(v) { return v!==null && typeof v=="object" && !Array.isArray(v); }
    function is_number(v) { return typeof v=="number" && isFinite(v); }

    // Throws an error that says what to put right, for mistakes that would otherwise give a broken
    // plan or quietly leave something out
    function check(plan) {
        if (!is_object(plan)) throw new Error('"floorplan" should be an object');
        ['levels','rooms','openings'].forEach(function(k) {
            if (plan[k]!==undefined && !(Array.isArray(plan[k]) && plan[k].every(is_object))) throw new Error('"'+k+'" should be a list of objects');
        });
        ['T','element_type','defaults'].forEach(function(k) {
            if (plan[k]!==undefined && !is_object(plan[k])) throw new Error('"'+k+'" should be an object');
        });
        if (plan.levels && !plan.levels.length) throw new Error('"levels" needs at least one floor');

        var ids = {};
        function unique(id, what) {
            if (id===undefined || id===null || id==="") return;
            if (ids[id]) throw new Error(what+' has the id "'+id+'", which is already used by '+ids[id]);
            ids[id] = what;
        }
        var levels = {};
        (plan.levels || M.default_plan().levels).forEach(function(l, i) {
            if (!l.id) throw new Error("Floor "+(i+1)+' has no "id"');
            if (!(l.height>0)) throw new Error('Floor "'+l.id+'" needs a "height" in metres');
            unique(l.id, 'floor "'+l.id+'"');
            levels[l.id] = true;
        });
        for (var t in plan.element_type) {
            var type = plan.element_type[t];
            if (!is_object(type) || type.uvalue==="" || !isFinite(1*type.uvalue)) throw new Error('Element type "'+t+'" needs a number for "uvalue"');
        }
        for (var b in plan.T) {
            if (plan.T[b]===null || plan.T[b]==="" || !isFinite(1*plan.T[b])) throw new Error('The temperature "'+b+'" in "T" is not a number');
        }
        (plan.rooms || []).forEach(function(r, i) {
            var what = 'Room "'+(r.name || r.id || i+1)+'"';
            unique(r.id, what);
            if (!levels[r.level]) throw new Error(what+' is on the floor "'+r.level+'", which is not in "levels"');
            var ok = Array.isArray(r.points) && r.points.length>2 && r.points.every(function(p) {
                return Array.isArray(p) && p.length==2 && is_number(p[0]) && is_number(p[1]);
            });
            if (!ok) throw new Error(what+' needs "points": three or more [x, y] corners in metres');
            if (!M.is_simple(r.points)) throw new Error(what+" has walls that cross each other");
            if (M.signed_area(r.points)<0) {
                // edges are numbered by the order of the points
                if (r.edges && Object.keys(r.edges).length) throw new Error(what+' has its "points" anticlockwise, they should go clockwise on the plan (y is down)');
                r.points.reverse();
            }
        });
        (plan.openings || []).forEach(function(op, i) {
            var what = 'Opening "'+(op.id || i+1)+'"';
            unique(op.id, what);
            if (!levels[op.level]) throw new Error(what+' is on the floor "'+op.level+'", which is not in "levels"');
            if (!is_number(op.x) || !is_number(op.y)) throw new Error(what+' needs "x" and "y", its middle in metres');
            if (!(op.width>0) || !(op.height>0)) throw new Error(what+' needs a "width" and "height" in metres');
        });
    }

    // The plan of a file's contents, as an object. Throws an error to show if there is a problem.
    function read(c) {
        if (!is_object(c) || !c.floorplan) throw new Error("This file does not contain a floor plan. It can be opened in the table view instead.");
        var plan = c.floorplan;
        check(plan);
        SETTINGS.forEach(function(k) { if (c[k]!==undefined) plan[k] = c[k]; });
        normalize(plan);
        if (c.rooms) {
            var names = M.analyse(plan).names;
            plan.rooms.forEach(function(r) {
                var cr = c.rooms[names[r.id]];
                if (!r.heated || !cr) return;
                r.temperature = cr.temperature;
                r.ach = cr.air_change_an_hour;
                ['n_min','qv_ATD','qv_exh','qv_sup','qv_comb'].forEach(function(k) { if (cr[k]!==undefined) r[k] = cr[k]; });
                var old = r.radiators;
                r.radiators = (cr.radiators||[]).map(function(rad, i) {
                    var q = { name: rad.name, heat50k: rad.heat50k, model: rad.model, m: rad.m, c: rad.c };
                    if (rad.model=='fancoil') { delete q.heat50k; q.speed = rad.speed; q.wk = rad.wk; ['fan','unit'].forEach(function(k) { if (rad[k]!==undefined) q[k] = rad[k]; }); }
                    if (old[i]) { q.id = old[i].id; q.length = old[i].length; if (old[i].place) q.place = old[i].place; }
                    return q;
                });
                r.ufh = (cr.ufh||[]).map(function(u){ var q = { name: u.name, area: u.area }; for (var k in UFH_DEFAULTS) q[k] = u[k]; return q; });
            });
            normalize(plan);
        }
        return plan;
    }

    // Whether values outside the plan are used over those in it
    function has_generated(c) {
        return GENERATED.some(function(k) { return c[k]!==undefined; });
    }

    // Text of a file with only the plan, and anything else that other tools put in it
    function write(plan, c) {
        var out = { heatlossjs_version: 3 };
        for (var k in c) if (GENERATED.indexOf(k)==-1) out[k] = c[k];
        out.floorplan = plan;
        // Lists of numbers on one line. A string can't match, as it has no line breaks.
        return JSON.stringify(out, null, 2).replace(/\[\s*\n[-\d.,eE+\s]*\]/g, function(m) {
            return m.replace(/\s+/g, "").replace(/,/g, ", ");
        })+"\n";
    }

    // ----------------------------------------------------------------------------------------
    // Results
    // ----------------------------------------------------------------------------------------
    // Mistakes in a file that the editor can't make, and that quietly change the result
    function mistakes(plan, a) {
        var out = [], by = {};
        plan.rooms.forEach(function(r) {
            by[r.id] = r;
            for (var i in r.edges) {
                if (!(i>=0 && i<r.points.length)) out.push(a.names[r.id]+' has settings for edge '+i+', its edges are 0 to '+(r.points.length-1));
                var b = (r.edges[i] || {}).boundary;
                if (b && plan.T[b]===undefined) out.push(a.names[r.id]+' edge '+i+' has the boundary "'+b+'", which is not in "T": outside is used');
            }
            ['floor','ceiling'].forEach(function(k) {
                var b = (r[k] || {}).boundary;
                if (b && plan.T[b]===undefined) out.push(a.names[r.id]+' '+k+' has the boundary "'+b+'", which is not in "T" and is ignored');
            });
            r.extra.forEach(function(x) {
                if (x.boundary && plan.T[x.boundary]===undefined) out.push(a.names[r.id]+' has an extra element with the boundary "'+x.boundary+'", which is not in "T": outside is used');
            });
            r.radiators.forEach(function(rad) {
                var at = M.radiator_edge(r, rad);
                if (rad.place && !at) out.push(a.names[r.id]+': the place of "'+rad.name+'" is not on the inside face of a wall of the room. It is not drawn, but counts');
                if (at) plan.openings.forEach(function(op) {
                    if (op.kind!='door' || op.level!=r.level) return;
                    var t = M.opening_along(op, at.edge, Math.max(1*plan.wall_gap || 0, 0));
                    if (t!==null && Math.abs(t-at.t) < (1*op.width+rad.length)/2-0.02) out.push(a.names[r.id]+': "'+rad.name+'" is across the door '+op.id);
                });
            });
        });
        var openings = {};
        plan.openings.forEach(function(op) { openings[op.id] = op; });
        var seen = {};
        a.walls.forEach(function(w) {
            var edge = M.edges(by[w.room].points)[w.edge], spans = [];
            w.openings.forEach(function(id) {
                if (seen[id]) return;
                seen[id] = true;
                var op = openings[id], t = M.along(w, op.x, op.y), lo = t-op.width/2, hi = t+op.width/2;
                var what = "The "+(op.kind || "window")+" "+id+" ("+a.names[w.room]+" edge "+w.edge+")";
                if (lo<edge.lo-0.05 || hi>edge.hi+0.05) out.push(what+" goes past the end of its wall");
                spans.forEach(function(s) { if (Math.min(hi, s.hi)-Math.max(lo, s.lo)>0.05) out.push(what+" overlaps "+s.id+", both are counted"); });
                spans.push({ id: id, lo: lo, hi: hi });
            });
        });
        return out;
    }

    // What the heat is lost through, largest first. room: of the calculated config, or leave out for the
    // building, which leaves out what rooms lose to each other as it adds up to nothing.
    function breakdown(cfg, room) {
        var rows = {};
        (room ? [room] : Object.keys(cfg.rooms).map(function(z) { return cfg.rooms[z]; })).forEach(function(rc) {
            rc.elements.forEach(function(e) {
                if (!e || (!room && cfg.rooms[e.boundary]!==undefined)) return;
                var el = cfg.elements[e.id], key = JSON.stringify([el.type, e.boundary]);
                var row = rows[key] || (rows[key] = { type: el.type, boundary: e.boundary, uvalue: 1*el.uvalue, area_m2: 0, heat_loss_W: 0 });
                row.area_m2 += el.A;
                row.heat_loss_W += e.heat;
            });
        });
        return Object.keys(rows).map(function(k) { return rows[k]; }).sort(function(a, b) { return b.heat_loss_W-a.heat_loss_W; }).map(function(row) {
            row.area_m2 = M.round(row.area_m2, 2);
            row.heat_loss_W = M.round(row.heat_loss_W, 0);
            return row;
        }).filter(function(row) { return row.area_m2>=0.05 || row.heat_loss_W!=0; });   // slivers where rooms do not quite line up
    }

    // Uses the global config of calc.js
    function report(plan) {
        var a = M.analyse(plan);
        var warnings = a.warnings.concat(mistakes(plan, a));
        var hidden = wall_check.warnings(wall_check.hidden_walls(plan, a), a.names, true);
        if (hidden.length) warnings = warnings.concat(hidden, "For walls that are closed in: draw the room that is missing, raise \"wall_gap\" if it is a wall between two rooms, "+
            "or if it is solid, e.g. a chimney breast, give the edge a \"boundary\" with a temperature in \"T\" close to the room's");
        config = a.config;
        calculate();
        var cfg = config, h = cfg.house, en = cfg.ventilation_method=="en12831";
        function r(v, dp) { return v===null || v===undefined || !isFinite(v) ? null : M.round(v, dp); }

        var heated = plan.rooms.filter(function(room) { return room.heated && cfg.rooms[a.names[room.id]]; });
        var has_emitters = heated.some(function(room) { return room.radiators.length || room.ufh.length; });
        // emitters are sized on the zone values, the room values give the flow temperature uplift
        var flows = {}, needed = null;
        if (has_emitters) {
            needed = auto_sizer.required_flow(cfg, heated.map(function(room) {
                return { id: room.id, name: a.names[room.id], temperature: 1*room.temperature, radiators: room.radiators, ufh: room.ufh };
            }), 2*(cfg.heatpump_flow_temperature-cfg.heating_MWT));
            needed.rooms.forEach(function(f) { flows[f.id] = f; });
        }
        var basis = "zone";

        var rooms = heated.map(function(room) {
            var rc = cfg.rooms[a.names[room.id]], flow = flows[room.id];
            var level = plan.levels.filter(function(l) { return l.id==room.level; })[0];
            return {
                id: room.id,
                name: a.names[room.id],
                floor: level.name || level.id,
                temperature_C: r(rc.temperature, 1),
                area_m2: r(rc.area, 2),
                heat_loss_W: r(rc.heat, 0),
                fabric_W: r(rc.heat-rc.infiltration_heat, 0),
                ventilation_W: r(rc.infiltration_heat, 0),
                elements: breakdown(cfg, rc),
                emitter_output_W: r(rc.total_heat_output, 0),
                // includes a share of the heat loss of rooms next to it without emitters
                emitters_needed_W: flow ? r(flow[basis+"_heat"], 0) : null,
                flow_temperature_needed_C: flow ? r(flow[basis], 1) : null
            };
        });

        if (!rooms.length) warnings.push("There are no heated rooms");
        if (en && h.vent && h.vent.missing_q50) warnings.push('EN 12831 ventilation has no air permeability test result ("ventilation.q50"): only the minimum air changes are included');
        var none = rooms.filter(function(x) { return x.emitters_needed_W===null; });
        if (has_emitters && none.length) warnings.push("Without emitters, heated by the rooms next to them: "+none.map(function(x) { return x.name; }).join(", "));
        rooms.forEach(function(x) {
            if (x.emitters_needed_W===null) return;
            if (x.emitter_output_W < x.emitters_needed_W-1) {
                warnings.push(x.name+": emitters give "+x.emitter_output_W+" W of the "+x.emitters_needed_W+" W needed at this mean water temperature"+
                    (x.flow_temperature_needed_C===null ? ", and are too small at any" : ", they need a flow temperature of "+x.flow_temperature_needed_C.toFixed(1)+" C"));
            }
        });
        if (has_emitters && h.scop.undersized) warnings.push("The "+h.scop.kw+" kW heat pump is smaller than the building heat loss");
        if (has_emitters && (h.scop.space_scop===null || h.scop.water_scop===null)) warnings.push("No SCOP is declared above 55 C flow (a 50 C hot water target)");

        return {
            project_name: plan.project_name,
            conditions: {
                outside_C: r(cfg.T.external, 1),
                degree_days: r(cfg.degreedays, 0),
                ventilation: en ? "EN 12831 (rooms on their "+(plan.ventilation.room_heat_basis=="zone" ? "zone" : "room")+" values)" : "air changes per room"
            },
            building: {
                heat_loss_W: r(h.building_heatloss, 0),
                heat_loss_W_per_m2: h.total_area>0 ? r(h.building_heatloss/h.total_area, 1) : null,
                ventilation_W: r(en ? h.ventilation_heat_zone : h.ventilation_heat, 0),
                elements: breakdown(cfg),
                heated_area_m2: r(h.total_area, 1),
                space_heating_kWh: r(h.kwh, 0)
            },
            heating: !has_emitters ? null : {
                mean_water_temperature_C: r(cfg.heating_MWT, 1),
                flow_temperature_C: r(cfg.heatpump_flow_temperature, 1),
                emitter_output_W: r(h.total_heat_output, 0),
                // flow temperature the emitters need for the zone and the room heat losses
                flow_needed_zone_C: r(needed.zone, 1),
                flow_needed_room_C: en ? r(needed.room, 1) : null,
                heat_pump: "Vaillant aroTHERM plus "+h.scop.kw+" kW",
                space_heating_SCOP: r(h.scop.space_scop, 2),
                hot_water_kWh: r(h.scop.water_kwh, 0),
                hot_water_estimated: h.scop.water_estimated,
                hot_water_SCOP: r(h.scop.water_scop, 2),
                electricity_kWh: r(h.scop.elec_kwh, 0),
                SPF: r(h.scop.spf, 2)
            },
            rooms: rooms,
            warnings: warnings
        };
    }

    // The report as text. by_room: with what each room loses heat through
    function report_text(x, by_room) {
        function pad(s, n, right) { s = s===null || s===undefined ? "-" : String(s); while (s.length<n) s = right ? " "+s : s+" "; return s; }
        function dp(v, n) { return v===null ? "-" : v.toFixed(n); }
        var out = [], b = x.building, h = x.heating;
        out.push(x.project_name || "Untitled", "");
        out.push("Heat loss         "+dp(b.heat_loss_W,0)+" W"+(b.heat_loss_W_per_m2===null ? "" : " ("+dp(b.heat_loss_W_per_m2,1)+" W/m2 over "+dp(b.heated_area_m2,1)+" m2)")+" at "+dp(x.conditions.outside_C,1)+" C outside");
        out.push("  ventilation     "+dp(b.ventilation_W,0)+" W, "+x.conditions.ventilation);
        out.push("Space heating     "+dp(b.space_heating_kWh,0)+" kWh/yr at "+dp(x.conditions.degree_days,0)+" degree days");
        if (h) {
            out.push("Emitters          "+dp(h.emitter_output_W,0)+" W at "+dp(h.mean_water_temperature_C,1)+" C mean water, "+dp(h.flow_temperature_C,1)+" C flow");
            out.push("  flow needed     "+dp(h.flow_needed_zone_C,1)+" C for the zone heat losses"+
                (h.flow_needed_room_C===null || h.flow_needed_zone_C===null ? "" : ", "+dp(h.flow_needed_room_C,1)+" C for the room heat losses (uplift "+(h.flow_needed_room_C-h.flow_needed_zone_C>=0 ? "+" : "")+dp(h.flow_needed_room_C-h.flow_needed_zone_C,1)+" C)"));
            out.push("Hot water         "+dp(h.hot_water_kWh,0)+" kWh/yr"+(h.hot_water_estimated ? ", estimated from floor area" : ""));
            out.push("Performance       SPF "+dp(h.SPF,2)+" ("+h.heat_pump+", declared SCOP: space "+dp(h.space_heating_SCOP,2)+", hot water "+dp(h.hot_water_SCOP,2)+")");
        } else {
            out.push("Emitters          none yet");
        }
        function table(title, elements, ventilation) {
            var rows = elements.concat({ type: "Ventilation", boundary: "", uvalue: null, area_m2: null, heat_loss_W: ventilation });
            var w1 = rows.reduce(function(m, e) { return Math.max(m, e.type.length); }, title.length)+2;
            var w2 = rows.reduce(function(m, e) { return Math.max(m, e.boundary.length); }, 2)+2;
            out.push("", pad(title,w1)+pad("To",w2)+pad("U",6,true)+pad("m2",8,true)+pad("Loss W",9,true));
            rows.forEach(function(e) {
                out.push(pad(e.type,w1)+pad(e.boundary,w2)+(e.uvalue===null ? pad("",14) : pad(dp(e.uvalue,2),6,true)+pad(dp(e.area_m2,1),8,true))+pad(dp(e.heat_loss_W,0),9,true));
            });
        }
        table("Building", b.elements, b.ventilation_W);
        if (x.rooms.length) {
            var w = x.rooms.reduce(function(m, r) { return Math.max(m, r.name.length); }, 4)+2;
            out.push("", pad("Room",w)+pad("C",6,true)+pad("m2",8,true)+pad("Loss W",9,true)+(h ? pad("Needed W",10,true)+pad("Output W",10,true)+pad("Flow C",8,true) : ""));
            x.rooms.forEach(function(r) {
                out.push(pad(r.name,w)+pad(dp(r.temperature_C,1),6,true)+pad(dp(r.area_m2,1),8,true)+pad(dp(r.heat_loss_W,0),9,true)+
                    (h ? pad(dp(r.emitters_needed_W,0),10,true)+pad(dp(r.emitter_output_W,0),10,true)+pad(dp(r.flow_temperature_needed_C,1),8,true) : ""));
            });
            if (h) out.push("", "Needed: the zone heat loss, with a share of the loss of neighbouring rooms without emitters. Flow: the flow temperature that gives it.");
        }
        if (by_room) x.rooms.forEach(function(r) { table(r.name, r.elements, r.ventilation_W); });
        if (x.warnings.length) {
            out.push("", "Warnings");
            x.warnings.forEach(function(w) { out.push("- "+w); });
        }
        return out.join("\n")+"\n";
    }

    return { normalize: normalize, read: read, write: write, has_generated: has_generated, report: report, report_text: report_text };
})();
