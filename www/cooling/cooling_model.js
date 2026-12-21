// =========================================
// Summer temperatures and cooling loads, room by room
// =========================================
// run(): a heat balance of every room and surface each ten minutes, through hourly weather.
//
// Takes plain data and returns plain data: no page, floor plan or network. The method, its evidence and its
// limits are in docs/cooling-methodology.md. Check any change with: node tools/ashrae140/run.js
//
// Each room has two temperatures: its air's, and that of its surfaces and furniture as they radiate to each
// other. Thermostats act on the air; the temperature reported is the mean of the two, as felt.
//
// Units are SI: metres, W, W/K, l/s for ventilation, degrees C. Bearings are degrees clockwise from true north.
// Hours of the day are clock time, and [22, 7] runs overnight. Where a "schedule" is asked for, give one number,
// or a list that divides the day into equal parts, such as 24 hourly values.
//
// input = {
//   site: { lat, lon, ground_reflectance, wind_share, clock, ground: { mean, swing, warmest_day } }
//       wind_share: wind at the house over that in the weather data. clock: "UK" with summer time, or "fixed"
//       ground: temperature under the floors through the year, needed if anything is tied to the ground
//   weather: { t0, T, dew, cloud, wind, from, normal, diffuse, sun_read_at }
//       hourly lists in UTC from t0 (ms), whole days. cloud in %, wind in m/s, from: bearing the wind blows from
//       normal, diffuse: sun square on, and from the sky on level ground, W/m2
//       sun_read_at: how far into each hour the sun figures belong, 0.5 for averages over the hour
//   rooms: [{ id, z, area, volume, gains, supply, extract, infiltration, bridges, ground_bridges, heated, heat_to }]
//       z: height of its floor. gains (W) and infiltration (air changes an hour) are schedules
//       gains can also be a list of twelve schedules, one for each month
//       bridges, ground_bridges: W/K to the air and to the ground. heated: false if it is left to float
//   elements: [{ type, a, b, area, azimuth, tilt, layers: [{ d, k, c }] }]
//       type: "wall", "roof", "floor", "inside wall" or "upper floor". a: the room inside, or below an upper floor
//       b: "air", "ground", "below" (open air out of the sun) or the other room, which is the same for a partition that stands in one room
//       "neighbour" for a party wall, floor or ceiling, with a home at the same temperature beyond it
//       tilt: 90 for a wall, 0 for a flat roof
//       layers from a to b: thickness, W/mK, kJ/m3K
//   windows: [{ id, room, azimuth, tilt, area, glass, u, g, width, height, wall_ratio, glazing, opening, shading, measures }]
//       tilt: 90 if left out, less for a rooflight and 0 for a flat one. area: whole window, glass: of it, glass. wall_ratio: length of its wall over that of the walls next to it
//       opening: { kind: "hinged" or "slide", width, height, z, rules: [...] }, z: its middle above the room's floor
//       rules: [{ width, above, shut_below, hours, outdoor_above, daily_mean_above, even_if_warmer, any_weather }]
//           the first that fits the hour and weather is used: open by width once the room is above a temperature
//           full: opens in step with the room instead, from shut at `above` to its width at `full`
//           if_warm_at: [hour, temperature], open all through `hours` if the room was warmer than that at that hour, else shut
//       shading: see shading_from_shape(), or figures from a 3D model { sun, sky, edge, ground, cold }
//       measures: [{ kind: "shade", share, when }, { kind: "canopy", shading, when }]
//           share: of the sun's heat let through. when: { months, reaches, running, hours }, left out for always
//   links: [{ a, b, kind: "door", "open" or "stairs", width, height, area, open }]   open: hours a door stands open
//   ventilation: { recovery, bypass_above, transfers: [{ a, b, flow }] }
//   heating: { setpoint, below, off_above, thermostat, rest } or null
//            below: runs when the last day outdoors averaged less. off_above: and while it is no warmer than this outdoors
//            thermostat: the room that calls for heat for the whole house, or null for one in each room
//            rest: hours with no heating after any cooling
//   cooling: { units: [{ room, limit, wk, water, setpoint, fans: [{ id, power }] }], pump, sensible, eer, fan, months, blocked_hours }
//   glazing, options: see DEFAULTS
// }
var cooling_model = (function() {

    var STEPS = 6, DT = 3600/STEPS, DAY = 24*STEPS;         // steps an hour, seconds a step, steps a day
    var SIGMA = 5.67e-8, RHO = 1.2, AIR = RHO*1005;         // W/m2K4, kg/m3, J/m3K
    var GRAVITY = 9.81, DISCHARGE = 0.6;
    var RADIANT = 5.13;                                     // W/m2K, surface to surface. The rest of its film goes to the air
    var OUTSIDE = 0.04, GLASS_EMITS = 0.84, WALL_EMITS = 0.9;
    var ROOF_SUCTION = -0.4;                                // wind pressure at an open rooflight, over the wind's own: a typical value for low slopes
    var SHUT_DOOR = { area: 0.006, flow: 0.003 };           // m2 and m3/s round its edges
    var FILMS = { "wall": [0.13, OUTSIDE], "roof": [0.1, OUTSIDE], "floor": [0.17, 0], "inside wall": [0.13, 0.13], "upper floor": [0.1, 0.17] };
    var GLASS_OUT = 0.86;                                   // of the g-value, for sun going back out through the glass

    // Everything assumed where the input does not say. Returned with the results as `settings`
    var DEFAULTS = {
        site: { ground_reflectance: 0.106, wind_share: 0.4, clock: "UK", ground: null },
        ventilation: { recovery: 0, bypass_above: 21.5, transfers: [] },
        heating: { setpoint: 20, below: 14, off_above: null, thermostat: null, rest: 0 },
        // sensible: share of the cooling that cools the air, the rest dries it. eer: cooling over electricity
        // wk: W a unit takes for each degree that its room's air is above its water, which is at `water` C. Or limit, or both
        // fan: W for each unit that has no list of its fans. fans: power in W, and rooms served by one fan give it the same id, so that it counts once
        // limit: W that its unit takes from a room's air. pump: W in all, drying too. Null for no limit
        // A pump that is short gives every room the same, but none more than it needs. months: [first, last], null for all year
        cooling: { units: [], pump: null, sensible: 0.8, eer: 4, fan: 30, months: null, blocked_hours: null },
        glazing: {
            // sun let through against square on, by steps of 0.1 in the cosine of its angle: Fresnel, three 4 mm panes
            by_angle: [0, 0.086, 0.287, 0.52, 0.715, 0.841, 0.911, 0.95, 0.973, 0.988, 1],
            diffuse: 0.86,              // the same for light from the sky and ground
            dirt: 0.95
        },
        options: {
            radiant_gains: 0.5,         // share of heat from people and appliances
            furniture: 20,              // kJ/K for each m2 of floor
            furniture_sun: 0.2,         // share of the sun it takes
            floor_sun: 0.5,             // share of the rest that lands on the floor
            finish: 0.5,                // share of light that surfaces indoors soak up
            sun_lost: null,             // share of the sun lost back out, worked out for each room if null
            soak_wall: 0.6, soak_roof: 0.75,    // share of sun soaked up outside
            exposed: 0.7,               // sun and sky that walls and roofs see past their surroundings
            surroundings: 0.2,          // reflectance of overhangs, fins and reveals
            points: 8,                  // sample points each way on a window, for its shading
            airing_above: 12,           // windows are opened to cool the house when the last day outdoors averaged more
            airing_anyway: 25,          // or the room is warmer than this
            cracks: 0.0002,             // m2 a room, for air passing through the house
            through_air: true,          // false leaves out air passing from window to window
            warmer_by: 0,               // K added to the weather
            warm_up: 30                 // days run before the start
        }
    };

    function rad(d) { return d*Math.PI/180; }
    function between(h, span) { return span[0]<span[1] ? h>=span[0] && h<span[1] : h>=span[0] || h<span[1]; }
    function sum(list, f) { return list.reduce(function(s, x) { return s + (f ? f(x) : x); }, 0); }
    function at_hour(schedule, h) { return Array.isArray(schedule) ? schedule[Math.floor(h/24*schedule.length)] : schedule; }
    var AIRING = [0.5, 1];              // K over its heating setting that a room's windows are shut at, and opened at, in weather when heating may run
    function in_month(schedule, month) { return Array.isArray(schedule) && Array.isArray(schedule[0]) ? schedule[month] : schedule; }
    function merged(defaults, given) {
        var out = Object.assign({}, defaults);
        for (var k in given) if (given[k]!==undefined) out[k] = given[k];
        return out;
    }

    // ---------------------------------------------------------------------
    // Sun
    // ---------------------------------------------------------------------

    // Direction of the sun as a unit vector east, north, up. Spencer 1971. t: UTC ms
    function sun_at(t, lat, lon) {
        var sin = Math.sin, cos = Math.cos;
        var d = (t - Date.UTC(new Date(t).getUTCFullYear(), 0, 1))/86400e3, g = 2*Math.PI/365*(d-0.5);
        var dec = 0.006918 - 0.399912*cos(g) + 0.070257*sin(g) - 0.006758*cos(2*g) + 0.000907*sin(2*g) - 0.002697*cos(3*g) + 0.00148*sin(3*g);
        var eot = 229.18*(0.000075 + 0.001868*cos(g) - 0.032077*sin(g) - 0.014615*cos(2*g) - 0.040849*sin(2*g));
        var w = rad(((t/60e3)%1440 + eot + 4*lon)/4 - 180), L = rad(lat);
        return [-cos(dec)*sin(w), sin(dec)*cos(L) - cos(dec)*cos(w)*sin(L), sin(L)*sin(dec) + cos(L)*cos(dec)*cos(w)];
    }

    // The sun each half hour of a year without a leap day, which shading is worked out for
    var HALF_HOURS = 365*48;
    function sun_path(site) {
        var path = [];
        for (var i=0; i<HALF_HOURS; i++) {
            var t = Date.UTC(2018, 0, 1) + (i+0.5)*1800e3;
            path.push({ d: sun_at(t, site.lat, site.lon), month: new Date(t).getUTCMonth() });
        }
        return path;
    }

    // UK clock offset from UTC, in hours
    function clock_offset(t) {
        var y = new Date(t).getUTCFullYear();
        function last_sunday(m) { var e = new Date(Date.UTC(y, m+1, 0)); return e.getTime() - e.getUTCDay()*86400e3 + 3600e3; }
        return t>=last_sunday(2) && t<last_sunday(9) ? 1 : 0;
    }

    // How much of the sky's light comes from close round the sun, and how much brighter or darker it is along the
    // horizon, as shares of that on level ground. Perez and others 1990, table 6
    var PEREZ = [[1.065, -0.008, 0.588, -0.062, -0.060, 0.072, -0.022], [1.23, 0.130, 0.683, -0.151, -0.019, 0.066, -0.029],
                 [1.5, 0.330, 0.487, -0.221, 0.055, -0.064, -0.026], [1.95, 0.568, 0.187, -0.295, 0.109, -0.152, -0.014],
                 [2.8, 0.873, -0.392, -0.362, 0.226, -0.462, 0.001], [4.5, 1.132, -1.237, -0.412, 0.288, -0.823, 0.056],
                 [6.2, 1.060, -1.600, -0.359, 0.264, -1.127, 0.131], [Infinity, 0.678, -0.327, -0.250, 0.156, -1.377, 0.251]];
    var HORIZON_BAND = 6.5;     // degrees up that the light along the horizon comes from

    function brightness(diffuse, beam, up) {
        if (diffuse<=0 || up<=0.01) return [0, 0];
        var z = Math.acos(Math.min(1, up)), k = 1.041*Math.pow(z, 3), clear = ((diffuse+beam)/diffuse + k)/(1+k);
        var air = 1/(up + 0.50572*Math.pow(96.07995 - z*180/Math.PI, -1.6364)), bright = Math.min(1, diffuse*air/1361);
        var q = PEREZ.find(function(r) { return clear<r[0]; });
        return [Math.min(1, Math.max(0, q[1] + q[2]*bright + q[3]*z)), q[4] + q[5]*bright + q[6]*z];
    }

    // Directions as a window sees them: to its right, straight out of it, and up its own slope
    function seen_from(win) {
        var E = Math.sin(rad(win.azimuth)), N = Math.cos(rad(win.azimuth)), tilt = win.tilt===undefined ? 90 : win.tilt;
        var S = tilt===90 ? 1 : Math.sin(rad(tilt)), C = tilt===90 ? 0 : Math.cos(rad(tilt));
        return function(d) { var ahead = d[0]*E + d[1]*N; return [d[0]*N - d[1]*E, S*ahead + C*d[2], S*d[2] - C*ahead]; };
    }

    // Light on a window past what surrounds it. Left, right and above are as seen looking out of it:
    //   reveal:   depth the glass is set back from the wall's face
    //   overhang: { depth, above, left, right }, how far it is above the window and reaches past its sides
    //   canopy:   the same of cloth, with `lets`, the share of light that comes through
    //   left_fin, right_fin: { depth, gap, above, below }, beside the window
    //   horizon:  degrees up that hills, houses and trees reach, or a list of these going round from north
    // Returns, by month, the light on the glass for each unit of: light from the sky, light along the horizon, and
    // all light on level ground (`ground`, with its reflection); and `cold`, the share of its view that is open sky.
    // `sun` is the share of direct sun that arrives, each half hour of the year.
    function shading_from_shape(win, shape, site, options, path) {
        var W = win.width, H = win.height, set_back = shape.reveal || 0, N = options.points;
        var level = [], upright = [];       // sheets: level ones at a height, upright ones at a place along the wall
        function need(q, name) { if (!(W>0 && H>0)) throw new Error("Window "+win.id+" needs its width and height, to work out its "+name); return q; }
        function level_sheet(q, lets) { level.push({ z: H+(q.above || 0), from: set_back, to: set_back+q.depth, x0: -(q.left || 0), x1: W+(q.right || 0), lets: lets }); }
        function fin(q, x) { upright.push({ x: x, from: set_back, to: set_back+q.depth, z0: -(q.below || 0), z1: H+(q.above || 0) }); }
        if (shape.overhang) level_sheet(need(shape.overhang, "overhang"), 0);
        if (shape.canopy) level_sheet(need(shape.canopy, "canopy"), shape.canopy.lets===undefined ? 0.15 : shape.canopy.lets);
        if (shape.left_fin) fin(need(shape.left_fin, "fins"), -(shape.left_fin.gap || 0));
        if (shape.right_fin) fin(need(shape.right_fin, "fins"), W+(shape.right_fin.gap || 0));
        if (need(set_back, "reveal")>0) {
            [0, H].forEach(function(z) { level.push({ z: z, from: 0, to: set_back, x0: 0, x1: W, lets: 0 }); });
            [0, W].forEach(function(x) { upright.push({ x: x, from: 0, to: set_back, z0: 0, z1: H }); });
        }
        var points = [], any = level.length || upright.length;
        for (var i=0; i<(any ? N : 1); i++) for (var j=0; j<(any ? N : 1); j++) points.push([(i+0.5)/N*W, (j+0.5)/N*H]);

        // light let by towards d: [to the right, out, up], or -1 if something solid is in the way
        function past(p, d) {
            var lets = 1, q, t, out, k;
            for (k=0; k<level.length; k++) {
                q = level[k];
                if (Math.abs(d[2])<1e-9 || (t = (q.z-p[1])/d[2])<=0) continue;
                out = d[1]*t;
                if (out<q.from || out>q.to || p[0]+d[0]*t<q.x0 || p[0]+d[0]*t>q.x1) continue;
                if (!q.lets) return -1;
                lets *= q.lets;
            }
            for (k=0; k<upright.length; k++) {
                q = upright[k];
                if (Math.abs(d[0])<1e-9 || (t = (q.x-p[0])/d[0])<=0) continue;
                out = d[1]*t;
                if (out>=q.from && out<=q.to && p[1]+d[2]*t>=q.z0 && p[1]+d[2]*t<=q.z1) return -1;
            }
            return lets;
        }
        function horizon(bearing) {
            var h = shape.horizon || 0;
            return Math.sin(rad(Array.isArray(h) ? h[Math.round(((bearing%360)+360)%360/360*h.length)%h.length] : h));
        }

        // equal steps round, and in the sine of the height, over the part of the sphere the window faces
        var view = seen_from(win), E = Math.sin(rad(win.azimuth)), F = Math.cos(rad(win.azimuth));
        function towards(A, across, up) { var e = Math.sin(A)*across, f = Math.cos(A)*across; return view([f*E + e*F, f*F - e*E, up]); }     // A: round from straight ahead
        var ROUND = 36, UP = 24, all = 0, sky = 0, ground = 0, cold = 0, band = 0, edge = 0;
        for (var a=0; a<2*ROUND; a++) {
            var A = (a+0.5)/ROUND*Math.PI - Math.PI/2, blocked_to = horizon(win.azimuth + A*180/Math.PI);
            for (var h=0; h<2*UP; h++) {
                var z = (h+0.5)/UP - 1, d = towards(A, Math.sqrt(1-z*z), z), share = d[1]/points.length;
                if (share<=0) continue;
                points.forEach(function(p) {
                    var l = past(p, d);
                    all += share;
                    if (l<0) ground += share*options.surroundings/2;        // in half the light, on average
                    else if (z<blocked_to) ground += share*l*site.ground_reflectance;
                    else { sky += share*l; if (l===1) cold += share; }      // cloth lets light by, but not heat radiation
                });
            }
        }
        for (a=0; a<2*ROUND; a++) for (h=0; h<4; h++) {
            A = (a+0.5)/ROUND/2*Math.PI - Math.PI/2;
            var up = rad((h+0.5)/4*HORIZON_BAND), part = Math.cos(A)/points.length, low = towards(A, Math.cos(up), Math.sin(up));
            points.forEach(function(p) {
                var l = Math.sin(up)<horizon(win.azimuth + A*180/Math.PI) || low[1]<=0 ? 0 : past(p, low);
                band += part; edge += part*Math.max(0, l);
            });
        }
        var sun = Float32Array.from(path, function(s) {
            var d = s.d, v = view(d);
            if (d[2]<=0.01 || v[1]<=0.01 || d[2]<horizon(Math.atan2(d[0], d[1])*180/Math.PI)) return 0;
            return any ? sum(points, function(p) { return Math.max(0, past(p, v)); })/points.length : 1;
        });
        function monthly(x) { return new Array(12).fill(x/all); }
        return { sun: sun, sky: monthly(sky), ground: monthly(ground), cold: monthly(cold), edge: new Array(12).fill(edge/band*(win.tilt===undefined ? 1 : Math.sin(rad(win.tilt)))) };
    }

    // Reads an hourly list part way through an hour
    function reader(hours) {
        return function(list, x) {
            var i = Math.min(hours-1, Math.max(0, Math.floor(x))), j = Math.min(hours-1, i+1), f = Math.min(1, Math.max(0, x-i));
            return list[i]*(1-f) + list[j]*f;
        };
    }

    // Weather at each step, the sun through each square metre of a window's glass, and the sun on each slope of wall
    // and roof. views: { key: { win, shading } }, each window with and without its canopies
    function outdoors(input, site, glazing, views, slopes, path) {
        var weather = input.weather, hours = weather.T.length, n = hours*STEPS, at = reader(hours), k;
        var read_at = weather.sun_read_at===undefined ? 0.5 : weather.sun_read_at;
        var w = { n: n, T: new Float32Array(n), sky: new Float32Array(n), wind: new Float32Array(n), from: new Float32Array(n), sun: {}, chill: {}, slopes: {} };
        var list = Object.keys(views).map(function(key) {
            var v = views[key];
            return { key: key, g: v.win.g, shading: v.shading, view: seen_from(v.win), glazing: merged(glazing, v.win.glazing),
                     sun: w.sun[key] = new Float32Array(n), chill: w.chill[key] = new Float32Array(n) };
        });
        function by_angle(c, G) { var x = 10*Math.max(0, Math.min(1, c)), i = Math.min(9, Math.floor(x)); return G[i] + (G[i+1]-G[i])*(x-i); }
        for (k in slopes) w.slopes[k] = new Float32Array(n);

        for (var i=0; i<n; i++) {
            var x = (i+0.5)/STEPS, t = weather.t0 + x*3600e3, T = at(weather.T, x), dew = at(weather.dew, x)/100, cloud = at(weather.cloud, x)/100;
            w.T[i] = T;
            w.wind[i] = at(weather.wind, x);
            w.from[i] = weather.from[Math.min(hours-1, Math.round(x))];
            // net heat a level surface loses to the sky. Clear sky: Berdahl and Martin 1984
            var clear = 0.711 + 0.56*dew + 0.73*dew*dew, emits = clear + (1-clear)*0.8*cloud;
            w.sky[i] = SIGMA*Math.pow(273.15+T, 4)*(1-emits);

            var half = half_hour(t), month = path[half].month, d = path[half].d, s = sun_at(t, site.lat, site.lon), up = s[2];
            // glass facing open sky loses heat as if the air were this much colder, through the film outside
            list.forEach(function(v) { v.chill[i] = OUTSIDE*GLASS_EMITS*w.sky[i]*v.shading.cold[month]; });

            var beam = up>0.01 ? at(weather.normal, x-read_at) : 0, diffuse = Math.max(0, at(weather.diffuse, x-read_at));
            if (beam<=0 && diffuse<=0) continue;
            var level = diffuse + beam*Math.max(0, up), split = brightness(diffuse, beam, up);
            var soft = diffuse*(1-split[0]), direct = beam + diffuse*split[0]/Math.max(0.087, up), glow = diffuse*split[1];
            list.forEach(function(v) {
                var c = v.view(d)[1], q = v.shading, G = v.glazing;
                var square = c>0.01 ? direct*c*by_angle(c, G.by_angle)*q.sun[half] : 0;
                v.sun[i] = v.g*G.dirt*(square + Math.max(0, G.diffuse*(soft*q.sky[month] + glow*q.edge[month] + level*q.ground[month])));
            });
            for (k in slopes) {
                var az = rad(slopes[k][0]), tilt = rad(slopes[k][1]);
                var c = s[0]*Math.sin(az)*Math.sin(tilt) + s[1]*Math.cos(az)*Math.sin(tilt) + up*Math.cos(tilt);
                w.slopes[k][i] = direct*Math.max(0, c) + Math.max(0, soft*(1+Math.cos(tilt))/2 + glow*Math.sin(tilt)) + level*site.ground_reflectance*(1-Math.cos(tilt))/2;
            }
        }
        return w;
    }

    // The most any one may have, for all to share out so much: those that want less get all they want
    function level(wants, so_much) {
        var list = Array.from(wants).filter(function(x) { return x>0; }).sort(function(a, b) { return a-b; });
        for (var i=0; i<list.length; i++) {
            if (list[i]*(list.length-i)>=so_much) return so_much/(list.length-i);
            so_much -= list[i];
        }
        return Infinity;
    }

    // Place in the year of half hours, with the 29th of February taken as the 28th
    function half_hour(t) {
        var y = new Date(t).getUTCFullYear(), half = Math.floor((t - Date.UTC(y, 0, 1))/1800e3);
        if (half>=59*48 && new Date(Date.UTC(y, 1, 29)).getUTCMonth()===1) half -= 48;
        return Math.min(HALF_HOURS-1, half);
    }

    // ---------------------------------------------------------------------
    // Air
    // ---------------------------------------------------------------------

    // Wind pressure on a wall for the wind's angle to it, over that of the wind. Swami and Chandra 1988, low buildings
    function wind_pressure(degrees, wall_ratio) {
        var sin = Math.sin, cos = Math.cos, a = rad(Math.abs(((degrees%360)+540)%360 - 180)), q = Math.log(wall_ratio), h = a/2;
        return 0.6*Math.log(1.248 - 0.703*sin(h) - 1.175*Math.pow(sin(a), 2) + 0.131*Math.pow(sin(2*a*q), 3) + 0.769*cos(h)
                            + 0.07*q*q*Math.pow(sin(h), 2) + 0.717*Math.pow(cos(h), 2));
    }

    // Air pushed through the house: finds the pressure P of each room at which as much comes in as goes out, and
    // returns the flows in m3/s. ends: [room, area, pressure outside], ways: [room, room, area, pressure from a to b]
    function air_through(n, ends, ways, P) {
        var J = new Float64Array(n*n), F = new Float64Array(n), k = DISCHARGE*Math.sqrt(2/RHO), E = 1e-6;
        function flow(A, d) { return k*A*d/Math.pow(d*d+E, 0.25); }
        function slope(A, d) { return k*A*(0.5*d*d+E)/Math.pow(d*d+E, 1.25); }
        for (var pass=0; pass<60; pass++) {
            J.fill(0); F.fill(0);
            ends.forEach(function(e) { var r = e[0], d = e[2]-P[r]; F[r] += flow(e[1], d); J[r*n+r] += slope(e[1], d); });
            ways.forEach(function(e) {
                var a = e[0], b = e[1], d = P[a]-P[b]+e[3], g = slope(e[2], d), q = flow(e[2], d);
                F[a] -= q; F[b] += q; J[a*n+a] += g; J[b*n+b] += g; J[a*n+b] -= g; J[b*n+a] -= g;
            });
            if (F.reduce(function(m, x) { return Math.max(m, Math.abs(x)); }, 0)<1e-7) break;
            var dx = solve(J, F, n), ease = pass<3 ? 1 : 0.6;
            for (var r=0; r<n; r++) P[r] += ease*Math.max(-5, Math.min(5, dx[r]));
        }
        return { ends: ends.map(function(e) { return flow(e[1], e[2]-P[e[0]]); }), ways: ways.map(function(e) { return flow(e[2], P[e[0]]-P[e[1]]+e[3]); }) };
    }

    // ---------------------------------------------------------------------
    // Walls, roofs and floors
    // ---------------------------------------------------------------------

    function air_share(film) { return 1 - RADIANT*film; }

    // A build-up as slices that conduct and store heat, with what each side's temperature does to it worked out once
    function stack(e) {
        var r = [], c = [], i;
        e.layers.forEach(function(l) {
            var n = Math.max(1, Math.min(6, Math.ceil(l.d/0.04)));
            for (i=0; i<n; i++) { r.push(l.d/n/l.k); c.push(l.c*1000*l.d/n); }
        });
        var n = r.length, film = FILMS[e.type], G = [];
        // conductances between the middles of slices, per m2, from side a to side b
        for (i=0; i<=n; i++) G.push(1/((i ? r[i-1]/2 : film[0]) + (i<n ? r[i]/2 : film[1])));
        if (e.b==="neighbour") G[n] = 0;        // no heat passes the far side
        var C = c.map(function(x) { return x/DT; }), pivot = new Float64Array(n), up = new Float64Array(n);
        for (i=0; i<n; i++) { pivot[i] = C[i]+G[i]+G[i+1] - (i ? G[i]*up[i-1] : 0); up[i] = G[i+1]/pivot[i]; }
        function slices(d) {
            for (var i=0; i<n; i++) d[i] = (d[i] + (i ? G[i]*d[i-1] : 0))/pivot[i];
            for (i=n-2; i>=0; i--) d[i] += up[i]*d[i+1];
            return d;
        }
        function unit(i, g) { var d = new Float64Array(n); d[i] = g; return slices(d); }
        return { type: e.type, area: e.area, b: e.b, flat: Math.cos(rad(e.tilt===undefined ? 90 : e.tilt)), n: n, film: film, G: G, C: C, solve: slices,
                 from_a: unit(0, G[0]), from_b: unit(n-1, G[n]), T: new Float64Array(n).fill(20), rhs: new Float64Array(n),
                 lit_a: 0, lit_b: 0, back_a: 0, back_b: 0, far: 0 };
    }

    // Solves M x = R, with the rooms in `held` kept at temperature to[room]
    function solve(M, R, n, held, to) {
        var A = Float64Array.from(M), x = Float64Array.from(R), i, r, c;
        (held || []).forEach(function(r) { for (c=0; c<n; c++) A[r*n+c] = c===r ? 1 : 0; x[r] = to[r]; });
        for (i=0; i<n; i++) for (r=i+1; r<n; r++) {
            var f = A[r*n+i]/A[i*n+i];
            if (!f) continue;
            for (c=i; c<n; c++) A[r*n+c] -= f*A[i*n+c];
            x[r] -= f*x[i];
        }
        for (i=n-1; i>=0; i--) { for (c=i+1; c<n; c++) x[i] -= A[i*n+c]*x[c]; x[i] /= A[i*n+i]; }
        return x;
    }

    // ---------------------------------------------------------------------
    // Input
    // ---------------------------------------------------------------------

    function settings_for(input) {
        var s = {};
        for (var k in DEFAULTS) s[k] = input[k]===null && k==="heating" ? null : merged(DEFAULTS[k], input[k]);
        return s;
    }

    // Stops on input that would give wrong results without saying so. Returns notes on what is doubtful
    function check(input, set) {
        var ids = {}, notes = [];
        function fail(text) { throw new Error("cooling_model: "+text); }
        function number(x, name) { if (typeof x!=="number" || !isFinite(x)) fail(name+" is missing or not a number"); }
        function unique(seen, id, what) { if (seen[id]) fail(what+" "+id+" is there twice"); seen[id] = true; }
        function room(id, where) { if (!ids[id]) fail(where+" refers to a room that is not there: "+id); }
        number(input.site.lat, "site.lat"); number(input.site.lon, "site.lon"); number(input.weather.t0, "weather.t0");
        ["T", "dew", "cloud", "wind", "from", "normal", "diffuse"].forEach(function(k) {
            var list = input.weather[k];
            if (!list || list.length!==input.weather.T.length || !list.length || list.length%24) fail("weather."+k+" must be hourly for whole days, as long as weather.T");
            for (var i=0; i<list.length; i++) if (!isFinite(list[i]) || list[i]===null) fail("weather."+k+" has no value at hour "+i);
        });
        if (input.weather.t0%86400e3) fail("weather.t0 must be midnight, UTC");
        input.rooms.forEach(function(r) { unique(ids, r.id, "Room"); number(r.area, r.id+" area"); number(r.volume, r.id+" volume"); if (!(r.volume>0 && r.area>0)) fail(r.id+" has no area or volume"); });
        var to_ground = input.rooms.some(function(r) { return r.ground_bridges; });
        input.elements.forEach(function(e, i) {
            var name = "Element "+i+" ("+e.type+" of "+e.a+")", inside = e.type==="inside wall" || e.type==="upper floor";
            if (!FILMS[e.type]) fail(name+" has an unknown type");
            room(e.a, name); number(e.area, name+" area");
            if (e.area<0) fail(name+" has an area below nothing");
            if (inside) room(e.b, name);
            else if (e.b==="air" ? e.type==="floor" : e.b!=="ground" && e.b!=="below" && e.b!=="neighbour") fail(name+" cannot have "+e.b+" on its far side");
            if (e.b==="air") { number(e.azimuth, name+" azimuth"); number(e.tilt, name+" tilt"); }
            if (e.b==="ground") to_ground = true;
            if (!e.layers || !e.layers.length) fail(name+" has no layers");
            e.layers.forEach(function(l) { if (!(l.d>0 && l.k>0 && l.c>=0)) fail(name+" has a layer without thickness, conductivity or heat capacity"); });
        });
        if (to_ground && !set.site.ground) fail("site.ground is needed, as something is tied to the ground");
        var seen = {};
        (input.windows || []).forEach(function(w) {
            unique(seen, w.id, "Window"); room(w.room, "Window "+w.id);
            ["azimuth", "area", "glass", "u", "g"].forEach(function(k) { number(w[k], "Window "+w.id+" "+k); });
            if (w.tilt!==undefined && !(w.tilt>=0 && w.tilt<=90)) fail("Window "+w.id+" tilt must be from 0, flat, to 90, upright");
            if (w.opening) ["width", "height", "z"].forEach(function(k) { number(w.opening[k], "Window "+w.id+" opening "+k); });
            (w.measures || []).forEach(function(m) {
                if (m.kind==="shade") number(m.share, "Window "+w.id+" shade's share");
                else if (m.kind!=="canopy" || !m.shading) fail("Window "+w.id+" has a measure that is neither a shade nor a canopy with its shading");
            });
        });
        (input.links || []).forEach(function(l) {
            room(l.a, "Link"); room(l.b, "Link");
            if (l.kind==="stairs") number(l.area, "Stairs "+l.a+" to "+l.b+" area");
            else if (l.kind==="door" || l.kind==="open") { number(l.width, "Doorway "+l.a+" to "+l.b+" width"); number(l.height, "Doorway "+l.a+" to "+l.b+" height"); }
            else fail("Link "+l.a+" to "+l.b+" has an unknown kind");
        });
        seen = {};
        set.cooling.units.forEach(function(u) { unique(seen, u.room, "Cooling unit in"); room(u.room, "Cooling unit"); number(u.setpoint, "Cooling set temperature for "+u.room); if (u.wk) { number(u.wk, "Cooling unit's W/K in "+u.room); number(u.water, "Cooling water in "+u.room); }
            (u.fans || []).forEach(function(f) { number(f.power, "Fan power in "+u.room); }); });
        if (set.heating && set.heating.thermostat!==null) room(set.heating.thermostat, "Heating thermostat");
        var flows = {};
        input.rooms.forEach(function(r) { flows[r.id] = (r.supply || 0) - (r.extract || 0); });
        set.ventilation.transfers.forEach(function(t) { room(t.a, "Transfer air"); room(t.b, "Transfer air"); number(t.flow, "Transfer air flow"); flows[t.a] -= t.flow; flows[t.b] += t.flow; });
        for (var id in flows) if (Math.abs(flows[id])>0.5) notes.push("Ventilation air does not add up in "+id+": "+flows[id].toFixed(1)+" l/s more in than out");
        return notes;
    }

    // Days a measure is in use: in its months, and in a run of so many days that reach a temperature outdoors
    function days_in_use(when, w, t0, warmer_by) {
        var days = w.n/DAY, on = new Uint8Array(days), d;
        for (d=0; d<days; d++) {
            var month = new Date(t0 + d*86400e3).getUTCMonth()+1, top = -Infinity;
            for (var i=d*DAY; i<(d+1)*DAY; i++) top = Math.max(top, w.T[i]);
            on[d] = in_months(month, when.months) && (when.reaches===undefined || top+warmer_by>=when.reaches) ? 1 : 0;
        }
        var running = when.running || 1;
        for (d=0; d<days; d++) {
            if (!on[d]) continue;
            var end = d;
            while (end<days && on[end]) end++;
            if (end-d<running) on.fill(0, d, end);
            d = end;
        }
        return on;
    }
    function in_months(m, span) { return !span || (span[0]<=span[1] ? m>=span[0] && m<=span[1] : m>=span[0] || m<=span[1]); }

    // ---------------------------------------------------------------------
    // The run
    // ---------------------------------------------------------------------

    function run(input) {
        var set = settings_for(input), o = set.options, site = set.site, notes = check(input, set);
        var max = Math.max, min = Math.min, abs = Math.abs, sqrt = Math.sqrt;
        var weather = input.weather, t0 = weather.t0, warmer = o.warmer_by, i, r, c;

        // ---- rooms, elements and openings by number. Each room's air comes first in the sums, then each room's surfaces
        var N = input.rooms.length, N2 = 2*N, ix = {};
        input.rooms.forEach(function(q, r) { ix[q.id] = r; });
        var path = sun_path(site), views = {}, slopes = {};
        function shading(win, shape) { return shape.sun ? shape : shading_from_shape(win, shape, site, o, path); }
        (input.windows || []).forEach(function(win) {
            var own = win.shading || {};
            views[win.id+"|"] = { win: win, shading: shading(win, own) };
            (win.measures || []).forEach(function(m, k) {
                if (m.kind==="canopy") views[win.id+"|"+k] = { win: win, shading: shading(win, m.shading.sun || own.sun ? m.shading : Object.assign({}, own, m.shading)) };
            });
        });
        input.elements.forEach(function(e) { if (e.b==="air") slopes[e.azimuth+"|"+e.tilt] = [e.azimuth, e.tilt]; });
        var w = outdoors(input, site, set.glazing, views, slopes, path);

        var stacks = input.elements.map(function(e) {
            var q = stack(e);
            q.ia = ix[e.a];
            q.ib = ix[e.b]===undefined ? -1 : ix[e.b];
            q.sun = e.b==="air" ? w.slopes[e.azimuth+"|"+e.tilt] : null;
            q.soak = e.type==="roof" ? o.soak_roof : o.soak_wall;
            return q;
        });
        var windows = (input.windows || []).map(function(win) {
            var measures = (win.measures || []).map(function(m, k) {
                var view = win.id+"|"+k;
                return { days: m.when ? days_in_use(m.when, w, t0, warmer) : null, hours: m.when && m.when.hours, share: m.kind==="shade" ? m.share : 1,
                         sun: w.sun[view] || null, chill: w.chill[view] || null };
            });
            // pressure for each degree the wind can come from
            for (var a=0, pressure = new Float32Array(360); a<360; a++) pressure[a] = win.tilt<60 ? ROOF_SUCTION : wind_pressure(a-win.azimuth, win.wall_ratio || 1);
            return { id: win.id, i: ix[win.room], UA: win.area*win.u, area: win.area, glass: win.glass, g: win.g, measures: measures, opening: win.opening, pressure: pressure,
                     sun: w.sun[win.id+"|"], chill: w.chill[win.id+"|"], gap: 0, was_warm: [] };
        });
        var rooms = input.rooms.map(function(q, r) {
            var mine = windows.filter(function(x) { return x.i===r; }), faces = [];
            stacks.forEach(function(s) {
                if (s.ia===r) faces.push({ s: s, b: false, floor: s.type==="floor" });
                if (s.ib===r) faces.push({ s: s, b: true, floor: s.type==="upper floor" });
            });
            // where sun lands: some on the furniture, then so much of the rest on the floor and the other surfaces, per m2
            var floors = sum(faces, function(f) { return f.floor ? f.s.area : 0; }) || 1, others = sum(faces, function(f) { return f.floor ? 0 : f.s.area; });
            faces.forEach(function(f) { f.share = (1-o.furniture_sun)*(f.floor ? o.floor_sun/floors : (1-o.floor_sun)/others); });
            // sun that is not soaked up where it lands goes round the room until a surface takes it or it meets the glass
            var glass = sum(mine, function(x) { return x.glass; }), around = floors+others+glass;
            var gone = sum(mine, function(x) { return x.glass*x.g*GLASS_OUT; })/around;
            var lost = o.sun_lost!==null ? o.sun_lost : glass ? (1-o.finish)*gone/(gone + o.finish*(1-glass/around)) : 0;
            // air to surfaces: across every film, the windows', and the furniture's
            function swap(film, area) { return area*air_share(film)*RADIANT; }
            var join = sum(faces, function(f) { return swap(f.s.film[f.b ? 1 : 0], f.s.area); }) + swap(0.13, sum(mine, function(x) { return x.area; })) + (o.furniture ? 2.5*q.area : 0);
            return { id: q.id, z: q.z || 0, volume: q.volume, faces: faces, lost: lost, join: join, gains: q.gains || 0, infiltration: q.infiltration || 0,
                     plain: sum(mine, function(x) { return x.UA; }) + (q.bridges || 0), ground: q.ground_bridges || 0, draught: 0,
                     supply: (q.supply || 0)/1000*AIR, extract: (q.extract || 0)/1000*AIR, heated: !!set.heating && q.heated!==false,
                     heat_to: set.heating ? (q.heat_to===undefined ? set.heating.setpoint : q.heat_to) : null };
        });
        var links = (input.links || []).map(function(l) {
            var a = ix[l.a], b = ix[l.b], stairs = l.kind==="stairs", up = !stairs || rooms[a].z<=rooms[b].z;   // stairs from the lower room
            return { a: up ? a : b, b: up ? b : a, stairs: stairs ? l.area : 0, door: l.kind==="door" ? l.open : null, w: l.width, h: l.height, net: 0, g: null };
        });
        function is_shut(l, h) { return l.door && !between(h, l.door); }
        var transfers = set.ventilation.transfers.map(function(t) { return { a: ix[t.a], b: ix[t.b], g: t.flow/1000*AIR }; });
        var drawn = sum(rooms, function(q) { return q.extract; }) || 1;
        var units = set.cooling.units.map(function(u) { return ix[u.room]; }), hold_at = new Float64Array(N), limit = new Float64Array(N), warm = new Float64Array(N), wk = new Float64Array(N), water = new Float64Array(N);
        set.cooling.units.forEach(function(u) { hold_at[ix[u.room]] = u.setpoint; limit[ix[u.room]] = u.limit>0 ? u.limit : Infinity; if (u.wk>0) { wk[ix[u.room]] = u.wk; water[ix[u.room]] = u.water; } });
        var pump = set.cooling.pump>0 ? set.cooling.pump : Infinity;

        // ---- results
        var hours = w.n/STEPS;
        function by_room() { return rooms.map(function() { return new Float32Array(hours); }); }
        var out = { felt: by_room(), air: by_room(), heating: by_room(), cooling: by_room(), total_heating: new Float64Array(hours), total_cooling: new Float64Array(hours) };
        var total = { sun: 0, gains: 0, heating: 0, cooling: 0, windows: 0, fabric: 0, ventilation: 0 }, electricity = 0, fan_energy = 0;
        // W of the fans that run while these rooms are cooled, each fan once
        function fan_power(cold) {
            var watts = 0, seen = {};
            set.cooling.units.forEach(function(u) {
                if (!(cold[ix[u.room]]>0)) return;
                if (!u.fans) { watts += set.cooling.fan; return; }
                u.fans.forEach(function(f) { watts += max(0, f.power-(seen[f.id] || 0)); seen[f.id] = max(f.power, seen[f.id] || 0); });
            });
            return watts;
        }
        var open_hours = new Float64Array(N), fresh = new Float64Array(N);

        // ---- state
        var X0 = new Float64Array(N2).fill(20), T = new Float64Array(N).fill(20), P = new Float64Array(N);
        var M = new Float64Array(N2*N2), R = new Float64Array(N2), tin = new Float64Array(N), chill = new Float64Array(N), cold_air = new Float64Array(N);
        var cap = rooms.map(function(q) { return q.volume*AIR/DT; }).concat(input.rooms.map(function(q) { return q.area*o.furniture*1000/DT; }));
        var mean24 = w.T[0]+warmer, stored = 0, cooled_at = -Infinity, caller = set.heating && set.heating.thermostat!==null ? ix[set.heating.thermostat] : undefined;
        function energy() {
            return sum(stacks, function(q) { for (var j=0, e=0; j<q.n; j++) e += q.T[j]*q.C[j]; return q.area*e; })*DT +
                   cap.reduce(function(a, x, r) { return a + X0[r]*x; }, 0)*DT;
        }

        function join(a, b, g) { M[a*N2+a] += g; M[b*N2+b] += g; M[a*N2+b] -= g; M[b*N2+a] -= g; }
        function tie(r, g, t) { M[r*N2+r] += g; R[r] += g*t; }              // a room's air to something at a known temperature
        function tie_face(r, g, t, film) {                                  // the same for a surface, part by air and part by radiation
            var f = air_share(film), e = 1-f, s = r+N;
            R[r] += g*f*t; M[r*N2+r] += g*f*f; M[r*N2+s] += g*f*e;
            R[s] += g*e*t; M[s*N2+r] += g*e*f; M[s*N2+s] += g*e*e;
        }
        function facing(X, r, film) { var f = air_share(film); return f*X[r] + (1-f)*X[r+N]; }
        function carry(a, b, g) { M[b*N2+b] += g; M[b*N2+a] -= g; }         // air from a to b, counted where it arrives
        function density_rise(t) { return RHO*GRAVITY*(t-20)/293; }         // Pa for each metre, against air at 20 C

        // The rule a window is worked by now, or none
        function rule_for(win, h, To) {
            var rules = win.opening.rules || [], airing = mean24>o.airing_above || T[win.i]>o.airing_anyway;
            for (var k=0; k<rules.length; k++) {
                var q = rules[k];
                if (!airing && !q.any_weather) continue;
                if (q.hours && !between(h, q.hours)) continue;
                if (q.outdoor_above!==undefined && To<q.outdoor_above) continue;
                if (q.daily_mean_above!==undefined && mean24<q.daily_mean_above) continue;
                return q;
            }
            return null;
        }

        var whole_year = hours>=8760, warm_up = o.warm_up*DAY;
        for (var k=-warm_up; k<w.n; k++) {
            // warm up on the end of a year, or on the first days of a shorter spell
            i = k>=0 ? k : whole_year ? ((k%w.n)+w.n)%w.n : (k+warm_up)%w.n;
            var real = k>=0, hour = Math.floor(i/STEPS), To = w.T[i]+warmer, time = t0 + (i+0.5)*DT*1000;
            var h = ((i+0.5)/STEPS + (site.clock==="UK" ? clock_offset(time) : 0))%24, date = new Date(time);
            var day = Math.floor(i/DAY), day_of_year = (time - Date.UTC(date.getUTCFullYear(), 0, 1))/86400e3 - 0.5/DAY;
            var Tg = site.ground ? site.ground.mean + site.ground.swing*Math.cos(2*Math.PI*(day_of_year-site.ground.warmest_day)/365) + warmer : 0;
            if (k===0) stored = energy();
            mean24 += (To-mean24)/DAY;

            M.fill(0); tin.fill(0); chill.fill(0);
            for (r=0; r<N2; r++) { M[r*N2+r] = cap[r]; R[r] = cap[r]*X0[r]; }
            for (r=0; r<N; r++) join(r, r+N, rooms[r].join);
            stacks.forEach(function(q) { q.lit_a = 0; q.lit_b = 0; });

            // ---- sun through the glass, past what is up
            windows.forEach(function(win) {
                var sun = win.sun, cool = win.chill, share = 1;
                win.measures.forEach(function(m) {
                    if (m.days && !m.days[day] || m.hours && !between(h, m.hours)) return;
                    share *= m.share;
                    if (m.sun) { sun = m.sun; cool = m.chill; }
                });
                tin[win.i] += sun[i]*win.glass*share*(1-rooms[win.i].lost);
                chill[win.i] += win.UA*cool[i];
            });
            for (r=0; r<N; r++) {
                var q = rooms[r], g = at_hour(in_month(q.gains, date.getUTCMonth()), h), placed = 0;
                q.faces.forEach(function(f) {
                    var x = tin[r]*f.share;
                    if (f.b) f.s.lit_b += x; else f.s.lit_a += x;
                    placed += x*f.s.area;
                });
                R[r] += g*(1-o.radiant_gains);
                R[r+N] += g*o.radiant_gains + tin[r] - placed;
                if (real) { total.sun += tin[r]*DT; total.gains += g*DT; }
                // windows and thermal bridges, and draughts
                q.draught = AIR*at_hour(q.infiltration, h)*q.volume/3600;
                tie_face(r, q.plain, To - (q.plain ? chill[r]/q.plain : 0), 0.13);
                tie(r, q.draught, To);
                tie_face(r, q.ground, Tg, 0.17);
            }

            // ---- the ventilation unit: recovers heat, but is bypassed when that would warm a house that needs none
            var mix = 0;
            for (r=0; r<N; r++) mix += rooms[r].extract*X0[r]/drawn;
            var recovery = mix>set.ventilation.bypass_above && To<mix && mean24>10 ? 0 : set.ventilation.recovery, Ts = To + recovery*(mix-To);
            for (r=0; r<N; r++) if (rooms[r].supply) tie(r, rooms[r].supply, Ts);
            transfers.forEach(function(t) { carry(t.a, t.b, t.g); });

            // weather that heating may run in, and not within its rest after cooling
            var may_heat = set.heating && mean24<set.heating.below && !(set.heating.off_above!==null && To>set.heating.off_above) && k-cooled_at>=set.heating.rest*STEPS;

            // ---- open windows: each one's own exchange, de Gids and Phaff 1982
            var air_out = new Float64Array(N), U = w.wind[i]*site.wind_share, open = [];
            windows.forEach(function(win) {
                var s = win.opening;
                if (!s) return;
                var rule = rule_for(win, h, To), felt = T[win.i];
                (s.rules || []).forEach(function(q, n) { if (q.if_warm_at && h>=q.if_warm_at[0] && h<q.if_warm_at[0]+1/STEPS) win.was_warm[n] = felt>q.if_warm_at[1]; });
                var shut_below = rule && (rule.shut_below===undefined ? rule.above-1.5 : rule.shut_below), above = rule && rule.above;
                // nobody airs a room that the heating would then have to warm: it is shut before that, or it would stand open with the heating on
                if (may_heat && rule && rooms[win.i].heated) { var warm_to = at_hour(rooms[win.i].heat_to, h); shut_below = max(shut_below, warm_to+AIRING[0]); above = max(above, warm_to+AIRING[1]); }
                if (!rule || !rule.even_if_warmer && To>felt-0.3 && To>20) win.gap = 0;
                else if (rule.if_warm_at) win.gap = win.was_warm[s.rules.indexOf(rule)] ? rule.width : 0;
                else if (rule.full!==undefined) win.gap = rule.width*max(0, min(1, (felt-rule.above)/(rule.full-rule.above)));
                else if (felt<shut_below) win.gap = 0;
                else if (felt>above || win.gap) win.gap = rule.width;
                if (!win.gap) return;
                var area = s.kind==="slide" ? min(win.gap, s.width)*s.height : min(s.width*s.height, win.gap*(s.width+s.height));
                open.push({ win: win, area: area, swap: area/2*sqrt(0.001*U*U + 0.0035*s.height*abs(X0[win.i]-To) + 0.01), net: 0 });
            });
            // and air passing from one to another, pushed by the wind and by warm air rising
            links.forEach(function(l) { l.net = 0; });
            if (o.through_air && open.length>1) {
                var push = 0.5*RHO*U*U, from = ((Math.floor(w.from[i])%360)+360)%360;
                var ends = open.map(function(q) { return [q.win.i, q.area, push*q.win.pressure[from] + (density_rise(To)-density_rise(X0[q.win.i]))*(rooms[q.win.i].z+q.win.opening.z)]; })
                    .concat(rooms.map(function(q, r) { return [r, o.cracks, (density_rise(To)-density_rise(X0[r]))*(q.z+1.2)]; }));
                var ways = links.map(function(l) {
                    return [l.a, l.b, l.stairs || (is_shut(l, h) ? SHUT_DOOR.area : l.w*l.h),
                            (density_rise(X0[l.a])-density_rise(X0[l.b]))*(l.stairs ? rooms[l.b].z-rooms[l.a].z : rooms[l.a].z+1)];
                });
                var flows = air_through(N, ends, ways, P);
                open.forEach(function(q, k) { q.net = flows.ends[k]; });
                links.forEach(function(l, k) { l.net = flows.ways[k]; });
            }
            // a steady push one way through an opening takes the place of some of its own exchange
            open.forEach(function(q) { air_out[q.win.i] += (max(0, q.net) + max(0, q.swap-abs(q.net)/2))*AIR; });
            for (r=0; r<N; r++) if (air_out[r]) { tie(r, air_out[r], To); if (real) { open_hours[r] += DT/3600; fresh[r] += air_out[r]/AIR*DT; } }

            // ---- between rooms: warm out at the top of a doorway and cool in below; up the stairs when it is warmer below
            links.forEach(function(l) {
                var d = X0[l.a]-X0[l.b], Q;
                if (l.stairs) Q = d>0 ? max(0.02, 0.055*sqrt(GRAVITY*d/293)*Math.pow(l.stairs, 1.25)) : 0.02;
                else if (is_shut(l, h)) Q = SHUT_DOOR.flow;
                else Q = max(0.02*l.w*l.h, 0.2*l.w*sqrt(GRAVITY*abs(d)/293)*Math.pow(l.h, 1.5));
                l.g = (Q*AIR + (l.g===null ? Q*AIR : l.g))/2;               // eased from step to step, so it cannot hunt
                join(l.a, l.b, max(0, l.g-abs(l.net)*AIR/2));
                if (l.net>0) carry(l.a, l.b, l.net*AIR); else carry(l.b, l.a, -l.net*AIR);
            });

            // ---- walls, roofs and floors: solved with the far side known, then tied to the rooms
            stacks.forEach(function(q) {
                var n = q.n, j, x, y, inside = q.ib>=0;
                for (j=0; j<n; j++) q.rhs[j] = q.C[j]*q.T[j];
                // sun on a face goes into the slice in proportion to the film's resistance, and the rest straight back to the room
                var fa = q.G[0]*q.film[0], fb = q.G[n]*q.film[1];
                q.rhs[0] += q.lit_a*fa; q.rhs[n-1] += q.lit_b*fb;
                q.back_a = q.lit_a*(1-fa); q.back_b = q.lit_b*(1-fb);
                if (!inside) {
                    q.far = q.b==="ground" ? Tg : To;
                    if (q.b==="air") q.far += OUTSIDE*(q.soak*o.exposed*q.sun[i] - WALL_EMITS*w.sky[i]*(1+q.flat)/2*o.exposed);
                    q.rhs[n-1] += q.G[n]*q.far;
                }
                q.solve(q.rhs);
                // each side meets its room's air and surfaces, by these shares
                var ga = q.G[0]*q.area, gb = q.G[n]*q.area, a = [q.ia, q.ia+N], sa = [air_share(q.film[0]), 1-air_share(q.film[0])];
                var b = [q.ib, q.ib+N], sb = [air_share(q.film[1]), 1-air_share(q.film[1])];
                for (x=0; x<2; x++) {
                    R[a[x]] += sa[x]*(ga*q.rhs[0] + q.back_a*q.area);
                    for (y=0; y<2; y++) M[a[x]*N2+a[y]] += sa[x]*sa[y]*ga*(1-q.from_a[0]);
                    if (!inside) continue;
                    R[b[x]] += sb[x]*(gb*q.rhs[n-1] + q.back_b*q.area);
                    for (y=0; y<2; y++) {
                        M[a[x]*N2+b[y]] -= sa[x]*sb[y]*ga*q.from_b[0];
                        M[b[x]*N2+b[y]] += sb[x]*sb[y]*gb*(1-q.from_b[n-1]);
                        M[b[x]*N2+a[y]] -= sb[x]*sa[y]*gb*q.from_a[n-1];
                    }
                }
            });
            var X = solve(M, R, N2), heated = false;
            // heat that has to be added to a room's air for the sums to balance
            function shortfall(r) { for (var c=0, x=-R[r]; c<N2; c++) x += M[r*N2+c]*X[c]; return x; }

            // ---- heating, in any room that would fall below its setting in the cold part of the year. With one thermostat, only while its room calls
            if (may_heat && (caller===undefined || X[caller]<at_hour(rooms[caller].heat_to, h)-1e-6)) {
                var cold = [];
                for (r=0; r<N; r++) warm[r] = at_hour(rooms[r].heat_to, h);
                for (var pass=0; pass<3; pass++) {
                    var more = rooms.map(function(q, r) { return r; }).filter(function(r) { return X[r]<warm[r]-1e-6 && rooms[r].heated && cold.indexOf(r)<0; });
                    if (!more.length) break;
                    heated = true;
                    cold = cold.concat(more);
                    X = solve(M, R, N2, cold, warm);
                }
                // a room that its neighbours or its own gains keep warm enough needs no heat, and is let go rather than cooled to its setting
                for (var kept=cold; heated; cold=kept) {
                    kept = cold.filter(function(r) { return shortfall(r)>-1e-6; });
                    if (kept.length===cold.length) break;
                    X = solve(M, R, N2, kept, warm);
                }
                if (real) cold.forEach(function(r) {
                    var x = shortfall(r);
                    total.heating += x*DT; out.heating[r][hour] += x/STEPS; out.total_heating[hour] += x/STEPS;
                });
            }

            // ---- cooling, never while any room is heated: hold each room with a unit at its setting, or give it all the unit has
            if (units.length && !heated && in_months(date.getUTCMonth()+1, set.cooling.months) && !(set.cooling.blocked_hours && between(h, set.cooling.blocked_hours))) {
                var budget = pump*set.cooling.sensible, alone = R.slice(), passive = X, most = Infinity, wants = new Float64Array(N), given = 0;
                // what a unit can take from a room's air at a temperature
                var gives = function(r, t) { return wk[r] ? min(limit[r], max(0, wk[r]*(t-water[r]))) : limit[r]; };
                // a coil that cannot hold its room runs flat out, and takes more the warmer the room gets: solved with the rest, by `flat`
                var flat = [], steady = new Float64Array(N);
                var let_go = function() { flat.forEach(function(r) { M[r*N2+r] -= wk[r]; }); flat = []; R.set(alone); };
                // give each room what it needs, up to its unit's limit and the most that the heat pump leaves for any one
                for (var go=0; go<6; go++) {
                    var hold = units.filter(function(r) { return passive[r]>hold_at[r]; });
                    let_go(); X = passive; cold_air.fill(0);
                    while (hold.length) {
                        X = solve(M, R, N2, hold, hold_at);
                        var need = new Float64Array(N);
                        hold.forEach(function(r) { need[r] = -shortfall(r); });
                        var over = hold.filter(function(r) { return need[r]>min(gives(r, hold_at[r]), most); });
                        // a room next to a cooled one may not need its unit after all: let it drift below the setting
                        var idle = over.length ? [] : hold.filter(function(r) { return need[r]<-1e-6; });
                        if (!over.length && !idle.length) { hold.forEach(function(r) { cold_air[r] = wants[r] = max(0, need[r]); }); break; }
                        over.forEach(function(r) {
                            if (wk[r] && !steady[r] && gives(r, hold_at[r])<most) { flat.push(r); M[r*N2+r] += wk[r]; R[r] += wk[r]*water[r]; return; }
                            cold_air[r] = min(steady[r] || limit[r], most);
                            if (go===0 || limit[r]<=most) wants[r] = cold_air[r];
                            R[r] -= cold_air[r];
                        });
                        hold = hold.filter(function(r) { return over.indexOf(r)<0 && idle.indexOf(r)<0; });
                        if (!hold.length) X = solve(M, R, N2);
                    }
                    // a coil flat out that would pass its limit, or its share of the heat pump, gets just that
                    var past = flat.filter(function(r) { cold_air[r] = wk[r]*(X[r]-water[r]); wants[r] = min(limit[r], cold_air[r]); return cold_air[r]>min(limit[r], most)*1.0001; });
                    given = cold_air.reduce(function(a, x) { return a+x; }, 0);
                    if (past.length) { past.forEach(function(r) { steady[r] = limit[r]<Infinity ? limit[r] : cold_air[r]; }); continue; }
                    if (given<=budget*1.0001) break;
                    most = level(wants, budget);
                }
                if (given>budget*1.0001) {      // still a little over, as rooms warm each other
                    let_go();
                    for (r=0; r<N; r++) { cold_air[r] *= budget/given; R[r] -= cold_air[r]; }
                    X = solve(M, R, N2);
                }
                var all = cold_air.reduce(function(a, x) { return a+x; }, 0);
                if (all>0) cooled_at = k;
                if (real && all>0) {
                    total.cooling += all*DT; out.total_cooling[hour] += all/STEPS;
                    var fans = fan_power(cold_air);
                    fan_energy += fans*DT;
                    electricity += (all/set.cooling.sensible/set.cooling.eer + fans)*DT;
                    units.forEach(function(r) { out.cooling[r][hour] += cold_air[r]/STEPS; });
                }
            }

            // ---- the new temperatures, and where the heat went
            stacks.forEach(function(q) {
                var A = facing(X, q.ia, q.film[0]), B = q.ib>=0 ? facing(X, q.ib, q.film[1]) : 0;
                for (var j=0; j<q.n; j++) q.T[j] = q.rhs[j] + q.from_a[j]*A + (q.ib>=0 ? q.from_b[j]*B : 0);
                if (real && q.ib<0) total.fabric += q.area*q.G[q.n]*(q.T[q.n-1]-q.far)*DT;
            });
            if (real) {
                for (r=0; r<N; r++) {
                    var p = rooms[r];
                    total.windows += air_out[r]*(X[r]-To)*DT;
                    total.fabric += (chill[r] + p.plain*(facing(X, r, 0.13)-To) + p.draught*(X[r]-To) + p.ground*(facing(X, r, 0.17)-Tg))*DT;
                    total.ventilation += p.supply*(X[r]-Ts)*DT;
                    out.felt[r][hour] += (X[r]+X[r+N])/2/STEPS;
                    out.air[r][hour] += X[r]/STEPS;
                }
                transfers.forEach(function(t) { total.ventilation += t.g*(X[t.b]-X[t.a])*DT; });
                // heat carried room to room on its way out through a window
                links.forEach(function(l) { total.windows += l.net*AIR*(X[l.b]-X[l.a])*DT; });
            }
            X0.set(X);
            for (r=0; r<N; r++) T[r] = (X[r]+X[r+N])/2;
        }

        total.stored = energy()-stored;
        for (c in total) total[c] /= 3.6e6;
        total.unaccounted = total.sun + total.gains + total.heating - total.cooling - total.windows - total.fabric - total.ventilation - total.stored;

        // highest hour, and when it starts
        function peak(list) { for (var i=1, top=0; i<list.length; i++) if (list[i]>list[top]) top = i; return { value: list[top], time: t0 + top*3600e3 }; }
        function kwh(list) { return list.reduce(function(a, x) { return a+x; }, 0)/1000; }
        return {
            t0: t0,
            hours: hours,
            // hourly. temperature: as felt, the mean of air and surfaces. heating, cooling: W
            rooms: rooms.map(function(q, r) {
                return { id: q.id, temperature: out.felt[r], air: out.air[r], heating: out.heating[r], cooling: out.cooling[r],
                         peak: { temperature: peak(out.felt[r]), heating: peak(out.heating[r]), cooling: peak(out.cooling[r]) },
                         heating_kwh: kwh(out.heating[r]), cooling_kwh: kwh(out.cooling[r]),
                         sun_lost: q.lost, open_hours: open_hours[r], fresh_air: fresh[r] };          // share, hours and m3
            }),
            windows: windows.map(function(win) {        // days each measure was in use
                return { id: win.id, measure_days: win.measures.map(function(m) { return m.days ? sum(Array.from(m.days)) : hours/24; }) };
            }),
            heating: out.total_heating, cooling: out.total_cooling,
            peak: { heating: peak(out.total_heating), cooling: peak(out.total_cooling) },
            totals: total,                              // kWh
            electricity: electricity/3.6e6,             // kWh for cooling, with fans
            fan_electricity: fan_energy/3.6e6,          // kWh of that for fans
            settings: set,
            notes: notes
        };
    }

    return { run: run, sun_at: sun_at, clock_offset: clock_offset, shading_from_shape: shading_from_shape, wind_pressure: wind_pressure,
             air_through: air_through, outdoors: outdoors, sun_path: sun_path, settings_for: settings_for, DEFAULTS: DEFAULTS, STEPS: STEPS };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_model;
