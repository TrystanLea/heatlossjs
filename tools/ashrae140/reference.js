// Reads the example results of six programs (BSIMAC, CSE, DeST, EnergyPlus, ESP-r, TRNSYS) from the workbook that
// BESTEST-GSR gives out, RESULTS5-2A.xlsx: ASHRAE Standard 140-2020, Informative Annex B8. Lowest, highest and mean.
// The standard says that these are examples, and not limits to pass.
//
// read(file) returns { "600": { heating: { min, max, mean }, ... }, "sun S": { on, through }, ... }
var fs = require('fs'), zlib = require('zlib');

// Files in a zip, by way of the list at its end
function unzip(buffer) {
    var end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])), at = buffer.readUInt32LE(end+16), count = buffer.readUInt16LE(end+10), files = {};
    for (var i=0; i<count; i++) {
        var method = buffer.readUInt16LE(at+10), size = buffer.readUInt32LE(at+20), name = buffer.readUInt16LE(at+28), start = buffer.readUInt32LE(at+42);
        files[buffer.toString("utf8", at+46, at+46+name)] = { method: method, size: size, start: start };
        at += 46 + name + buffer.readUInt16LE(at+30) + buffer.readUInt16LE(at+32);
    }
    return function(name) {
        var f = files[name];
        if (!f) throw new Error("No "+name+" in the workbook");
        var from = f.start + 30 + buffer.readUInt16LE(f.start+26) + buffer.readUInt16LE(f.start+28), data = buffer.subarray(from, from+f.size);
        return (f.method ? zlib.inflateRawSync(data) : data).toString("utf8");
    };
}
function text(xml) { return xml.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"); }
function attribute(tag, name) { var m = tag.match(new RegExp('\\b'+name+'="([^"]*)"')); return m && m[1]; }

// Each sheet as rows of { column letter: value }
function sheets(file) {
    var get = unzip(fs.readFileSync(file)), links = {}, strings = (get("xl/sharedStrings.xml").match(/<si>[\s\S]*?<\/si>/g) || []).map(text);
    (get("xl/_rels/workbook.xml.rels").match(/<Relationship [^>]*>/g) || []).forEach(function(r) { links[attribute(r, "Id")] = attribute(r, "Target"); });
    return (get("xl/workbook.xml").match(/<sheet [^>]*>/g) || []).filter(function(s) { return /^Tables \d/.test(attribute(s, "name")); }).map(function(s) {
        return (get("xl/"+links[attribute(s, "r:id")].replace(/^\/?(xl\/)?/, "")).match(/<row [^>]*[^\/]>[\s\S]*?<\/row>/g) || []).map(function(row) {
            var cells = {};
            (row.match(/<c [^>]*[^\/]>[\s\S]*?<\/c>/g) || []).forEach(function(c) {
                var v = c.match(/<v>([\s\S]*?)<\/v>/);
                if (v) cells[attribute(c, "r").replace(/\d/g, "")] = attribute(c, "t")==="s" ? strings[1*v[1]] : attribute(c, "t")==="str" ? text(v[1]) : 1*v[1];
            });
            return cells;
        });
    });
}

// Table: what it holds, its columns for min, max and mean, and what its rows are called if not by case.
// Table 5 has three parts one after another, each with its own line of headings
var PLAIN = ["I", "J", "K"], DATED = ["AA", "AB", "AC"];
var TABLES = { "B8-1": ["heating", PLAIN], "B8-2": ["cooling", PLAIN], "B8-3": ["peak_heating", DATED], "B8-4": ["peak_cooling", DATED], "B8-5": [["max", "min", "mean"], DATED],
               "B8-13": ["on", PLAIN, "sun "], "B8-14": ["through", PLAIN, "sun "], "B8-15": ["through", PLAIN, "sun ", " shaded"] };
var SIDE = { Horizontal: "H", North: "N", East: "E", South: "S", West: "W" };

function read(file) {
    var out = {};
    sheets(file).forEach(function(rows) {
        var table = null, part = -1;
        rows.forEach(function(row) {
            var label = String(row.B===undefined ? "" : row.B).trim(), title = label.match(/^Table (B8-\w+)\./);
            if (title) { table = TABLES[title[1]]; part = -1; return; }
            if (!table) return;
            var c = table[1], name;
            if (row[c[0]]==="Min") { part++; return; }
            if (typeof row[c[0]]!=="number" || typeof row[c[2]]!=="number") return;
            if (table[2]) {
                var side = label.match(/^(?:(\d+) )?(Horizontal|North|East|South|West)\b/);
                if (!side || side[1]>630) return;       // 660 and 670 have other glass
                name = table[2]+SIDE[side[2]]+(table[3] || "");
            } else name = (label.match(/^\d{3}(FF)?/) || [])[0];
            if (!name) return;
            var what = Array.isArray(table[0]) ? table[0][part] : table[0];
            (out[name] = out[name] || {})[what] = { min: row[c[0]], max: row[c[1]], mean: row[c[2]] };
        });
    });
    return out;
}

module.exports = { read: read };
