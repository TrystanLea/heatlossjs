// =========================================
// Underfloor heating design
// =========================================
// design():  the flow temperature each room needs with one slab build-up, see ufh.js for the calculation
// compare(): the same for one room with other pipe spacings and heights
// draw():    section through the slab with its temperatures
//
// Requires: ufh.js, floorplan_model.js, auto_sizer.js
var ufh_designer = (function() {

    var M = floorplan_model;

    var LOOP = 100;             // m, longest loop of pipe
    var COVER = 30;             // mm, over the pipe for the highest position compared
    var SPACINGS = [100, 150, 200, 250, 300];
    var COVERINGS = [{ name: "None", R: 0 }, { name: "Tiles", R: 0.01 }, { name: "Vinyl", R: 0.015 },
                     { name: "Engineered wood", R: 0.1 }, { name: "Carpet, underlay", R: 0.15 }];

    function build_up(from) {
        var b = {};
        for (var k in UFH_DEFAULTS) b[k] = from && from[k]!==undefined && from[k]!==null ? from[k] : UFH_DEFAULTS[k];
        return b;
    }

    // Settings in the plan, filled in where missing. rooms: { room id: { use, spacing } }, spacing null for
    // that of the build-up
    function settings(s) {
        s = Object.assign({ dT: 5, heated: 100, replace: true, rooms: {} }, s);
        s.build_up = build_up(s.build_up || { flooring: 0.1 });
        return s;
    }

    function item(room, s) {
        var own = (s.rooms[room.id] || {}).spacing, share = s.heated>0 ? Math.min(s.heated, 100)/100 : 1;
        var u = Object.assign({ name: "Underfloor heating", area: M.round(M.area(room.points)*share, 1) }, build_up(s.build_up));
        if (own>0) u.spacing = own;
        return u;
    }

    // names: { room id: name in calc }. null if there is nothing to work out
    function design(plan, calc, names) {
        var s = plan.ufh_design, used = {}, by_id = {};
        if (!(s.dT>0)) return null;
        var rooms = plan.rooms.filter(function(r) { return r.heated && calc.rooms[names[r.id]]; }).map(function(r) {
            var e = { id: r.id, name: names[r.id], temperature: 1*r.temperature, radiators: r.radiators, ufh: r.ufh };
            if ((s.rooms[r.id] || {}).use) {
                e.ufh = [item(r, s)];
                if (s.replace) e.radiators = r.radiators.filter(function(rad) { return rad.model=="fancoil"; });
                used[r.id] = e;
            }
            by_id[r.id] = r;
            return e;
        });
        if (!Object.keys(used).length) return null;

        var result = { rows: [], others: 0, pipe: 0, loops: 0, extra_down: 0 };
        auto_sizer.required_flow(calc, rooms, s.dT).rooms.forEach(function(f) {
            var e = used[f.id];
            if (!e) {
                result.others = result.others===null || f.zone===null ? null : Math.max(result.others, f.zone);
                return;
            }
            var u = e.ufh[0], room = by_id[f.id];
            var row = { room: room, item: u, radiators: e.radiators, need: f.zone_heat, wm2: Math.max(f.zone_heat, 0)/u.area, flow: f.zone,
                        MWT: f.zone===null ? null : f.zone-s.dT/2, surface: null, pipe: u.area*1000/ufh_build_up(u).spacing,
                        below: room.level==plan.levels[0].id ? 1*plan.T.ground : e.temperature };
            if (row.MWT!==null) {
                var state = ufh_state(u, row.MWT, e.temperature, row.below);
                row.surface = state.surface;
                row.surface_max = state.surface_max;
                row.surface_min = state.surface_min;
            }
            result.pipe += row.pipe;
            result.loops += Math.ceil(row.pipe/LOOP);
            result.rows.push(row);
        });
        function order(r) { return r.flow===null ? Infinity : r.flow; }
        result.rows.sort(function(a, b) { return order(a)==order(b) ? 0 : order(b)-order(a); });
        result.first = result.rows[0];
        result.second = result.rows[1] || null;
        result.flow = result.first.flow;
        // each room at the water temperature it needs
        result.rows.forEach(function(r) {
            if (r.MWT!==null) result.extra_down += ufh_resistances(r.item).down_K * (r.MWT-r.room.temperature) * r.item.area;
        });
        return result;
    }

    // Flow temperatures for one row of the design, at the bottom of the slab, as designed and near the top
    function compare(row, dT) {
        var b = ufh_build_up(row.item), top = Math.round(b.slab-b.pipe_diameter-COVER);
        var heights = [0];
        [row.item.pipe_height, top].forEach(function(h) { if (h>0 && heights.indexOf(h)==-1) heights.push(h); });
        heights.sort(function(a, b) { return a-b; });
        var spacings = SPACINGS.slice();
        if (spacings.indexOf(row.item.spacing)==-1) spacings.push(row.item.spacing);
        spacings.sort(function(a, b) { return a-b; });
        return { heights: heights, rows: spacings.map(function(spacing) {
            return { spacing: spacing, flows: heights.map(function(h) {
                var u = Object.assign({}, row.item, { spacing: spacing, pipe_height: h });
                var MWT = auto_sizer.required_MWT(row.radiators, [u], row.need, 1*row.room.temperature);
                return MWT===null ? null : MWT + dT/2;
            }) };
        }) };
    }

    // Blue at the bottom of the range, through sand, to red
    var STOPS = [[0, 79, 127, 163], [0.4, 233, 227, 211], [0.75, 228, 162, 60], [1, 184, 50, 30]];
    function colour(t) {
        t = Math.min(1, Math.max(0, t));
        for (var i=1; i<STOPS.length-1 && t>STOPS[i][0]; i++);
        var a = STOPS[i-1], b = STOPS[i], u = (t-a[0])/(b[0]-a[0]);
        return [1,2,3].map(function(c) { return Math.round(a[c]+(b[c]-a[c])*u); });
    }

    function draw(canvas, u, water, room, below) {
        var W = canvas.clientWidth, H = canvas.clientHeight, ctx = canvas.getContext('2d');
        if (!W || !H) return;
        var dpr = window.devicePixelRatio || 1;
        canvas.width = W*dpr;
        canvas.height = H*dpr;
        ctx.scale(dpr, dpr);

        var state = ufh_state(u, water, room, below), s = state.resistances.slab;
        // two pipe spacings, to scale
        var top = 26, strip = 8, bottom = 38, right = 74;
        var scale = Math.min((W-right)/(2*s.spacing), (H-top-strip-bottom)/s.height);
        var w = 2*s.spacing*scale, h = s.height*scale, x0 = (W-right-w)/2, y0 = top+strip;

        var nx = 40, ny = Math.max(10, Math.min(60, Math.round(nx*s.height/(s.spacing/2))));
        var image = document.createElement('canvas');
        image.width = 4*nx;
        image.height = ny;
        var ictx = image.getContext('2d'), data = ictx.createImageData(4*nx, ny);
        for (var j=0; j<ny; j++) for (var i=0; i<nx; i++) {
            var t = ufh_temperature(state, room, (i+0.5)/nx*s.spacing/2, (1-(j+0.5)/ny)*s.height);
            var c = colour((t-room)/(water-room));
            // mirrored about each pipe, at a quarter and three quarters of the width
            [nx-1-i, nx+i, 3*nx-1-i, 3*nx+i].forEach(function(p) {
                var at = 4*(j*4*nx+p);
                data.data[at] = c[0]; data.data[at+1] = c[1]; data.data[at+2] = c[2]; data.data[at+3] = 255;
            });
        }
        ictx.putImageData(data, 0, 0);
        ctx.drawImage(image, x0, y0, w, h);

        ctx.fillStyle = '#8c9aa6';
        ctx.fillRect(x0, top, w, strip);
        ctx.fillStyle = '#f3e6b7';
        ctx.fillRect(x0, y0+h, w, 12);
        ctx.strokeStyle = '#1f2933';
        ctx.lineWidth = 1;
        [0.25, 0.75].forEach(function(p) {
            ctx.beginPath();
            ctx.arc(x0+w*p, y0+h-s.y0*scale, Math.max(s.radius*scale, 2), 0, 2*Math.PI);
            ctx.fillStyle = 'rgb('+colour(1).join()+')';
            ctx.fill();
            ctx.stroke();
        });

        ctx.fillStyle = '#48525c';
        ctx.font = '11px sans-serif';
        ctx.fillText(state.up.toFixed(1)+" W/m² up", x0, 14);
        ctx.fillText(state.down.toFixed(1)+" W/m² down, "+Math.round(s.spacing*1000)+" mm between pipes", x0, y0+h+28);
        ctx.fillText("covering", x0+w+6, top+strip);
        ctx.fillText(Math.round(s.height*1000)+" mm slab", x0+w+6, y0+h/2+4);
        ctx.fillText("insulation", x0+w+6, y0+h+11);
    }

    return { COVERINGS: COVERINGS, build_up: build_up, settings: settings, item: item, design: design, compare: compare, draw: draw };
})();
