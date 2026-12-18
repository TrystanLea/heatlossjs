// =========================================
// Underfloor heating: pipes in a concrete slab or screed
// =========================================
// Steady two-dimensional conduction for a row of pipes in a slab, with a floor covering above and
// insulation below. This is the problem that a finite difference grid can solve, but as a series
// solution, so that it is quick enough to use in every calculation. The result is three thermal resistances
// (m2K/W) that meet at a point: to the water, up to the room and down to below the insulation.
//
// An item in room.ufh. All but area can be left out, for the defaults below:
//   area               m2, heated floor area
//   flooring           m2K/W, resistance of the floor covering
//   spacing            mm, between pipe centres
//   pipe_diameter      mm, outside
//   slab               mm, thickness of the concrete or screed
//   pipe_height        mm, from the bottom of the slab to the bottom of the pipe: 0 is on the insulation
//   slab_conductivity  W/mK
//   insulation         m2K/W, resistance of the insulation under the slab

var UFH_DEFAULTS = { flooring: 0, spacing: 150, pipe_diameter: 16, slab: 65, pipe_height: 0, slab_conductivity: 1.2, insulation: 5 };

var UFH_PIPE_WALL = 2;              // mm
var UFH_PIPE_CONDUCTIVITY = 0.4;    // W/mK, PEX or PE-RT
var UFH_FLOOR_FILM = 10.8;          // W/m2K, floor to room, convection and radiation (EN 1264)
var UFH_UNDER_FILM = 6;             // W/m2K, under the insulation
var UFH_TERMS = 150;

// The item with defaults for what is missing, and values that can't be built brought into range
function ufh_build_up(ufh) {
    var b = {};
    for (var k in UFH_DEFAULTS) {
        var v = ufh[k];
        b[k] = v===undefined || v===null || v==="" || !isFinite(v) || v<0 ? UFH_DEFAULTS[k] : 1*v;
    }
    b.pipe_diameter = Math.min(Math.max(b.pipe_diameter, 8), 40);
    b.spacing = Math.min(Math.max(b.spacing, 2*b.pipe_diameter, 50), 600);
    b.slab = Math.max(b.slab, b.pipe_diameter+10);
    b.pipe_height = Math.min(b.pipe_height, b.slab-b.pipe_diameter-5);
    b.slab_conductivity = Math.max(b.slab_conductivity, 0.1);
    return b;
}

// How much of a temperature pattern that repeats every 2 pi / beta is reflected by the top and bottom
// of the slab. The covering is taken as a resistance, without sideways conduction in it
function ufh_reflections(m, s) {
    var beta = 2*Math.PI*m/s.spacing;
    var top = s.k*beta*s.over, bottom = s.k*beta*s.under;
    return { beta: beta, top: (top-1)/(top+1), bottom: (bottom-1)/(bottom+1) };
}

// Sum of the reflections at height y for a pipe at height y0, for one term
function ufh_reflected(r, s, y) {
    var both = r.top*r.bottom;
    return (r.top*Math.exp(-r.beta*(2*s.height-y-s.y0)) + r.bottom*Math.exp(-r.beta*(y+s.y0)) +
        both*(Math.exp(-r.beta*(2*s.height-y+s.y0)) + Math.exp(-r.beta*(2*s.height+y-s.y0)))) / (1-both*Math.exp(-2*r.beta*s.height));
}

var ufh_cache = {}, ufh_cache_size = 0;

// { water, up, down }: the three resistances. K: output to the room in W/m2 for each K between the mean
// water and the room, down_K: the same for the extra heat lost down, with s the slab in metres
function ufh_resistances(ufh) {
    var b = ufh_build_up(ufh), key = "";
    for (var i in b) key += b[i]+" ";
    if (ufh_cache[key]) return ufh_cache[key];

    var s = {
        spacing: b.spacing*0.001, height: b.slab*0.001, k: b.slab_conductivity, radius: b.pipe_diameter*0.0005,
        over: b.flooring + 1/UFH_FLOOR_FILM, under: b.insulation + 1/UFH_UNDER_FILM
    };
    s.y0 = b.pipe_height*0.001 + s.radius;

    // From the pipe into the slab: the crowding of the heat flow around it, then its reflections
    var sum = -Math.log(2*Math.PI*s.radius/s.spacing);
    for (var m=1; m<=UFH_TERMS; m++) sum += ufh_reflected(ufh_reflections(m, s), s, s.y0) / m;
    var wall = Math.log(s.radius/(s.radius-UFH_PIPE_WALL*0.001)) / (2*Math.PI*UFH_PIPE_CONDUCTIVITY);

    var r = {
        build_up: b, slab: s,
        water: s.spacing * (wall + sum/(2*Math.PI*s.k)),
        up: (s.height-s.y0)/s.k + s.over,
        down: s.y0/s.k + s.under
    };
    var node = (1/r.water) / (1/r.water + 1/r.up + 1/r.down);
    r.K = node/r.up;
    r.down_K = node/r.down;

    if (ufh_cache_size>=500) { ufh_cache = {}; ufh_cache_size = 0; }
    ufh_cache[key] = r;
    ufh_cache_size++;
    return r;
}

// Output (W) at a mean water and room temperature. The heat loss of the room already has the loss
// through its floor at room temperature, so this is the output with that temperature below the slab as well
function ufh_heat(ufh, MWT, room_temperature) {
    return Math.max(ufh_resistances(ufh).K * (MWT - room_temperature), 0) * (1*ufh.area || 0);
}

// Heat flows (W/m2) and floor surface temperatures with a given temperature below the insulation
function ufh_state(ufh, MWT, room_temperature, below) {
    var r = ufh_resistances(ufh), s = r.slab;
    var node = (MWT/r.water + room_temperature/r.up + below/r.down) / (1/r.water + 1/r.up + 1/r.down);
    var state = { resistances: r, node: node, up: (node-room_temperature)/r.up, down: (node-below)/r.down };
    state.per_metre = (state.up+state.down)*s.spacing;
    function surface(x) {
        var at_top = ufh_temperature(state, room_temperature, x, s.height);
        return room_temperature + (at_top-room_temperature)/(UFH_FLOOR_FILM*s.over);
    }
    state.surface = room_temperature + state.up/UFH_FLOOR_FILM;
    state.surface_max = surface(0);
    state.surface_min = surface(s.spacing/2);
    return state;
}

// Temperature in the slab, x from a pipe centre and y from the bottom, in metres
function ufh_temperature(state, room_temperature, x, y) {
    var s = state.resistances.slab;
    // average over the width at this height
    var t = state.node - (y>s.y0 ? state.up : state.down) * Math.abs(y-s.y0)/s.k;
    // the row of pipes, without the straight part that is in the average
    var a = 2*Math.PI/s.spacing, d = Math.exp(-a*Math.abs(y-s.y0));
    var sum = -0.5*Math.log(Math.max(1 - 2*d*Math.cos(a*x) + d*d, 1e-12));
    for (var m=1; m<=UFH_TERMS; m++) {
        var r = ufh_reflections(m, s);
        sum += ufh_reflected(r, s, y)/m * Math.cos(r.beta*x);
        if (Math.exp(-r.beta*(y+s.y0)) + Math.exp(-r.beta*(2*s.height-y-s.y0))<1e-7) break;
    }
    return t + state.per_metre*sum/(2*Math.PI*s.k);
}
