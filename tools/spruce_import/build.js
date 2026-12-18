// Turn an imported floor plan into a full heatlossjs file and compare the result with
// the numbers in the Spruce report.
//
//   node build.js plan.json out.json
//
// plan.json holds { floorplan, spruce_reference }. The plan goes through the same
// floorplan_model.analyse() and calc.js calculate() as floorplan.html, so the saved
// file opens in both the floor plan editor and the table view.
var fs = require("fs");
var path = require("path");
var vm = require("vm");

var root = path.join(__dirname, "..", "..", "www");
var input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
var out = process.argv[3];

var M = require(path.join(root, "floorplan", "floorplan_model.js"));

// calc.js works on a global called config
// calc.js logs every room, keep that quiet
var ctx = { console: { log: function() {} }, Math: Math };
vm.createContext(ctx);
["heatlossjs/ecodan.js", "heatlossjs/ufh.js", "heatlossjs/calc.js"].forEach(function(f) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), ctx, { filename: f });
});

var plan = input.floorplan;
var a = M.analyse(plan);
a.warnings.forEach(function(w) { console.log("analyse warning: " + w); });

var cfg = M.clone(a.config);
ctx.config = cfg;
vm.runInContext("calculate()", ctx);

var ref = input.spruce_reference;
function pad(s, n) { s = String(s); while (s.length < n) s = s + " "; return s; }
function lpad(s, n) { s = String(s); while (s.length < n) s = " " + s; return s; }

console.log("\nRoom by room heat loss, heatlossjs vs Spruce report");
console.log(pad("room", 20) + lpad("area", 8) + lpad("report", 8) + lpad("W", 8) + lpad("report", 8) + lpad("diff", 7));
var total = 0;
Object.keys(cfg.rooms).forEach(function(name) {
    var r = cfg.rooms[name], s = ref.rooms[name] || {};
    total += r.heat;
    var diff = s.heat ? ((r.heat - s.heat) / s.heat * 100).toFixed(1) + "%" : "";
    console.log(pad(name, 20) + lpad(r.area.toFixed(2), 8) + lpad(s.area != null ? s.area.toFixed(1) : "", 8) +
        lpad(Math.round(r.heat), 8) + lpad(s.heat != null ? s.heat : "", 8) + lpad(diff, 7));
});
console.log(pad("Total", 36) + lpad(Math.round(cfg.house.heatloss), 8) + lpad(ref.total_heat_loss || "", 8) +
    lpad(ref.total_heat_loss ? ((cfg.house.heatloss - ref.total_heat_loss) / ref.total_heat_loss * 100).toFixed(1) + "%" : "", 7));

// Save the plain config (calculate() adds derived values, the editor saves the analysed config)
var save = M.clone(a.config);
save.floorplan = plan;
save.spruce_reference = ref;
fs.writeFileSync(out, JSON.stringify(save, null, 2));
console.log("\nWrote " + out);
