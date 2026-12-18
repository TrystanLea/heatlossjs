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
//
// The data is public and read straight from heatpumpmonitor.org by the browser. Nothing about the
// design is sent: the matching is done here.
var similar_systems = (function() {

    var HPMON = "https://heatpumpmonitor.org/";
    var SHORTLIST = 40, RESULTS = 10;
    var MIN_DAYS = 330;
    var TIMEOUT = 20000;           // ms, per request
    var PARALLEL = 6;              // system details requested at the same time
    var CACHE_TIME = 12*3600000;   // ms, the stats and measurements are updated nightly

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

    // A numeric value, or null
    function number(row, key) {
        var v = row ? row[key] : null;
        if (typeof v=="string" && v.trim()!=="") v = Number(v);
        return typeof v=="number" && isFinite(v) ? v : null;
    }
    // As number, with the 0 of an empty form field as null
    function positive(row, key) {
        var v = number(row, key);
        return v>0 ? v : null;
    }

    // The standard filter of the heatpumpmonitor.org performance analysis: public, MID metered,
    // a year of data, air source, H4 boundary (all pumps and controls included), no cooling, and
    // no data flag
    function comparable(s, st) {
        return number(s, "mid_metering")===1
            && number(st, "combined_data_length") >= MIN_DAYS*86400
            && number(st, "combined_cop") > 0
            && s.hp_type=="Air Source"
            && number(s, "metering_boundary_code")===4
            && Math.abs(number(st, "cooling_heat_kwh")) < 1
            && !number(s, "data_flag");
    }

    // The comparable systems, from the public list, last 365 days' stats and Measurements cards
    function combine(systems, stats, measurements) {
        var list = [];
        systems.forEach(function(s) {
            var st = stats[s.id], m = measurements[s.id];
            if (!st || !m || !comparable(s, st)) return;
            var space = positive(st, "space_heat_kwh");
            list.push({
                id: Number(s.id),
                location: s.location,
                make: s.hp_manufacturer,
                model: s.hp_model,
                hp_kw: positive(s, "hp_output"),
                floor_area: positive(s, "floor_area"),
                // measured
                heat_kw: positive(m, "m_heat_loss_design"),
                flowT_coldest: positive(m, "m_flowT_coldest_days"),
                design_outsideT: number(m, "m_design_outsideT_996"),
                space_kwh: space ? Math.round(space*365*86400/number(st, "combined_data_length")) : null,
                spf: Math.round(number(st, "combined_cop")*1000)/1000,
                space_cop: positive(st, "space_cop"),
                water_cop: positive(st, "water_cop")
            });
        });
        return list;
    }

    // The card measurements that are only available per system
    function detail(m) {
        return {
            flowT: positive(m.flowT_design_inferred, "value"),
            emitter_kw50: positive((m.system_volume || {}).details, "emitter_kw50")
        };
    }

    function get(path) {
        var abort = new AbortController();
        var timer = setTimeout(function() { abort.abort(); }, TIMEOUT);
        return fetch(HPMON+path, { credentials: "omit", signal: abort.signal }).then(function(r) {
            if (!r.ok) throw new Error("status "+r.status);
            return r.json();
        }).then(function(data) {
            if (!data || typeof data!="object") throw new Error("not the expected data");
            return data;
        }).catch(function(e) {
            console.error("heatpumpmonitor.org/"+path, e);
            throw new Error("Could not load the systems from heatpumpmonitor.org");
        }).finally(function() { clearTimeout(timer); });
    }

    // Keep what was loaded while the page is open, failed requests are tried again
    var cache = {};
    function cached(key, load) {
        var c = cache[key];
        if (c && Date.now()-c.time < CACHE_TIME) return c.promise;
        c = cache[key] = { time: Date.now(), promise: load() };
        c.promise.catch(function() { if (cache[key]===c) delete cache[key]; });
        return c.promise;
    }

    function load_list() {
        return cached("list", function() {
            return Promise.all([
                get("system/list/public.json"), get("system/stats/last365"), get("measurement/list.json")
            ]).then(function(r) { return combine(r[0], r[1], r[2]); });
        });
    }

    // { id: detail }, without those that failed, unless they all did
    function load_details(ids) {
        var out = {}, queue = ids.slice(), error = null;
        function next() {
            if (!queue.length) return Promise.resolve();
            var id = queue.shift();
            return cached(id, function() {
                return get("measurement/system.json?id="+id).then(detail);
            }).then(function(d) { out[id] = d; }, function(e) { error = e; }).then(next);
        }
        var workers = [];
        for (var i=0; i<PARALLEL; i++) workers.push(next());
        return Promise.all(workers).then(function() {
            if (error && !Object.keys(out).length) throw error;
            return out;
        });
    }

    // Promise of { target, systems, median_spf, count }. arotherm: only the Vaillant aroTHERM plus
    function find(cfg, arotherm) {
        var t = target(cfg);
        return load_list().then(function(list) {
            if (arotherm) list = list.filter(function(s) { return s.make=="Vaillant" && s.model=="Arotherm+"; });
            var near = shortlist(t, list);
            return load_details(near.map(function(s) { return s.id; })).then(function(details) {
                var systems = rank(t, near, details);
                if (!systems.length) throw new Error("No comparable systems found");
                return { target: t, systems: systems, count: list.length,
                         median_spf: median(systems.map(function(s) { return s.spf; })) };
            });
        });
    }

    return { find: find, target: target, shortlist: shortlist, rank: rank, median: median, CRITERIA: CRITERIA,
             load_list: load_list, load_details: load_details };
})();

if (typeof module!=='undefined') module.exports = similar_systems;
