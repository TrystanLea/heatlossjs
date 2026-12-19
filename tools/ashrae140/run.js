// Runs www/cooling/cooling_model.js on the test building of ASHRAE Standard 140 (BESTEST, 2020 edition) and sets
// the results beside those of six established programs. See docs/cooling-methodology.md for what they mean.
//
//   node tools/ashrae140/run.js [--spread] [--accept] [--json results.json] [case ...]
//
// A box of 8 x 6 x 2.7 m in Denver, with 12 m2 of plain double glazing in most cases. The building, its gains, air
// changes and thermostats are the standard's. The sun, sky, surface films, and the way sun is shared out indoors
// and lost back through the glass, are the model's own. --spread shares it out by the standard's table instead.
//
// The weather file and the programs' results are downloaded from BESTEST-GSR on the first run and kept in data/,
// which git ignores: they have their own licence (github.com/NatLabRockies/BESTEST-GSR).
//
// Ends with an error if any result has moved from expected.json, the last ones accepted. --accept saves new ones.
var fs = require('fs'), path = require('path');
var cooling_model = require('../../www/cooling/cooling_model.js'), reference = require('./reference.js');

var SOURCE = "https://raw.githubusercontent.com/NatLabRockies/BESTEST-GSR/HEAD/";
var FILES = { "725650TYCST.epw": "shared_resources/725650TYCST.epw", "RESULTS5-2A.xlsx": "results/RESULTS5-2A.xlsx" };
var DATA = path.join(__dirname, "data"), EXPECTED = path.join(__dirname, "expected.json");
var SIDES = { N: 0, E: 90, S: 180, W: 270 };

async function download() {
    fs.mkdirSync(DATA, { recursive: true });
    for (var name in FILES) {
        var file = path.join(DATA, name);
        if (fs.existsSync(file)) continue;
        console.log("Downloading "+name);
        var r = await fetch(SOURCE+FILES[name]);
        if (!r.ok) throw new Error("Could not download "+name+": "+r.status);
        fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    }
}

// ---------------------------------------------------------------------
// Weather, in local standard time. The longitude is taken from the time zone's own, so that the model's UTC is local
// ---------------------------------------------------------------------
function read_weather() {
    var rows = fs.readFileSync(path.join(DATA, "725650TYCST.epw"), "utf8").trim().split("\n").slice(8).map(function(l) { return l.split(","); });
    if (rows.length!==8760) throw new Error(rows.length+" hours in the weather file");
    function column(i) { return rows.map(function(r) { return 1*r[i]; }); }
    function stamped_after(list) { return list.map(function(x, i) { return list[(i+list.length-1)%list.length]; }); }   // what is stamped 1am is read at 1am
    return {
        t0: Date.UTC(2018, 0, 1), T: stamped_after(column(6)), dew: stamped_after(column(7)), from: stamped_after(column(20)), wind: stamped_after(column(21)),
        cloud: stamped_after(column(23)).map(function(x) { return x*10; }), normal: column(14), diffuse: column(15)
    };
}
var SITE = { lat: 39.83, lon: -104.65+105, ground_reflectance: 0.2, clock: "fixed" };

// ---------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------

// The standard's solar heat gain by each 10 degrees of the sun's angle, and transmittance, as shares of that square on
var SHGC = [0.769, 0.768, 0.766, 0.761, 0.748, 0.718, 0.651, 0.509, 0.267, 0], PASSES = [0.703, 0.702, 0.699, 0.692, 0.678, 0.646, 0.577, 0.438, 0.208, 0];
function by_cosine(t) {
    var out = [];
    for (var i=0; i<=10; i++) { var d = Math.acos(i/10)*18/Math.PI, k = Math.min(8, Math.floor(d)); out.push((t[k] + (t[k+1]-t[k])*(d-k))/t[0]); }
    return out;
}
var GLAZING = { by_angle: by_cosine(SHGC), diffuse: 0.670/0.769, dirt: 1 }, CLEAR = { by_angle: by_cosine(PASSES), diffuse: 0.601/0.703, dirt: 1 };
var G = 0.769, U = 2.10;

function layer(d, k, density, heat) { return { d: d, k: k, c: density*heat/1000 }; }
var siding = layer(0.009, 0.14, 530, 900), deck = layer(0.019, 0.14, 530, 900), board = layer(0.01, 0.16, 950, 840);
var WALL = {
    light: [layer(0.012, 0.16, 950, 840), layer(0.066, 0.04, 12, 840), siding], heavy: [layer(0.1, 0.51, 1400, 1000), layer(0.0615, 0.04, 10, 1400), siding],
    light_thick: [layer(0.012, 0.16, 950, 840), layer(0.25, 0.04, 10, 1400), siding], heavy_thick: [layer(0.1, 0.51, 1400, 1000), layer(0.2452, 0.04, 10, 1400), siding]
};
var ROOF = { normal: [board, layer(0.1118, 0.04, 12, 840), deck], thick: [board, layer(0.4, 0.04, 12, 840), deck] };
var FLOOR = { light: [layer(0.025, 0.14, 650, 1200), layer(1.003, 0.04, 0, 0)], heavy: [layer(0.08, 1.13, 1400, 1000), layer(1.007, 0.04, 0, 0)] };

function element(type, a, b, area, layers, side) {
    return { type: type, a: a, b: b, area: area, layers: layers, azimuth: side ? SIDES[side] : 0, tilt: type==="wall" ? 90 : 0 };
}
// Two panes of 3 x 2 m to the south, or one on each of east and west. Shades reach 1 m out, half a metre above the glass:
// over the whole south wall, or over the window and half a metre past it, with fins at its sides from the ground to the roof
function windows_on(room, side, shaded) {
    function pane(id, left, right) {
        var w = { id: id, room: room, azimuth: SIDES[side], width: 3, height: 2, area: 6, glass: 6, u: U, g: G, shading: {} };
        if (shaded) w.shading.overhang = { depth: 1, above: 0.5, left: left, right: right };
        if (shaded && side!=="S") w.shading.left_fin = w.shading.right_fin = { depth: 1, gap: 0, above: 0.5, below: 0.5 };
        return w;
    }
    return side==="S" ? [pane("S1", 0.5, 4.5), pane("S2", 4.5, 0.5)] : [pane(side, 0.5, 0.5)];
}
function zone(id, area, more) { return Object.assign({ id: id, area: area, volume: area*2.7*0.829 }, more); }     // thinner air at 1650 m, by way of the volume

function box(o) {
    var kind = (o.heavy ? "heavy" : "light"), wall = WALL[kind+(o.thick ? "_thick" : "")], sides = o.east_west ? ["E", "W"] : ["S"];
    var windows = [].concat.apply([], sides.map(function(s) { return windows_on("zone", s, o.shaded); }));
    function glazed(s) { return windows.reduce(function(a, w) { return a + (w.azimuth===SIDES[s] ? w.area : 0); }, 0); }
    return {
        rooms: [zone("zone", 48)], windows: windows,
        elements: ["N", "S", "E", "W"].map(function(s) { return element("wall", "zone", "air", (s==="N" || s==="S" ? 21.6 : 16.2)-glazed(s), wall, s); })
            .concat(element("roof", "zone", "air", 48, ROOF[o.thick ? "thick" : "normal"]), element("floor", "zone", "below", 48, FLOOR[kind]))
    };
}
function sunspace() {
    function sides(room, area, wall) { return ["E", "W"].map(function(s) { return element("wall", room, "air", area, wall, s); }); }
    return {
        rooms: [zone("zone", 48), zone("sun", 16, { heated: false })], windows: windows_on("sun", "S"),
        elements: [element("wall", "zone", "air", 21.6, WALL.light, "N")].concat(sides("zone", 16.2, WALL.light),
            element("roof", "zone", "air", 48, ROOF.normal), element("floor", "zone", "below", 48, FLOOR.light),
            element("wall", "sun", "air", 9.6, WALL.heavy, "S"), sides("sun", 5.4, WALL.heavy),
            element("roof", "sun", "air", 16, ROOF.normal), element("floor", "sun", "below", 16, FLOOR.heavy),
            element("inside wall", "zone", "sun", 21.6, [layer(0.2, 0.51, 1400, 1000)]))
    };
}

// ---------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------
// 10 C from 11pm to 7am, then up by an even slope to 20 C at 8am: the setting at the end of each ten minutes
var SETBACK = [];
for (var i=1; i<=144; i++) SETBACK.push(i<=42 || i>138 ? 10 : i<48 ? 10+(i-42)*10/6 : 20);
var NIGHT_FAN = [];
for (i=0; i<24; i++) NIGHT_FAN.push(i>=18 || i<7 ? 0.5+13.12 : 0.5);

var CASES = {};
[["00", {}], ["10", { shaded: true }], ["20", { east_west: true }], ["30", { east_west: true, shaded: true }], ["40", { heat: SETBACK }], ["50", { heat: null, fan: true }],
 ["80", { thick: true }], ["85", { cool: 20 }], ["95", { thick: true, cool: 20 }], ["00FF", { float: true }], ["50FF", { float: true, fan: true }], ["80FF", { float: true, thick: true }]
].forEach(function(c) { CASES["6"+c[0]] = c[1]; CASES["9"+c[0]] = Object.assign({ heavy: true }, c[1]); });
CASES["960"] = { sunspace: true };

function input_for(o, weather, spread) {
    var input = o.sunspace ? sunspace() : box(o);
    input.rooms[0].gains = 200;
    input.rooms.forEach(function(r) { r.infiltration = o.fan ? NIGHT_FAN : 0.5; });
    input.site = SITE;
    input.weather = weather;
    input.glazing = GLAZING;
    input.heating = o.float || o.heat===null ? null : { setpoint: o.heat || 20, below: 999 };
    input.cooling = { units: o.float ? [] : [{ room: "zone", setpoint: o.cool || 27 }], sensible: 1, eer: 1, fan: 0, blocked_hours: o.fan ? [18, 7] : null };
    input.options = { radiant_gains: 0.6, furniture: 0, furniture_sun: 0, finish: 0.6, soak_wall: 0.6, soak_roof: 0.6, exposed: 1, surroundings: 0 };
    if (spread) Object.assign(input.options, { floor_sun: 0.642/0.965, sun_lost: 0.035 });
    return input;
}

function run_case(o, weather, spread) {
    var r = cooling_model.run(input_for(o, weather, spread));
    if (Math.abs(r.totals.unaccounted)>1) throw new Error(r.totals.unaccounted+" kWh unaccounted for");
    function span(T) { return { max: Math.max.apply(null, T), min: Math.min.apply(null, T), mean: T.reduce(function(a, x) { return a+x; }, 0)/T.length }; }
    if (o.float) return span(r.rooms[0].air);
    var out = { heating: r.totals.heating/1000, cooling: r.totals.cooling/1000, peak_heating: r.peak.heating.value/1000, peak_cooling: r.peak.cooling.value/1000 };
    if (o.sunspace) Object.assign(out, span(r.rooms[1].air));
    return out;
}

// The sun by itself: on each side of the box, and through clear glass, kWh/m2 a year
function sun_results(weather) {
    var out = {}, path_ = cooling_model.sun_path(SITE), set = cooling_model.settings_for({ site: SITE, options: { surroundings: 0 } });
    function yearly(list) { return list.reduce(function(a, x) { return a+x; }, 0)/cooling_model.STEPS/1000; }
    [false, true].forEach(function(shaded) {
        var views = {}, slopes = { H: [0, 0], N: [0, 90], E: [90, 90], S: [180, 90], W: [270, 90] };
        ["S", "W"].forEach(function(s) {
            windows_on("zone", s, shaded).forEach(function(w) {
                w.g = 0.703;
                views[w.id] = { win: w, shading: cooling_model.shading_from_shape(w, w.shading, set.site, set.options, path_) };
            });
        });
        var w = cooling_model.outdoors({ weather: weather }, set.site, CLEAR, views, slopes, path_);
        if (!shaded) for (var k in slopes) out["sun "+k] = { on: yearly(w.slopes[k]) };
        out["sun S"+(shaded ? " shaded" : "")] = Object.assign(out["sun S"+(shaded ? " shaded" : "")] || {}, { through: (yearly(w.sun.S1)+yearly(w.sun.S2))/2 });
        out["sun W"+(shaded ? " shaded" : "")] = Object.assign(out["sun W"+(shaded ? " shaded" : "")] || {}, { through: yearly(w.sun.W) });
    });
    return out;
}

// ---------------------------------------------------------------------
async function main() {
    var args = process.argv.slice(2), spread = args.indexOf("--spread")>=0, at = args.indexOf("--json"), json = at>=0 ? args.splice(at, 2)[1] : null;
    var only = args.filter(function(a) { return a.slice(0, 2)!=="--"; });
    only.forEach(function(k) { if (!CASES[k]) throw new Error("No case "+k+". There are: "+Object.keys(CASES).sort().join(" ")); });
    await download();
    var weather = read_weather(), programs = reference.read(path.join(DATA, "RESULTS5-2A.xlsx")), got = only.length ? {} : sun_results(weather);
    (only.length ? only : Object.keys(CASES).sort(function(a, b) { return a.length-b.length || (a<b ? -1 : 1); })).forEach(function(k) { got[k] = run_case(CASES[k], weather, spread); });

    console.log("\nCase            Result             Here   Six programs             From their average");
    var tally = {};
    for (var k in got) for (var what in got[k]) {
        var x = got[k][what], ref = programs[k] && programs[k][what], degrees = what==="max" || what==="min" || what==="mean";
        if (!ref) throw new Error("No reference result for "+k+" "+what);
        var place = x<ref.min ? "below" : x>ref.max ? "above" : "within", t = tally[what] = tally[what] || { within: 0, below: 0, above: 0 };
        t[place]++;
        var by = degrees ? (x-ref.mean).toFixed(1)+" K" : ref.mean ? (100*(x/ref.mean-1)).toFixed(0)+"%" : "";
        console.log(k.padEnd(15), what.padEnd(13), x.toFixed(2).padStart(9), "  "+(ref.min.toFixed(2)+" to "+ref.max.toFixed(2)).padEnd(20), place.padEnd(7), by.padStart(6));
    }
    console.log("");
    for (what in tally) console.log(what.padEnd(13)+" "+tally[what].within+" within, "+tally[what].below+" below, "+tally[what].above+" above");
    if (json) fs.writeFileSync(json, JSON.stringify(got, null, 1));

    // ---- against the results last accepted
    if (spread) return;
    if (args.indexOf("--accept")>=0 && !only.length) { fs.writeFileSync(EXPECTED, JSON.stringify(got, function(k, v) { return typeof v==="number" ? Math.round(v*1e4)/1e4 : v; }, 1)+"\n"); console.log("\nSaved as expected.json"); return; }
    var expected = JSON.parse(fs.readFileSync(EXPECTED)), moved = [];
    for (k in got) for (what in got[k]) if (!(Math.abs(got[k][what]-expected[k][what])<=0.0005+0.0005*Math.abs(expected[k][what]))) moved.push(k+" "+what+": "+got[k][what].toFixed(4)+", was "+expected[k][what]);
    if (moved.length) { console.log("\nMoved since expected.json was saved. Find out why, then use --accept:\n  "+moved.join("\n  ")); process.exitCode = 1; }
    else console.log("\nAs in expected.json");
}
main().catch(function(e) { console.error(e.message); process.exitCode = 1; });
