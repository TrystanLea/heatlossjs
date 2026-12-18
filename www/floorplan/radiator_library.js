// =========================================
// Radiator library
// =========================================
// Steel panel radiators by type, height and length, with their output at a mean water to room
// difference of 50 K (75/65/20 C)
//
// Outputs are per metre from the Stelrad datasheets, the lower of the Classic Compact and Vita Compact
// ranges, so that other makes are likely to meet them too. K2 600 mm is Flomasta, lower again and the same as
// the sizes in auto_sizer.js. Lengths are those Stelrad list.
//   https://stelrad.com/wp-content/uploads/2022/04/28968_Stelrad-HS_Classic_Web.pdf
//   https://stelrad.com/wp-content/uploads/2022/04/28968_Stelrad-HS_Compact-K3_Web.pdf
//   https://www.stelrad.com/wp-content/uploads/2021/11/26979_Vita-Compact_Web.pdf
//
// Requires: floorplan_model.js (radiator_spec)
var radiator_library = (function() {

    var M = typeof floorplan_model!=='undefined' ? floorplan_model : require("./floorplan_model.js");

    var ALL = [400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1400, 1600, 1800, 2000, 2200, 2400];
    function lengths_between(lo, hi) { return ALL.filter(function(l) { return l>=lo && l<=hi; }); }

    // id: as in radiator_spec(), sizes: { height mm: [W per metre, lengths mm] }
    var TYPES = [
        { id: "K1", name: "Type 11 (K1)", label: "K1 · Type 11", about: "single panel, single convector", sizes: {
            300: [494, [500, 1000, 1500]],
            450: [716, lengths_between(400, 2400)],
            600: [923, lengths_between(400, 2400)],
            700: [1052, lengths_between(400, 2000)] } },
        { id: "P+", name: "Type 21 (P+)", label: "P+ · Type 21", about: "double panel, single convector", sizes: {
            300: [745, [500, 1000, 1500]],
            450: [1055, lengths_between(500, 2000)],
            600: [1345, lengths_between(400, 2000)],
            700: [1532, lengths_between(400, 1400)] } },
        { id: "K2", name: "Type 22 (K2)", label: "K2 · Type 22", about: "double panel, double convector", sizes: {
            300: [981, [500, 1000, 1500, 2000]],
            450: [1371, lengths_between(400, 2400)],
            600: [1709, lengths_between(400, 2400)],
            700: [1960, lengths_between(400, 2000)] } },
        { id: "K3", name: "Type 33 (K3)", label: "K3 · Type 33", about: "triple panel, triple convector", sizes: {
            300: [1349, [1000, 2000]],
            500: [2056, lengths_between(600, 2000).concat([2400])],
            600: [2389, lengths_between(400, 2000).concat([2400])],
            700: [2712, lengths_between(500, 2000)] } }
    ];

    function type(id) { return TYPES.filter(function(t) { return t.id==id; })[0] || null; }

    function heights(id) { var t = type(id); return t ? Object.keys(t.sizes).map(Number) : []; }

    function lengths(id, height) { var t = type(id); return t && t.sizes[height] ? t.sizes[height][1] : []; }

    // Type and size from a radiator's name: { type: null if not one of the library's, height, length: null without a size }
    function identify(name) {
        var m = /^(?:(K1|P\+|K2|K3) )?(\d{3,4})x(\d{3,4})$/.exec(M.radiator_spec(name));
        return m ? { type: m[1] || null, height: 1*m[3], length: 1*m[2] } : { type: null, height: null, length: null };
    }

    // Output at 50 K in W, or null if the size is not in the library. sizes: the auto sizer's
    // catalogue, used first so that both give the same output for a size, the user's own if edited
    function output(id, height, length, sizes) {
        var own = (sizes || []).filter(function(c) {
            return c.heat50k>0 && c.length==length && c.height==height && identify((c.type || "")+" "+c.length+"x"+c.height).type==id;
        })[0];
        if (own) return 1*own.heat50k;
        if (lengths(id, height).indexOf(length)==-1) return null;
        return Math.round(type(id).sizes[height][0]*length/1000);
    }

    function nearest(list, value) {
        return list.reduce(function(best, v) { return Math.abs(v-value)<Math.abs(best-value) ? v : best; }, list[0]);
    }

    // The radiator of a type closest to a size: { name, heat50k, length (m) }, null for an unknown type
    function pick(id, height, length, sizes) {
        if (!type(id)) return null;
        height = nearest(heights(id), height || 600);
        length = nearest(lengths(id, height), length || 1000);
        return { name: type(id).name+" "+length+"x"+height, heat50k: output(id, height, length, sizes), length: length/1000 };
    }

    return { TYPES: TYPES, heights: heights, lengths: lengths, identify: identify, output: output, pick: pick };
})();

if (typeof module!=='undefined') module.exports = radiator_library;
