// =========================================
// Similar systems on heatpumpmonitor.org
// =========================================
// Compares the design with what monitored systems were measured to need: heat demand and flow
// temperature at design conditions and emitter capacity, from their Measurements card, rather
// than the design values on their forms.
//
// Two stages: the list has most values but only the coldest days' flow temperature, so the
// nearest SHORTLIST by those are ranked again with each one's inferred design flow temperature
// and emitter capacity.
var similar_systems = (function() {

    var URL = "floorplan/similar_systems.php";
    var SHORTLIST = 40, RESULTS = 10;

    // tol: the difference that counts as one step apart, ln: as a ratio. weight: importance
    var CRITERIA = [
        { key: "heat_kw",         tol: 0.20, weight: 2,   ln: true },  // heat demand at design, kW
        { key: "flowT",           tol: 2.0,  weight: 3 },              // flow temperature at design, C
        { key: "emitter_kw50",    tol: 0.30, weight: 1,   ln: true },  // emitter capacity at dT50, kW
        { key: "space_kwh",       tol: 0.30, weight: 1,   ln: true },  // annual space heating, kWh
        { key: "design_outsideT", tol: 2.0,  weight: 0.5 },            // design outside temperature, C
        { key: "floor_area",      tol: 0.35, weight: 0.5, ln: true },  // m2
        { key: "hp_kw",           tol: 0.30, weight: 0.5, ln: true }   // heat pump size, kW
    ];
    var MISSING = 1.5;   // steps apart assumed where the system has no value

    // Weighted distance in steps, over the criteria the design has. null: not comparable
    function distance(target, s) {
        if (!(s.heat_kw>0) || !(s.flowT>0)) return null;
        var sum = 0, weights = 0;
        CRITERIA.forEach(function(c) {
            var a = target[c.key], b = s[c.key];
            if (a===null || a===undefined || (c.ln && !(a>0))) return;
            var d = MISSING;
            if (b!==null && b!==undefined) d = (c.ln ? Math.log(b/a) : b-a) / c.tol;
            sum += c.weight*d*d;
            weights += c.weight;
        });
        return weights>0 ? Math.sqrt(sum/weights) : null;
    }

    function nearest(target, systems, n) {
        return systems.map(function(s) {
            return Object.assign({}, s, { distance: distance(target, s) });
        }).filter(function(s) {
            return s.distance!==null;
        }).sort(function(a, b) { return a.distance-b.distance; }).slice(0, n);
    }

    // The design in the same terms, from a calculated config
    function target(cfg) {
        var house = cfg.house, area = 0, sum = 0;
        for (var z in cfg.rooms) {
            area += cfg.rooms[z].area;
            sum += cfg.rooms[z].area*cfg.rooms[z].temperature;
        }
        var dT = cfg.heating_MWT - (area>0 ? sum/area : 20);
        return {
            heat_kw: house.building_heatloss*0.001,
            flowT: cfg.heatpump_flow_temperature,
            emitter_kw50: dT>0 && house.total_heat_output>0 ? house.total_heat_output*0.001 / Math.pow(dT/50, 1.3) : null,
            space_kwh: house.kwh,
            design_outsideT: 1*cfg.T.external,
            floor_area: house.total_area,
            hp_kw: house.scop ? house.scop.kw : null
        };
    }

    function shortlist(t, list) {
        return nearest(t, list.map(function(s) { return Object.assign({}, s, { flowT: s.flowT_coldest }); }), SHORTLIST);
    }

    // Rank the shortlist with the per system measurements
    function rank(t, list, details) {
        return nearest(t, list.map(function(s) {
            var d = details[s.id] || {};
            return Object.assign({}, s, { flowT: d.flowT, emitter_kw50: d.emitter_kw50 });
        }), RESULTS).map(function(s, i) { return Object.assign(s, { match: i+1 }); });
    }

    function median(v) {
        v = v.slice().sort(function(a, b) { return a-b; });
        var m = v.length>>1;
        return v.length%2 ? v[m] : (v[m-1]+v[m])/2;
    }

    function get(url) {
        return fetch(url).then(function(r) {
            return r.json().catch(function() {
                throw new Error("The server could not run the search (status "+r.status+")");
            }).then(function(data) {
                if (!r.ok) throw new Error(data.error || "Request failed");
                return data;
            });
        });
    }

    // Promise of { target, systems, median_spf, count }. arotherm: only the Vaillant aroTHERM plus
    function find(cfg, arotherm) {
        var t = target(cfg);
        return get(URL).then(function(list) {
            if (arotherm) list = list.filter(function(s) { return s.make=="Vaillant" && s.model=="Arotherm+"; });
            var near = shortlist(t, list);
            return get(URL+"?ids="+near.map(function(s) { return s.id; }).join(",")).then(function(details) {
                var systems = rank(t, near, details);
                if (!systems.length) throw new Error("No comparable systems found");
                return { target: t, systems: systems, count: list.length,
                         median_spf: median(systems.map(function(s) { return s.spf; })) };
            });
        });
    }

    return { find: find, target: target, shortlist: shortlist, rank: rank, median: median, CRITERIA: CRITERIA };
})();

if (typeof module!=='undefined') module.exports = similar_systems;
