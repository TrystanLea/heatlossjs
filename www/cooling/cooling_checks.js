// =========================================
// Overheating checks: CIBSE TM59 and Approved Document O
// =========================================
// Indications only. A formal assessment needs CIBSE's own weather file, a competent assessor and approved software.
// Each rule names the clause it is from. The documents are paraphrased: check against them before relying on a result.
//
//   areas(q, set)                 the sums of the simple routes of Document O: { wales, england }, see below
//   cases(q, set)                 TM59 runs to make: [{ id, title, input, ... }], each input for cooling_model.run()
//   test(one, result, q)          what TM59 asks of such a run: { ok, rooms: [{ id, name, ok, tests }] }
//
// q:   from cooling_plan.read()
// set: plan.cooling.checks, all optional
//   nation:      "wales" or "england", which version of Document O
//   high_risk:   England: inner London and other places listed in its Appendix C
//   flat:        Wales: a flat, which has to do the sums whatever its windows face
//   vulnerable:  people who are more sensitive to heat: the stricter limit of TM59. Wales always uses it
//   guarded:     false if upstairs windows are held to 100 mm, for want of guarding to 1.1 m
//   secure:      true if ground floor windows can stand open safely with nobody in the room, or asleep
//   nights:      false if bedroom windows have to be shut at night for noise, security or pollution
//   existing:    true for a home that is not built anew, which keeps its draughts in TM59 (2026)
//   horizon:     degrees up that the surroundings reach without trees, which may not be counted
//   beds:        { room id: 1 or 2 }, for a room that takes a single bed only, or a double
//
// TM59 here is always the edition named. Document O calls for the 2017 one. The 2026 one is best practice
// Requires: cooling_plan.js
var cooling_checks = (function() {

    var P = typeof cooling_plan!=="undefined" ? cooling_plan : require('./cooling_plan.js');
    var M = typeof cooling_model!=="undefined" ? cooling_model : require('./cooling_model.js');

    var PERSON = 75;                    // W of heat felt from one person awake, and 70% of it asleep. TM59 2017 section 5, 2026 section 3.7.1
    var DOUBLE = 9;                     // m2 from which a bedroom is taken to have room for a double bed. Ours: TM59 gives no size
    var REACH = 0.65;                   // m from the wall's inside face to the handle of a window wide open. Document O: England 3.9a, Wales 2.9c
    var HELD = 0.1;                     // m that a window opens without guarding. England 3.9, Wales 2.9
    var HOME = [9, 22], ASLEEP = [23, 8], DAY = [8, 23];

    function between(h, s) { return s[0]<s[1] ? h>=s[0] && h<s[1] : h>=s[0] || h<s[1]; }
    function sum(list, f) { return list.reduce(function(s, x) { return s+f(x); }, 0); }
    function turn(a, b) { var d = Math.abs(a-b)%360; return d>180 ? 360-d : d; }

    // ---------------------------------------------------------------------
    // How much a window opens
    // ---------------------------------------------------------------------

    // Share of a hinged window's opening that counts, at an angle: the equivalent area of Document O (England) Appendix D.
    // hinge: length of its hinged side, out: its other side. The curve is that of the Department for Education's
    // calculator for Building Bulletin 101. It gives all 495 values in Tables D1 to D9 within 0.02 m2
    function equivalent(hinge, out, angle) {
        var r = hinge/out, c = r<0.5 ? [0.612, 0.06] : r<1 ? [0.589, 0.048] : r<2 ? [0.563, 0.04] : [0.548, 0.038];
        return c[0]*(1-Math.exp(-c[1]*angle))/0.62;
    }

    // The angle a hinged window can be opened to. Unless it is entered, it is taken to open outwards with its hinge
    // at the glass, and no further than its handle can be reached
    function widest_angle(win, most) {
        var o = win.opening, out = o.hung==="top" ? o.height : o.width;
        if (o.angle>0) return Math.min(most, o.angle);
        var reveal = (win.shading || {}).reveal, depth = Math.max(0, o.wall-(reveal===undefined ? Math.min(0.25, o.wall/2) : reveal));
        return Math.min(most, Math.asin(Math.min(1, Math.max(0.05, REACH-depth)/out))*180/Math.PI);
    }

    // Area that counts for moving air, m2. most: degrees, held: no wider than 100 mm
    function free_area(win, most, held) {
        var o = win.opening;
        if (!o) return 0;
        if (o.kind==="slide") return (held ? Math.min(HELD, o.width) : o.width)*o.height;
        var top = o.hung==="top", hinge = top ? o.width : o.height, out = top ? o.height : o.width, angle = widest_angle(win, most);
        if (held) angle = Math.min(angle, Math.asin(Math.min(1, HELD/out))*180/Math.PI);
        return hinge*out*equivalent(hinge, out, angle);
    }

    function upstairs(q, id) { return q.input.rooms.some(function(r) { return r.id===id && r.z>0; }); }
    function is_held(q, set, win) { return set.guarded===false && upstairs(q, win.room); }

    // ---------------------------------------------------------------------
    // Document O, the simple routes
    // ---------------------------------------------------------------------

    // England, Tables 1.1 to 1.4: most glass, % of floor, whole home and most glazed room, by the side with most glass.
    // Then least area that opens: the greater of a % of the floor and a % of the glass, and a % of each bedroom
    var ENGLAND = {
        cross:  { high: { N: [15, 37], E: [18, 37], S: [15, 22], W: [18, 37], open: [6, 70, 13] }, moderate: { N: [18, 37], E: [18, 37], S: [15, 30], W: [11, 22], open: [9, 55, 4] } },
        single: { high: { N: [15, 26], E: [11, 18], S: [11, 11], W: [11, 18], open: [10, 95, 13] }, moderate: { N: [18, 26], E: [18, 26], S: [15, 15], W: [11, 11], open: [12, 80, 4] } }
    };
    // Wales, Table 1.2: most glass and least opening, % of floor, and what else each way asks for
    var WALES = {
        single: [{ name: "S1", glass: 15, open: 12 }, { name: "S2", glass: 20, open: 10, g: true }],
        dual:   [{ name: "D1", glass: 15, open: 12 }, { name: "D2", glass: 35, open: 12, g: true }, { name: "D3", glass: 35, open: 12, shutters: true }]
    };
    var LOW_G = 0.4, SIDES = ["N", "E", "S", "W"], SIDE_NAMES = { N: "north", E: "east", S: "south", W: "west" };

    // Returns, for each nation: { title, rows: [{ what, value, limit, at_least, unit, ok, clause }], ok, about: [text] }
    // and for wales also `exempt`, if its windows face opposite ways and so the sums are not asked for
    function areas(q, set) {
        set = set || {};
        var rooms = q.input.rooms.filter(function(r) { return r.heated; }), inside = {}, sides = { N: 0, E: 0, S: 0, W: 0 };
        rooms.forEach(function(r) { inside[r.id] = { id: r.id, name: q.names[r.id], use: q.uses[r.id], area: r.area, glass: 0, free: 0, free60: 0 }; });
        var windows = q.input.windows.filter(function(w) { return inside[w.room]; }), floor = sum(rooms, function(r) { return r.area; });
        windows.forEach(function(w) {
            var r = inside[w.room], held = is_held(q, set, w);
            r.glass += w.glass;
            if (!(w.tilt<60)) sides[SIDES[Math.round(w.azimuth/90)%4]] += w.glass;
            // sliding parts are taken as sash windows are, at 90 degrees: England, Appendix D3
            function counts(most) { return w.opening && w.opening.kind==="slide" ? free_area(w, most, held)*equivalent(w.opening.height, w.opening.width, 90) : free_area(w, most, held); }
            r.free += counts(90); r.free60 += counts(60);
        });
        var list = Object.keys(inside).map(function(k) { return inside[k]; }), glass = sum(list, function(r) { return r.glass; });
        var most = SIDES.slice().sort(function(a, b) { return sides[b]-sides[a]; })[0];
        var opening = windows.filter(function(w) { return w.opening && !(w.tilt<60); }), upright = windows.filter(function(w) { return w.glass>0 && !(w.tilt<60); });
        // openings on opposite sides: England 1.4 and Appendix A
        var cross = opening.some(function(a) { return opening.some(function(b) { return turn(a.azimuth, b.azimuth)>=150; }); });
        // windows that face more than one way, corners too: Wales, Appendix A
        var dual = upright.some(function(a) { return upright.some(function(b) { return turn(a.azimuth, b.azimuth)>=45; }); });
        var by_glass = list.filter(function(r) { return r.glass>0; }).sort(function(a, b) { return b.glass/b.area-a.glass/a.area; });
        function row(what, value, limit, at_least, unit, clause) { return { what: what, value: value, limit: limit, at_least: !!at_least, unit: unit, ok: at_least ? value>=limit : value<=limit, clause: clause }; }
        function all(rows) { return rows.every(function(r) { return r.ok; }); }
        function of_floor(x) { return 100*x/floor; }
        var out = { floor: floor, glass: glass, sides: sides, rooms: list, cross: cross, dual: dual };
        if (!(floor>0) || !glass) return out;

        // ---- England, paragraphs 1.6 to 1.12
        var risk = set.high_risk ? "high" : "moderate", t = ENGLAND[cross ? "cross" : "single"][risk], T = cross ? ["1.1", "1.3"] : ["1.2", "1.4"], need = Math.max(t.open[0]/100*floor, t.open[1]/100*glass);
        var rows = [row("Glass, share of floor", of_floor(glass), t[most][0], false, "%", "Table "+T[0]), row("Glass in "+by_glass[0].name+", share of its floor", 100*by_glass[0].glass/by_glass[0].area, t[most][1], false, "%", "Table "+T[0]),
                    row("Openings, whole home", sum(list, function(r) { return r.free; }), need, true, "m²", "Table "+T[1])];
        list.filter(function(r) { return r.use==="bedroom"; }).forEach(function(r) { rows.push(row("Openings in "+r.name+", share of its floor", 100*r.free/r.area, t.open[2], true, "%", "Table "+T[1])); });
        out.england = { title: "Approved Document O, England, 2021: simplified method", rows: rows, ok: all(rows), about: [
            (cross ? "Cross-ventilated, as windows open on opposite sides" : "Not cross-ventilated, as no windows open on opposite sides")+" (1.4). Most glass faces "+SIDE_NAMES[most]+" (1.6). "+(risk==="high" ? "High" : "Moderate")+" risk place (1.3)."] };
        if (set.high_risk) {
            // 1.9, for glass from north-east round by south to north-west
            var bare = windows.filter(function(w) { return w.glass>0 && (w.tilt<60 || w.azimuth>=45 && w.azimuth<=315) && w.g>LOW_G && !w.measures.some(function(m) { return m.kind==="shade" && !P.is_inside(m); }); });
            rows.push({ what: "Windows with neither shutters nor glass of g "+LOW_G+" or less", value: bare.length, limit: 0, unit: "", ok: !bare.length, clause: "1.9" });
            out.england.ok = all(rows);
            out.england.about.push("An overhang that keeps off sun higher than 50° will also do, on sides that face due south (1.9c). It is not judged here. Low-g glass also has to let through 70% of the light (1.9b).");
        }

        // ---- Wales, paragraphs 1.1 to 1.8
        var g = windows.reduce(function(m, w) { return w.glass>0 ? Math.max(m, w.g) : m; }, 0);
        var open = windows.filter(function(w) { return w.glass>0 && !w.measures.some(function(m) { return m.kind==="shade" && !P.is_inside(m); }); }).length;
        var ways = WALES[dual ? "dual" : "single"].map(function(w) {
            var r = [row("Glass, share of floor", of_floor(glass), w.glass, false, "%", "Table 1.2, "+w.name), row("Openings, share of floor", of_floor(sum(list, function(x) { return x.free60; })), w.open, true, "%", "Table 1.2, "+w.name)];
            if (w.g) r.push(row("Highest g-value", g, LOW_G, false, "", "Table 1.2, "+w.name));
            if (w.shutters) r.push({ what: "Windows without shutters", value: open, limit: 0, unit: "", ok: !open, clause: "Table 1.2, "+w.name });
            return { name: w.name, rows: r, ok: all(r), misses: r.filter(function(x) { return !x.ok; }).length };
        }).sort(function(a, b) { return a.misses-b.misses; });
        out.wales = { title: "Approved Document O, Wales, 2022: simplified method", rows: ways[0].rows, ok: ways[0].ok, way: ways[0].name, exempt: cross && !set.flat, about: [
            (dual ? "Windows face more than one way" : "Windows face one way only")+". Of the ways in Table 1.2, "+ways[0].name+" comes closest. Windows count up to an angle of 60°."] };
        if (dual) out.wales.about.push("An overhang with a 50° cut-off can take the place of shutters on south sides (D3). It is not judged here.");
        return out;
    }

    // ---------------------------------------------------------------------
    // TM59: people, equipment and lights. 2017 section 5 and Table 2, 2026 section 3.7 and Appendix E
    // ---------------------------------------------------------------------
    var LIVED_IN = ["living", "kitchen", "bedroom", "study"];

    function rooms_of(q, set) {
        var by = {}, beds = set.beds || {};
        q.input.rooms.forEach(function(r) { if (r.heated) (by[q.uses[r.id]] = by[q.uses[r.id]] || []).push(r); });
        var count = (by.bedroom || []).length, people = {};
        (by.bedroom || []).forEach(function(r) { people[r.id] = beds[r.id] || (r.area>=DOUBLE ? 2 : 1); });
        // a living room with the kitchen in it, when only one of the two is found
        return { bedrooms: count, people: people, combined: !(by.living && by.kitchen) };
    }

    // W for each hour of the day, as the edition counts it. N: bedrooms, which is also how many people are up and about.
    // For more than three, the 2026 edition adds people in proportion (3.7.1), and that is done for 2017 too
    function gains_for(use, area, N, people, combined, edition) {
        var list = [];
        for (var h=0; h<24; h++) {
            var w = 0, home = between(h, HOME), late = between(h, [22, 24]), lit = LIVED_IN.indexOf(use)>=0 || edition===2026 && (use==="circulation" || use==="other");
            if (use==="bedroom") w = PERSON*(between(h, ASLEEP) ? 0.7*people : people===1 || h===8 || h===22 ? people : 1) + (between(h, DAY) ? 80 : 10);
            // Table E.1 (2026) has three people at 75% in a three bedroom living room with kitchen, but E.2 and the 2017 edition have them in full
            else if ((use==="living" || use==="kitchen") && combined) w = (home ? PERSON*N : 0) + (between(h, [18, 20]) ? 450 : between(h, [20, 22]) ? 200 : between(h, [9, 18]) || late ? 110 : 85);
            else if (use==="living") w = (home ? 0.75*PERSON*N : 0) + (between(h, [18, 22]) ? 150 : between(h, [9, 18]) || late ? 60 : 35);
            else if (use==="kitchen") w = (home ? 0.25*PERSON*N : 0) + (between(h, [18, 20]) ? 300 : 50);
            else if (use==="study" && edition===2026) w = home ? 0.75*PERSON+150 : 19;
            else if (use==="study") w = between(h, [9, 18]) ? PERSON+80 : 10;       // ours: the 2017 edition has no such room
            else if (use==="utility") w = 60;                                       // ours: the hot water store, as cooling_plan.js has it
            list.push(w+(lit && between(h, [18, 23]) ? 2*area : 0));
        }
        return list;
    }
    function occupied(use, edition) { return use==="bedroom" ? [0, 24] : use==="study" && edition===2017 ? [9, 18] : HOME; }

    // ---------------------------------------------------------------------
    // TM59: windows
    // ---------------------------------------------------------------------

    // way: "wales" (Document O 1.15), "england" (2.6) or "2026" (TM59 3.4). Returns rules, as cooling_model.js has them
    function rules_for(way, win, use, above_ground, set, nights, held) {
        var shut = [];
        if (LIVED_IN.indexOf(use)<0 || !win.opening) return shut;
        var o = win.opening, free = free_area(win, way==="england" ? 90 : 60, held), width = o.kind==="slide" ? free/o.height : free/(o.width+o.height), door = o.kind==="slide";
        function step(hours) { return { width: width, above: 22, full: 26, hours: hours, even_if_warmer: true, any_weather: true }; }
        var overnight = { width: width, hours: ASLEEP, if_warm_at: [23, 23], even_if_warmer: true, any_weather: true }, bed = use==="bedroom";
        if (way==="2026") {
            if (!bed) return [step(HOME)];
            return nights && !(door && !set.secure) ? [step([0, 24])] : [step(DAY)];            // glazed doors are shut at night unless they can be made safe
        }
        if (way==="wales") {
            // a and c: in step while the room is in use, by day. b: bedrooms at night, if warm at 11pm. d: shut if easily reached and not safe
            var day = bed ? DAY : occupied(use, 2017);
            return [step(day)].concat(bed && nights && (above_ground || set.secure) ? [overnight] : []);
        }
        // England. a: in step while the room is in use. c: with nobody in it, by day too if upstairs, or if it can be done safely
        var list = [step(bed || above_ground || set.secure ? DAY : occupied(use, 2017))];
        // b: at night on upper floors, if warm at 11pm. This is not only for bedrooms
        if (above_ground && (nights || !bed)) list.push(overnight);
        return list;
    }

    // ---------------------------------------------------------------------
    // TM59: the runs
    // ---------------------------------------------------------------------
    var TITLES = { wales: "Approved Document O, Wales, by TM59 (2017)", england: "Approved Document O, England, by TM59 (2017)", "2026": "TM59 (2026), stage 1: passive" };

    function horizon_without_trees(h, least) {
        if (least===undefined || least===null || h===undefined) return h;
        return Array.isArray(h) ? h.map(function(x) { return Math.min(x, least); }) : Math.min(h, least);
    }

    // options: { id, title, way, edition, nights, blinds: inside blinds count, cooling: units on the plan run, strict: category 1 }
    function build(q, set, o) {
        var home = rooms_of(q, set), input = q.input, at = {};
        input.rooms.forEach(function(r) { at[r.id] = r; });
        var rooms = input.rooms.map(function(r) {
            if (!r.heated) return Object.assign({}, r, { gains: 0 });
            var out = Object.assign({}, r, { gains: gains_for(q.uses[r.id], r.area, home.bedrooms, home.people[r.id], home.combined, o.edition) });
            // no draughts in a new home: 2026, 3.5. Fresh air entered as air changes stays
            if (o.edition===2026 && !set.existing) out.infiltration = Math.max(0, r.infiltration-(q.leaks[r.id] || 0));
            return out;
        });
        var windows = input.windows.map(function(w) {
            // inside blinds: not counted in Document O (England 2.8, Wales 1.18), and shown both ways in TM59 (2017 3.7, 2026 2.5)
            // sails put up by hand: not fixed shading (England 2.7a, Wales 1.17a), but allowed by the 2026 edition (3.3)
            var out = Object.assign({}, w, { measures: w.measures.filter(function(m) { return P.is_inside(m) ? o.blinds : !(m.loose && o.edition===2017); }) });
            // trees: England 2.9, Wales 1.19, TM59 2026 3.3
            if (w.shading && !w.shading.sun) out.shading = Object.assign({}, w.shading, { horizon: horizon_without_trees(w.shading.horizon, set.horizon) });
            if (w.opening) out.opening = Object.assign({}, w.opening, { rules: at[w.room].heated ? rules_for(o.way, w, q.uses[w.room], at[w.room].z>0, set, o.nights, is_held(q, set, w)) : [] });
            // a cooled room's windows are used only while it is cooler outdoors: 2026, 2.3 and 3.5
            if (out.opening && o.cooling && o.cooling.units.some(function(u) { return u.room===w.room; })) out.opening.rules.forEach(function(r) { r.even_if_warmer = false; });
            return out;
        });
        return Object.assign({ id: o.id, title: o.title, edition: o.edition, strict: o.strict, cooled: !!o.cooling, about: o.about || [] }, {
            input: Object.assign({}, input, {
                // the 2017 edition's hours are GMT (note to its Table 2), and the 2026 edition's are local time (3.7.1)
                site: Object.assign({}, input.site, { clock: o.edition===2017 ? "fixed" : "UK" }),
                rooms: rooms, windows: windows,
                // inside doors stand open by day and are shut at night: 2017 3.3, 2026 3.4
                links: input.links.map(function(l) { return l.kind==="door" && !(l.open && l.open[0]===l.open[1]) ? Object.assign({}, l, { open: DAY }) : l; }),
                // the ventilation unit bypasses its heat recovery in summer: 2026 3.5
                ventilation: Object.assign({}, input.ventilation, o.edition===2026 ? { recovery: 0 } : {}),
                cooling: o.cooling || { units: [] }
            })
        });
    }

    function cases(q, set) {
        set = set || {};
        var home = rooms_of(q, set), list = [];
        if (!home.bedrooms) throw new Error("TM59 needs to know which rooms are bedrooms. Set how rooms are used, under \"Room use and heating\"");
        if (!q.input.weather || q.input.weather.T.length<8760) throw new Error("TM59 needs the weather of a whole year");
        var blinds = q.input.windows.some(function(w) { return w.measures.some(P.is_inside); }), nights = set.nights!==false, way = set.nation==="england" ? "england" : "wales";
        list.push(build(q, set, { id: way, title: TITLES[way], way: way, edition: 2017, nights: nights, strict: way==="wales" || !!set.vulnerable,       // Wales 1.13
            about: [way==="wales" ? "Uses the stricter limit, for vulnerable people, as Wales asks (1.13)." : set.vulnerable ? "Uses the stricter limit, for vulnerable people." : "Uses the usual limit. The stricter one is for vulnerable people."]
                .concat(blinds ? ["Inside blinds are left out, as Document O asks."] : []) }));
        // 2026, section 2.3. Stage 1 leaves out noise, security and pollution of the place itself
        list.push(build(q, set, { id: "2026", title: TITLES["2026"], way: "2026", edition: 2026, nights: true, strict: !!set.vulnerable, about: blinds ? ["Without inside blinds."] : [] }));
        if (blinds) list.push(build(q, set, { id: "2026 blinds", title: "TM59 (2026), stage 1, with inside blinds", way: "2026", edition: 2026, nights: true, blinds: true, strict: !!set.vulnerable, about: ["Inside blinds may count only if they are fitted as part of the building work (3.3)."] }));
        if (!nights) list.push(build(q, set, { id: "2026 shut", title: "TM59 (2026), stage 2: bedroom windows shut at night", way: "2026", edition: 2026, nights: false, blinds: blinds, strict: !!set.vulnerable }));
        if (q.design.cooling.units.length) list.push(build(q, set, { id: "2026 cooled", title: "TM59 (2026), stage 3: cooled by the units on the plan", way: "2026", edition: 2026, nights: nights, blinds: blinds, strict: !!set.vulnerable, cooling: q.design.cooling,
            about: ["Cooling may be brought in only once passive measures are shown not to be enough (2.3)."] }));
        return list;
    }

    // ---------------------------------------------------------------------
    // TM59: the tests
    // ---------------------------------------------------------------------

    // Mean outdoor temperature over recent days, for each day, with recent ones counting most. TM52 equations 2.2 and 2.3:
    // started from the seven days before 30 April, as the 2026 edition asks (2.4.1), or from the first week in hand
    function running_means(T, t0) {
        var days = Math.floor(T.length/24), daily = [], out = [], weights = [1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2];
        for (var d=0; d<days; d++) { for (var h=0, s=0; h<24; h++) s += T[d*24+h]; daily.push(s/24); }
        var start = Math.max(7, Math.round((Date.UTC(new Date(t0).getUTCFullYear(), 3, 30)-t0)/86400e3));
        for (d=0; d<days; d++) {
            if (d===start) out.push(weights.reduce(function(s, w, i) { return s+w*daily[d-1-i]; }, 0)/3.8);
            else out.push(d ? 0.8*out[d-1]+0.2*daily[d-1] : daily[0]);
        }
        return out;
    }
    // Highest comfortable temperature. strict: category 1, otherwise category 2, which is 1 K higher. TM52, and 2026 2.4.1 with its ends
    function comfort_limit(mean, strict, edition) {
        if (edition===2026) mean = Math.max(10, Math.min(30, mean));
        return 0.33*mean + (strict ? 20.8 : 21.8);
    }

    // one: from cases(), result: from cooling_model.run() of its input. Rooms are as TM59 tests them. ok: within its limits
    function test(one, result, q) {
        var weather = one.input.weather, warmer = (one.input.options || {}).warmer_by || 0, outdoors = Array.from(weather.T, function(x) { return x+warmer; });
        var t0 = result.t0, n = result.hours, means = running_means(outdoors, t0), uk = one.input.site.clock==="UK", old = one.edition===2017;
        var hour = new Float32Array(n), summer = new Uint8Array(n), night = one.strict ? 26 : 27;
        for (var i=0; i<n; i++) {
            var local = new Date(t0+(i+(uk ? M.clock_offset(t0+(i+0.5)*3600e3) : 0))*3600e3), month = local.getUTCMonth();
            hour[i] = local.getUTCHours();
            summer[i] = month>=4 && month<=8 ? 1 : 0;       // 1 May to 30 September
        }
        function share(what, count, hours, clause) { return { what: what, value: 100*count/hours, count: count, limit: 3, unit: "%", ok: 100*count/hours<=3, clause: clause }; }
        var rooms = result.rooms.filter(function(r) { return LIVED_IN.indexOf(q.uses[r.id])>=0; }).map(function(r) {
            var use = q.uses[r.id], bed = use==="bedroom", at = occupied(use, one.edition), T = r.temperature, used = 0, over = 0, hot = 0, dark = 0, nights = 0, tests = [];
            for (var i=0; i<n; i++) {
                if (bed && old && between(hour[i], [22, 7]) && T[i]>26) dark++;
                if (bed && !old && summer[i] && hour[i]===23 && i+9<=n) {
                    for (var k=0, s=0; k<9; k++) s += T[i+k];
                    if (s/9>night) nights++;
                }
                if (!summer[i] || !between(hour[i], at)) continue;
                used++;
                if (T[i]>26) hot++;
                if (Math.round(T[i]-comfort_limit(means[Math.floor(i/24)], one.strict, one.edition))>=1) over++;
            }
            if (one.cooled) tests.push(share("Time over 26 °C", hot, used, "2.4.3, criterion c"));
            else tests.push(share("Time over the comfort limit", over, used, old ? "4.2(a)" : "2.4.1, criterion a"));
            if (bed && old) tests.push({ what: "Night hours over 26 °C", value: dark, count: dark, limit: 32, unit: "h", ok: dark<=32, clause: "4.2(b)" });
            if (bed && !old) tests.push({ what: "Nights that average over "+night+" °C", value: nights, count: nights, limit: 4, unit: "", ok: nights<=4, clause: "2.4.2, criterion b" });
            return { id: r.id, name: q.names[r.id], use: use, peak: r.peak.temperature.value, tests: tests, ok: tests.every(function(t) { return t.ok; }) };
        });
        return { id: one.id, title: one.title, about: one.about, edition: one.edition, strict: one.strict, cooled: one.cooled, rooms: rooms, ok: rooms.length>0 && rooms.every(function(r) { return r.ok; }) };
    }

    // What was taken for granted, and what no sum here can tell. For the user to read beside the results
    function remarks(q, set) {
        set = set || {};
        var home = rooms_of(q, set), out = [], uses = q.uses, names = q.names, lived = q.input.rooms.filter(function(r) { return r.heated; });
        var doubles = [], singles = [];
        Object.keys(home.people).forEach(function(id) { (home.people[id]>1 ? doubles : singles).push(names[id]); });
        if (doubles.length) out.push("Double bedrooms: "+doubles.join(", ")+"."+(singles.length ? " Single: "+singles.join(", ")+"." : ""));
        out.push(home.combined ? "The living room and kitchen are taken as one room, as only one was found." : "The living room and kitchen are taken as separate rooms.");
        if (lived.filter(function(r) { return uses[r.id]==="living"; }).length>1) out.push("Each living room is given all the people, as TM59 does not say how to share them.");
        var studies = lived.filter(function(r) { return uses[r.id]==="study"; });
        if (studies.length) out.push("TM59 (2017) has no figures for a study, so these are ours: one person from 9:00 to 18:00."+(studies.some(function(r) { return r.area>=7.5; }) ? " TM59 (2026) takes a study of "+7.5+" m² or more as a bedroom: set its use so, to check." : ""));
        var none = lived.filter(function(r) { return LIVED_IN.indexOf(uses[r.id])<0 && uses[r.id]!=="bathroom"; });
        if (none.length) out.push("Not tested, as TM59 has no limit for them: "+none.map(function(r) { return names[r.id]; }).join(", ")+".");
        if (!lived.some(function(r) { return uses[r.id]==="utility"; })) out.push("A hot water store adds heat where it stands. None is counted, as no room is marked as a utility room.");
        if (set.guarded===undefined && q.input.windows.some(function(w) { return w.opening && upstairs(q, w.room); })) out.push("Upstairs windows are taken to open fully. That needs guarding to 1.1 m, without blocking a way out in a fire.");
        if (set.horizon===undefined) out.push("Trees may not be counted as shade. If the surroundings you entered include trees, enter how high the rest reaches.");
        return out;
    }
    var REMINDERS = ["Noise at night, and whether it would keep bedroom windows shut", "Security of windows that can be reached from outside", "Guarding, and windows that people can shut from inside", "Smoke, fumes and traffic pollution near the windows",
                     "Louvres and grilles that fingers or bodies could be trapped in", "Fresh air as in Approved Document F", "That passive measures came first, if there is cooling"];

    return { areas: areas, cases: cases, test: test, remarks: remarks, REMINDERS: REMINDERS, equivalent: equivalent, free_area: free_area, widest_angle: widest_angle,
             running_means: running_means, comfort_limit: comfort_limit, gains_for: gains_for, rules_for: rules_for };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_checks;
