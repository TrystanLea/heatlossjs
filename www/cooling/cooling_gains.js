// =========================================
// Heat from people, lights and appliances, item by item
// =========================================
// Kept for each room as plan.cooling.rooms[id].items, a list of:
//   { kind, name, count, watts, kwh, share, time }
//     kind:  one of KINDS. All the rest is optional, and taken from there if left out
//     count: how many, for people and animals. watts: heat of each, felt while there and awake
//     kwh:   used in a day, averaged over the year. share: how much of it stays in the room as heat that is felt.
//            The rest goes down the drain, into steam, or out with the air of a cooker hood
//     time:  one of TIMES, or hours as [[from, to, weight], ...]. The weight, 1 if left out, is the share of those hours that people
//            are there. For things, it shares out the day's kWh. Where hours overlap, weights add up
//
//   cooling_gains.read(items) returns { gains, mean, people, at_home, electricity, rows: [{ item, name, mean }] }
//     gains: W for each hour of the day, for cooling_model.js. Twelve such lists, one for each month, if there are lights
//     mean: W over the year, and people: that of it from people and animals. at_home: people there in each hour, animals left out
//     electricity: kWh a day, to set beside a meter
//   cooling_gains.typical(use, people) returns items to start from, for a use of room in cooling_plan.js
var cooling_gains = (function() {

    // People: 75 W felt from an adult awake and 70% of it asleep, as TM59. A child is taken as three quarters of that. Animals: from
    // their usual food energy. The kWh are estimates for a family's efficient appliances, not measurements: use meter readings if there are any
    var ASLEEP = 0.7;
    var KINDS = {
        adult:      { name: "Adult", watts: 75, time: "evening", person: true },
        child:      { name: "Child", watts: 56, time: "evening", person: true },
        cat:        { name: "Cat", watts: 10, time: "always" },
        dog:        { name: "Dog", watts: 25, time: "always" },
        lights:     { name: "Lights", kwh: 0.1, share: 1, time: "dark", seasonal: true },
        fridge:     { name: "Fridge freezer", kwh: 0.6, share: 1, time: "always" },
        cooker:     { name: "Cooker and oven", kwh: 0.9, share: 0.7, time: "meals" },
        microwave:  { name: "Microwave", kwh: 0.1, share: 0.8, time: "meals" },
        kettle:     { name: "Kettle", kwh: 0.3, share: 0.5, time: "day" },
        toaster:    { name: "Toaster", kwh: 0.05, share: 0.9, time: "morning" },
        dishwasher: { name: "Dishwasher", kwh: 0.7, share: 0.6, time: "evening" },
        washer:     { name: "Washing machine", kwh: 0.4, share: 0.4, time: "work" },
        dryer:      { name: "Tumble dryer, heat pump", kwh: 0.5, share: 0.9, time: "work" },
        tv:         { name: "Television", kwh: 0.35, share: 1, time: "evening" },
        hifi:       { name: "Hi-fi", kwh: 0.1, share: 1, time: "evening" },
        computer:   { name: "Laptop and display", kwh: 0.3, share: 1, time: "work" },
        charger:    { name: "Phones and chargers", kwh: 0.03, share: 1, time: "night" },
        router:     { name: "Router", kwh: 0.2, share: 1, time: "always" },
        cylinder:   { name: "Hot water cylinder", kwh: 1.5, share: 1, time: "always", heat: true },
        controls:   { name: "Heat pump controls", kwh: 0.2, share: 1, time: "always" },
        // only what its case gives off: heat of the fans is in the air it supplies, and so in its rated heat recovery
        mvhr:       { name: "Ventilation unit", kwh: 0.7, share: 0.3, time: "always" },
        other:      { name: "Other", kwh: 0.1, share: 1, time: "always" }
    };
    var TIMES = {
        always:  { name: "All day and night", hours: [[0, 24]] },
        day:     { name: "By day, 7:00 to 22:00", hours: [[7, 22]] },
        morning: { name: "Breakfast", hours: [[7, 9]] },
        meals:   { name: "Meals, mostly evening", hours: [[7, 9, 0.25], [12, 13, 0.5], [17, 19, 1]] },
        work:    { name: "Working hours", hours: [[9, 12], [13, 17]] },
        evening: { name: "Evening, 18:00 to 22:00", hours: [[18, 22]] },
        dark:    { name: "Morning and evening", hours: [[6, 8, 0.6], [17, 23]] },
        night:   { name: "Night, 22:00 to 7:00", hours: [[22, 7]], asleep: true },
        early:   { name: "Night, 20:00 to 7:00", hours: [[20, 7]], asleep: true }
    };
    // Share of the year's average that lights use in each month, as SAP 2012 (L10)
    var LIGHT = [];
    for (var m=1; m<=12; m++) LIGHT.push(1+0.5*Math.cos(2*Math.PI*(m-0.2)/12));

    function first() { for (var i=0; i<arguments.length; i++) if (arguments[i]!==undefined && arguments[i]!==null && arguments[i]!=="") return arguments[i]; }
    function between(h, a, z) { return a<z ? h>=a && h<z : h>=a || h<z; }
    function sum(list) { return list.reduce(function(a, x) { return a+x; }, 0); }

    // An item with all that it leaves out
    function whole(item) {
        var k = KINDS[item.kind] || KINDS.other, out = { kind: KINDS[item.kind] ? item.kind : "other", name: first(item.name, k.name), time: first(item.time, k.time), living: k.watts!==undefined, person: !!k.person, seasonal: !!k.seasonal, heat: !!k.heat };
        if (out.living) { out.count = Math.max(0, 1*first(item.count, 1) || 0); out.watts = Math.max(0, 1*first(item.watts, k.watts) || 0); }
        else { out.kwh = Math.max(0, 1*first(item.kwh, k.kwh) || 0); out.share = Math.min(1, Math.max(0, 1*first(item.share, k.share) || 0)); }
        return out;
    }
    // Weight of each hour of the day
    function weights(time) {
        var hours = Array.isArray(time) ? time : (TIMES[time] || TIMES.always).hours, list = [];
        for (var h=0; h<24; h++) list.push(sum(hours.map(function(q) { return between(h, 1*q[0], 1*q[1]) ? Math.max(0, 1*first(q[2], 1) || 0) : 0; })));
        return list;
    }

    function read(items) {
        var steady = new Array(24).fill(0), lights = new Array(24).fill(0), out = { mean: 0, people: 0, at_home: new Array(24).fill(0), electricity: 0, rows: [] }, lit = false;
        (items || []).forEach(function(item) {
            var q = whole(item), w = weights(q.time), all = sum(w), watts;
            if (q.living) {
                var rest = (TIMES[q.time] || {}).asleep ? ASLEEP : 1;
                watts = w.map(function(x, h) { if (q.person) out.at_home[h] += q.count*x; return q.count*q.watts*x*rest; });
            } else {
                watts = w.map(function(x) { return all>0 ? q.kwh*1000*q.share*x/all : 0; });
                if (!q.heat) out.electricity += q.kwh;
            }
            var mean = sum(watts)/24;
            if (q.seasonal) lit = true;
            watts.forEach(function(x, h) { (q.seasonal ? lights : steady)[h] += x; });
            out.mean += mean;
            if (q.living) out.people += mean;
            out.rows.push({ item: q, name: q.name, mean: mean });
        });
        out.gains = lit ? LIGHT.map(function(s) { return steady.map(function(x, h) { return x+s*lights[h]; }); }) : steady;
        return out;
    }

    // Mean W of gains in any form that cooling_model.js takes
    function mean(gains) { return Array.isArray(gains) ? sum(gains.map(mean))/gains.length : 1*gains || 0; }

    var START = {
        kitchen: ["fridge", "cooker", "microwave", "kettle", "toaster", "dishwasher", "lights"],
        living: ["tv", "router", "lights"], study: ["computer", "lights"], bathroom: ["lights"], circulation: ["lights"],
        utility: ["cylinder", "controls", "washer", "lights"], bedroom: ["charger", "lights"], other: ["lights"]
    };
    function typical(use, people) {
        var list = (START[use] || START.other).map(function(k) { return { kind: k }; });
        if (use==="bedroom" && people>0) list.unshift({ kind: "adult", count: people, time: "night" });
        if (use==="kitchen") list.unshift({ kind: "adult", count: 1, time: "meals" });
        if (use==="living") list.unshift({ kind: "adult", count: 2, time: "evening" });
        if (use==="study") list.unshift({ kind: "adult", count: 1, time: "work" });
        return list;
    }

    return { read: read, whole: whole, mean: mean, typical: typical, KINDS: KINDS, TIMES: TIMES };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_gains;
