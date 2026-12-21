// =========================================
// HeatLoss.js floor plan builder
// Requires: vue 3, ufh.js, calc.js, floorplan_model.js, similar_systems.js, auto_sizer.js, ufh_designer.js, radiator_library.js, wall_check.js, plan_file.js, live_file.js
// =========================================
var M = floorplan_model;
var STORAGE_KEY = "heatlossjs_floorplan";
var EXAMPLE = "examples/heatlossjs_near_passivhaus_18Dec0906.json";

// calculate() in calc.js works on this global
var config = {};

var ICONS = {
    select: "M6 3l12 9-5.5 1 3 6-2.5 1.2-3-6L6 18z",
    room: "M4 4h16v16H4z M4 12h7 M11 12v8",
    window: "M3 9h18v6H3z M3 12h18",
    door: "M4 20V5 M4 5a15 15 0 0 1 15 15 M2 20h20",
    undo: "M9 14L4 9l5-5 M4 9h11a5 5 0 0 1 0 10h-3",
    redo: "M15 14l5-5-5-5 M20 9H9a5 5 0 0 0 0 10h3",
    split: "M9 6a3 3 0 1 1-6 0a3 3 0 1 1 6 0 M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0 M20 4L8.1 15.9 M14.5 14.5L20 20 M8.1 8.1L12 12",
    radiator: "M3 8h18v9H3z M7 8v9 M11 8v9 M15 8v9 M5 17v2 M19 17v2",
    play: "M7 4.5l12 7.5-12 7.5z",
    pause: "M8 5v14 M16 5v14"
};

function load_saved_plan() {
    try {
        var s = localStorage.getItem(STORAGE_KEY);
        // one with no rooms is not worth offering, the example is shown instead
        var plan = s ? JSON.parse(s) : null;
        if (plan && plan.rooms && plan.rooms.length) return plan;
    } catch (e) {}
    return null;
}

// The plan of the example house. The browser checks for a newer one each time, as it has no ?v=
function fetch_example() {
    return fetch(EXAMPLE, { cache: 'no-cache' }).then(function(r) {
        if (!r.ok) throw new Error("status "+r.status);
        return r.json();
    }).then(plan_file.read);
}

function download_data(filename, data) {
    var blob = new Blob([data], {type: 'application/json'});
    var elem = window.document.createElement('a');
    elem.href = window.URL.createObjectURL(blob);
    elem.download = filename;
    document.body.appendChild(elem);
    elem.click();
    document.body.removeChild(elem);
}

function dist_to_segment(px, py, x1, y1, x2, y2) {
    var dx = x2-x1, dy = y2-y1, l2 = dx*dx+dy*dy;
    var t = l2>0 ? Math.max(0, Math.min(1, ((px-x1)*dx+(py-y1)*dy)/l2)) : 0;
    var cx = x1+t*dx, cy = y1+t*dy;
    return Math.sqrt((px-cx)*(px-cx)+(py-cy)*(py-cy));
}

// The cooling tab is a module of its own: without its script tag in the page, it is not offered
var cooling = typeof cooling_panel!=="undefined" ? cooling_panel : null;

// Scissors cursor for the split tool, white outline so it shows on any fill
var SPLIT_CURSOR = 'url("data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-linecap="round">' +
    '<path d="'+ICONS.split+'" stroke="#fff" stroke-width="4"/><path d="'+ICONS.split+'" stroke="#1f2933" stroke-width="1.8"/></svg>') +
    '") 12 12, crosshair';

// Desktop version: the file this window is on, see live_file.js
var live_id = new URLSearchParams(window.location.search).get("file");
var live = null;
var live_contents = null;   // as last read, for what it has besides the plan

var saved_plan = live_id ? M.default_plan() : load_saved_plan();
var example_plan = null;    // shown on a first visit, see the end of this file

var app = Vue.createApp({
    template: '#floorplan-template',

    data: function() { return {
        plan: plan_file.normalize(saved_plan || example_plan || M.default_plan()),
        level_id: null,
        tool: 'select',
        sel: null,
        multi: [],
        view: { scale: 50, ox: 180, oy: 70 },
        size: { w: 800, h: 600 },
        drag: null,
        hover: null,
        draft: null,
        ghost: null,
        split_ghost: null,
        rad_ghost: null,
        place_rad: null,
        guides: [],
        calc: null,
        hidden_walls: [],   // outside walls that are closed in, see wall_check.js
        file: live_id ? { name: "", state: "saving", message: "" } : null,
        tab: 'details',
        has_cooling: !!cooling,
        cooling_paint: null,    // what the cooling tab shows on the plan
        show_sizer: false,
        show_ufh: false,
        ufh_room: null,     // id of the room with its section shown in the underfloor heating design
        prices_date: auto_sizer.PRICES_DATE,
        show_heat: true,
        solver: { running: false, steps: 0, balanced: false },
        similar: { loading: false, error: null, result: null, arotherm: false, key: "", spf: null, request: 0, sort: "spf", desc: true },
        // Welcome each time the page is opened, see the intro in floorplan.html. Also opened from About.
        show_intro: !live_id,
        intro_example: !!example_plan,          // the example is shown, on a first visit
        intro_saved: !live_id && !!saved_plan,  // the plan saved in this browser is shown, to carry on with or not
        // In the desktop version already, no need to suggest it, see mounted
        intro_local: !!live_id,
        dim_edit: null,
        history: [],
        history_index: -1,
        space_down: false,
        last_size: { window: {width:1.2, height:1.2}, door: {width:0.9, height:2.0} },
        new_boundary: { name: "", temperature: 10 },
        lib_choice: "",
        // Construction being edited from the Selection panel, by name
        type_edit: null,
        // Side panel: full element list in the room breakdown, and which Building sections are open
        show_all_elements: false,
        sections: { conditions: true, ventilation: true, vent_advanced: false, floors: true, types: true, defaults: false, plan: false },
        // Similar systems table, desc: first sorted highest first
        similar_columns: [
            { key: 'match', label: '#', title: 'How close the match is, 1 is the closest' },
            { key: 'name', label: 'System', title: 'Heat pump make and model' },
            { key: 'heat_kw', label: 'Heat', unit: 'kW', title: 'Heat demand at design temperature', desc: true },
            { key: 'flowT', label: 'Flow', unit: '°C', title: 'Flow temperature at design temperature' },
            { key: 'emitter_kw50', label: 'Emitters', unit: 'kW ΔT50', title: 'Emitter output at a 50 K mean water to room difference', desc: true },
            { key: 'space_kwh', label: 'Space', unit: 'kWh', title: 'Annual space heating', desc: true },
            { key: 'spf', label: 'SPF', title: 'Heat output over electricity used, last 365 days', desc: true }
        ],
        library: M.library,
        icons: ICONS,
        tools: [
            { id:'select', label:'Select', key:'V', title:'Select, move and resize (V)' },
            { id:'room', label:'Room', key:'R', title:'Drag to draw a room (R)' },
            { id:'window', label:'Window', key:'W', title:'Click on a wall to add a window (W)' },
            { id:'door', label:'Door', key:'D', title:'Click on a wall to add a door (D)' },
            { id:'split', label:'Split', key:'S', title:'Click on a wall to split it, then drag either part to make a step (S)' },
            { id:'radiator', label:'Radiator', key:'H', title:'Click against the inside of a wall to place a radiator (H)' }
        ]
    }; },

    computed: {
        level: function() {
            var id = this.level_id;
            return this.plan.levels.filter(function(l){ return l.id==id; })[0] || this.plan.levels[0];
        },
        level_index: function() {
            return this.plan.levels.indexOf(this.level);
        },
        level_rooms: function() {
            var id = this.level.id;
            return this.plan.rooms.filter(function(r){ return r.level==id; });
        },
        ghost_rooms: function() {
            if (this.level_index<1) return [];
            var id = this.plan.levels[this.level_index-1].id;
            return this.plan.rooms.filter(function(r){ return r.level==id; });
        },
        level_openings: function() {
            var id = this.level.id;
            return this.plan.openings.filter(function(op){ return op.level==id; });
        },
        analysis: function() {
            // Reading the whole plan once makes any change to it recompute this, then the
            // analysis runs on the plain object: about 5x faster than through Vue 3's
            // reactive proxies. Its output is new data, with no references into the plan.
            JSON.stringify(this.plan);
            return M.analyse(Vue.toRaw(this.plan));
        },
        level_walls: function() {
            // walls of unheated spaces first so heated room walls draw on top
            var id = this.level.id;
            var list = this.analysis.walls.filter(function(w){ return w.level==id; });
            return list.filter(function(w){ return w.kind.indexOf('unheated_')==0; })
                .concat(list.filter(function(w){ return w.kind.indexOf('unheated_')!=0; }));
        },
        // Wall footprints, shared walls appear once from each side which does no harm
        level_bands: function() {
            return this.level_walls.filter(function(w){ return w.band; });
        },
        ghost_bands: function() {
            if (this.level_index<1) return [];
            var id = this.plan.levels[this.level_index-1].id;
            return this.analysis.walls.filter(function(w){ return w.level==id && w.band; });
        },
        hidden_warnings: function() { return wall_check.warnings(this.hidden_walls, this.analysis.names); },
        level_hidden_walls: function() {
            var id = this.level.id;
            return this.drag && this.drag.type!='pan' ? [] : this.hidden_walls.filter(function(h) { return h.wall.level==id; });
        },
        level_opening_shapes: function() {
            var self = this;
            return this.level_openings.map(function(op){ return { op: op, rect: self.opening_rect(op), jambs: self.opening_jambs(op), lines: self.opening_lines(op) }; })
                .filter(function(o){ return o.rect; });
        },
        // Windows and doors not in a wall with thickness, drawn as a line instead
        level_loose_openings: function() {
            var shaped = this.level_opening_shapes.map(function(o){ return o.op; });
            return this.level_openings.filter(function(op){ return shaped.indexOf(op)==-1; });
        },
        // Radiators placed on this floor, drawn against the inside face of their wall
        level_radiators: function() {
            var self = this, list = [];
            this.level_rooms.forEach(function(room) {
                var places = M.radiator_places(self.plan, room);
                room.radiators.forEach(function(rad, i) {
                    var rect = places[i] && self.radiator_rect(room, { length: rad.length, place: places[i].place });
                    if (rect) list.push({ room: room, rad: rad, index: i, rect: rect, assumed: places[i].assumed });
                });
            });
            return list;
        },
        // Blinds, awnings and what else shades the windows, drawn at each: { key, kind, points, title }
        level_shades: function() {
            if (!cooling) return [];
            var self = this, list = [], roofs = [], canopies = cooling.canopies(this.plan);
            this.level_opening_shapes.forEach(function(o) {
                var w = self.opening_host(o.op);
                if (!w || w.kind!='external' || w.boundary!='external') return;
                var t = M.along(w, o.op.x, o.op.y), h = o.op.width/2, thin = Math.max(0.1, 7/self.view.scale), gap = Math.max(0.03, 2/self.view.scale);
                // to the left looking out is towards lower positions along the wall, or higher
                var left = w.ny*w.ax-w.nx*w.ay>0 ? 1 : -1;
                function box(a, b, from, to) { return [M.line_point(w, t+a, from), M.line_point(w, t+b, from), M.line_point(w, t+b, to), M.line_point(w, t+a, to)]; }
                cooling.shades_of(self.plan, o.op).forEach(function(s, i) {
                    var points, out = w.thick;
                    if (s.kind=='inside') points = box(-h, h, gap, gap+thin);
                    else if (s.kind=='outside') points = box(-h, h, out+gap, out+gap+thin);
                    else if (self.tab!='cooling') return;       // these reach far out, and matter only there
                    else if (s.kind=='wall') {
                        var side = (s.side=='left' ? left : -left), at = side*(h+s.gap);
                        points = box(at, at+side*thin, out, out+s.depth);
                    }
                    else {      // often one over several windows, each with its part of it: drawn as one
                        var l = s.left, r = s.right, turn_l = null, turn_r = null;
                        if (s.ends) {
                            var room_for = M.overhang_room(o.op, w, self.level_walls, self.plan, s.ends=='canopy' ? canopies : null);
                            l = Math.min(l, room_for.left); r = Math.min(r, room_for.right);
                            // round a corner the two meet on a slant, from the corner of the house
                            if (room_for.corner_left!==null && l>room_for.corner_left) turn_l = room_for.corner_left;
                            if (room_for.corner_right!==null && r>room_for.corner_right) turn_r = room_for.corner_right;
                        }
                        var a = M.line_point(w, 0, out), roof = { key: o.op.id+"/"+i, face: [w.nx, w.ny, a[0]*w.nx+a[1]*w.ny], wall: w, out: out, depth: s.depth, title: s.title,
                                                                  lo: t-h-(left>0 ? r : l), hi: t+h+(left>0 ? l : r) };
                        var turn_lo = left>0 ? turn_r : turn_l, turn_hi = left>0 ? turn_l : turn_r;
                        roof.in_lo = turn_lo===null ? roof.lo : t-h-turn_lo; roof.in_hi = turn_hi===null ? roof.hi : t+h+turn_hi;
                        roofs = roofs.filter(function(q) {
                            var same = q.title==roof.title && q.face.every(function(x, k) { return Math.abs(x-roof.face[k])<0.01; }) && q.lo<=roof.hi+0.01 && q.hi>=roof.lo-0.01;
                            if (same && q.lo<roof.lo) { roof.lo = q.lo; roof.in_lo = q.in_lo; }
                            if (same && q.hi>roof.hi) { roof.hi = q.hi; roof.in_hi = q.in_hi; }
                            return !same;
                        });
                        roofs.push(roof);
                        return;
                    }
                    list.push({ key: o.op.id+"/"+i, kind: s.kind, under: s.kind=='wall', points: points, title: s.title });
                });
            });
            return list.concat(roofs.map(function(q) {
                function p(at, from) { return M.line_point(q.wall, at, from); }
                return { key: q.key, kind: 'roof', under: true, points: [p(q.in_lo, q.out), p(q.in_hi, q.out), p(q.hi, q.out+q.depth), p(q.lo, q.out+q.depth)], title: q.title };
            }));
        },
        // What the key of the cooling tab has to explain
        cooling_key: function() {
            var has = {};
            this.level_radiators.forEach(function(r) { has[r.rad.model=='fancoil' ? 'coil' : 'radiator'] = true; if (r.assumed) has.assumed = true; });
            this.level_shades.forEach(function(s) { has[s.kind] = true; });
            return [['radiator','radiator'],['coil','fan coil'],['inside','inside blind'],['outside','outside blind'],['roof','overhang or awning'],['assumed','place assumed, drag it']].filter(function(k) { return has[k[0]]; });
        },
        selected_radiator: function() {
            var s = this.sel;
            if (!s || s.kind!='radiator') return null;
            var room = this.room_by_id(s.room);
            if (!room) return null;
            var rad = room.radiators.filter(function(q){ return q.id==s.id; })[0];
            return rad ? { room: room, rad: rad, index: room.radiators.indexOf(rad) } : null;
        },
        selected_room: function() {
            if (!this.sel || this.sel.kind!='room') return null;
            return this.room_by_id(this.sel.id);
        },
        selected_opening: function() {
            if (!this.sel || this.sel.kind!='opening') return null;
            var id = this.sel.id;
            return this.plan.openings.filter(function(op){ return op.id==id; })[0] || null;
        },
        selected_wall: function() {
            var s = this.sel;
            if (!s || s.kind!='wall') return null;
            var list = this.analysis.walls.filter(function(w){ return w.room==s.room && w.edge==s.edge; });
            var hit = list.filter(function(w) {
                var t = M.along(w, s.x, s.y);
                return t>=w.lo-0.001 && t<=w.hi+0.001;
            })[0];
            return hit || list[0] || null;
        },
        multi_rooms: function() {
            var self = this;
            return this.multi.map(function(id){ return self.room_by_id(id); }).filter(Boolean);
        },
        room_dims: function() {
            var r = this.selected_room;
            if (!r || this.drag) return [];
            var self = this;
            return M.edges(r.points).filter(function(e){ return e.len>M.EPS; }).map(function(e) {
                var mx = (e.x1+e.x2)/2, my = (e.y1+e.y2)/2;
                var text = e.len.toFixed(2)+" m";
                return {
                    edge: e.i, len: e.len, text: text,
                    x: self.sx(mx)+e.nx*16, y: self.sy(my)+e.ny*16,
                    w: text.length*6.6+10
                };
            });
        },
        grid: function() {
            var s = this.view.scale, w = this.size.w, h = this.size.h;
            var x0 = -this.view.ox/s, x1 = (w-this.view.ox)/s;
            var y0 = -this.view.oy/s, y1 = (h-this.view.oy)/s;
            var major = "", minor = "";
            var step = this.plan.grid>0 ? this.plan.grid : 0.1;
            while (step*s<10) step *= 5;
            var major_step = 1;
            while (major_step*s<40) major_step *= 5;
            var x, y, sx;
            for (x=Math.floor(x0/step)*step; x<=x1; x+=step) {
                sx = Math.round(this.sx(x))+0.5;
                if (Math.abs(x/major_step-Math.round(x/major_step))<1e-6) major += "M"+sx+" 0V"+h;
                else minor += "M"+sx+" 0V"+h;
            }
            for (y=Math.floor(y0/step)*step; y<=y1; y+=step) {
                sx = Math.round(this.sy(y))+0.5;
                if (Math.abs(y/major_step-Math.round(y/major_step))<1e-6) major += "M0 "+sx+"H"+w;
                else minor += "M0 "+sx+"H"+w;
            }
            return { major: major, minor: minor };
        },
        scale_bar: function() {
            var options = [0.5,1,2,5,10,20,50];
            var s = this.view.scale;
            var m = options.filter(function(o){ return o*s>=60; })[0] || 50;
            return { m: m, px: m*s };
        },
        cursor: function() {
            if (this.drag && this.drag.type=='pan') return 'grabbing';
            if (this.space_down) return 'grab';
            if (this.tool=='room') return 'crosshair';
            if (this.tool=='split') return SPLIT_CURSOR;
            if (this.tool=='radiator') return this.rad_ghost ? 'copy' : 'not-allowed';
            if (this.tool=='window' || this.tool=='door') return this.ghost ? 'copy' : 'not-allowed';
            var h = this.hover;
            if (!h) return 'default';
            if (h.kind=='vertex') return 'move';
            if (h.kind=='edge') return h.axis=='h' ? 'ns-resize' : (h.axis=='v' ? 'ew-resize' : 'move');
            if (h.kind=='opening' || h.kind=='radiator') return 'grab';
            if (h.kind=='room') return 'move';
            return 'default';
        },
        // Circle on the corner or split point under the pointer, or being dragged
        vertex_marker: function() {
            var d = this.drag;
            if (d && d.type=='vertex') {
                var q = d.room.points[d.index];
                return q ? { x: q[0], y: q[1] } : null;
            }
            var h = this.hover;
            if (!d && this.tool=='select' && h && h.kind=='vertex') return { x: h.x, y: h.y };
            return null;
        },
        hover_room: function() {
            return this.hover && this.hover.kind=='room' ? this.hover.room.id : null;
        },
        element_type_names: function() {
            return Object.keys(this.plan.element_type);
        },
        boundary_names: function() {
            return Object.keys(this.plan.T);
        },
        heated_rooms: function() {
            return this.plan.rooms.filter(function(r){ return r.heated; });
        },
        arotherm_sizes: function() {
            return AROTHERM_SCOP.map(function(u) { return u.kw; });
        },
        has_radiators: function() {
            return this.plan.rooms.some(function(r){ return r.radiators.length || r.ufh.length; });
        },
        // Similar systems in the chosen order, those without a value last either way
        similar_sorted: function() {
            var key = this.similar.sort, dir = this.similar.desc ? -1 : 1;
            function value(s) { return key=="name" ? (s.make+" "+s.model).toLowerCase() : s[key]; }
            return this.similar.result.systems.slice().sort(function(a, b) {
                var x = value(a), y = value(b);
                var no_x = x===null || x===undefined, no_y = y===null || y===undefined;
                if (no_x || no_y) return no_x-no_y || a.match-b.match;
                return (x<y ? -dir : (x>y ? dir : 0)) || a.match-b.match;
            });
        },
        // The design values the similar systems search uses, to tell when they have changed
        similar_key: function() {
            if (!this.calc) return "";
            var t = similar_systems.target(this.calc);
            return Object.keys(t).map(function(k) { return t[k]===null ? "-" : t[k].toFixed(1); }).join(" ");
        },
        // Emitters tab: each heated room with its radiators and underfloor heating
        emitter_rooms: function() {
            var self = this, list = [], need = {};
            if (this.emitter_flow) this.emitter_flow.rooms.forEach(function(f) { need[f.id] = f.zone_heat; });
            this.heated_rooms.forEach(function(room) {
                var rc = self.room_calc(room);
                if (!rc || !(room.radiators.length || room.ufh.length)) return;
                function heat(e) { return e ? e.heat : null; }   // not calculated yet just after adding one
                var emitters = room.radiators.map(function(rad, i) {
                    var coil = rad.model=='fancoil', notes = [];
                    if (coil) notes.push(rad.speed+" fan, "+self.fmt(fan_coil_wk(rad),1)+" W/K");
                    if (!M.radiator_edge(room, rad)) notes.push("place assumed");
                    return { key: 'r'+i, rad: rad, name: rad.name || (coil ? "Fan coil" : "Radiator"), heat50k: coil || rad.model=='linear' ? null : rad.heat50k,
                             heat: heat(rc.radiators[i]), note: notes.join(", ") };
                }).concat(room.ufh.map(function(u, i) {
                    return { key: 'u'+i, name: "Underfloor heating", heat50k: null, heat: heat(rc.ufh[i]), note: u.area+" m², "+u.spacing+" mm spacing" };
                }));
                list.push({ room: room, emitters: emitters, output: rc.total_heat_output, heat: need[room.id]!==undefined ? need[room.id] : rc.heat });
            });
            return list;
        },
        rooms_without_emitters: function() {
            var self = this;
            return this.heated_rooms.filter(function(r) { return !r.radiators.length && !r.ufh.length && self.room_calc(r); });
        },
        // How many of each radiator, largest output first
        radiator_schedule: function() {
            var by = {};
            this.emitter_rooms.forEach(function(g) {
                g.emitters.forEach(function(e) {
                    if (!e.rad) return;
                    var key = e.name+"|"+e.heat50k;
                    if (!by[key]) by[key] = { key: key, name: e.name, heat50k: e.heat50k, count: 0 };
                    by[key].count++;
                });
            });
            return Object.keys(by).map(function(k) { return by[k]; }).sort(function(a, b) { return b.heat50k-a.heat50k || (a.name<b.name ? -1 : 1); });
        },
        // Flow temperature the emitters on the plan need for the zone and the room heat losses
        emitter_flow: function() {
            if (!this.calc) return null;
            JSON.stringify(this.plan);
            var calc = Vue.toRaw(this.calc), names = this.analysis.names;
            var rooms = Vue.toRaw(this.plan).rooms.filter(function(r) { return r.heated && calc.rooms[names[r.id]]; });
            return auto_sizer.required_flow(calc, rooms.map(function(r) {
                return { id: r.id, name: names[r.id], temperature: 1*r.temperature, radiators: r.radiators, ufh: r.ufh };
            }), 2*(calc.heatpump_flow_temperature-calc.heating_MWT));
        },
        // Flow temperature and flow to return difference the solver runs at, from the mean
        // water temperature and flow rate in Building
        solve_water: function() {
            if (!this.calc || !this.has_radiators) return null;
            var flow = this.calc.heatpump_flow_temperature;
            return { flow: Math.round(flow*10)/10, dT: Math.round(20*(flow-this.calc.heating_MWT))/10 };
        },
        // Rooms the solver has changed the temperature of, that can be put back
        solved_rooms: function() {
            return this.plan.rooms.filter(function(r) { return r.before_solve; }).length;
        },
        sizing_catalogue: function() {
            return this.plan.sizing.catalogue || auto_sizer.catalogue();
        },
        // Why there can be no schedule with these settings
        sizing_problem: function() {
            var s = this.plan.sizing, warmest = 0;
            if (!(s.flow>0) || !(s.dT>0)) return "Enter a flow temperature and a flow to return difference.";
            this.heated_rooms.forEach(function(r) { warmest = Math.max(warmest, 1*r.temperature); });
            if (s.flow-s.dT/2<=warmest) return "The mean water temperature has to be above the warmest room ("+warmest+"°C).";
            if (!this.sizing_catalogue.some(function(c) { return c.use && c.price>0 && c.heat50k>0; })) return "Tick at least one radiator size that has a price and an output.";
            return null;
        },
        // The proposed radiators, worked out again as the plan or the settings change
        sizing: function() {
            if (!this.show_sizer || !this.calc || this.sizing_problem) return null;
            JSON.stringify(this.plan);
            var plan = Vue.toRaw(this.plan);
            return auto_sizer.propose(plan, Vue.toRaw(this.calc), this.analysis.names, plan.sizing);
        },
        // Underfloor heating as set in the design, worked out again as the plan or the settings change
        ufh_result: function() {
            if (!this.show_ufh || !this.calc) return null;
            JSON.stringify(this.plan);
            return ufh_designer.design(Vue.toRaw(this.plan), Vue.toRaw(this.calc), this.analysis.names);
        },
        // The room with its section shown: the one picked, or else the one with the largest heat loss
        ufh_shown: function() {
            if (!this.ufh_result) return null;
            var id = this.ufh_room, rows = this.ufh_result.rows;
            return rows.filter(function(r) { return r.room.id==id; })[0] ||
                rows.reduce(function(a, b) { return b.need>a.need ? b : a; });
        },
        ufh_compare: function() {
            return this.ufh_shown ? ufh_designer.compare(this.ufh_shown, this.plan.ufh_design.dT) : null;
        },
        max_wm2: function() {
            return 100;
        }
    },

    watch: {
        analysis: function() {
            // the plan changed under the solver, start again from the new plan
            if (this.solver.running) this.stop_solver(false);
            if (!this.drag) this.schedule_calc();
        }
    },

    mounted: function() {
        // The desktop version answers this, a web server does not
        if (!live_id && window.fetch) fetch("desktop-version", { cache: "no-store" })
            .then(function(r) { return r.ok ? r.text() : ""; })
            .then(function(text) { if (text.indexOf("heatlossjs desktop ")==0) self.intro_local = true; })
            .catch(function() {});
        var self = this;
        this.level_id = this.plan.levels[0].id;
        this.resize();
        if (window.ResizeObserver) {
            new ResizeObserver(function(){ self.resize(); }).observe(this.$refs.canvas);
        }
        window.addEventListener('resize', this.resize);
        window.addEventListener('keydown', this.on_key);
        window.addEventListener('keyup', function(e) {
            if (e.code=='Space') self.space_down = false;
        });
        this.reset_history();
        this.$nextTick(function() {
            self.fit();
            self.run_calc();
        });
        if (live_id) {
            live = live_file(live_id, {
                load: function(contents, first) { self.load_file(contents, first); },
                busy: function() {
                    return !!self.drag || self.solver.running || JSON.stringify(self.plan)!==self.history[self.history_index];
                },
                status: function(f) {
                    if (JSON.stringify(f)!=JSON.stringify(self.file)) self.file = f;
                    document.title = f.name+" - HeatLoss.js";
                }
            });
        }
    },

    methods: {
        // ------------------------------------------------------------------
        // Coordinates
        // ------------------------------------------------------------------
        sx: function(x) { return this.view.ox + x*this.view.scale; },
        sy: function(y) { return this.view.oy + y*this.view.scale; },
        poly: function(pts) {
            var self = this;
            return pts.map(function(p){ return self.sx(p[0]).toFixed(1)+","+self.sy(p[1]).toFixed(1); }).join(" ");
        },
        world: function(e) {
            var rect = this.$refs.svg.getBoundingClientRect();
            return {
                x: (e.clientX-rect.left-this.view.ox)/this.view.scale,
                y: (e.clientY-rect.top-this.view.oy)/this.view.scale,
                px: e.clientX-rect.left,
                py: e.clientY-rect.top
            };
        },
        resize: function() {
            var el = this.$refs.canvas;
            if (!el) return;
            this.size.w = el.clientWidth;
            this.size.h = el.clientHeight;
        },
        fit: function() {
            var rooms = this.level_rooms.length ? this.level_rooms : this.plan.rooms;
            if (!rooms.length) {
                // keep the origin clear of the floor buttons
                this.view.scale = 50;
                this.view.ox = 180;
                this.view.oy = 70;
                return;
            }
            var pts = [];
            rooms.forEach(function(r){ pts = pts.concat(r.points); });
            this.level_bands.forEach(function(w){ pts = pts.concat(w.band); });
            var b = M.bbox(pts);
            var w = Math.max(b.x2-b.x1, 1), h = Math.max(b.y2-b.y1, 1);
            var s = Math.min((this.size.w-120)/w, (this.size.h-170)/h);
            s = Math.max(10, Math.min(200, s));
            this.view.scale = s;
            this.view.ox = (this.size.w - w*s)/2 - b.x1*s;
            this.view.oy = (this.size.h - h*s)/2 - b.y1*s + 10;
        },
        zoom: function(factor, px, py) {
            if (px===undefined) { px = this.size.w/2; py = this.size.h/2; }
            var s = Math.max(8, Math.min(400, this.view.scale*factor));
            var wx = (px-this.view.ox)/this.view.scale, wy = (py-this.view.oy)/this.view.scale;
            this.view.scale = s;
            this.view.ox = px - wx*s;
            this.view.oy = py - wy*s;
        },

        // ------------------------------------------------------------------
        // Lookups
        // ------------------------------------------------------------------
        room_by_id: function(id) {
            return this.plan.rooms.filter(function(r){ return r.id==id; })[0] || null;
        },
        room_name: function(id) {
            var r = this.room_by_id(id);
            return r ? r.name : "";
        },
        room_calc: function(r) {
            if (!this.calc || !r || !r.heated) return null;
            return this.calc.rooms[this.analysis.names[r.id]] || null;
        },
        room_area: function(r) {
            return M.area(r.points);
        },
        room_height: function(r) {
            if (r.height>0) return r.height;
            var l = this.plan.levels.filter(function(l){ return l.id==r.level; })[0];
            return l ? l.height : 2.4;
        },
        is_rectangle: function(r) {
            return r.points.length==4 && M.is_orthogonal(r.points);
        },
        level_name: function(id) {
            var l = this.plan.levels.filter(function(l){ return l.id==id; })[0];
            return l ? l.name : "";
        },

        // ------------------------------------------------------------------
        // Calculation
        // ------------------------------------------------------------------
        schedule_calc: function() {
            var self = this;
            clearTimeout(this.calc_timer);
            this.calc_timer = setTimeout(function(){ self.run_calc(); }, 150);
        },
        open_sizer: function() {
            var s = this.plan.sizing;
            if (s.flow===null) {
                // start from the design as it is
                s.flow = this.has_radiators ? Math.max(30, Math.min(55, Math.round(this.calc.heatpump_flow_temperature))) : 40;
                this.commit();
            }
            this.show_sizer = true;
        },
        set_sizing_room: function(room, include) {
            this.plan.sizing.rooms[room.id] = include;
            this.commit();
        },
        edit_catalogue: function() {
            this.plan.sizing.catalogue = auto_sizer.catalogue();
            this.commit();
        },
        reset_catalogue: function() {
            this.plan.sizing.catalogue = null;
            this.commit();
        },
        // Put the proposed radiators on the plan, with the water temperature and flow rate they were sized for
        apply_sizing: function() {
            var plan = this.plan, result = this.sizing;
            if (!result) return;
            if (this.sel && this.sel.kind=='radiator') this.sel = null;
            result.rows.forEach(function(row) {
                if (!row.included) return;
                plan.rooms.filter(function(r) { return r.id==row.room.id; })[0].radiators = row.radiators.map(function(rad) {
                    return Object.assign({ id: "q"+(plan.next_id++) }, M.clone(rad));
                });
            });
            plan.heating_MWT = result.MWT;
            if (result.flow_rate>0) plan.heatpump_flow_rate = Math.round(result.flow_rate*10)/10;
            this.show_sizer = false;
            this.commit();
        },
        open_ufh: function() {
            var plan = this.plan, rooms = plan.ufh_design.rooms;
            // start from the underfloor heating on the plan, or else the rooms of the bottom floor
            if (!Object.keys(rooms).length) {
                var have = this.heated_rooms.filter(function(r) { return r.ufh.length; });
                if (have.length) plan.ufh_design.build_up = ufh_designer.build_up(have[0].ufh[0]);
                this.heated_rooms.forEach(function(r) {
                    rooms[r.id] = { use: have.length ? have.indexOf(r)!=-1 : r.level==plan.levels[0].id, spacing: null };
                    if (r.ufh.length && r.ufh[0].spacing!=plan.ufh_design.build_up.spacing) rooms[r.id].spacing = r.ufh[0].spacing;
                });
                this.commit();
            }
            this.show_ufh = true;
        },
        ufh_uses: function(room) {
            return !!(this.plan.ufh_design.rooms[room.id] || {}).use;
        },
        ufh_row: function(room) {
            return this.ufh_result ? this.ufh_result.rows.filter(function(r) { return r.room.id==room.id; })[0] : null;
        },
        set_ufh_room: function(room, key, value) {
            var rooms = this.plan.ufh_design.rooms;
            if (!rooms[room.id]) rooms[room.id] = { use: false, spacing: null };
            rooms[room.id][key] = key=='spacing' ? (value>0 ? 1*value : null) : value;
            this.commit();
        },
        apply_ufh: function() {
            var result = this.ufh_result;
            if (!result) return;
            if (this.sel && this.sel.kind=='radiator') this.sel = null;
            this.plan.rooms.forEach(function(r) {
                var row = result.rows.filter(function(x) { return x.room.id==r.id; })[0];
                if (!row) return;
                r.ufh = [M.clone(row.item)];
                var keep = row.radiators.map(function(rad) { return rad.id; });
                r.radiators = r.radiators.filter(function(rad) { return keep.indexOf(rad.id)!=-1; });
            });
            this.show_ufh = false;
            this.commit();
        },
        radiator_list: function(radiators) {
            var count = {}, order = [];
            radiators.forEach(function(rad) {
                var spec = M.radiator_spec(rad.name) || "Radiator";
                if (!count[spec]) { count[spec] = 0; order.push(spec); }
                count[spec]++;
            });
            return order.map(function(s) { return (count[s]>1 ? count[s]+" × " : "")+s; }).join(" + ") || "no radiators";
        },
        // Sort by a column, or turn the order round if it is already sorted by it
        sort_similar: function(c) {
            var s = this.similar;
            s.desc = s.sort==c.key ? !s.desc : !!c.desc;
            s.sort = c.key;
        },
        find_similar: function() {
            var s = this.similar, key = this.similar_key, spf = this.calc.house.scop.spf;
            var request = ++s.request;   // a later search replaces this one
            s.loading = true;
            s.error = null;
            similar_systems.find(this.calc, s.arotherm).then(function(result) {
                if (request!=s.request) return;
                s.result = result;
                s.key = key;
                s.spf = spf;
                s.loading = false;
            }).catch(function(e) {
                if (request!=s.request) return;
                s.result = null;
                s.error = e.message || "Could not load the systems";
                s.loading = false;
            });
        },
        run_calc: function() {
            var cfg = M.clone(this.analysis.config);
            config = cfg;
            try {
                calculate();
                this.calc = Object.freeze(cfg);
                this.hidden_walls = Object.freeze(wall_check.hidden_walls(Vue.toRaw(this.plan), this.analysis));
            } catch (e) {
                console.error(e);
            }
        },

        // ------------------------------------------------------------------
        // Solve room temperatures
        //
        // Each step moves every room's temperature by the difference between
        // its emitter output and heat loss (as in the table view), so rooms
        // without radiators settle at the temperature their neighbours keep them at
        // ------------------------------------------------------------------
        toggle_solver: function() {
            if (this.solver.running) this.stop_solver(true);
            else this.start_solver();
        },
        start_solver: function() {
            clearTimeout(this.calc_timer);
            clearTimeout(this.solver_timer);
            this.solver_config = M.clone(this.analysis.config);
            this.solver.running = true;
            this.solver.balanced = false;
            this.solver.steps = 0;
            var self = this;
            requestAnimationFrame(function(){ self.solver_frame(); });
        },
        solver_frame: function() {
            if (!this.solver.running) return;
            var cfg = this.solver_config, change = 0;
            config = cfg;
            for (var i=0; i<2; i++) {
                calculate();
                for (var z in cfg.rooms) {
                    var t = cfg.rooms[z].energy / cfg.JK;
                    change = Math.max(change, Math.abs(t-cfg.rooms[z].temperature));
                    cfg.rooms[z].temperature = t;
                }
                this.solver.steps++;
            }
            this.calc = Object.freeze(M.clone(cfg));
            if (change<0.0005 || this.solver.steps>=5000) {
                this.solver.balanced = change<0.0005;
                this.stop_solver(true);
                return;
            }
            var self = this;
            requestAnimationFrame(function(){ self.solver_frame(); });
        },
        // Set the mean water temperature and the flow rate that give this flow temperature and
        // flow to return difference with the emitters' output at that mean water temperature
        set_solve_water: function(flow, dT) {
            if (!(flow>0) || !(dT>0) || !this.calc) return;
            var cfg = M.clone(this.analysis.config);
            cfg.heating_MWT = flow - dT/2;
            config = cfg;
            try {
                calculate();
            } catch (e) {
                console.error(e);
                return;
            }
            this.plan.heating_MWT = M.round(flow - dT/2, 2);
            var output = cfg.house.total_heat_output;
            if (output>0) this.plan.heatpump_flow_rate = M.round(output/dT/4150*60, 2);
            this.commit();
        },
        // Put back the temperatures rooms had before they were first solved
        reset_temperatures: function() {
            if (this.solver.running) this.stop_solver(false);
            this.plan.rooms.forEach(function(r) {
                if (!r.before_solve) return;
                r.temperature = r.before_solve.temperature;
                r.temp_auto = r.before_solve.temp_auto;
                delete r.before_solve;
            });
            this.commit();
        },
        // Stopping keeps the temperatures reached so far, undo puts the old ones back
        stop_solver: function(keep) {
            this.solver.running = false;
            var cfg = this.solver_config;
            this.solver_config = null;
            var self = this;
            clearTimeout(this.solver_timer);
            this.solver_timer = setTimeout(function(){ self.solver.balanced = false; self.solver.steps = 0; }, keep ? 5000 : 0);
            if (!keep || !cfg) return;
            var names = this.analysis.names;
            this.plan.rooms.forEach(function(r) {
                var cr = cfg.rooms[names[r.id]];
                if (!r.heated || !cr) return;
                if (!r.before_solve) r.before_solve = { temperature: r.temperature, temp_auto: !!r.temp_auto };
                r.temperature = M.round(cr.temperature, 2);
                r.temp_auto = false;
            });
            this.commit();
        },

        // ------------------------------------------------------------------
        // Display helpers
        // ------------------------------------------------------------------
        fmt: function(v, dp) {
            if (v===undefined || v===null || isNaN(v)) return "-";
            dp = dp || 0;
            return Number(v).toLocaleString(undefined, {minimumFractionDigits: dp, maximumFractionDigits: dp});
        },
        heat_colour: function(wm2) {
            return "rgb("+M.heat_colour(wm2/this.max_wm2).join(",")+")";
        },
        room_fill: function(r) {
            var paint = this.painted(r);
            if (paint) return this.heat_colour(Math.max(0, Math.min(1, paint.value))*this.max_wm2);
            if (!r.heated) return "url(#fp-hatch)";
            var rc = this.room_calc(r);
            if (this.show_heat && rc && rc.area>0) return this.heat_colour(rc.heat/rc.area);
            return "var(--room)";
        },
        painted: function(r) {
            return this.tab=='cooling' && this.cooling_paint ? this.cooling_paint.rooms[r.id] || null : null;
        },
        room_label: function(r) {
            var c = M.centroid(r.points);
            var w = M.bbox(r.points);
            var width_px = (w.x2-w.x1)*this.view.scale, height_px = (w.y2-w.y1)*this.view.scale;
            var lines = [{text: r.name, cls: 'name'}];
            var rc = this.room_calc(r), paint = this.painted(r);
            if (paint) {
                lines.push({text: width_px<100 && paint.short || paint.text, cls: 'watts'});
                if (paint.sub && height_px>70) lines.push({text: paint.sub, cls: 'sub'});
            } else if (!r.heated) {
                lines.push({text: "unheated", cls: 'sub'});
            } else if (rc) {
                lines.push({text: this.fmt(rc.heat)+" W", cls: 'watts'});
                if (height_px>70) lines.push({text: this.fmt(rc.temperature,1)+"°C · "+this.fmt(rc.area,1)+" m²", cls: 'sub'});
            }
            if (width_px<60 || height_px<34) lines = lines.slice(0,1);
            var y0 = this.sy(c[1]) - (lines.length-1)*8;
            return { x: this.sx(c[0]), y: y0, lines: lines, small: width_px<90 };
        },
        wall_class: function(w) {
            if (w.kind=='external') return w.boundary=='external' ? 'external' : 'boundary';
            return w.kind;
        },
        // The wall a window or door sits in, preferring the heated side
        opening_host: function(op) {
            return M.opening_host(op, this.level_walls);
        },
        // Window or door drawn through the full thickness of its wall
        opening_rect: function(op) {
            return M.opening_rect(op, this.opening_host(op));
        },
        // Faint double line down the middle of a window or door in an outside wall,
        // left out when the wall is drawn too thin for it to read
        opening_lines: function(op) {
            var w = this.opening_host(op);
            if (!w || w.other || w.thick*this.view.scale<12) return [];
            var t = M.along(w, op.x, op.y), h = op.width/2, self = this;
            var gap = 1.5/this.view.scale;
            return [w.thick/2-gap, w.thick/2+gap].map(function(d) {
                var a = M.line_point(w, t-h, d), b = M.line_point(w, t+h, d);
                return { x1: self.sx(a[0]), y1: self.sy(a[1]), x2: self.sx(b[0]), y2: self.sy(b[1]) };
            });
        },
        // Radiator outline: on the room side of its wall, a little off the wall
        radiator_rect: function(room, rad) {
            return M.radiator_rect(room, rad, Math.max(0.1, 5/this.view.scale));
        },
        radiator_title: function(room, rad, i) {
            var rc = this.room_calc(room);
            var out = rc && rc.radiators[i] ? " · "+this.fmt(rc.radiators[i].heat)+" W" : "";
            return rad.name+out+(M.radiator_edge(room, rad) ? "" : " · place assumed, drag it to where it goes");
        },
        // Type and size written along the room side of a radiator, left out when zoomed out too far to read
        radiator_label: function(r) {
            if (this.view.scale<30) return null;
            var text = M.radiator_spec(r.rad.name);
            if (!text) return null;
            var q = r.rect;   // q[0],q[1] on the wall side, q[2],q[3] on the room side
            var nx = q[3][0]-q[0][0], ny = q[3][1]-q[0][1], n = Math.sqrt(nx*nx+ny*ny);
            var off = 9/this.view.scale;
            var x = (q[2][0]+q[3][0])/2 + nx/n*off, y = (q[2][1]+q[3][1])/2 + ny/n*off;
            // along the wall, turned to read left to right or bottom to top
            var angle = Math.atan2(q[1][1]-q[0][1], q[1][0]-q[0][0])*180/Math.PI;
            if (angle>=89.9) angle -= 180;
            if (angle<-90.1) angle += 180;
            return { text: text, transform: "translate("+this.sx(x)+","+this.sy(y)+") rotate("+angle+")" };
        },
        // Where a radiator of the given length would go: against the nearest wall of the heated room under p
        radiator_position: function(p, length) {
            var tol = 20/this.view.scale, best = null;
            this.level_rooms.forEach(function(room) {
                if (!room.heated) return;
                var inside = M.point_in_polygon(p.x, p.y, room.points);
                M.edges(room.points).forEach(function(e) {
                    if (e.len<M.EPS) return;
                    var d = dist_to_segment(p.x, p.y, e.x1, e.y1, e.x2, e.y2);
                    if (!inside && d>tol) return;
                    if (!best || d<best.d) best = { d:d, e:e, room:room };
                });
            });
            if (!best) return null;
            var pos = this.point_on_edge(best.e, M.along(best.e, p.x, p.y), length);
            pos.room = best.room;
            return pos;
        },
        // Lines across the wall at each end of a window or door, its only outline so the
        // cut-out sits flush with the faces of the wall
        opening_jambs: function(op) {
            var r = this.opening_rect(op), self = this;
            if (!r) return [];
            return [[r[0],r[3]], [r[1],r[2]]].map(function(l) {
                return { x1: self.sx(l[0][0]), y1: self.sy(l[0][1]), x2: self.sx(l[1][0]), y2: self.sy(l[1][1]) };
            });
        },
        opening_line: function(op) {
            var d = M.opening_dir(op), h = op.width/2;
            return { x1: this.sx(op.x-d[0]*h), y1: this.sy(op.y-d[1]*h), x2: this.sx(op.x+d[0]*h), y2: this.sy(op.y+d[1]*h) };
        },
        wall_label: function(w) {
            if (!w) return "";
            if (w.kind=='internal') return "Internal wall";
            if (w.kind=='unheated') return "Wall to unheated space";
            if (w.kind=='external') return w.boundary=='external' ? "External wall" : "Wall to "+w.boundary;
            if (w.kind=='junction') return "Wall junction";
            return "Wall of unheated space";
        },
        element_heat: function(room_id, item) {
            var r = this.room_by_id(room_id), rc = this.room_calc(r);
            if (!rc) return null;
            for (var i=0; i<rc.elements.length; i++) {
                var e = rc.elements[i];
                if (e && e.id==item) return { heat: e.heat, A: this.calc.elements[item].A, u: this.calc.elements[item].uvalue };
            }
            return null;
        },
        breakdown: function(r) {
            var rc = this.room_calc(r);
            if (!rc) return [];
            var calc = this.calc;
            var rows = rc.elements.filter(function(e){ return e!==false; }).map(function(e) {
                var el = calc.elements[e.id];
                return { type: el.type, boundary: e.boundary, orientation: el.orientation, A: el.A, u: el.uvalue, heat: e.heat };
            });
            var vent = calc.ventilation_method=="en12831" ? "EN 12831, "+(calc.ventilation.room_heat_basis=="zone" ? rc.vent.ach_zone : rc.vent.ach_room).toFixed(2)+" ACH" : r.ach+" ACH";
            rows.push({ type: "Ventilation", boundary: vent, orientation: "", A: null, u: null, heat: rc.infiltration_heat });
            return rows;
        },
        // Breakdown with elements of the same construction to the same boundary added together,
        // largest heat loss first. Walls, floors and ceilings to other heated rooms are one row.
        breakdown_grouped: function(r) {
            var rc = this.room_calc(r);
            if (!rc) return [];
            var calc = this.calc;
            var groups = {}, order = [];
            var rooms = { type: "Heated rooms", boundary: "", orientation: "", A: 0, heat: 0, count: 0, names: [] };
            rc.elements.forEach(function(e) {
                if (e===false) return;
                var el = calc.elements[e.id];
                if (calc.rooms[e.boundary]!==undefined) {
                    rooms.A += el.A; rooms.heat += e.heat; rooms.count++;
                    if (rooms.names.indexOf(e.boundary)==-1) rooms.names.push(e.boundary);
                    return;
                }
                var key = el.type+"|"+e.boundary;
                var g = groups[key];
                if (!g) { g = groups[key] = { type: el.type, boundary: e.boundary, orients: [], A: 0, heat: 0, count: 0 }; order.push(g); }
                g.A += el.A; g.heat += e.heat; g.count++;
                if (el.orientation && g.orients.indexOf(el.orientation)==-1) g.orients.push(el.orientation);
            });
            order.sort(function(a,b){ return b.heat-a.heat; });
            var rows = order.map(function(g) {
                return { type: g.type, boundary: g.boundary, orientation: g.orients.join(", "), A: g.A, heat: g.heat, count: g.count };
            });
            if (rooms.count) {
                rooms.boundary = rooms.names.length==1 ? rooms.names[0] : rooms.names.length+" rooms";
                rooms.title = rooms.names.join(", ");
                rows.push(rooms);
            }
            var b = this.breakdown(r);
            var vent = b[b.length-1];
            vent.count = 1;
            rows.push(vent);
            return rows;
        },
        room_wm2: function(r) {
            var rc = this.room_calc(r);
            return rc && rc.area>0 ? rc.heat/rc.area : null;
        },

        // ------------------------------------------------------------------
        // History
        // ------------------------------------------------------------------
        reset_history: function() {
            this.history = [JSON.stringify(this.plan)];
            this.history_index = 0;
        },
        commit: function() {
            var s = JSON.stringify(this.plan);
            if (this.history[this.history_index]===s) return;
            this.history = this.history.slice(0, this.history_index+1);
            this.history.push(s);
            if (this.history.length>200) this.history.shift();
            this.history_index = this.history.length-1;
            this.save_local(s);
            this.schedule_calc();
        },
        save_local: function(s) {
            if (live_id) {
                if (live) live.save(plan_file.write(JSON.parse(s || JSON.stringify(this.plan)), live_contents));
                return;
            }
            try { localStorage.setItem(STORAGE_KEY, s || JSON.stringify(this.plan)); } catch (e) {}
        },
        restore: function(index) {
            this.history_index = index;
            this.show_plan(JSON.parse(this.history[index]));
            this.save_local(this.history[index]);
        },
        // A changed version of the same plan: stays on the floor and selection if they are still there
        show_plan: function(plan) {
            this.plan = plan;
            if (!this.room_by_id(this.sel && this.sel.id) && this.sel && this.sel.kind=='room') this.sel = null;
            if (this.sel && this.sel.kind=='opening' && !this.selected_opening) this.sel = null;
            if (this.sel && this.sel.kind=='wall' && !this.room_by_id(this.sel.room)) this.sel = null;
            if (!this.plan.levels.some(function(l){ return l.id==this.level_id; }, this)) this.level_id = this.plan.levels[0].id;
            this.multi = [];
        },
        // New contents of the live file. Goes in the history, so that undo also works on changes
        // made by other programs.
        load_file: function(contents, first) {
            var plan = plan_file.read(M.clone(contents));
            live_contents = contents;
            this.show_plan(plan);
            if (first) {
                this.reset_history();
                var self = this;
                this.$nextTick(function(){ self.fit(); });
            } else {
                this.history = this.history.slice(0, this.history_index+1);
                this.history.push(JSON.stringify(this.plan));
                if (this.history.length>200) this.history.shift();
                this.history_index = this.history.length-1;
            }
            this.schedule_calc();
        },
        use_file: function(theirs) { if (theirs) live.use_theirs(); else live.use_mine(); },
        undo: function() { if (this.history_index>0) this.restore(this.history_index-1); },
        redo: function() { if (this.history_index<this.history.length-1) this.restore(this.history_index+1); },

        // ------------------------------------------------------------------
        // Snapping
        // ------------------------------------------------------------------
        // Snap step in metres, millimetres when the snap grid is off
        snap_step: function() {
            return this.plan.grid>0 ? 1*this.plan.grid : 0.001;
        },
        snap_candidates: function(exclude) {
            var xs = [], ys = [];
            this.level_rooms.concat(this.ghost_rooms).forEach(function(r) {
                if (exclude && exclude.indexOf(r.id)!=-1) return;
                r.points.forEach(function(p){ xs.push(p[0]); ys.push(p[1]); });
            });
            return { xs: xs, ys: ys };
        },
        snap_value: function(v, cands, axis, free) {
            if (free) return v;
            var tol = 8/this.view.scale, best = null;
            cands.forEach(function(c) {
                if (Math.abs(c-v)<tol && (best===null || Math.abs(c-v)<Math.abs(best-v))) best = c;
            });
            if (best!==null) {
                this.guides.push({ axis: axis, v: best });
                return best;
            }
            var g = this.snap_step();
            return M.round(Math.round(v/g)*g);
        },
        snap_point: function(p, cands, free) {
            return { x: this.snap_value(p.x, cands.xs, 'x', free), y: this.snap_value(p.y, cands.ys, 'y', free) };
        },
        // Snap a whole shape being moved: choose the delta that lines any vertex up
        snap_delta: function(pts, d, cands, axis, free) {
            if (free) return d;
            var k = axis=='x' ? 0 : 1, list = axis=='x' ? cands.xs : cands.ys;
            var tol = 8/this.view.scale, best = null, line = null;
            pts.forEach(function(p) {
                var v = p[k]+d;
                list.forEach(function(c) {
                    if (Math.abs(c-v)<tol && (best===null || Math.abs(c-v)<Math.abs(best))) { best = c-v; line = c; }
                });
            });
            if (best!==null) {
                this.guides.push({ axis: axis, v: line });
                return d+best;
            }
            var g = this.snap_step();
            return M.round(Math.round(d/g)*g);
        },

        // ------------------------------------------------------------------
        // Hit testing
        // ------------------------------------------------------------------
        hit_test: function(p) {
            var tol = 7/this.view.scale;
            // corners and split points of any room, the selected room first
            var rooms = this.level_rooms.slice(), r = this.selected_room;
            if (r && rooms.indexOf(r)!=-1) { rooms.splice(rooms.indexOf(r),1); rooms.unshift(r); }
            var best = null;
            rooms.forEach(function(room) {
                room.points.forEach(function(q, i) {
                    var dx = q[0]-p.x, dy = q[1]-p.y, d = Math.sqrt(dx*dx+dy*dy);
                    if (d<tol*1.3 && (!best || d<best.d-M.EPS)) best = { kind:'vertex', room:room, index:i, x:q[0], y:q[1], d:d };
                });
            });
            if (best) return best;
            var ops = this.level_openings;
            for (var i=ops.length-1; i>=0; i--) {
                var l = this.opening_line(ops[i]);
                var d = dist_to_segment(p.px, p.py, l.x1, l.y1, l.x2, l.y2);
                var b = this.opening_rect(ops[i]);
                if (d<6 || (b && M.point_in_polygon(p.x, p.y, b))) return { kind:'opening', opening:ops[i] };
            }
            var rads = this.level_radiators;
            for (var i=rads.length-1; i>=0; i--) {
                if (M.point_in_polygon(p.x, p.y, rads[i].rect)) return { kind:'radiator', room:rads[i].room, rad:rads[i].rad };
            }
            var edge_hits = [];
            this.level_rooms.forEach(function(room) {
                M.edges(room.points).forEach(function(e) {
                    if (e.len<M.EPS) return;
                    var d = dist_to_segment(p.x, p.y, e.x1, e.y1, e.x2, e.y2);
                    if (d<tol) edge_hits.push({ kind:'edge', room:room, edge:e.i, axis:e.axis, d:d,
                        inside: M.point_in_polygon(p.x, p.y, room.points) });
                });
            });
            if (edge_hits.length) {
                edge_hits.sort(function(a,b) {
                    if (a.inside!=b.inside) return a.inside ? -1 : 1;
                    return a.d-b.d;
                });
                return edge_hits[0];
            }
            var inside = this.level_rooms.filter(function(room){ return M.point_in_polygon(p.x, p.y, room.points); });
            if (inside.length) {
                inside.sort(function(a,b){ return M.area(a.points)-M.area(b.points); });
                return { kind:'room', room:inside[0] };
            }
            var bands = this.level_bands;
            for (var i=bands.length-1; i>=0; i--) {
                var w = bands[i];
                if (!M.point_in_polygon(p.x, p.y, w.band)) continue;
                return { kind:'edge', room:this.room_by_id(w.room), edge:w.edge, axis:w.axis, wall:w };
            }
            return null;
        },

        // Nearest wall position for a window or door of the given width
        opening_position: function(p, width) {
            var tol = 14/this.view.scale, best = null;
            this.level_rooms.forEach(function(room) {
                M.edges(room.points).forEach(function(e) {
                    if (e.len<M.EPS) return;
                    var d = dist_to_segment(p.x, p.y, e.x1, e.y1, e.x2, e.y2);
                    if (d<tol && (!best || d<best.d)) best = { d:d, e:e, room:room };
                });
            });
            if (!best) return null;
            return this.point_on_edge(best.e, M.along(best.e, p.x, p.y), width);
        },
        // Where a window or door of the given width centred near t sits on an edge or wall
        point_on_edge: function(e, t, width) {
            var g = this.snap_step();
            t = Math.round(t/g)*g;
            var half = width/2;
            if (e.hi-e.lo>width) t = Math.max(e.lo+half, Math.min(e.hi-half, t));
            else t = (e.lo+e.hi)/2;
            var q = M.line_point(e, t);
            var pos = { x: M.round(q[0]), y: M.round(q[1]), axis: e.axis };
            if (e.axis=='h') pos.y = e.c;
            if (e.axis=='v') pos.x = e.c;
            if (e.axis=='d') pos.dir = [e.ax, e.ay];
            return pos;
        },

        // Edges lying on the same wall line, so a shared wall moves as one
        linked_edges: function(room, index) {
            var first = M.edges(room.points)[index];
            var result = [{ room: room, edge: index, e: first }];
            if (first.len<M.EPS) return result;
            var rooms = this.level_rooms;
            var queue = [result[0]];
            while (queue.length) {
                var cur = queue.pop();
                rooms.forEach(function(S) {
                    M.edges(S.points).forEach(function(f) {
                        if (f.len<M.EPS || Math.abs(f.nx+cur.e.nx)>0.001 || Math.abs(f.ny+cur.e.ny)>0.001) return;
                        if (Math.abs(f.k-cur.e.k)>M.EPS) return;
                        if (Math.min(f.hi,cur.e.hi)-Math.max(f.lo,cur.e.lo)<0.01) return;
                        if (result.some(function(x){ return x.room===S && x.edge==f.i; })) return;
                        var item = { room: S, edge: f.i, e: f };
                        result.push(item);
                        queue.push(item);
                    });
                });
            }
            return result;
        },

        // Room edges on both faces of a shared wall, following the wall on to any
        // other rooms it is shared with
        wall_faces: function(wall) {
            var self = this, keys = {}, result = [];
            function add(room_id, edge) {
                var k = room_id+":"+edge;
                if (keys[k]) return false;
                keys[k] = true;
                self.linked_edges(self.room_by_id(room_id), edge).forEach(function(l) {
                    keys[l.room.id+":"+l.edge] = true;
                    if (!result.some(function(x){ return x.room===l.room && x.edge==l.edge; })) result.push(l);
                });
                return true;
            }
            add(wall.room, wall.edge);
            add(wall.other, wall.other_edge);
            var walls = this.level_walls.filter(function(w){ return w.other; });
            var changed = true;
            while (changed) {
                changed = false;
                walls.forEach(function(w) {
                    var a = keys[w.room+":"+w.edge], b = keys[w.other+":"+w.other_edge];
                    if (a && !b) changed = add(w.other, w.other_edge) || changed;
                    if (b && !a) changed = add(w.room, w.edge) || changed;
                });
            }
            return result;
        },

        // ------------------------------------------------------------------
        // Pointer events
        // ------------------------------------------------------------------
        begin_shape_drag: function(type, rooms, p, extra) {
            var self = this;
            var d = {
                type: type, start: p, moved: false,
                origs: {}, ops: [],
                cands: this.snap_candidates(rooms.map(function(r){ return r.id; }))
            };
            var seen = {};
            function orig(op) { return { x: op.x, y: op.y, axis: op.axis, dir: op.dir }; }
            rooms.forEach(function(r) {
                d.origs[r.id] = M.clone(r.points);
                M.openings_on_room(self.plan, r).forEach(function(o) {
                    if (seen[o.opening.id]) return;
                    seen[o.opening.id] = true;
                    d.ops.push({ op: o.opening, room: r, edge: o.edge, dist: o.dist, orig: orig(o.opening) });
                });
                r.radiators.forEach(function(rad) {
                    var at = M.radiator_edge(r, rad);
                    if (!at) return;
                    var dist = Math.abs(at.t - M.along(at.edge, at.edge.x1, at.edge.y1));
                    d.ops.push({ op: rad.place, room: r, edge: at.edge.i, dist: dist, orig: orig(rad.place) });
                });
            });
            for (var z in extra) d[z] = extra[z];
            return d;
        },

        on_down: function(e) {
            // pointerdown is prevented so focus stays put, blur so any edited field commits
            var active = document.activeElement;
            if (active && active!==document.body && active.blur) active.blur();
            if (this.dim_edit) this.apply_dim();
            var p = this.world(e);
            try { this.$refs.svg.setPointerCapture(e.pointerId); } catch (err) {}
            this.guides = [];

            if (e.button==1 || e.button==2 || this.space_down) {
                this.drag = { type:'pan', start:p, ox:this.view.ox, oy:this.view.oy, moved:true };
                return;
            }

            if (this.tool=='room') {
                var s = this.snap_point(p, this.snap_candidates(), e.altKey);
                this.draft = { x1:s.x, y1:s.y, x2:s.x, y2:s.y };
                this.drag = { type:'draw', start:p, moved:false, cands:this.snap_candidates() };
                return;
            }

            if (this.tool=='split') {
                var sp = this.split_position(p);
                if (sp) this.split_edge(sp.room, sp.edge, sp.x, sp.y);
                this.split_ghost = this.split_position(p);
                return;
            }

            if (this.tool=='radiator') {
                this.place_radiator(p);
                return;
            }

            if (this.tool=='window' || this.tool=='door') {
                var pos = this.opening_position(p, this.last_size[this.tool].width);
                if (!pos) return;
                var op = {
                    id: "o"+(this.plan.next_id++), level: this.level.id, kind: this.tool,
                    x: pos.x, y: pos.y, axis: pos.axis,
                    width: this.last_size[this.tool].width, height: this.last_size[this.tool].height,
                    type: null
                };
                if (pos.dir) op.dir = pos.dir;
                this.plan.openings.push(op);
                this.select({ kind:'opening', id:op.id });
                this.commit();
                return;
            }

            var h = this.hit_test(p);
            if (!h) {
                this.drag = { type:'pan', start:p, ox:this.view.ox, oy:this.view.oy, moved:false, clear:true };
                return;
            }
            if (h.kind=='vertex') {
                // corners in the same place (a split point, or rooms that share a corner) move together
                var targets = this.vertex_targets(h, e.altKey);
                this.drag = this.begin_shape_drag('vertex', targets.map(function(t){ return t.room; }), p,
                    { room:h.room, index:h.index, vx:h.x, vy:h.y, targets:targets });
                // line up with the room's other corners as well, so walls snap back square
                var cands = this.drag.cands;
                targets.forEach(function(t) {
                    t.room.points.forEach(function(q, i) {
                        if (t.indices.indexOf(i)==-1) { cands.xs.push(q[0]); cands.ys.push(q[1]); }
                    });
                });
            } else if (h.kind=='opening') {
                this.select({ kind:'opening', id:h.opening.id });
                this.drag = { type:'opening', op:h.opening, start:p, moved:false };
            } else if (h.kind=='radiator') {
                this.select({ kind:'radiator', room:h.room.id, id:h.rad.id });
                this.drag = { type:'radiator', room:h.room, rad:h.rad, start:p, moved:false };
            } else if (h.kind=='edge') {
                var linked = e.altKey ? [{ room:h.room, edge:h.edge, e:M.edges(h.room.points)[h.edge] }] : this.linked_edges(h.room, h.edge);
                // Grabbing the middle of a wall between rooms moves every room face along it
                if (h.wall && h.wall.other && !e.altKey) linked = this.wall_faces(h.wall);
                var rooms = [];
                linked.forEach(function(l){ if (rooms.indexOf(l.room)==-1) rooms.push(l.room); });
                this.drag = this.begin_shape_drag('edge', rooms, p, { room:h.room, edge:h.edge, axis:h.axis, linked:linked });
            } else if (h.kind=='room') {
                if (e.shiftKey) {
                    this.toggle_multi(h.room);
                    return;
                }
                if (!this.selected_room || this.selected_room.id!=h.room.id) this.select({ kind:'room', id:h.room.id });
                this.drag = this.begin_shape_drag('move', [h.room], p, { room:h.room });
            }
        },

        on_move: function(e) {
            var p = this.world(e);
            var d = this.drag;
            if (!d) {
                if (this.tool=='select') {
                    var h = this.hit_test(p);
                    this.hover = h;
                } else if (this.tool=='window' || this.tool=='door') {
                    var pos = this.opening_position(p, this.last_size[this.tool].width);
                    this.ghost = pos ? { kind:this.tool, x:pos.x, y:pos.y, axis:pos.axis, dir:pos.dir, width:this.last_size[this.tool].width } : null;
                } else if (this.tool=='split') {
                    this.split_ghost = this.split_position(p);
                } else if (this.tool=='radiator') {
                    var pr = this.pending_radiator(p);
                    var rp = this.radiator_position(p, pr.length);
                    this.rad_ghost = rp ? { room: rp.room, rad: { length: pr.length, place: rp } } : null;
                } else {
                    this.hover = null;
                }
                return;
            }
            if (!d.moved) {
                var dpx = p.px-d.start.px, dpy = p.py-d.start.py;
                if (Math.sqrt(dpx*dpx+dpy*dpy)<4) return;
                d.moved = true;
            }
            this.guides = [];
            var free = e.altKey;
            var self = this;

            if (d.type=='pan') {
                this.view.ox = d.ox + (p.px-d.start.px);
                this.view.oy = d.oy + (p.py-d.start.py);
            }
            else if (d.type=='north') {
                var cx = this.size.w-44, cy = 44;
                var a = Math.atan2(p.px-cx, -(p.py-cy))*180/Math.PI;
                var step = e.shiftKey ? 1 : 15;
                this.plan.north = ((Math.round(a/step)*step)%360+360)%360;
            }
            else if (d.type=='draw') {
                var s = this.snap_point(p, d.cands, free);
                this.draft.x2 = s.x;
                this.draft.y2 = s.y;
            }
            else if (d.type=='move') {
                var orig = d.origs[d.room.id];
                var dx = this.snap_delta(orig, p.x-d.start.x, d.cands, 'x', free);
                var dy = this.snap_delta(orig, p.y-d.start.y, d.cands, 'y', free);
                d.room.points = orig.map(function(q){ return [M.round(q[0]+dx), M.round(q[1]+dy)]; });
                this.update_dragged_openings(d);
            }
            else if (d.type=='edge') {
                if (d.axis=='d') {
                    // angled walls move square to themselves
                    var e0 = M.edges(d.origs[d.room.id])[d.edge];
                    var g = this.snap_step();
                    var dist = (p.x-d.start.x)*e0.nx + (p.y-d.start.y)*e0.ny;
                    if (!free) dist = Math.round(dist/g)*g;
                    this.apply_edge_shift(d, e0.nx*dist, e0.ny*dist);
                    return;
                }
                var first = M.edges(d.origs[d.room.id])[d.edge];
                var raw = first.c + (d.axis=='h' ? p.y-d.start.y : p.x-d.start.x);
                var c = this.snap_value(raw, d.axis=='h' ? d.cands.ys : d.cands.xs, d.axis=='h' ? 'y' : 'x', free);
                this.apply_edge_coordinate(d, c);
            }
            else if (d.type=='vertex') {
                var s = this.snap_point({ x: d.vx+p.x-d.start.x, y: d.vy+p.y-d.start.y }, d.cands, free);
                d.targets.forEach(function(t) {
                    t.room.points = self.move_vertex(d.origs[t.room.id], t.indices, s.x, s.y, e.shiftKey);
                });
                this.update_dragged_openings(d);
            }
            else if (d.type=='radiator') {
                // radiators can be dragged along walls and into other rooms
                var rp = this.radiator_position(p, d.rad.length || 1.0);
                if (rp) {
                    if (rp.room!==d.room) {
                        d.room.radiators.splice(d.room.radiators.indexOf(d.rad), 1);
                        rp.room.radiators.push(d.rad);
                        d.room = rp.room;
                        this.sel = { kind:'radiator', room:rp.room.id, id:d.rad.id };
                    }
                    var place = d.rad.place || {};
                    this.place_opening(place, rp);
                    if (!d.rad.place) d.rad.place = place;
                }
            }
            else if (d.type=='opening') {
                var pos = this.opening_position(p, d.op.width);
                if (pos) this.place_opening(d.op, pos);
            }
        },

        on_up: function(e) {
            var d = this.drag;
            if (!d) return;
            this.drag = null;
            this.guides = [];

            if (d.type=='draw') {
                var r = this.draft;
                this.draft = null;
                var w = Math.abs(r.x2-r.x1), h = Math.abs(r.y2-r.y1);
                if (!d.moved || w<0.3 || h<0.3) return;
                this.add_room(M.rect(Math.min(r.x1,r.x2), Math.min(r.y1,r.y2), Math.max(r.x1,r.x2), Math.max(r.y1,r.y2)));
                return;
            }

            if (!d.moved) {
                if (d.type=='pan' && d.clear) { this.sel = null; this.multi = []; }
                if (d.type=='edge') {
                    var p = this.world(e);
                    this.select({ kind:'wall', room:d.room.id, edge:d.edge, x:p.x, y:p.y });
                }
                if (d.type=='move' || d.type=='vertex') this.multi = [];
                return;
            }

            if (d.type=='pan') return;
            if (d.type=='north' || d.type=='opening' || d.type=='radiator') {
                this.commit();
                return;
            }

            // Tidy up the shapes that were edited, undo the edit if a room collapsed
            var self = this, ok = true, rooms = [];
            for (var id in d.origs) rooms.push(this.room_by_id(id));
            var cleaned = rooms.map(function(r) {
                var pts = M.clean_polygon(r.points);
                if (pts.length<3 || M.area(pts)<0.05 || !M.is_simple(pts)) ok = false;
                return pts;
            });
            if (!ok) {
                rooms.forEach(function(r){ r.points = d.origs[r.id]; });
                d.ops.forEach(function(o){ self.restore_opening(o.op, o.orig); });
                return;
            }
            rooms.forEach(function(r, i){ self.set_room_points(r, cleaned[i]); });
            this.commit();
        },

        // Replace a room outline with a tidied version of itself. Wall settings stay with
        // their wall, by position in the outline when no corners were removed.
        set_room_points: function(r, cleaned) {
            var same = cleaned.length==r.points.length && cleaned.every(function(q,i) {
                return Math.abs(q[0]-r.points[i][0])<0.001 && Math.abs(q[1]-r.points[i][1])<0.001;
            });
            if (!same) r.edges = M.remap_edge_props([{ points: r.points, edges: r.edges }], cleaned);
            r.points = cleaned;
        },

        on_wheel: function(e) {
            var p = this.world(e);
            if (e.ctrlKey || Math.abs(e.deltaY)>=Math.abs(e.deltaX)) {
                this.zoom(Math.exp(-e.deltaY*(e.deltaMode==1 ? 0.05 : 0.0015)), p.px, p.py);
            } else {
                this.view.ox -= e.deltaX;
            }
        },

        start_north: function(e) {
            try { this.$refs.svg.setPointerCapture(e.pointerId); } catch (err) {}
            this.drag = { type:'north', start:this.world(e), moved:true };
        },

        // Keep each window and door at the same distance along its wall, turning
        // with the wall if it is now at a different angle
        update_dragged_openings: function(d) {
            var self = this;
            d.ops.forEach(function(o) {
                var e = M.edges(o.room.points)[o.edge];
                if (!e || e.len<M.EPS) return;
                var dist = Math.max(0, Math.min(e.len, o.dist));
                var pos = { x: M.round(e.x1+e.ux*dist), y: M.round(e.y1+e.uy*dist), axis: e.axis };
                if (e.axis=='h') pos.y = e.c;
                if (e.axis=='v') pos.x = e.c;
                if (e.axis=='d') pos.dir = [e.ax, e.ay];
                self.place_opening(o.op, pos);
            });
        },
        place_opening: function(op, pos) {
            op.x = pos.x;
            op.y = pos.y;
            op.axis = pos.axis;
            if (pos.dir) op.dir = pos.dir;
            else if (op.dir) delete op.dir;
        },
        restore_opening: function(op, orig) {
            this.place_opening(op, orig);
        },

        // Move the dragged edge to c, and the edges linked to it by the same amount
        apply_edge_coordinate: function(d, c) {
            var delta = c - M.edges(d.origs[d.room.id])[d.edge].c;
            if (d.axis=='h') this.apply_edge_shift(d, 0, delta);
            else this.apply_edge_shift(d, delta, 0);
        },
        apply_edge_shift: function(d, dx, dy) {
            d.linked.forEach(function(l) {
                var pts = (l.room.id in d.origs) ? M.clone(l.room.points) : null;
                if (!pts) return;
                var n = pts.length, i = l.edge, j = (l.edge+1)%n;
                pts[i] = [M.round(l.e.x1+dx), M.round(l.e.y1+dy)];
                pts[j] = [M.round(l.e.x2+dx), M.round(l.e.y2+dy)];
                l.room.points = pts;
            });
            this.update_dragged_openings(d);
        },

        // Corners at the same place as a vertex: in this room only, or in every room on the floor
        vertex_targets: function(h, only_this) {
            var rooms = only_this ? [h.room] : this.level_rooms, targets = [];
            rooms.forEach(function(r) {
                var indices = [];
                r.points.forEach(function(q, i) {
                    if (Math.abs(q[0]-h.x)<M.EPS && Math.abs(q[1]-h.y)<M.EPS) indices.push(i);
                });
                if (indices.length) targets.push({ room: r, indices: indices });
            });
            return targets;
        },

        // Move a corner (or the points of a split, which sit together) anywhere, so the
        // walls either side can end up at an angle. Square keeps the walls either side
        // square to the grid by moving the corners next to it as well.
        move_vertex: function(orig, indices, x, y, square) {
            var pts = M.clone(orig), n = pts.length;
            indices.forEach(function(i){ pts[i] = [x, y]; });
            if (!square) return pts;
            var first = indices.filter(function(i){ return indices.indexOf((i+n-1)%n)==-1; })[0];
            var last = indices.filter(function(i){ return indices.indexOf((i+1)%n)==-1; })[0];
            [[(first+n-1)%n, first], [(last+1)%n, last]].forEach(function(pair) {
                var k = pair[0], v = orig[pair[1]];
                if (indices.indexOf(k)!=-1) return;
                if (Math.abs(orig[k][1]-v[1])<M.EPS) pts[k][1] = y;
                else if (Math.abs(orig[k][0]-v[0])<M.EPS) pts[k][0] = x;
            });
            return pts;
        },

        // ------------------------------------------------------------------
        // Dimensions, click a measurement to type an exact length
        // ------------------------------------------------------------------
        edit_dim: function(dim) {
            var self = this;
            this.dim_edit = { room: this.selected_room.id, edge: dim.edge, value: dim.len.toFixed(2), x: dim.x, y: dim.y };
            this.$nextTick(function() {
                var el = self.$refs.dim_input;
                if (el) { el.focus(); el.select(); }
            });
        },
        apply_dim: function() {
            var de = this.dim_edit;
            if (!de) return;
            this.dim_edit = null;
            var v = parseFloat(String(de.value).replace(",", "."));
            var r = this.room_by_id(de.room);
            if (r && v>0.05) this.set_edge_length(r, de.edge, v);
        },
        set_edge_length: function(room, index, length) {
            var pts = room.points, n = pts.length;
            var e = M.edges(pts)[index];
            if (!e || Math.abs(e.len-length)<0.0005) return;
            if (!M.is_orthogonal(pts)) {
                var ux = (e.x2-e.x1)/e.len, uy = (e.y2-e.y1)/e.len;
                var d0 = this.begin_shape_drag('edge', [room], {x:0,y:0});
                var np = M.clone(pts);
                np[(index+1)%n] = [M.round(e.x1+ux*length), M.round(e.y1+uy*length)];
                room.points = np;
                this.update_dragged_openings(d0);
                this.commit();
                return;
            }
            // Lengthening this wall means moving the next wall, along with any walls lined up with it
            var next = (index+1)%n;
            var ne = M.edges(pts)[next];
            var dir = e.axis=='h' ? Math.sign(e.x2-e.x1) : Math.sign(e.y2-e.y1);
            var c = M.round(ne.c + dir*(length-e.len));
            var linked = this.linked_edges(room, next);
            var rooms = [];
            linked.forEach(function(l){ if (rooms.indexOf(l.room)==-1) rooms.push(l.room); });
            var d = this.begin_shape_drag('edge', rooms, {x:0,y:0}, { room:room, edge:next, axis:ne.axis, linked:linked });
            this.apply_edge_coordinate(d, c);
            var ok = true, self = this;
            var cleaned = rooms.map(function(r) {
                var cp = M.clean_polygon(r.points);
                if (cp.length<3 || M.area(cp)<0.05 || !M.is_simple(cp)) ok = false;
                return cp;
            });
            if (!ok) {
                rooms.forEach(function(r){ r.points = d.origs[r.id]; });
                d.ops.forEach(function(o){ self.restore_opening(o.op, o.orig); });
                return;
            }
            rooms.forEach(function(r, i){ self.set_room_points(r, cleaned[i]); });
            this.commit();
        },

        // ------------------------------------------------------------------
        // Keyboard
        // ------------------------------------------------------------------
        on_key: function(e) {
            var tag = (e.target.tagName||"").toLowerCase();
            if (tag=='input' || tag=='select' || tag=='textarea') {
                if (e.key=='Escape' || (e.key=='Enter' && tag=='input' && e.target.type!='file')) e.target.blur();
                return;
            }
            if (this.show_intro) {
                if (e.key=='Escape') this.show_intro = false;
                return;
            }
            var ctrl = e.ctrlKey || e.metaKey;
            if (ctrl && e.key.toLowerCase()=='z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
            if (ctrl && e.key.toLowerCase()=='y') { e.preventDefault(); this.redo(); return; }
            if (ctrl) return;
            if (e.code=='Space') { this.space_down = true; e.preventDefault(); return; }

            var k = e.key.toLowerCase();
            if (k=='v') this.set_tool('select');
            else if (k=='r') this.set_tool('room');
            else if (k=='w') this.set_tool('window');
            else if (k=='d') this.set_tool('door');
            else if (k=='s') this.set_tool('split');
            else if (k=='h') this.set_tool('radiator');
            else if (k=='f') this.fit();
            else if (k=='+' || k=='=') this.zoom(1.25);
            else if (k=='-') this.zoom(0.8);
            else if (e.key=='Escape') {
                if (this.drag && this.drag.type=='draw') { this.drag = null; this.draft = null; }
                else if (this.tool!='select') this.set_tool('select');
                else { this.sel = null; this.multi = []; }
            }
            else if (e.key=='Delete' || e.key=='Backspace') { e.preventDefault(); this.delete_selection(); }
            else if (e.key.indexOf('Arrow')==0 && this.selected_room) {
                e.preventDefault();
                var step = (this.plan.grid>0 ? this.plan.grid : 0.01)*(e.shiftKey ? 10 : 1);
                var dx = e.key=='ArrowLeft' ? -step : (e.key=='ArrowRight' ? step : 0);
                var dy = e.key=='ArrowUp' ? -step : (e.key=='ArrowDown' ? step : 0);
                this.nudge(this.selected_room, dx, dy);
            }
        },

        // ------------------------------------------------------------------
        // Editing actions
        // ------------------------------------------------------------------
        set_tool: function(t) {
            this.tool = t;
            this.ghost = null;
            this.split_ghost = null;
            this.rad_ghost = null;
            if (t!='radiator') this.place_rad = null;
            this.hover = null;
            this.draft = null;
        },
        select: function(s) {
            this.sel = s;
            this.multi = [];
            if (this.tab!='cooling') this.tab = 'details';
            this.type_edit = null;
            if (s && s.kind=='opening') {
                var op = this.selected_opening;
                if (op) this.last_size[op.kind] = { width: op.width, height: op.height };
            }
        },
        toggle_multi: function(room) {
            if (!this.multi.length && this.selected_room) this.multi = [this.selected_room.id];
            var i = this.multi.indexOf(room.id);
            if (i==-1) this.multi.push(room.id); else this.multi.splice(i,1);
            this.sel = this.multi.length==1 ? { kind:'room', id:this.multi[0] } : null;
            if (this.multi.length==1) this.multi = [];
            this.tab = 'details';
        },
        add_room: function(points) {
            var n = this.plan.rooms.length+1;
            var name = "Room "+n;
            while (this.plan.rooms.some(function(r){ return r.name==name; })) name = "Room "+(++n);
            var r = M.new_room(this.plan, this.level.id, points, name);
            this.select({ kind:'room', id:r.id });
            this.tab = 'details';   // to name it
            this.commit();
            var self = this;
            this.$nextTick(function() {
                var el = self.$refs.room_name;
                if (el) { el.focus(); el.select(); }
            });
        },
        nudge: function(room, dx, dy) {
            var d = this.begin_shape_drag('move', [room], {x:0,y:0});
            room.points = room.points.map(function(q){ return [M.round(q[0]+dx), M.round(q[1]+dy)]; });
            this.update_dragged_openings(d);
            this.commit();
        },
        on_room_name: function(r) {
            var name = (r.name||"").trim() || "Room";
            var base = name, k = 2;
            while (this.plan.rooms.some(function(o){ return o!==r && o.name==name; })) name = base+" "+(k++);
            r.name = name;
            if (r.temp_auto) {
                var t = M.guess_temperature(name);
                if (t!==null) r.temperature = t;
            }
            this.commit();
        },
        on_room_temperature: function(r) {
            r.temp_auto = false;
            delete r.before_solve;
        },
        set_heated: function(r, heated) {
            r.heated = heated;
            this.commit();
        },
        delete_selection: function() {
            var self = this;
            if (this.multi.length) {
                this.multi_rooms.forEach(function(r){ self.remove_room(r); });
                this.multi = [];
                this.sel = null;
                this.commit();
            } else if (this.selected_room) {
                this.remove_room(this.selected_room);
                this.sel = null;
                this.commit();
            } else if (this.selected_opening) {
                this.plan.openings.splice(this.plan.openings.indexOf(this.selected_opening), 1);
                this.sel = null;
                this.commit();
            } else if (this.selected_radiator) {
                var sr = this.selected_radiator;
                sr.room.radiators.splice(sr.index, 1);
                this.sel = null;
                this.commit();
            }
        },
        remove_room: function(room) {
            var self = this;
            var others = this.plan.rooms.filter(function(r){ return r!==room && r.level==room.level; });
            // Remove windows and doors that only belong to this room
            M.openings_on_room(this.plan, room).forEach(function(o) {
                var shared = others.some(function(r) {
                    return M.openings_on_room(self.plan, r).some(function(x){ return x.opening===o.opening; });
                });
                if (!shared) {
                    var i = self.plan.openings.indexOf(o.opening);
                    if (i!=-1) self.plan.openings.splice(i,1);
                }
            });
            this.plan.rooms.splice(this.plan.rooms.indexOf(room), 1);
        },
        merge_selected: function() {
            // the largest room keeps its name and settings
            var rooms = this.multi_rooms.slice().sort(function(a,b){ return M.area(b.points)-M.area(a.points); });
            if (rooms.length<2) return;
            var level = rooms[0].level;
            if (rooms.some(function(r){ return r.level!=level; })) {
                alert("Rooms need to be on the same floor to merge");
                return;
            }
            var merged = M.union(rooms.map(function(r){ return r.points; }));
            if (!merged) {
                alert(rooms.every(function(r){ return M.is_orthogonal(r.points); }) ?
                    "Rooms need to touch or overlap to merge into one room" : "Rooms with angled walls can not be merged yet");
                return;
            }
            var keep = rooms[0];
            keep.edges = M.remap_edge_props(rooms, merged);
            keep.points = merged;
            for (var i=1; i<rooms.length; i++) {
                keep.radiators = keep.radiators.concat(rooms[i].radiators);
                keep.ufh = keep.ufh.concat(rooms[i].ufh);
                keep.extra = keep.extra.concat(rooms[i].extra);
                this.plan.rooms.splice(this.plan.rooms.indexOf(rooms[i]), 1);
            }
            this.multi = [];
            this.select({ kind:'room', id:keep.id });
            this.commit();
        },
        copy_room_to_level: function(room, offset) {
            var li = this.plan.levels.indexOf(this.level) + offset;
            if (li<0) return;
            if (li>=this.plan.levels.length) this.add_level();
            var level = this.plan.levels[li];
            var name = room.name+" above";
            var r = M.new_room(this.plan, level.id, M.clone(room.points), name);
            r.temperature = room.temperature;
            r.edges = M.clone(room.edges);
            this.level_id = level.id;
            this.select({ kind:'room', id:r.id });
            this.tab = 'details';   // to name it
            this.commit();
            var self = this;
            this.$nextTick(function() {
                var el = self.$refs.room_name;
                if (el) { el.focus(); el.select(); }
            });
        },
        set_edge_prop: function(room, edge, changes) {
            var edges = M.clone(room.edges||{});
            var p = edges[edge] || {};
            for (var z in changes) {
                if (changes[z]===null || changes[z]==="") delete p[z];
                else p[z] = changes[z];
            }
            if (Object.keys(p).length) edges[edge] = p; else delete edges[edge];
            room.edges = edges;
        },
        // Where the split tool would cut a wall near p, or null
        split_position: function(p) {
            var tol = 14/this.view.scale, best = null, self = this;
            this.level_rooms.forEach(function(room) {
                M.edges(room.points).forEach(function(e) {
                    if (e.len<M.EPS) return;
                    var d = dist_to_segment(p.x, p.y, e.x1, e.y1, e.x2, e.y2);
                    if (d>=tol || (best && d>=best.d)) return;
                    var P = self.split_point(e, p.x, p.y);
                    if (P) best = { d:d, room:room, edge:e.i, axis:e.axis, nx:e.nx, ny:e.ny, x:P[0], y:P[1] };
                });
            });
            return best;
        },
        // Point on an edge nearest x,y, snapped to the grid along walls square to it
        split_point: function(e, x, y) {
            var g = this.snap_step();
            var t = M.along(e, x, y);
            t = e.axis=='d' ? M.round(t, 2) : M.round(Math.round(t/g)*g);
            if (t<e.lo+0.05 || t>e.hi-0.05) return null;
            if (e.axis=='h') return [t, e.c];
            if (e.axis=='v') return [e.c, t];
            var q = M.line_point(e, t);
            return [M.round(q[0]), M.round(q[1])];
        },
        split_ghost_line: function(g) {
            var x = this.sx(g.x), y = this.sy(g.y), r = 14;
            return { x1: x-g.nx*r, y1: y-g.ny*r, x2: x+g.nx*r, y2: y+g.ny*r };
        },
        // Add a split point to a wall so each part can be dragged on its own to make a step.
        // The split is two points in the same place, joined by a zero length wall that
        // becomes the step, they are tidied away again if the wall is left straight.
        split_edge: function(room, index, x, y) {
            var pts = room.points, n = pts.length;
            var e = M.edges(pts)[index];
            if (!e || e.len<M.EPS) return;
            var P = this.split_point(e, x, y);
            if (!P) return;
            var edges = {};
            for (var i in room.edges) {
                var k = parseInt(i);
                if (k<index) edges[k] = room.edges[i];
                else if (k==index) {
                    // both parts and the step keep the settings of the wall that was split
                    edges[k] = room.edges[i];
                    edges[k+1] = M.clone(room.edges[i]);
                    edges[k+2] = M.clone(room.edges[i]);
                }
                else edges[k+2] = room.edges[i];
            }
            var np = M.clone(pts);
            np.splice(index+1, 0, P, M.clone(P));
            room.points = np;
            room.edges = edges;
            this.select({ kind:'wall', room:room.id, edge:index+2, x:P[0]+e.ux*0.01, y:P[1]+e.uy*0.01 });
            this.commit();
        },
        set_wall_type: function(w, type) {
            var R = this.room_by_id(w.room);
            if (w.kind=='internal') {
                this.set_edge_prop(R, w.edge, { int_type: type });
                var S = this.room_by_id(w.other);
                if (S) this.set_edge_prop(S, w.other_edge, { int_type: type });
            } else {
                this.set_edge_prop(R, w.edge, { ext_type: type });
            }
            this.commit();
        },
        wall_thickness_override: function(w) {
            var p = (this.room_by_id(w.room).edges||{})[w.edge] || {};
            return typeof p.thickness=='number' ? p.thickness : "";
        },
        wall_default_thickness: function(w) {
            var p = M.clone((this.room_by_id(w.room).edges||{})[w.edge] || {});
            delete p.thickness;
            return M.edge_thickness(this.plan, p);
        },
        set_wall_thickness: function(w, value) {
            var v = parseFloat(String(value).replace(",", "."));
            this.set_edge_prop(this.room_by_id(w.room), w.edge, { thickness: isNaN(v) || v<0 ? null : v });
            this.commit();
        },
        set_wall_boundary: function(w, boundary) {
            var R = this.room_by_id(w.room);
            var p = (R.edges||{})[w.edge] || {};
            var changes = { boundary: boundary=='external' ? null : boundary };
            if (boundary=='neighbour' && !p.ext_type) changes.ext_type = this.plan.defaults.wall_party;
            if (boundary=='external' && p.ext_type==this.plan.defaults.wall_party) changes.ext_type = null;
            this.set_edge_prop(R, w.edge, changes);
            this.commit();
        },
        add_opening_to_wall: function(w, kind) {
            var size = this.last_size[kind];
            var width = Math.min(size.width, M.round(w.len));
            // in the middle of the wall, and halfway through it for a wall between rooms
            var pos = this.point_on_edge(w, (w.lo+w.hi)/2, width);
            pos.x = M.round(pos.x + w.nx*w.dist/2);
            pos.y = M.round(pos.y + w.ny*w.dist/2);
            var op = {
                id: "o"+(this.plan.next_id++), level: w.level, kind: kind,
                x: pos.x, y: pos.y, axis: pos.axis,
                width: width, height: size.height, type: null
            };
            if (pos.dir) op.dir = pos.dir;
            this.plan.openings.push(op);
            this.select({ kind:'opening', id:op.id });
            this.commit();
        },
        opening_wall: function(op) {
            var walls = this.analysis.walls;
            for (var i=0; i<walls.length; i++) {
                if (walls[i].openings.indexOf(op.id)!=-1) return walls[i];
            }
            return null;
        },
        on_opening_size: function(op) {
            this.last_size[op.kind] = { width: op.width, height: op.height };
            this.commit();
        },
        set_room_surface: function(r, which, field, value) {
            var s = M.clone(r[which] || {});
            if (value===null || value==="") delete s[field]; else s[field] = value;
            r[which] = Object.keys(s).length ? s : null;
            this.commit();
        },
        new_radiator: function(r) {
            var last = r.radiators.filter(function(q) { return q.model!='fancoil'; }).pop();
            var rad = last ? M.clone(last) : radiator_library.pick("K2", 600, 1000, this.sizing_catalogue);
            delete rad.place;
            rad.id = "q"+(this.plan.next_id++);
            if (!(rad.length>0)) rad.length = M.radiator_length(rad.name);
            return rad;
        },
        // the outlets of a ducted unit have one fan, so one speed
        set_fan_speed: function(rad) {
            M.same_unit(this.plan, rad).forEach(function(q) { q.speed = rad.speed; });
            this.commit();
        },
        add_fan_coil: function(r) {
            var last = r.radiators.filter(function(q) { return q.model=='fancoil'; }).pop();
            var rad = last ? M.clone(last) : default_fan_coil();
            delete rad.place; delete rad.unit;
            rad.id = "q"+(this.plan.next_id++);
            if (!(rad.length>0)) rad.length = M.radiator_length(rad.name);
            r.radiators.push(rad);
            this.commit();
        },
        add_radiator: function(r) {
            r.radiators.push(this.new_radiator(r));
            this.commit();
        },
        // The radiator the tool will place next: one picked from a room's list, or the
        // first one not yet on the plan in the room under the pointer, or a new one
        pending_radiator: function(p) {
            var pr = this.place_rad && this.room_by_id(this.place_rad.room);
            if (pr) {
                var want = this.place_rad.id;
                var picked = pr.radiators.filter(function(q){ return q.id==want; })[0];
                if (picked) return picked;
            }
            var room = this.level_rooms.filter(function(r){ return r.heated && M.point_in_polygon(p.x, p.y, r.points); })[0];
            var unplaced = room ? room.radiators.filter(function(q){ return !M.radiator_edge(room, q); })[0] : null;
            return unplaced || { length: (this.last_rad_length || 1.0) };
        },
        place_radiator: function(p) {
            var pending = this.pending_radiator(p);
            var pos = this.radiator_position(p, pending.length || 1.0);
            if (!pos) return;
            var room = pos.room, rad = pending.id ? pending : this.new_radiator(room);
            // a radiator picked from another room's list moves to the room it is placed in
            this.plan.rooms.forEach(function(r) {
                var i = r.radiators.indexOf(rad);
                if (i!=-1 && r!==room) r.radiators.splice(i, 1);
            });
            if (room.radiators.indexOf(rad)==-1) room.radiators.push(rad);
            var place = {};
            this.place_opening(place, pos);
            rad.place = place;
            this.last_rad_length = rad.length;
            this.place_rad = null;
            this.select({ kind:'radiator', room:room.id, id:rad.id });
            this.commit();
            this.rad_ghost = null;
        },
        start_place_radiator: function(room, rad) {
            this.set_tool('radiator');
            this.place_rad = { room: room.id, id: rad.id };
            if (room.level!=this.level.id) this.set_level(this.plan.levels.filter(function(l){ return l.id==room.level; })[0]);
        },
        unplace_radiator: function(rad) {
            delete rad.place;
            this.commit();
        },
        // Change a radiator to one picked from the library: { name, heat50k, length }
        set_radiator: function(room, rad, picked) {
            Object.assign(rad, picked);
            // keep a longer one from running past the end of its wall
            var at = M.radiator_edge(room, rad), half = rad.length/2;
            if (at && (at.t-half<at.edge.lo-M.EPS || at.t+half>at.edge.hi+M.EPS)) {
                this.place_opening(rad.place, this.point_on_edge(at.edge, at.t, rad.length));
            }
            this.commit();
        },
        on_radiator_name: function(rad) {
            // pick up the length from a name like 1200x600 if it has one
            if (/\d{3,4}\s*[x\u00d7]\s*\d{3,4}/i.test(rad.name)) rad.length = M.radiator_length(rad.name);
            this.commit();
        },
        add_ufh: function(r) {
            r.ufh.push(ufh_designer.item(r, this.plan.ufh_design));
            this.commit();
        },
        add_extra: function(r) {
            r.extra.push({ type: this.plan.defaults.window, area: 1.0, boundary: "external" });
            this.commit();
        },
        remove_extra: function(room, i) {
            if (cooling) cooling.extra_removed(this.plan, room, i);
            this.remove_item(room.extra, i);
        },
        remove_item: function(list, i) {
            list.splice(i,1);
            this.commit();
        },

        // ------------------------------------------------------------------
        // Floors
        // ------------------------------------------------------------------
        add_level: function() {
            var names = ["Ground floor","First floor","Second floor","Third floor","Fourth floor"];
            var n = this.plan.levels.length;
            var top = this.plan.levels[n-1];
            var level = { id: "L"+(this.plan.next_id++), name: names[n] || ("Floor "+n), height: top ? top.height : 2.4 };
            this.plan.levels.push(level);
            this.level_id = level.id;
            this.sel = null;
            this.commit();
            return level;
        },
        rename_level: function(level) {
            var name = prompt("Floor name", level.name);
            if (name) { level.name = name; this.commit(); }
        },
        delete_level: function(level) {
            if (this.plan.levels.length<2) return;
            var rooms = this.plan.rooms.filter(function(r){ return r.level==level.id; });
            if (rooms.length && !confirm("Delete "+level.name+" and its "+rooms.length+" room(s)?")) return;
            this.plan.rooms = this.plan.rooms.filter(function(r){ return r.level!=level.id; });
            this.plan.openings = this.plan.openings.filter(function(o){ return o.level!=level.id; });
            this.plan.levels.splice(this.plan.levels.indexOf(level), 1);
            if (this.level_id==level.id) this.level_id = this.plan.levels[0].id;
            this.sel = null;
            this.commit();
        },
        set_level: function(level) {
            this.level_id = level.id;
            if (this.sel && this.sel.kind=='room' && this.selected_room && this.selected_room.level!=level.id) this.sel = null;
            if (this.sel && this.sel.kind!='room') this.sel = null;
            this.multi = [];
            this.dim_edit = null;
        },
        goto_room: function(r) {
            this.level_id = r.level;
            this.select({ kind:'room', id:r.id });
        },
        goto_opening: function(id) {
            var op = this.plan.openings.filter(function(op) { return op.id==id; })[0];
            if (!op) return;
            this.level_id = op.level;
            this.select({ kind:'opening', id:op.id });
        },
        cooling_show_air: function(on) { cooling.show_air(on); },
        cooling_pick: function(s) {
            if (s.kind=='opening') this.goto_opening(s.id); else this.goto_room(this.room_by_id(s.id));
        },
        goto_radiator: function(room, rad) {
            this.level_id = room.level;
            this.select({ kind:'radiator', room:room.id, id:rad.id });
        },

        // ------------------------------------------------------------------
        // Building settings
        // ------------------------------------------------------------------
        rename_type: function(old_name, e) {
            var new_name = e.target.value.trim();
            var plan = this.plan;
            if (!new_name || new_name==old_name || plan.element_type[new_name]) {
                e.target.value = old_name;
                return;
            }
            if (this.type_edit==old_name) this.type_edit = new_name;
            var types = {};
            for (var z in plan.element_type) types[z==old_name ? new_name : z] = plan.element_type[z];
            plan.element_type = types;
            function swap(v) { return v==old_name ? new_name : v; }
            for (var z in plan.defaults) plan.defaults[z] = swap(plan.defaults[z]);
            plan.rooms.forEach(function(r) {
                var edges = M.clone(r.edges);
                for (var i in edges) {
                    if (edges[i].ext_type) edges[i].ext_type = swap(edges[i].ext_type);
                    if (edges[i].int_type) edges[i].int_type = swap(edges[i].int_type);
                }
                r.edges = edges;
                if (r.floor && r.floor.type) r.floor.type = swap(r.floor.type);
                if (r.ceiling && r.ceiling.type) r.ceiling.type = swap(r.ceiling.type);
                r.extra.forEach(function(x){ x.type = swap(x.type); });
            });
            plan.openings.forEach(function(o){ if (o.type) o.type = swap(o.type); });
            if (cooling) cooling.type_renamed(plan, old_name, new_name);
            this.commit();
        },
        toggle_type_edit: function(name) {
            this.type_edit = this.type_edit==name ? null : name;
        },
        // How many elements in the last calculation use a construction
        type_use_count: function(name) {
            if (!this.calc || !this.calc.elements) return 0;
            var n = 0, els = this.calc.elements;
            for (var z in els) if (els[z] && els[z].type==name) n++;
            return n;
        },
        type_in_use: function(name) {
            var plan = this.plan;
            for (var z in plan.defaults) if (plan.defaults[z]==name) return true;
            return plan.rooms.some(function(r) {
                for (var i in r.edges) if (r.edges[i].ext_type==name || r.edges[i].int_type==name) return true;
                if (r.floor && r.floor.type==name) return true;
                if (r.ceiling && r.ceiling.type==name) return true;
                return r.extra.some(function(x){ return x.type==name; });
            }) || plan.openings.some(function(o){ return o.type==name; });
        },
        delete_type: function(name) {
            if (this.type_in_use(name)) {
                alert("\""+name+"\" is still in use, change the walls, windows or defaults that use it first");
                return;
            }
            var types = M.clone(this.plan.element_type);
            delete types[name];
            this.plan.element_type = types;
            this.commit();
        },
        add_type: function() {
            var n = 1, name = "Element "+n;
            while (this.plan.element_type[name]) name = "Element "+(++n);
            this.plan.element_type[name] = { uvalue: 1.0 };
            this.commit();
        },
        add_library_type: function() {
            var item = this.library.filter(function(l){ return l.name==this.lib_choice; }, this)[0];
            this.lib_choice = "";
            if (!item) return;
            this.plan.element_type[item.name] = { uvalue: item.uvalue };
            this.commit();
        },
        add_boundary: function() {
            var name = this.new_boundary.name.trim().toLowerCase();
            if (!name || this.plan.T[name]!==undefined) return;
            this.plan.T[name] = 1*this.new_boundary.temperature;
            this.new_boundary.name = "";
            this.commit();
        },
        delete_boundary: function(name) {
            if (['external','ground','unheated'].indexOf(name)!=-1) return;
            var T = M.clone(this.plan.T);
            delete T[name];
            this.plan.T = T;
            this.commit();
        },
        apply_default_ach: function() {
            var ach = this.plan.default_ach;
            this.plan.rooms.forEach(function(r){ r.ach = ach; });
            this.commit();
        },

        // ------------------------------------------------------------------
        // Files
        // ------------------------------------------------------------------
        export_config: function() {
            var cfg = M.clone(this.analysis.config);
            cfg.floorplan = M.clone(this.plan);
            return cfg;
        },
        load_plan: function(plan) {
            if (cooling) cooling.reset();
            this.plan = plan_file.normalize(plan);
            this.level_id = this.plan.levels[0].id;
            this.sel = null;
            this.multi = [];
            this.tool = 'select';
            this.reset_history();
            this.save_local();
            var self = this;
            this.$nextTick(function(){ self.fit(); self.run_calc(); });
        },
        file_new: function() {
            if (this.plan.rooms.length && !confirm("Start a new plan? Unsaved changes to this plan will be lost.")) return;
            var plan = M.default_plan();
            plan.T = M.clone(this.plan.T);
            plan.element_type = M.clone(this.plan.element_type);
            plan.defaults = M.clone(this.plan.defaults);
            plan.degreedays = this.plan.degreedays;
            this.show_intro = false;
            this.load_plan(plan);
            this.set_tool('room');
        },
        file_example: function() {
            if (this.plan.rooms.length && !confirm("Load the example house? Unsaved changes to this plan will be lost.")) return;
            this.show_intro = false;
            var self = this;
            fetch_example().then(function(plan) { self.load_plan(plan); }).catch(function() {
                alert("Could not load the example house");
            });
        },
        file_save: function() {
            var date = new Date();
            var months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
            var h = date.getHours(); if (h<10) h = "0"+h;
            var m = date.getMinutes(); if (m<10) m = "0"+m;
            var datestr = date.getDate()+months[date.getMonth()]+h+m;
            download_data("heatlossjs_"+this.plan.project_name+"_"+datestr+".json", JSON.stringify(this.export_config(), null, 2));
        },
        file_open: function(e) {
            var self = this;
            var file = e.target.files[0];
            e.target.value = "";
            if (!file) return;
            var reader = new FileReader();
            reader.onload = function(ev) {
                var c;
                try { c = JSON.parse(ev.target.result); } catch (err) { alert("Could not read this file as JSON"); return; }
                var plan;
                try { plan = plan_file.read(c); } catch (err) { alert(err.message); return; }
                self.show_intro = false;
                self.load_plan(plan);
            };
            reader.readAsText(file);
        },
        open_table: function() {
            try {
                localStorage.setItem("heatlossjs_floorplan_config", JSON.stringify(this.export_config()));
            } catch (e) {
                alert("Could not hand the plan over to the table view, use Save and then Open there instead");
                return;
            }
            // In the desktop version's window, open another without tabs
            var app_window = window.matchMedia("(display-mode: standalone)").matches;
            window.open("table.html?load=floorplan", "_blank", app_window ? "popup,width=1100,height=900" : "");
        }
    }
});

if (cooling) cooling.register(app);

// What the individual room heat losses ask of the flow temperature, over the zone heat losses
// flow: from auto_sizer.required_flow(), design: design flow temperature
app.component('flow-uplift', {
    props: ['flow', 'design', 'rooms'],
    template: '#flow-uplift-template',
    computed: {
        uplift: function() { return this.flow.room===null ? null : Math.max(0, this.flow.room-this.design); }
    },
    methods: {
        name: function(id) {
            var r = this.rooms.filter(function(r) { return r.id==id; })[0];
            return r ? r.name : "";
        },
        temp: function(v) { return v===null ? "over 90" : v.toFixed(1); }
    }
});

// Build-up of underfloor heating: an item in room.ufh or the build-up in the design
app.component('ufh-fields', {
    props: { item: Object },
    emits: ['change'],
    template: '#ufh-fields-template',
    data: function() { return { coverings: ufh_designer.COVERINGS }; },
    computed: {
        covering: function() {
            var R = this.item.flooring, c = this.coverings.filter(function(c) { return Math.abs(c.R-R)<0.0005; })[0];
            return c ? c.name : "";
        }
    },
    methods: {
        set_covering: function(name) {
            var c = this.coverings.filter(function(c) { return c.name==name; })[0];
            if (!c) return;
            this.item.flooring = c.R;
            this.$emit('change');
        }
    }
});

// Section through the slab with its temperatures
app.component('ufh-section', {
    props: { item: Object, water: Number, room: Number, below: Number },
    template: '<canvas class="fp-ufh-section" role="img" aria-label="Section through the slab with its temperatures"></canvas>',
    mounted: function() { this.draw(); },
    watch: { $props: { deep: true, handler: function() { this.draw(); } } },
    methods: { draw: function() { ufh_designer.draw(this.$el, this.item, this.water, this.room, this.below); } }
});

// Type, height and width of a radiator from the library. What is picked is worked out from the
// name, so radiators from files and the auto sizer show as what they are
// sizes: the auto sizer's catalogue, labels: with a label over each choice
app.component('radiator-picker', {
    props: { rad: Object, sizes: Array, labels: Boolean },
    emits: ['pick'],
    template: '#radiator-picker-template',
    computed: {
        types: function() { return radiator_library.TYPES; },
        now: function() { return radiator_library.identify(this.rad.name); },
        heights: function() { return this.with_current(radiator_library.heights(this.now.type), this.now.height); },
        lengths: function() { return this.with_current(radiator_library.lengths(this.now.type, this.now.height), this.now.length); },
        library_output: function() { return radiator_library.output(this.now.type, this.now.height, this.now.length, this.sizes); },
        differs: function() { return this.library_output!==null && Math.abs(this.library_output-this.rad.heat50k)>1; }
    },
    methods: {
        // a size that is not in the library is still listed while it is the one in use
        with_current: function(list, value) {
            if (!value || list.indexOf(value)!=-1) return list;
            return list.concat([value]).sort(function(a, b) { return a-b; });
        },
        pick: function(type, height, length) {
            var picked = radiator_library.pick(type, height, length, this.sizes);
            if (picked) this.$emit('pick', picked);
        }
    }
});

// On a first visit start with the example house, or an empty plan if it can't be loaded
(saved_plan ? Promise.resolve() : fetch_example().then(function(plan) { example_plan = plan; }).catch(function() {}))
    .then(function() { app.mount('#floorplan-mount'); });
