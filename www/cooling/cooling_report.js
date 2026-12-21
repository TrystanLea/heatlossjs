// =========================================
// Printable report of the Cooling tab
// =========================================
// page(x): the report as one HTML page that needs no other file. Nothing is worked out here that the tab does not show.
//
// x = {
//   name, date,                    of the project, and as text
//   plan, q,                       the floor plan, and it as read by cooling_plan.read()
//   weather: { key, label, source, summary }, from cooling_weather.js. key is "file" if the user opened it
//   rows, sizing, warnings         as in cooling_panel.js. sizing is null if no loads are to be shown
//   missing: [text]                what has to be set before loads are shown
//   active                         result with cooling that has no limit, or null
//   series, at, t0, shown          the chart: lines, the hour to centre on, when they start, and the room's name
//   document_o, tested, remarks, reminders     overheating checks as in cooling_checks.js, or null if not run
// }
// Text from the plan is escaped with esc(), as plans can come from other people. Requires: cooling_plan.js, cooling_gains.js, floorplan_model.js
var cooling_report = (function() {

    var P = typeof cooling_plan!=="undefined" ? cooling_plan : require('./cooling_plan.js');
    var G = typeof cooling_gains!=="undefined" ? cooling_gains : require('./cooling_gains.js');
    var M = typeof floorplan_model!=="undefined" ? floorplan_model : require('../floorplan/floorplan_model.js');
    var SIDES = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
    var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    var WAYS = { shut: "kept shut", warm: "100 mm when the room is warm", fine: "wide on fine days", night: "200 mm on warm nights" };
    var BUILDS = { wall: "Outside walls", roof: "Roofs", floor: "Ground floors", inside: "Inside walls", upper: "Upper floors" };

    function esc(s) { return String(s===undefined || s===null ? "" : s).replace(/[&<>"']/g, function(c) { return "&#"+c.charCodeAt(0)+";"; }); }
    function whole(x) { return Math.round(x).toLocaleString("en-GB"); }
    function when(ms) { return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }); }
    function side(b) { return SIDES[Math.round(b/45)%8]; }
    function capital(s) { return s.charAt(0).toUpperCase()+s.slice(1); }
    function list(items) { return items.length ? "<ul>"+items.map(function(x) { return "<li>"+x+"</li>"; }).join("")+"</ul>" : ""; }
    function clock(h) { return Math.floor(h)+":"+("0"+Math.round(h%1*60)).slice(-2); }

    // heads: [text, or "#text" for a column of numbers]. Cells are HTML
    function table(heads, rows, total) {
        function row(cells, tag) { return "<tr>"+cells.map(function(c, i) { return "<"+tag+(heads[i].charAt(0)==="#" ? ' class="n"' : "")+">"+c+"</"+tag+">"; }).join("")+"</tr>"; }
        return '<div class="wide"><table><thead>'+row(heads.map(function(h) { return esc(h.replace(/^#/, "")); }), "th")+"</thead><tbody>"+rows.map(function(r) { return row(r, "td"); }).join("")+"</tbody>"+(total ? "<tfoot>"+row(total, "td")+"</tfoot>" : "")+"</table></div>";
    }

    // When a shade is in use, in words
    function in_use(w) {
        if (!w) return "always";
        var out = [];
        if (w.months) out.push(MONTHS[w.months[0]-1]+" to "+MONTHS[w.months[1]-1]);
        if (w.reaches!==undefined) out.push("days that reach "+w.reaches+" °C"+(w.running>1 ? ", from day "+w.running+" running" : ""));
        if (w.hours) out.push(clock(w.hours[0])+" to "+clock(w.hours[1]));
        return out.join(", ") || "always";
    }
    function shade_text(m) {
        if (m.kind==="canopy") {
            var c = (m.shading || {}).canopy;
            return (m.loose ? "sail put up by hand" : "awning")+(c ? ", reaching out "+c.depth+" m" : "")+" ("+in_use(m.when)+")";
        }
        return (P.is_inside(m) ? "inside blind" : "outside blind or shutter")+" that lets "+Math.round(m.share*100)+"% of the sun's heat through ("+in_use(m.when)+")";
    }
    function shades_text(w) { return w.measures.length ? capital(w.measures.map(shade_text).join("; ")) : "None"; }
    function fixed_text(w) {
        var s = w.shading || {}, out = [];
        if (s.sun) return "Figures from a 3D model";
        if (s.overhang) out.push("overhang of "+s.overhang.depth+" m");
        if (s.canopy) out.push("fixed canopy of "+s.canopy.depth+" m");
        if (s.left_fin) out.push("wall on the left, "+s.left_fin.depth+" m out");
        if (s.right_fin) out.push("wall on the right, "+s.right_fin.depth+" m out");
        return capital(out.join(", "));
    }
    function opening_text(w, plan) {
        if (!w.opening) return "Not opened";
        var c = plan.cooling || {}, ways = ((c.windows || {})[w.id] || {}).open || (c.house || {}).open || ["warm"];
        if (w.tilt!==undefined || ways.some(function(x) { return typeof x!=="string"; })) return "As set in the file";
        if (!w.opening.rules.length) return "Kept shut";
        return capital(ways.map(function(x) { return WAYS[x] || x; }).join(", and "));
    }
    function horizon_text(h) {
        if (h===undefined) return "";
        if (!Array.isArray(h)) return "Hide the lowest "+h+"° of sky all round";
        if (h.length===8) return "Hide the sky up to: "+h.map(function(x, i) { return SIDES[i]+" "+x+"°"; }).join(", ");
        return "Entered in "+h.length+" directions, hiding the lowest "+Math.min.apply(null, h)+" to "+Math.max.apply(null, h)+"° of sky";
    }

    // One floor, with each room's hottest hour
    function floor_svg(plan, level, rows) {
        var rooms = plan.rooms.filter(function(r) { return r.level===level.id; }), x = [], y = [];
        if (!rooms.length) return "";
        rooms.forEach(function(r) { r.points.forEach(function(p) { x.push(p[0]); y.push(p[1]); }); });
        var x0 = Math.min.apply(null, x)-0.2, y0 = Math.min.apply(null, y)-0.2, W = Math.max.apply(null, x)+0.2-x0, H = Math.max.apply(null, y)+0.2-y0, size = Math.max(W, H)/32;
        return '<figure><svg viewBox="'+[x0, y0, W, H].map(function(v) { return v.toFixed(2); }).join(" ")+'" role="img" aria-label="'+esc(level.name)+'">'+rooms.map(function(r) {
            var row = rows.filter(function(q) { return q.id===r.id; })[0], hot = row ? Math.max(0, Math.min(1, (row.peak.value-22)/12)) : 0;
            var at = M.centroid(r.points);
            // its name, broken into lines that fit, in smaller type if one word is too long
            var wide = r.points.map(function(p) { return p[0]; }), room = 0.92*(Math.max.apply(null, wide)-Math.min.apply(null, wide)), words = String(row ? row.name : r.name).split(" ");
            var longest = words.reduce(function(m, w) { return Math.max(m, w.length); }, 7), font = Math.min(size, room/longest/0.58), lines = [];
            words.forEach(function(w) { var last = lines[lines.length-1]; if (last!==undefined && (last+" "+w).length*0.58*font<=room) lines[lines.length-1] = last+" "+w; else lines.push(w); });
            function mix(p, q) { return Math.round(p+(q-p)*hot); }
            return '<polygon points="'+r.points.map(function(p) { return p[0]+","+p[1]; }).join(" ")+'" fill="rgb('+mix(255, 238)+","+mix(246, 120)+","+mix(230, 70)+')"/>'+
                   '<text x="'+at[0]+'" y="'+(at[1]-(lines.length-1)*0.55*font).toFixed(2)+'" font-size="'+font.toFixed(2)+'">'+lines.map(function(l, i) { return '<tspan x="'+at[0]+'" dy="'+(i ? 1.2 : 0)+'em">'+esc(l)+"</tspan>"; }).join("")+
                   (row ? '<tspan x="'+at[0]+'" dy="1.25em" font-weight="bold">'+row.peak.value.toFixed(1)+" °C</tspan>" : "")+"</text>";
        }).join("")+"</svg><figcaption>"+esc(level.name)+'<svg class="north" viewBox="-10 -10 20 20" role="img" aria-label="North"><g transform="rotate('+(1*plan.north || 0)+')"><path d="M0 -9L4 6L0 3L-4 6Z"/></g></svg>N</figcaption></figure>';
    }

    function chart_svg(series, at, t0) {
        var W = 680, H = 230, L = 30, B = 24, from = Math.max(0, Math.min(series[0].list.length-120, Math.floor(at/24)*24-48)), low = 99, high = -99;
        series.forEach(function(s) { for (var i=from; i<from+120; i++) { low = Math.min(low, s.list[i]); high = Math.max(high, s.list[i]); } });
        low = Math.floor(low/5)*5; high = Math.ceil(high/5)*5;
        function X(i) { return L+i/119*(W-L-2); }
        function Y(t) { return 8+(high-t)/(high-low)*(H-B-8); }
        var out = "";
        for (var t=low; t<=high; t+=5) out += '<line x1="'+L+'" x2="'+W+'" y1="'+Y(t)+'" y2="'+Y(t)+'" stroke="#ddd"/><text x="'+(L-5)+'" y="'+(Y(t)+4)+'" text-anchor="end">'+t+"</text>";
        for (var d=0; d<5; d++) out += '<text x="'+X(d*24+12)+'" y="'+(H-6)+'" text-anchor="middle">'+new Date(t0+(from+d*24+12)*3600e3).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })+"</text>";
        series.forEach(function(s) {
            for (var i=0, p=[]; i<120; i++) p.push(X(i).toFixed(1)+","+Y(s.list[from+i]).toFixed(1));
            out += '<polyline points="'+p.join(" ")+'" fill="none" stroke="'+s.colour+'" stroke-width="2"/>';
        });
        return '<div class="key">'+series.map(function(s) { return '<span><i style="background:'+s.colour+'"></i>'+esc(s.name)+"</span>"; }).join("")+'</div><svg class="chart" viewBox="0 0 '+W+" "+H+'" role="img" aria-label="Temperatures over five days">'+out+"</svg>";
    }

    var CSS = "body{font:14px/1.5 system-ui,sans-serif;color:#1d2733;max-width:800px;margin:0 auto;padding:20px}h1{font-size:24px;margin:0}h2{font-size:17px;margin:28px 0 8px;border-bottom:2px solid #1d2733;padding-bottom:3px;break-after:avoid}h3{font-size:14px;margin:18px 0 6px;break-after:avoid}"+
        "p{margin:6px 0}.m,small{color:#5b6673}.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;vertical-align:top;padding:5px 8px 5px 0;border-bottom:1px solid #dde1e6}th{vertical-align:bottom;color:#5b6673;font-size:12px}.n{text-align:right;font-variant-numeric:tabular-nums}tr{break-inside:avoid}tfoot td{font-weight:bold}"+
        ".big{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}.big div{flex:1 1 170px;border:1px solid #cfd5dc;border-radius:8px;padding:10px 12px}.big b{display:block;font-size:22px}.note{border-left:4px solid #e0902a;background:#fdf5e9;padding:8px 12px;margin:10px 0;break-inside:avoid}ul{margin:6px 0;padding-left:20px}"+
        ".floors{display:flex;flex-wrap:wrap;gap:16px}figure{flex:1 1 280px;margin:0;break-inside:avoid}figure svg{width:100%;max-height:380px}polygon{stroke:#1d2733;stroke-width:.06}figure text{text-anchor:middle}figcaption{text-align:center;color:#5b6673}figure svg.north{width:16px;height:16px;margin:0 3px 0 10px;vertical-align:-3px}.size{white-space:nowrap}.chart{width:100%}.chart text{font-size:11px;fill:#5b6673}.fig{break-inside:avoid}"+
        ".key{display:flex;gap:16px;font-size:12px}.key i{display:inline-block;width:16px;height:3px;margin-right:5px;vertical-align:middle}.in{color:#2b7a3d;font-weight:600}.out{color:#c0321f;font-weight:600}.bar{text-align:right;margin-bottom:10px}button{font:inherit;padding:7px 14px;cursor:pointer}"+
        "*{-webkit-print-color-adjust:exact;print-color-adjust:exact}@page{size:A4;margin:15mm}@media print{body{padding:0;max-width:none;font-size:11pt}.bar{display:none}.wide{overflow:visible}table{font-size:9.5pt}}";

    function mark(ok, yes, no) { return '<span class="'+(ok ? "in" : "out")+'">'+(ok ? "✓ "+yes : "✕ "+no)+"</span>"; }

    function page(x) {
        var q = x.q, plan = x.plan, c = plan.cooling || {}, house = c.house || {}, file = x.weather.key==="file", loads = !!x.sizing && !!x.active, out = [], first = x.rows[0];
        var cooled = q.input.cooling.units.map(function(u) { return u.room; }), bare = x.rows.some(function(r) { return r.bare!==null; });
        function add(s) { out.push(s); }
        function section(title, html) { add("<h2>"+title+"</h2>"+html); }

        add('<div class="bar"><button onclick="window.print()">Print or save as PDF</button></div>');
        add("<h1>Summer temperatures and cooling</h1><p class=\"m\">"+(x.name ? "<b>"+esc(x.name)+"</b>, " : "")+esc(x.date)+". Made with HeatLoss.js</p>");
        add('<div class="big"><div>Warmest room, no cooling<b>'+first.peak.value.toFixed(1)+" °C</b><small>"+esc(first.name)+", "+when(first.peak.time)+"</small></div>"+
            (loads ? "<div>Cooling, highest all together<b>"+(x.active.peak.cooling.value/1000).toFixed(1)+" kW</b><small>"+when(x.active.peak.cooling.time)+", into the rooms' air</small></div>"+
                     "<div>Heat pump, with drying and margin<b>"+(x.sizing.pump/1000).toFixed(1)+" kW</b><small>"+Math.round(q.design.system.margin*100)+"% margin"+(q.design.system.basis==="ten" ? ", on the load passed for 10 hours" : "")+"</small></div>" : "")+"</div>");
        if (x.missing.length) add('<p class="note"><b>No cooling loads are given</b>, as these are still guesses and could put a bedroom\'s load out by nearly half: '+esc(x.missing.join(", "))+".</p>");
        add('<p class="note">An estimate from an hour by hour model. It has not been compared with measurements in a real house. Damp in the air is not modelled.</p>');

        // ---- rooms
        var floors = plan.levels.map(function(l) { return floor_svg(plan, l, x.rows); }).join("");
        var html = "<p>With "+(q.input.windows.some(function(w) { return w.measures.length; }) ? "the shades and" : "no shades, and with the")+" window opening listed below, and no active cooling. Temperatures are as felt: the mean of the air and the surfaces round it.</p>"+
            '<div class="floors">'+floors+'</div><p class="m">The hottest hour of each room. The darker, the hotter.</p>'+table(["Room", "#Hottest hour", "When", "#Hours over 26 °C"].concat(bare ? ["#Hottest with no shades, windows shut"] : []), x.rows.map(function(r) {
                return [esc(r.name), "<b>"+r.peak.value.toFixed(1)+" °C</b>", when(r.peak.time), whole(r.hours)].concat(bare ? [r.bare===null ? "–" : r.bare.toFixed(1)+" °C"] : []);
            }));
        if (x.series) html += '<div class="fig"><h3>'+esc(x.shown)+", its warmest days</h3>"+chart_svg(x.series, x.at, x.t0)+'<p class="m">°C through the day.</p></div>';
        section("Rooms with no active cooling", html);

        // ---- cooling
        if (loads) {
            var s = x.sizing, sys = q.design.system, by = {};
            x.rows.forEach(function(r) { by[r.id] = r; });
            html = table(["Room", "#Air held at", "#Highest load", "When", "#With margin", "#Fan coils give at that", "#Air reaches with it"], s.rooms.map(function(u) {
                var r = by[u.id];
                return [esc(u.name), u.setpoint+" °C", r.load===null ? "–" : "<b>"+whole(r.load)+" W</b>", r.load===null ? "–" : when(r.load_at), whole(u.need)+" W", u.has>0 ? whole(u.has)+" W" : "none", u.reaches===null ? "–" : u.reaches.toFixed(1)+" °C"+(u.over ? "<br><small>"+u.over+" h over</small>" : "")];
            }), ["All together", "", whole(x.active.peak.cooling.value)+" W", when(x.active.peak.cooling.time), "", "", ""]);
            html += '<p class="m">Loads are what has to be taken from the air of each room. Rooms peak at different hours, so all together is less than their sum. The margin of '+Math.round(sys.margin*100)+"% is added to "+(sys.basis==="ten" ? "the load passed for 10 hours of the year" : "the highest hour")+". A room is over when its air is more than half a degree above its setting.</p>";
            html += "<p>Water at "+sys.flow+" °C out and "+sys.back+" °C back. Heat pump: "+(sys.pump>0 ? "gives at most "+(sys.pump/1000).toFixed(1)+" kW" : "no limit entered")+(sys.hot_water ? ", and stops for hot water from "+clock(sys.hot_water[0])+" to "+clock(sys.hot_water[1]) : "")+". One fifth of the cooling is taken to go into drying the air.</p>";
            html += "<p>About <b>"+whole(Math.round(x.active.totals.cooling/10)*10)+" kWh</b> of cooling in the year. This is approximate: in a low-energy house it is good only to a factor of two.</p>";
            if (x.warnings.length) html += "<h3>To look at</h3>"+list(x.warnings.map(esc));
            section("Active cooling", html);
        } else if (!cooled.length) section("Active cooling", "<p>No rooms are set to be cooled.</p>");

        // ---- windows
        section("Windows and shades, one by one", table(["Window", "#Glass m²", "#g-value", "Opened", "Shades", "Overhangs and fins"], q.input.windows.filter(function(w) { return w.glass>0; }).map(function(w) {
            var fixed = fixed_text(w);
            return [esc(q.names[w.room])+"<br><small class=\"size\">"+(w.tilt!==undefined ? "rooflight"+(w.tilt>0 ? ", "+side(w.azimuth) : "") : side(w.azimuth))+", "+w.width.toFixed(2)+" × "+w.height.toFixed(2)+" m</small>", w.glass.toFixed(1), esc(w.g), esc(opening_text(w, plan)), esc(shades_text(w)), esc(fixed || "None")];
        }))+'<p class="m">g-value: the share of the sun\'s heat that the glass lets through. Windows are not opened to cool the house while it is warmer outdoors, unless set to be.</p>');

        // ---- what it rests on
        var own = Object.keys(c.rooms || {}).some(function(k) { return c.rooms[k].gains!==undefined || c.rooms[k].items; }), set_up = house.horizon!==undefined || (c.site || {}).horizon!==undefined;
        html = table(["", ""], [
            ["Weather", (file ? "From a file, "+esc(x.weather.label)+" ("+esc(x.weather.source)+"). Check whether it is a real or a design year" : "A real year, "+esc(x.weather.label)+", from Open-Meteo.com (CC BY 4.0). Not a design year")+". It reaches "+x.weather.summary.max.toFixed(1)+" °C, with "+x.weather.summary.days_over_25+" days of 25 °C or more."],
            ["Place", esc(c.site.lat)+", "+esc(c.site.lon)],
            ["Surroundings", set_up ? esc(horizon_text(house.horizon!==undefined ? house.horizon : c.site.horizon)) : "<b>Not entered.</b> Assumed to hide the lowest "+P.HOUSE.horizon+"° of sky all round"],
            ["Build-up", Object.keys(BUILDS).map(function(k) { var b = (house.build || {})[k]; return BUILDS[k]+": "+(b ? esc(b) : P.HOUSE.build[k]+" (assumed)"); }).join(". ")+"."],
            ["People and appliances", (own ? "As entered for some rooms, and otherwise typical" : "Typical")+" for how each room is used. These are for expected use, not the heavier figures of TM59."]
        ].map(function(r) { return ["<b>"+r[0]+"</b>", r[1]]; }));
        var lists = x.plan.rooms.filter(function(r) { var s = (c.rooms || {})[r.id] || {}; return s.items && s.gains===undefined; });
        if (lists.length) html += "<h3>People, lights and appliances entered</h3>"+table(["Room", "What is in it, with its average heat", "#Average"], lists.map(function(r) {
            var g = G.read(c.rooms[r.id].items);
            return [esc(x.q.names[r.id]), g.rows.map(function(q) { return esc((q.item.living && q.item.count!==1 ? +q.item.count.toFixed(2)+" × " : "")+q.name)+" "+q.mean.toFixed(q.mean<9.95 ? 1 : 0)+" W"; }).join(", ") || "Nothing", whole(g.mean)+" W"];
        }));
        section("What this rests on", html);

        // ---- checks
        if (x.document_o || x.tested.length) {
            html = "<p>For new homes, as <b>indications only</b>. They are not a formal assessment, which needs CIBSE's own weather file, a competent assessor and approved software.</p>";
            var o = x.document_o;
            if (o) {
                function amount(r, v) { return (r.unit ? v.toFixed(1) : +v.toFixed(2))+(r.unit==="%" ? "%" : r.unit ? " "+r.unit : ""); }
                html += "<h3>"+esc(o.title)+"</h3>"+(o.exempt ? "<p>The sums may not be needed. Windows open on opposite sides, and Wales takes such a house to comply if it also meets Approved Document F and the rules on noise, pollution, security and falls (Table 1.1). Ask building control.</p>" : "")+
                    table(["", "#Now", "#Limit", "", "Clause"], o.rows.map(function(r) { return [esc(r.what), amount(r, r.value), (r.at_least ? "≥ " : "≤ ")+amount(r, r.limit), mark(r.ok, "Meets", "Misses"), esc(r.clause)]; }))+'<p class="m">'+esc(o.about.join(" "))+"</p>";
            }
            x.tested.forEach(function(t) {
                var seen = [];
                t.rooms.forEach(function(r) { r.tests.forEach(function(k) { if (!seen.some(function(z) { return z.what===k.what; })) seen.push(k); }); });
                html += "<h3>"+esc(t.title)+": "+mark(t.ok, "within limits", "over limits")+"</h3>"+table(["Room"].concat(seen.map(function(k) { return "#"+k.what+", at most "+k.limit+(k.unit==="%" ? "%" : ""); })), t.rooms.map(function(r) {
                    return [esc(r.name)].concat(seen.map(function(k) {
                        var z = r.tests.filter(function(z) { return z.what===k.what; })[0];
                        if (!z) return "";
                        var v = z.unit==="%" ? z.value.toFixed(Math.abs(z.value-z.limit)<0.05 ? 2 : 1)+"%" : z.value;
                        return z.ok ? v : '<span class="out">✕ '+v+"</span>";
                    }));
                }))+'<p class="m">'+esc(seen.map(function(k) { return k.what+": "+k.clause; }).join(". ")+". "+t.about.join(" "))+"</p>";
            });
            if (x.tested.length) html += "<p>TM59 was run on the weather above"+(file ? "" : ", which is not the CIBSE design year it asks for")+", with its own people, appliances and window opening. A room close to a limit can fall either side of it.</p>";
            else html += "<p>TM59 has not been run on this design.</p>";
            html += list(x.remarks.map(esc))+"<h3>Document O also asks about</h3>"+list(x.reminders.map(esc));
        } else html = "<p>Approved Document O and TM59 were not checked.</p>";
        section("Overheating checks", html);

        section("Assumed, as the plan does not say", list(q.assumed.map(function(a) { return esc(a.what)+": <b>"+esc(a.value)+"</b>"+(a.where.length ? " <small>"+(a.where.length>3 ? a.where.length+" places" : esc(a.where.join("; ")))+"</small>" : ""); }))+(q.notes.length ? "<h3>Notes</h3>"+list(q.notes.map(esc)) : ""));
        section("Method", '<p>A heat balance of every room and surface each ten minutes, through a year of hourly weather, with the sun through each window and its shades, heat stored in the building, and air moving through windows and between rooms. It has been tested on the cases of ASHRAE Standard 140. How it works, its tests and its limits: <a href="https://github.com/TrystanLea/heatlossjs/blob/master/docs/cooling-methodology.md">github.com/TrystanLea/heatlossjs, docs/cooling-methodology.md</a></p>');
        return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+esc((x.name ? x.name+", " : "")+"cooling report")+"</title><style>"+CSS+"</style></head><body>"+out.join("\n")+"</body></html>";
    }

    return { page: page, shade_text: shade_text, in_use: in_use };
})();

if (typeof module!=="undefined" && module.exports) module.exports = cooling_report;
