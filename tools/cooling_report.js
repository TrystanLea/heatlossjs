// Summer temperatures and cooling loads of a floor plan, as text. For trying the cooling mode before it has a page.
//
//   node tools/cooling_report.js house.json --at 52.5,-1.7 --year 2022      real weather, from Open-Meteo
//   node tools/cooling_report.js house.json --at 52.5,-1.7 --epw file.epw   weather from a file
//   --cool 25     hold every bedroom, living room, kitchen and study at this temperature, with no limit on the cooling
//   --checks wales   or england: TM59 and Approved Document O, as indications, with the settings in the plan
//
// --year sends the place, rounded to about 1 km, to open-meteo.com, which is free for non-commercial use only.
var fs = require('fs'), path = require('path'), vm = require('vm'), www = path.join(__dirname, "../www");
// loaded together as on the page, with one global each
var config = {};
["heatlossjs/ufh.js", "heatlossjs/calc.js", "floorplan/floorplan_model.js", "floorplan/auto_sizer.js", "floorplan/ufh_designer.js", "floorplan/wall_check.js", "floorplan/plan_file.js",
 "cooling/cooling_model.js", "cooling/cooling_gains.js", "cooling/cooling_plan.js", "cooling/cooling_weather.js", "cooling/cooling_checks.js"].forEach(function(f) { vm.runInThisContext(fs.readFileSync(path.join(www, f), "utf8"), { filename: f }); });

async function main() {
    var args = process.argv.slice(2), file = args[0];
    function option(name) { var i = args.indexOf("--"+name); return i<0 ? null : args[i+1]; }
    var at = (option("at") || "").split(",").map(Number);
    if (!file || at.length!==2 || !(option("year") || option("epw"))) throw new Error("Usage: node tools/cooling_report.js house.json --at lat,lon (--year 2022 | --epw file) [--cool 25] [--checks wales]");
    var plan = plan_file.read(JSON.parse(fs.readFileSync(file)));
    var weather = option("epw") ? cooling_weather.read_epw(fs.readFileSync(option("epw"), "utf8")) : await cooling_weather.fetch_year(at[0], at[1], option("year"));
    cooling_weather.check(weather).forEach(function(x) { console.log("Weather: "+x); });

    plan.cooling = Object.assign({}, plan.cooling);
    plan.cooling.site = Object.assign({}, plan.cooling.site, { lat: at[0], lon: at[1] });
    if (option("cool")) {
        plan.cooling.rooms = Object.assign({}, plan.cooling.rooms);
        plan.rooms.forEach(function(r) {
            var s = plan.cooling.rooms[r.id] || {};
            if (r.heated && ["bedroom", "living", "kitchen", "study"].indexOf(s.use || cooling_plan.guess_use(r.name))>=0) plan.cooling.rooms[r.id] = Object.assign({}, s, { cooled: true, setpoint: 1*option("cool") });
        });
    }
    var q = cooling_plan.read(plan, weather), input = q.input;
    var passive = cooling_model.run(Object.assign({}, input, { cooling: { units: [] } })), active = input.cooling.units.length ? cooling_model.run(input) : null;
    function when(p) { return new Date(p.time).toISOString().slice(0, 16).replace("T", " "); }
    function over(list, t) { return list.reduce(function(n, x) { return n+(x>t ? 1 : 0); }, 0); }

    console.log("\n"+(plan.project_name || file)+", "+weather.source+", "+new Date(weather.t0).getUTCFullYear()+". Times are UTC\n");
    console.log("NO ACTIVE COOLING".padEnd(26)+"Peak C  At                Hours over 26 C");
    passive.rooms.forEach(function(r) { console.log(q.names[r.id].slice(0, 24).padEnd(26)+r.peak.temperature.value.toFixed(1).padEnd(8)+when(r.peak.temperature).padEnd(18)+over(r.temperature, 26)); });
    if (active) {
        console.log("\nCOOLING LOAD".padEnd(27)+"Peak W  At                kWh in the year");
        active.rooms.forEach(function(r) { if (r.cooling_kwh>0) console.log(q.names[r.id].slice(0, 24).padEnd(26)+r.peak.cooling.value.toFixed(0).padEnd(8)+when(r.peak.cooling).padEnd(18)+r.cooling_kwh.toFixed(0)); });
        console.log("All rooms together".padEnd(26)+active.peak.cooling.value.toFixed(0).padEnd(8)+when(active.peak.cooling).padEnd(18)+active.totals.cooling.toFixed(0));
    }
    if (option("checks")) {
        var set = Object.assign({}, plan.cooling.checks, { nation: option("checks") }), sums = cooling_checks.areas(q, set)[set.nation];
        if (!sums) throw new Error("--checks is for wales or england");
        console.log("\n"+sums.title.toUpperCase()+(sums.exempt ? "\nMay not be needed, as windows open on opposite sides (Table 1.1)" : ""));
        sums.rows.forEach(function(r) { console.log(r.what.padEnd(50)+(r.value.toFixed(1)+" "+r.unit).padEnd(10)+(r.at_least ? "at least " : "at most ")+(r.limit.toFixed(1)+" "+r.unit).padEnd(10)+(r.ok ? "meets   " : "misses  ")+r.clause); });
        cooling_checks.cases(q, set).forEach(function(c) {
            var t = cooling_checks.test(c, cooling_model.run(c.input), q);
            console.log("\n"+t.title.toUpperCase()+": "+(t.ok ? "within limits" : "over limits"));
            t.rooms.forEach(function(r) { console.log(r.name.slice(0, 24).padEnd(26)+r.tests.map(function(x) { return x.what+" "+(x.unit==="%" ? x.value.toFixed(2)+"%" : x.value)+" (at most "+x.limit+")"+(x.ok ? "" : " OVER"); }).join(", ")); });
        });
        console.log("\n- "+cooling_checks.remarks(q, set).join("\n- "));
    }
    console.log("\nASSUMED, as the plan does not say");
    q.assumed.forEach(function(x) { console.log("- "+x.what+": "+x.value+(x.where.length ? " ("+(x.where.length>3 ? x.where.length+" places" : x.where.join("; "))+")" : "")); });
    if (q.notes.length) console.log("\nNOTES\n- "+q.notes.concat(passive.notes).join("\n- "));
    console.log("\nAn indication only. Humidity is not modelled. See docs/cooling-methodology.md");
}
main().catch(function(e) { console.error(e.message); process.exitCode = 1; });
