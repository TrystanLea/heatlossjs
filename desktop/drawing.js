// Picture of a plan as a list of shapes in pixels, for image.go to paint in order:
//   { points: [[x,y],..], fill: [r,g,b] }
//   { line: [x1,y1,x2,y2], width, colour: [r,g,b] }
//   { text, x, y, size, colour, align: "start"|"middle"|"end" }   y is the middle of the text
// floor: the name or id of one floor, "" for all. edges: show the number of every edge.
function plan_drawing(plan, floor, edges) {
    var M = floorplan_model;
    var WALLS = [
        ["external",  [38,49,59],    "outside wall"],
        ["internal",  [123,135,148], "to a heated room"],
        ["unheated",  [192,122,44],  "to an unheated space"],
        ["boundary",  [138,79,191],  "to another temperature"],
        ["hidden",    [230,0,126],   "counts as outside, but closed in"]
    ];
    var BANDS = { external: [169,178,188], boundary: [196,176,216], unheated: [226,200,166] };
    var INK = [38,49,59], SOFT = [95,108,120], PINK = [230,0,126];
    var MAX = 1900, MAX_SCALE = 110, MARGIN = 46, TITLE = 30, MAX_WM2 = 100;

    var levels = plan.levels.filter(function(l) { return !floor || l.id==floor || (l.name||"").toLowerCase()==floor.toLowerCase(); });
    if (!levels.length) throw new Error('There is no floor "'+floor+'", the plan has: '+plan.levels.map(function(l) { return l.name || l.id; }).join(", "));

    var a = M.analyse(plan), hidden = wall_check.hidden_walls(plan, a);
    config = a.config;
    calculate();
    var calc = config;

    // The same area for every floor, so that they line up
    var pts = [];
    plan.rooms.forEach(function(r) { pts = pts.concat(r.points); });
    a.walls.forEach(function(w) { if (w.band) pts = pts.concat(w.band); });
    plan.openings.forEach(function(op) { pts.push([op.x, op.y]); });
    if (!pts.length) pts = [[0,0],[10,8]];
    var box = M.bbox(pts);
    var x1 = box.x1-0.4, y1 = box.y1-0.4, w = box.x2-box.x1+0.8, h = box.y2-box.y1+0.8;

    // Floors in a row or a column, whichever gives the larger drawing
    function fit(columns, rows) {
        return Math.min(MAX_SCALE, (MAX/columns-MARGIN)/w, (MAX/rows-MARGIN-TITLE)/h);
    }
    var n = levels.length, row = fit(n, 1)>=fit(1, n), scale = Math.max(5, row ? fit(n, 1) : fit(1, n));
    var cell_w = w*scale+MARGIN, cell_h = h*scale+MARGIN+TITLE;
    var size = Math.max(11, Math.min(16, scale*0.25));
    var head = 40, foot = 64;
    var width = Math.max(720, cell_w*(row ? n : 1)+24), height = cell_h*(row ? 1 : n)+head+foot;

    var shapes = [], used = {};
    function polygon(points, fill) { shapes.push({ points: points, fill: fill }); }
    function line(x1, y1, x2, y2, width, colour) { shapes.push({ line: [x1,y1,x2,y2], width: width, colour: colour }); }
    function text(s, x, y, size, colour, align) { shapes.push({ text: String(s), x: x, y: y, size: size, colour: colour, align: align || "start" }); }
    function text_width(s, size) { return s.length*size*0.55; }
    function wall_class(w) {
        if (w.kind=='external') return w.boundary=='external' ? 'external' : 'boundary';
        return /^unheated/.test(w.kind) ? 'unheated' : w.kind;
    }

    // The point in a room with the most space for a label, which is wider than it is high
    function label_point(points) {
        var b = M.bbox(points), list = M.edges(points), c = M.centroid(points), best = null;
        for (var i=0; i<=24; i++) for (var j=0; j<=24; j++) {
            var x = i==24 ? c[0] : b.x1+(b.x2-b.x1)*(i+0.5)/24, y = i==24 ? c[1] : b.y1+(b.y2-b.y1)*(j+0.5)/24;
            if (!M.point_in_polygon(x, y, points)) continue;
            var d = 1e9;
            list.forEach(function(e) {
                var ax = e.x1/2, bx = e.x2/2, dx = bx-ax, dy = e.y2-e.y1, l = dx*dx+dy*dy;
                var t = l>0 ? Math.max(0, Math.min(1, ((x/2-ax)*dx+(y-e.y1)*dy)/l)) : 0;
                d = Math.min(d, Math.sqrt(Math.pow(ax+t*dx-x/2, 2)+Math.pow(e.y1+t*dy-y, 2)));
            });
            d -= 0.02*(Math.abs(x-c[0])+Math.abs(y-c[1]));
            if (!best || d>best.d) best = { x: x, y: y, d: d };
        }
        return best || { x: c[0], y: c[1] };
    }

    // Words in lines that fit a width
    function wrap(s, width, size) {
        var lines = [];
        s.split(/\s+/).forEach(function(word) {
            var last = lines.length-1;
            if (last>=0 && text_width(lines[last]+" "+word, size)<=width) lines[last] += " "+word;
            else lines.push(word);
        });
        return lines;
    }

    function draw_level(level, left, top) {
        var ox = left+MARGIN, oy = top+TITLE+MARGIN/2;
        function sx(x) { return ox+(x-x1)*scale; }
        function sy(y) { return oy+(y-y1)*scale; }
        function poly(points) { return points.map(function(p) { return [sx(p[0]), sy(p[1])]; }); }
        var on = function(x) { return x.level==level.id; };
        var rooms = plan.rooms.filter(on), walls = a.walls.filter(on), openings = plan.openings.filter(on);

        text(level.name || level.id, ox, top+TITLE/2, 18, INK);

        // Grid, numbered with the coordinates in the file
        var step = [1,2,5,10,20,50].filter(function(s) { return s*scale>=28; })[0] || 100, v;
        for (v=Math.ceil(x1/step)*step; v<=x1+w; v+=step) {
            line(sx(v), sy(y1), sx(v), sy(y1+h), 1, v==0 ? [170,180,190] : [226,231,236]);
            text(v, sx(v), sy(y1)-9, 12, SOFT, "middle");
        }
        for (v=Math.ceil(y1/step)*step; v<=y1+h; v+=step) {
            line(sx(x1), sy(v), sx(x1+w), sy(v), 1, v==0 ? [170,180,190] : [226,231,236]);
            text(v, sx(x1)-6, sy(v), 12, SOFT, "end");
        }

        walls.forEach(function(w) { if (w.band) polygon(poly(w.band), BANDS[wall_class(w)] || [205,211,217]); });
        rooms.forEach(function(r) {
            var rc = r.heated && calc.rooms[a.names[r.id]];
            polygon(poly(r.points), !r.heated ? [222,224,227] : rc && rc.area>0 ? M.heat_colour(rc.heat/rc.area/MAX_WM2) : [234,243,250]);
        });
        walls.forEach(function(w) {
            var c = wall_class(w), style = WALLS.filter(function(s) { return s[0]==c; })[0];
            if (style) used[c] = true;
            line(sx(w.x1), sy(w.y1), sx(w.x2), sy(w.y2), c=='external' ? 3 : 2, style ? style[1] : [123,135,148]);
        });
        openings.forEach(function(op) {
            var rect = M.opening_rect(op, M.opening_host(op, walls));
            used.openings = true;
            if (rect) { polygon(poly(rect), op.kind=='door' ? [168,100,42] : [63,167,224]); return; }
            var d = M.opening_dir(op), l = op.width/2;   // not on a wall
            used.loose = true;
            line(sx(op.x-d[0]*l), sy(op.y-d[1]*l), sx(op.x+d[0]*l), sy(op.y+d[1]*l), 7, [255,0,0]);
        });
        rooms.forEach(function(r) {
            var places = M.radiator_places(plan, r);
            r.radiators.forEach(function(rad, i) {
                var rect = places[i] && M.radiator_rect(r, { length: rad.length, place: places[i].place }, 0.1);
                if (rect) { polygon(poly(rect), [120,20,90]); used.radiators = true; }
            });
        });
        // Number of an edge, inside the room
        function number(i, x, y, e, colour) { text(i, sx(x)-e.nx*12, sy(y)-e.ny*12, 12, colour, "middle"); }
        var flagged = {};
        hidden.forEach(function(s) {
            if (s.wall.level!=level.id) return;
            used.hidden = true;
            flagged[s.wall.room+"/"+s.wall.edge] = true;
            line(sx(s.x1), sy(s.y1), sx(s.x2), sy(s.y2), 6, PINK);
            number(s.wall.edge, (s.x1+s.x2)/2, (s.y1+s.y2)/2, s.wall, PINK);
        });

        rooms.forEach(function(r) {
            var at = label_point(r.points), rc = calc.rooms[a.names[r.id]], room_w = 0, k;
            // width of the room at the label
            for (k=1; k<400 && M.point_in_polygon(at.x-k*0.05, at.y, r.points) && M.point_in_polygon(at.x+k*0.05, at.y, r.points); k++) room_w = k*0.1*scale;
            var b = M.bbox(r.points), room_h = (b.y2-b.y1)*scale;
            var lines = wrap(a.names[r.id], Math.max(40, room_w), size).map(function(s) { return [s, INK]; });
            var rest = !r.heated ? ["unheated"] : rc ? [Math.round(rc.heat)+" W", Math.round(rc.temperature*10)/10+"°C", rc.area.toFixed(1)+" m²"] : [];
            if (rest.length==3 && text_width(rest[1]+" · "+rest[2], size)<=room_w) rest.splice(1, 2, rest[1]+" · "+rest[2]);
            rest.forEach(function(s) { if ((lines.length+1)*size*1.2<=room_h) lines.push([s, [70,82,94]]); });
            lines.forEach(function(l, i) { text(l[0], sx(at.x), sy(at.y)+(i-(lines.length-1)/2)*size*1.2, size, l[1], "middle"); });
        });

        // Off the middle, where radiators and labels are more likely to be
        if (edges) rooms.forEach(function(r) {
            M.edges(r.points).forEach(function(e, i) {
                if (e.len<M.EPS || flagged[r.id+"/"+i]) return;
                number(i, e.x1+(e.x2-e.x1)*0.2, e.y1+(e.y2-e.y1)*0.2, e, [0,90,200]);
            });
        });
    }

    text((plan.project_name || "Untitled")+" · "+Math.round(calc.house.building_heatloss || 0)+" W at "+calc.T.external+"°C outside", 14, 22, 18, INK);
    levels.forEach(function(l, i) { draw_level(l, row ? i*cell_w : 0, head+(row ? 0 : i*cell_h)); });

    // North, as on the plan
    var t = (plan.north||0)*Math.PI/180, cx = width-34, cy = 26;
    polygon([[0,-18],[6,8],[0,3],[-6,8]].map(function(p) {
        return [cx+p[0]*Math.cos(t)-p[1]*Math.sin(t), cy+p[0]*Math.sin(t)+p[1]*Math.cos(t)];
    }), INK);
    text("N", cx-24, cy, 14, INK, "middle");

    // Key
    var kx = 14, ky = height-foot+18;
    function key(label, colour) {
        var l = 24+text_width(label, 13)+18;
        if (kx+l>width && kx>14) { kx = 14; ky += 20; }
        line(kx, ky, kx+18, ky, 5, colour);
        text(label, kx+24, ky, 13, SOFT);
        kx += l;
    }
    WALLS.forEach(function(s) { if (used[s[0]]) key(s[2], s[1]); });
    if (used.openings) { key("window", [63,167,224]); key("door", [168,100,42]); }
    if (used.loose) key("window or door not on a wall, ignored", [255,0,0]);
    if (used.radiators) key("radiator", [120,20,90]);
    [10,50,100].forEach(function(v) { key(v+" W/m²", M.heat_colour(v/MAX_WM2)); });

    return { width: Math.ceil(width), height: Math.ceil(height), shapes: shapes, floors: levels.length, hidden: hidden.length };
}
