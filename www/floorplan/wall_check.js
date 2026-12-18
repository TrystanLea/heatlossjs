// =========================================
// Check for outside walls that are not outside
// =========================================
// Any wall without a room behind it is taken to be an outside wall. Solid parts of the building,
// e.g. a chimney breast, gaps between rooms wider than plan.wall_gap and rooms that have not been
// drawn then add heat loss that is not there.
//
// Finds the space that can be reached from outside the building by something WIDTH wide, on a grid.
// Outside walls away from that space are closed in by the rooms around them.
//
// Requires: floorplan_model.js
var wall_check = (function() {

    var WIDTH = 0.6;      // m, two outside walls could hardly be closer, measured between their inside faces
    var CELL = 0.05;      // m
    var MAX_CELLS = 400000;
    var STEP = 0.1;       // m, between the points tested along a wall
    var MIN_ROOM = 0.25;  // m, less than this in a room is only the end of a wall, not worth a warning

    // Distance (m) of each cell from the nearest one that is set, to within a few percent
    function distances(set, nx, ny, cell) {
        var d = new Float64Array(nx*ny), far = 1e9, diagonal = cell*Math.SQRT2, i, x, y, v;
        for (i=0; i<d.length; i++) d[i] = set[i] ? 0 : far;
        for (y=0; y<ny; y++) for (x=0; x<nx; x++) {
            i = y*nx+x; v = d[i];
            if (v===0) continue;
            if (x>0) v = Math.min(v, d[i-1]+cell);
            if (y>0) {
                v = Math.min(v, d[i-nx]+cell);
                if (x>0) v = Math.min(v, d[i-nx-1]+diagonal);
                if (x<nx-1) v = Math.min(v, d[i-nx+1]+diagonal);
            }
            d[i] = v;
        }
        for (y=ny-1; y>=0; y--) for (x=nx-1; x>=0; x--) {
            i = y*nx+x; v = d[i];
            if (v===0) continue;
            if (x<nx-1) v = Math.min(v, d[i+1]+cell);
            if (y<ny-1) {
                v = Math.min(v, d[i+nx]+cell);
                if (x<nx-1) v = Math.min(v, d[i+nx+1]+diagonal);
                if (x>0) v = Math.min(v, d[i+nx-1]+diagonal);
            }
            d[i] = v;
        }
        return d;
    }

    // Set the cells with their centre in a polygon
    function fill(set, nx, ny, cell, x0, y0, pts) {
        for (var y=0; y<ny; y++) {
            var py = y0+(y+0.5)*cell, xs = [];
            for (var i=0; i<pts.length; i++) {
                var a = pts[i], b = pts[(i+1)%pts.length];
                if ((a[1]>py)!=(b[1]>py)) xs.push(a[0]+(py-a[1])*(b[0]-a[0])/(b[1]-a[1]));
            }
            xs.sort(function(a, b) { return a-b; });
            for (var k=0; k+1<xs.length; k+=2) {
                var from = Math.max(0, Math.ceil((xs[k]-x0)/cell-0.5)), to = Math.min(nx-1, Math.floor((xs[k+1]-x0)/cell-0.5));
                for (var x=from; x<=to; x++) set[y*nx+x] = 1;
            }
        }
    }

    function check_level(rooms, walls) {
        var pts = [];
        rooms.forEach(function(r) { pts = pts.concat(r.points); });
        var b = floorplan_model.bbox(pts), margin = 2*WIDTH;
        var x0 = b.x1-margin, y0 = b.y1-margin, w = b.x2-b.x1+2*margin, h = b.y2-b.y1+2*margin;
        var cell = Math.max(CELL, Math.sqrt(w*h/MAX_CELLS));
        var nx = Math.ceil(w/cell), ny = Math.ceil(h/cell), i;

        var solid = new Uint8Array(nx*ny);
        rooms.forEach(function(r) { fill(solid, nx, ny, cell, x0, y0, r.points); });
        walls.forEach(function(l) { if (l.other && l.band) fill(solid, nx, ny, cell, x0, y0, l.band); });

        // Where the middle of it can get to, from the corner of the grid
        var room_for = distances(solid, nx, ny, cell);
        var outside = new Uint8Array(nx*ny), stack = [0];
        outside[0] = 1;
        while (stack.length) {
            i = stack.pop();
            var x = i%nx, y = (i-x)/nx;
            [x>0 ? i-1 : -1, x<nx-1 ? i+1 : -1, y>0 ? i-nx : -1, y<ny-1 ? i+nx : -1].forEach(function(j) {
                if (j<0 || outside[j] || room_for[j]<WIDTH/2) return;
                outside[j] = 1;
                stack.push(j);
            });
        }
        var away = distances(outside, nx, ny, cell);

        var found = [];
        walls.forEach(function(l) {
            if (l.kind!='external' || l.boundary!='external') return;
            var n = Math.max(1, Math.round(l.len/STEP)), hidden = 0, run = null;
            for (var k=0; k<n; k++) {
                var f = (k+0.5)/n;
                var px = l.x1+(l.x2-l.x1)*f+l.nx*0.1, py = l.y1+(l.y2-l.y1)*f+l.ny*0.1;
                var cx = Math.floor((px-x0)/cell), cy = Math.floor((py-y0)/cell);
                // At a corner of the building the outside is further away, through the corner of the wall
                if (away[cy*nx+cx] <= WIDTH/2+1.2*l.thick+0.1) { run = null; continue; }
                hidden += l.len/n;
                if (!run) found.push(run = { wall: l, from: k/n });
                run.to = (k+1)/n;
            }
        });
        return found;
    }

    // Stretches of wall: [{ wall, x1, y1, x2, y2, length, heat }], wall from floorplan_model.analyse()
    // heat: what they add to the heat loss, W
    function hidden_walls(plan, analysis) {
        var out = [], by = {};
        plan.rooms.forEach(function(r) { by[r.id] = r; });
        plan.levels.forEach(function(level) {
            var rooms = plan.rooms.filter(function(r) { return r.level==level.id; });
            if (!rooms.length) return;
            check_level(rooms, analysis.walls.filter(function(l) { return l.level==level.id; })).forEach(function(f) {
                var l = f.wall, r = by[l.room], length = l.len*(f.to-f.from);
                var dT = r.temperature-analysis.config.T.external;
                out.push({
                    wall: l, length: length,
                    x1: l.x1+(l.x2-l.x1)*f.from, y1: l.y1+(l.y2-l.y1)*f.from,
                    x2: l.x1+(l.x2-l.x1)*f.to, y2: l.y1+(l.y2-l.y1)*f.to,
                    heat: length*analysis.info[r.id].height*analysis.config.element_type[l.type].uvalue*dT
                });
            });
        });
        return out.filter(function(h) {
            return out.reduce(function(sum, o) { return o.wall.room==h.wall.room ? sum+o.length : sum; }, 0) >= MIN_ROOM;
        });
    }

    // One warning for each room, hidden: from hidden_walls(). With the edge numbers for those working on the file
    function warnings(hidden, names, with_edges) {
        var rooms = {}, order = [];
        hidden.forEach(function(h) {
            var id = h.wall.room;
            if (!names[id]) return;   // deleted since
            if (!rooms[id]) { rooms[id] = { length: 0, heat: 0, edges: [] }; order.push(id); }
            rooms[id].length += h.length;
            rooms[id].heat += h.heat;
            if (rooms[id].edges.indexOf(h.wall.edge)==-1) rooms[id].edges.push(h.wall.edge);
        });
        return order.map(function(id) {
            var r = rooms[id];
            return names[id]+": "+r.length.toFixed(1)+" m of wall "+(with_edges ? "(edge "+r.edges.join(", ")+") " : "")+"counts as outside wall, about "+Math.round(r.heat)+
                " W, but is closed in by the rooms around it";
        });
    }

    return { hidden_walls: hidden_walls, warnings: warnings };
})();
