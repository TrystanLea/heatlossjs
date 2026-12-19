// =========================================
// Weather for cooling_model.js
// =========================================
// fetch_year(): a real year from Open-Meteo's archive. Sends the place, rounded to about 1 km, to an outside service:
//               tell the user first. Free for non-commercial use only, see open-meteo.com/en/terms. Data: CC BY 4.0
// read_epw():   a file that the user supplies, such as a design year
// check():      what is missing or looks wrong
//
// All give { t0, T, dew, cloud, wind, from, normal, diffuse, sun_read_at, source }, hourly in UTC. See cooling_model.js
var cooling_weather = (function() {

    var ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
    var FIELDS = { T: "temperature_2m", dew: "dew_point_2m", cloud: "cloud_cover", wind: "wind_speed_10m", from: "wind_direction_10m",
                   normal: "direct_normal_irradiance", diffuse: "diffuse_radiation" };

    function near(x) { return Math.round(x*100)/100; }

    function url(lat, lon, year) {
        return ARCHIVE+"?latitude="+near(lat)+"&longitude="+near(lon)+"&start_date="+year+"-01-01&end_date="+year+"-12-31&hourly="+
            Object.keys(FIELDS).map(function(k) { return FIELDS[k]; }).join(",")+"&wind_speed_unit=ms&timezone=GMT";
    }

    function read_open_meteo(json) {
        if (!json || !json.hourly) throw new Error("No weather came back: "+((json || {}).reason || "unknown reason"));
        var w = { t0: Date.parse(json.hourly.time[0]+"Z"), sun_read_at: -0.5, source: "Open-Meteo archive" };      // sun is the average of the hour before
        for (var k in FIELDS) w[k] = json.hourly[FIELDS[k]];
        return w;
    }

    function fetch_year(lat, lon, year) {
        return fetch(url(lat, lon, year)).then(function(r) { return r.json(); }).then(read_open_meteo);
    }

    // EnergyPlus weather file. Its hours are in local standard time: moved to UTC, with the ends of the year joined up
    function read_epw(text) {
        var lines = text.trim().split(/\r?\n/), head = lines[0].split(",");
        if (head[0]!=="LOCATION") throw new Error("This is not an EPW weather file");
        var rows = lines.slice(8).map(function(l) { return l.split(","); }).filter(function(r) { return r.length>23 && !(1*r[1]===2 && 1*r[2]===29); });
        if (rows.length!==8760) throw new Error("The weather file has "+rows.length+" hours, not the 8760 of a year");
        var years = {}, shift = Math.round(1*head[8]);
        rows.forEach(function(r) { years[r[0]] = true; });
        // files made of months from several years, and leap years, are given a plain one
        var year = Object.keys(years).length===1 ? 1*rows[0][0] : 2018;
        if (new Date(Date.UTC(year, 1, 29)).getUTCMonth()===1) year = 2018;
        // a row is stamped at its end: temperatures are of then, and sun is the average of the hour up to it
        function column(i, f) { return rows.map(function(r, h) { var x = 1*rows[(((h-1+shift)%8760)+8760)%8760][i]; return f ? f(x) : x; }); }
        return {
            t0: Date.UTC(year, 0, 1), T: column(6), dew: column(7), from: column(20), wind: column(21), cloud: column(23, function(x) { return x*10; }),
            normal: column(14), diffuse: column(15), sun_read_at: -0.5, source: "EPW file, "+head[1],
            lat: 1*head[6], lon: 1*head[7]
        };
    }

    var LIMITS = { T: [-40, 50], dew: [-50, 35], cloud: [0, 100], wind: [0, 50], from: [0, 360], normal: [0, 1200], diffuse: [0, 800] };

    // Problems as text, none if it is fit to use
    function check(w) {
        var out = [], n = w.T ? w.T.length : 0;
        if (!n || n%24) out.push("The weather does not cover whole days");
        for (var k in LIMITS) {
            var list = w[k] || [], missing = list.length<n ? n-list.length : 0, odd = 0;
            list.forEach(function(x) { if (typeof x!=="number" || !isFinite(x)) missing++; else if (x<LIMITS[k][0] || x>LIMITS[k][1]) odd++; });
            if (missing) out.push(missing+" hours have no "+k);
            if (odd) out.push(odd+" hours have an unlikely "+k);
        }
        return out;
    }

    // For choosing years: the warmest three days running, and how many days reach 25 C
    function summary(w) {
        var days = [], top = -99, hot = 0;
        for (var d=0; d<w.T.length/24; d++) {
            var day = w.T.slice(d*24, d*24+24);
            days.push(day.reduce(function(a, x) { return a+x; }, 0)/24);
            if (Math.max.apply(null, day)>=25) hot++;
            if (d>=2) top = Math.max(top, (days[d]+days[d-1]+days[d-2])/3);
        }
        return { max: w.T.reduce(function(a, x) { return Math.max(a, x); }, -99), warmest_days: top, days_over_25: hot, mean: days.reduce(function(a, x) { return a+x; }, 0)/days.length };
    }

    return { url: url, fetch_year: fetch_year, read_open_meteo: read_open_meteo, read_epw: read_epw, check: check, summary: summary };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_weather;
