// =========================================
// Cooling tab of the floor plan builder
// =========================================
// The page loads only this file. It loads the rest of the folder when the tab is first opened. Without its script
// tag the page has no cooling tab, and all else works as before: see "cooling" in floorplan.js.
//
//   cooling_panel.register(app)          adds <cooling-panel :plan :selected @change @pick @paint @coil>
//                                        coil: a fan coil is wanted in the room of this id
//   cooling_panel.reset()                forget results, for when another plan is opened
//   cooling_panel.show_air(on)           temperatures of the air, or as felt
//   cooling_panel.type_renamed(plan, from, to), cooling_panel.extra_removed(plan, room, i)
//                                        keep the settings in plan.cooling with what they belong to
//
// paint: { from, to, air, rooms: { room id: { value, text, short, sub } } }, to show on the plan. value: 0 to 1 for its colour, short: text for narrow rooms
// Requires: vue 3, floorplan_model.js. Settings are described in cooling_plan.js
var cooling_panel = (function() {

    var SRC = document.currentScript.getAttribute("src"), FOLDER = SRC.replace(/[^\/]*$/, ""), VERSION = (SRC.match(/\?.*$/) || [""])[0];
    var WEATHER_KEY = "heatlossjs_cooling_weather";
    // Years kept with the app, as Open-Meteo gives them, so the example opens without asking for them. By place_key, from the page
    var KEPT = { "53.12,-4.13,2022": "examples/weather_llanberis_2022.json" };
    var COLD = 22, HOT = 34;            // ends of the colours on the plan, C
    var COLOURS = { outdoors: "#8a8a8a", passive: "#f47230", active: "#257de0" };
    var HORIZON = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    var BUILDS = [["wall", "Outside walls", { light: "Light: timber frame", medium: "Medium: cavity, block inside", heavy: "Heavy: solid masonry, insulated outside" }],
                  ["roof", "Roof or top ceiling", { light: "Light: plasterboard", medium: "Medium: boarded with timber", heavy: "Heavy: concrete" }],
                  ["floor", "Floors on the ground", { light: "Light: timber boards", medium: "Medium: screed on insulation", heavy: "Heavy: concrete slab on insulation" }],
                  ["inside", "Inside walls", { light: "Light: plasterboard", medium: "Medium: blockwork", heavy: "Heavy: thick masonry" }],
                  ["upper", "Upper floors", { light: "Light: timber", medium: "Medium: timber with screed", heavy: "Heavy: concrete" }]];
    var USES = ["bedroom", "living", "kitchen", "study", "bathroom", "circulation", "utility", "other"], LIVED_IN = ["bedroom", "living", "kitchen", "study"];
    var WAYS = [["shut", "Kept shut"], ["warm", "100 mm when warm"], ["fine", "Wide on fine days"], ["night", "200 mm at night when warm"], ["fine+night", "On fine days and at night"]];
    var SHADES = [["outside", "Outside blind or shutter"], ["inside", "Inside blind or curtain"], ["canopy", "Awning, fixed to the house"], ["sail", "Sail, put up by hand"]];
    var TIMES = [["always", "Always", undefined], ["summer", "May to September", { months: [5, 9] }], ["warm", "Days over 20 °C", { reaches: 20 }], ["heatwave", "In heatwaves", { months: [5, 9], reaches: 22, running: 2 }]];

    var HOT_WATER = [["night", "2:00 to 4:00", [2, 4]], ["day", "13:00 to 14:30", [13, 14.5]], ["evening", "18:00 to 19:30", [18, 19.5]]];
    var SPEEDS = ["low", "medium", "high"];
    var OVER = 0.5;                     // K above its setting that a room's air may go before it counts as not held

    function clone(x) { return x===undefined ? undefined : JSON.parse(JSON.stringify(x)); }
    function same(a, b) { return JSON.stringify(a)===JSON.stringify(b); }

    // Put a setting in plan.cooling, or take it out if value is undefined, with anything that leaves empty
    function put(plan, path, value) {
        if (value==="" || value===null || typeof value==="number" && !isFinite(value)) value = undefined;
        var at = plan, trail = [], keys = ["cooling"].concat(path), last = keys.pop();
        for (var i=0; i<keys.length; i++) {
            if (at[keys[i]]===undefined) { if (value===undefined) return; at[keys[i]] = {}; }
            trail.push([at, keys[i]]);
            at = at[keys[i]];
        }
        if (value!==undefined) { at[last] = value; return; }
        delete at[last];
        while (trail.length) { var t = trail.pop(); if (Object.keys(t[0][t[1]]).length) break; delete t[0][t[1]]; }
    }
    function get(plan, path) { return ["cooling"].concat(path).reduce(function(at, k) { return at===undefined || at===null ? undefined : at[k]; }, plan); }

    // ---------------------------------------------------------------------
    // What is kept while other tabs are shown
    // ---------------------------------------------------------------------
    var store = Vue.reactive({
        loaded: false, problem: null,
        weather: null,                  // { key, label, source, summary, data }
        fetching: false, weather_error: null,
        key: null, running: false, error: null,
        results: {},                    // by name: "passive", "active", "check" with the units on the plan, and "bare" for no measures, which is for the report
        air: false,                     // temperatures shown are of the air, and not as felt. The report and checks are always as felt
        open: { place: true, build: true, rooms: false, windows: false, units: true, assumed: false },
        light: null,                    // the rooflight shown
        checks: { key: null, running: false, error: null, results: {}, wanted: 0, ran: null }      // of the overheating checks, by the id of each run
    });
    store.open.checks = false;
    var loading = null;

    function script(name) {
        return new Promise(function(done, fail) {
            var s = document.createElement("script");
            s.src = FOLDER+name+VERSION;
            s.async = false;                // run in the order asked for, as some need those before them
            s.onload = done;
            s.onerror = function() { fail(new Error("Could not load "+name)); };
            document.head.appendChild(s);
        });
    }
    function load() {
        if (loading) return loading;
        var css = document.createElement("link");
        css.rel = "stylesheet"; css.href = FOLDER+"cooling_panel.css"+VERSION;
        document.head.appendChild(css);
        loading = Promise.all(["cooling_model.js", "cooling_gains.js", "cooling_plan.js", "cooling_weather.js", "cooling_checks.js", "cooling_report.js"].map(script)).then(function() { store.loaded = true; })
            .catch(function(e) { store.problem = e.message; loading = null; });
        return loading;
    }

    function set_weather(data, key, label) {
        var problems = cooling_weather.check(data);
        if (problems.length) throw new Error("This weather cannot be used: "+problems.join(", "));
        store.weather = { key: key, label: label, source: data.source, summary: cooling_weather.summary(data), data: Vue.markRaw(data) };
        store.weather_error = null;
    }
    function place_key(site) { return site && typeof site.lat==="number" && typeof site.lon==="number" ? site.lat.toFixed(2)+","+site.lon.toFixed(2)+","+(site.year || 2022) : null; }

    // Runs jobs one after another and puts what comes of them in at.results: each as it is done, or all together at the end. New jobs drop what is left of the last
    function runner(at, together) {
        var worker = null, request = 0, made = {};          // made: the last result of each name, with the input it was made from
        function stop() { request++; if (worker) worker.terminate(); worker = null; at.running = false; }
        function run(jobs) {
            stop();
            var n = request, fresh = {}, from = {};
            at.error = null;
            jobs = jobs.filter(function(j) {        // only what has changed is run again
                from[j.name] = j.key;
                if (!j.key || !made[j.name] || made[j.name].key!==j.key) return true;
                fresh[j.name] = made[j.name].result;
                return false;
            });
            var left = jobs.length;
            if (!left) { at.results = fresh; return; }
            at.running = true;
            function done(m) {
                if (m.n!==request) return;
                if (m.error) { stop(); at.error = m.error; at.results = {}; return; }
                fresh[m.name] = Vue.markRaw(m.result);
                made[m.name] = { key: from[m.name], result: fresh[m.name] };
                left--;
                if (!left || !together) at.results = Object.assign({}, fresh);
                if (!left) at.running = false;
            }
            function here() {               // where the page may not start a worker, such as when it is opened as a file
                var job = jobs.shift();
                if (!job || n!==request) return;
                var m = { n: n, name: job.name };
                try { m.result = cooling_model.run(job.input); } catch (e) { m.error = e.message; }
                done(m);
                setTimeout(here, 20);
            }
            if (window.location.protocol==="file:" || !window.Worker) { setTimeout(here, 50); return; }
            worker = new Worker(FOLDER+"cooling_worker.js"+VERSION);
            worker.onmessage = function(e) { done(e.data); };
            worker.onerror = function(e) { done({ n: n, error: e.message || "The calculation could not be started" }); };
            worker.postMessage({ n: n, jobs: jobs });
        }
        function forget() { stop(); made = {}; }
        return { run: run, forget: forget };
    }
    var design = runner(store, true), checks = runner(store.checks);
    function reset() {
        design.forget(); store.results = {}; store.key = null; store.error = null; store.light = null;
        checks.forget(); store.checks.results = {}; store.checks.key = null; store.checks.error = null; store.checks.ran = null;
    }

    function when(ms, short) {
        return new Date(ms).toLocaleString("en-GB", Object.assign({ day: "numeric", month: "short", hour: "2-digit", timeZone: "Europe/London" }, short ? { weekday: "short" } : { minute: "2-digit" }));
    }
    function over(list, t) { return list.reduce(function(n, x) { return n+(x>t ? 1 : 0); }, 0); }
    // The hottest hour of a room in the results, of its air or as felt
    function hottest(result, room, air) {
        if (!air) return room.peak.temperature;
        for (var i=1, top=0; i<room.air.length; i++) if (room.air[i]>room.air[top]) top = i;
        return { value: room.air[top], time: result.t0+top*3600e3 };
    }
    function compass(b) { return HORIZON[Math.round(b/45)%8]; }

    // ---------------------------------------------------------------------
    // Who and what gives off heat in a room
    // ---------------------------------------------------------------------
    var contents = {
        props: { items: Array, use: String, people: Number, watts: Number },        // items: undefined while the room is taken as typical. watts: mean of its gains
        emits: ["change"],
        data: function() { return { KINDS: cooling_gains.KINDS, TIMES: cooling_gains.TIMES }; },
        template: `<div class="cp-gains">
          <div class="cp-sub">People, lights and appliances <small class="fp-muted">{{ Math.round(watts) }} W on average</small></div>
          <template v-if="!items">
            <p class="fp-muted">Taken as typical for a {{ use }} room.</p>
            <button class="fp-link" @click="$emit('change', start())">List what is in this room</button>
          </template>
          <template v-else>
            <div v-for="(q,i) in rows" :key="i" class="cp-measure">
              <button class="fp-x" @click="drop(i)" title="Remove" :aria-label="'Remove '+q.name">×</button>
              <div class="fp-grid2">
                <div class="fp-field"><select :value="q.item.kind" aria-label="What it is" @change="swap(i, $event.target.value)"><option v-for="(k,id) in KINDS" :key="id" :value="id">{{ id==q.item.kind ? q.name : k.name }}</option></select></div>
                <div class="fp-field"><select :value="own_time(q) ? 'own' : q.item.time" :aria-label="'When, '+q.name" @change="edit(i, 'time', $event.target.value)"><option v-for="(t,id) in TIMES" :key="id" :value="id">{{ t.name }}</option><option v-if="own_time(q)" value="own">Hours set in the file</option></select></div>
              </div>
              <div class="cp-amounts">
                <template v-if="q.item.living"><div class="fp-unit"><input type="number" min="0" step="1" :value="q.item.count" :aria-label="'How many, '+q.name" @change="edit(i, 'count', $event.target.value)"><span>of {{ q.item.watts }} W</span></div></template>
                <template v-else>
                  <div class="fp-unit"><input type="number" min="0" step="0.1" :value="q.item.kwh" :aria-label="'kWh a day, '+q.name" @change="edit(i, 'kwh', $event.target.value)"><span>kWh a day</span></div>
                  <div class="fp-unit" title="The rest goes down the drain, into steam, or out with the air of a cooker hood"><input type="number" min="0" max="100" step="5" :value="Math.round(q.item.share*100)" :aria-label="'Share that stays in the room, '+q.name" @change="edit(i, 'share', $event.target.value==='' ? '' : Math.min(1, Math.max(0, $event.target.value/100)))"><span>% stays</span></div>
                </template>
                <b>{{ q.mean.toFixed(q.mean<9.95 ? 1 : 0) }} W</b>
              </div>
            </div>
            <p class="fp-muted" v-if="!rows.length">Nothing here gives off heat.</p>
            <button class="fp-link" @click="add">+ Add</button>
            <button class="fp-link" @click="$emit('change', undefined)">Back to typical</button>
          </template>
        </div>`,
        computed: { rows: function() { return cooling_gains.read(this.items).rows; } },
        methods: {
            start: function() { return cooling_gains.typical(this.use, this.people); },
            own_time: function(q) { return Array.isArray(q.item.time); },
            changed: function(work) { var list = clone(this.items); work(list); this.$emit("change", list); },
            add: function() { this.changed(function(list) { list.push({ kind: "other" }); }); },
            drop: function(i) { this.changed(function(list) { list.splice(i, 1); }); },
            swap: function(i, kind) { this.changed(function(list) { list[i] = { kind: kind }; }); },
            // left empty, it is as usual for its kind again
            edit: function(i, key, v) {
                if (v==="own") return;
                this.changed(function(list) { if (v==="") delete list[i][key]; else list[i][key] = key==="time" ? v : Math.max(0, 1*v || 0); });
                this.$forceUpdate();
            }
        }
    };

    // ---------------------------------------------------------------------
    // Shades of a window, or of every window that has none of its own
    // ---------------------------------------------------------------------
    var shades = {
        props: { list: Array },         // measures, as in cooling_model.js
        emits: ["change"],
        data: function() { return { SHADES: SHADES, TIMES: TIMES }; },
        template: `<div>
          <div v-for="(m,i) in list" :key="i" class="cp-measure">
            <button class="fp-x" @click="drop(i)" title="Remove" aria-label="Remove this shade">×</button>
            <div class="fp-grid2">
              <div class="fp-field"><label>Shade</label>
                <select :value="kind(m)" @change="set(i, made($event.target.value, m.when))"><option v-for="s in SHADES" :key="s[0]" :value="s[0]">{{ s[1] }}</option></select></div>
              <div class="fp-field" v-if="m.kind=='shade'"><label>Sun's heat let through</label>
                <div class="fp-unit"><input type="number" min="0" max="100" step="5" :value="Math.round(m.share*100)" @change="edit(i, 'share', Math.min(1, Math.max(0, $event.target.value/100)))"><span>%</span></div></div>
              <div class="fp-field" v-else><label>Reaches out</label>
                <div class="fp-unit"><input type="number" min="0.1" step="0.1" :value="canopy(m).depth" @change="edit_canopy(i, 'depth', $event.target.value)"><span>m</span></div></div>
            </div>
            <div class="fp-grid2" v-if="m.kind=='canopy'">
              <div class="fp-field"><label>Above glass</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="canopy(m).above" @change="edit_canopy(i, 'above', $event.target.value)"><span>m</span></div></div>
              <div class="fp-field"><label>Light through</label><div class="fp-unit"><input type="number" min="1" max="100" step="5" :value="Math.round((canopy(m).lets===undefined ? 0.15 : canopy(m).lets)*100)" @change="edit_canopy(i, 'lets', $event.target.value/100)"><span>%</span></div></div>
              <div class="fp-field" v-for="q in ['left','right']" :key="q" title="As seen looking out"><label>Past the {{ q }} side</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="canopy(m)[q] || 0" @change="edit_canopy(i, q, $event.target.value)"><span>m</span></div></div>
            </div>
            <div class="fp-grid2">
              <div class="fp-field"><label>In use</label>
                <select :value="time(m)" @change="set_time(i, $event.target.value)"><option v-for="t in TIMES" :key="t[0]" :value="t[0]">{{ t[1] }}</option><option v-if="time(m)=='own'" value="own">As set in the file</option></select></div>
              <div class="fp-field"><label>Hours</label>
                <select :value="m.when && m.when.hours ? 'day' : 'all'" @change="set_hours(i, $event.target.value)"><option value="all">Day and night</option><option value="day">{{ m.when && m.when.hours ? m.when.hours[0]+':00 to '+m.when.hours[1]+':00' : 'By day, 7:00 to 22:00' }}</option></select></div>
            </div>
          </div>
          <p class="fp-muted" v-if="list.some(function(m) { return time(m)=='heatwave'; })">Heatwaves: from the second day running that reaches 22 °C outdoors.</p>
          <button class="fp-link" @click="add">+ Add a shade</button>
        </div>`,
        methods: {
            kind: function(m) { return m.kind==="canopy" ? (m.loose ? "sail" : "canopy") : cooling_plan.is_inside(m) ? "inside" : "outside"; },
            canopy: function(m) { return m.shading && m.shading.canopy || {}; },
            made: function(kind, use) {
                var out = kind==="canopy" || kind==="sail", m = out ? { kind: "canopy", shading: { canopy: { depth: 1.5, above: 0.3, left: 0.5, right: 0.5 } } } : { kind: "shade", share: kind==="inside" ? 0.7 : 0.2, inside: kind==="inside" };
                if (kind==="sail") m.loose = true;
                if (use) m.when = clone(use);
                return m;
            },
            send: function(list) { this.$emit("change", list); },
            set: function(i, m) { var l = clone(this.list); l[i] = m; this.send(l); },
            edit: function(i, key, v) { var m = clone(this.list[i]); m.inside = cooling_plan.is_inside(m); m[key] = v; this.set(i, m); },
            edit_canopy: function(i, key, v) {
                var m = clone(this.list[i]), c = m.shading.canopy;
                if (!(1*v>0) && (key==="depth" || key==="lets")) { this.$forceUpdate(); return; }
                c[key] = Math.max(0, 1*v);
                this.set(i, m);
            },
            time: function(m) {
                var w = clone(m.when || {}); delete w.hours;
                var t = TIMES.filter(function(t) { return same(t[2] || {}, w); })[0];
                return t ? t[0] : "own";
            },
            set_when: function(i, w) { var m = clone(this.list[i]); if (Object.keys(w).length) m.when = w; else delete m.when; this.set(i, m); },
            set_time: function(i, name) {
                if (name==="own") return;
                var now = this.list[i].when, w = clone(TIMES.filter(function(t) { return t[0]===name; })[0][2] || {});
                if (now && now.hours) w.hours = clone(now.hours);
                this.set_when(i, w);
            },
            set_hours: function(i, v) { var w = clone(this.list[i].when || {}); if (v==="day") w.hours = [7, 22]; else delete w.hours; this.set_when(i, w); },
            add: function() { this.send(clone(this.list).concat(this.made("outside", { months: [5, 9], reaches: 20 }))); },
            drop: function(i) { var l = clone(this.list); l.splice(i, 1); this.send(l); }
        }
    };

    // ---------------------------------------------------------------------
    // One window, glazed door or rooflight
    // ---------------------------------------------------------------------
    var window_card = {
        components: { "cooling-shades": shades },
        props: { plan: Object, win: Object, rooflight: Boolean },       // win: as read into the model's input
        emits: ["change", "copy"],
        data: function() { return { WAYS: WAYS }; },
        computed: {
            s: function() { return get(this.plan, ["windows", this.win.id]) || {}; },
            house: function() { return get(this.plan, ["house"]) || {}; },
            shape: function() { return this.s.shading || {}; },
            // fixed to the house. A canopy lets some light through, and is only offered if the file has one: others are awnings, in shades
            roofs: function() { return [["overhang", "Overhang"]].concat(this.shape.canopy ? [["canopy", "Canopy"]] : []); },
            house_shades: function() { return this.house.measures || []; },
            own_shades: function() { return this.s.measures!==undefined; },
            opening: function() { var o = this.s.opening; return o===undefined ? "" : o==="fixed" ? "fixed" : o.kind; },
            way: function() { var o = this.s.open; return o===undefined ? "" : o.every(function(x) { return typeof x==="string"; }) ? o.join("+") : "own"; },
            house_way: function() { var o = this.house.open || ["warm"]; return (WAYS.filter(function(w) { return w[0]===o.join("+"); })[0] || [0, "as set"])[1]; },
            reach: function() { var o = Object.assign({}, this.win.opening, { angle: undefined }); return cooling_checks.widest_angle(Object.assign({}, this.win, { opening: o }), 90); },
            assumed_opening: function() { var o = this.win.opening; return !o ? "does not open" : o.kind==="slide" ? "half of a slider" : "hinged, "+o.width.toFixed(1)+" m wide"; }
        },
        template: `<div>
          <div class="fp-grid3">
            <div class="fp-field"><label>Panes</label>
              <select :value="s.panes || ''" @change="put('panes', $event.target.value ? 1*$event.target.value : undefined)"><option value="">Assumed</option><option value="1">Single</option><option value="2">Double</option><option value="3">Triple</option></select></div>
            <div class="fp-field" title="Share of the sun's heat the glass lets through, from its data sheet"><label>g-value</label>
              <input type="number" min="0.05" max="0.95" step="0.05" :value="s.g" :placeholder="win.g" @change="num('g', $event.target.value, 0.05, 0.95)"></div>
            <div class="fp-field" title="Without the frame"><label>Glass</label>
              <div class="fp-unit"><input type="number" min="0" step="0.1" :value="s.glass" :placeholder="win.glass.toFixed(2)" @change="num('glass', $event.target.value, 0, win.area)"><span>m²</span></div></div>
          </div>

          <template v-if="rooflight">
            <div class="fp-grid3">
              <div class="fp-field"><label>Slope</label><div class="fp-unit"><input type="number" min="0" max="90" step="5" :value="s.tilt" :placeholder="win.tilt" @change="slope($event.target.value)"><span>°</span></div></div>
              <div class="fp-field" v-if="win.tilt>0"><label>Faces</label><div class="fp-unit"><input type="number" min="0" max="360" step="5" :value="s.azimuth" :placeholder="win.azimuth" @change="num('azimuth', $event.target.value, 0, 360)"><span>° from N</span></div></div>
            </div>
            <p class="fp-muted">Taken as never opened.</p>
          </template>
          <div class="fp-grid2" v-else>
            <div class="fp-field"><label>Opens</label>
              <select :value="opening" @change="set_opening($event.target.value)">
                <option value="">Assumed: {{ opening ? 'from its size' : assumed_opening }}</option><option value="fixed">Does not open</option><option value="hinged">Hinged</option><option value="slide">Slides</option></select></div>
            <div class="fp-field" v-if="win.opening"><label>When</label>
              <select :value="way" @change="put('open', $event.target.value ? ($event.target.value=='shut' ? ['shut'] : $event.target.value.split('+')) : undefined)">
                <option value="">House: {{ house_way }}</option><option v-for="w in WAYS" :key="w[0]" :value="w[0]">{{ w[1] }}</option><option v-if="way && !WAYS.some(function(w) { return w[0]==way; })" :value="way">As set in the file</option></select></div>
          </div>
          <p class="fp-muted" v-if="win.opening && win.opening.kind=='slide'">Sliding doors are opened only with a setting for fine days.</p>
          <div class="fp-grid3" v-if="opening=='hinged' || opening=='slide'">
            <div class="fp-field" v-for="f in [['width','Opening width'],['height','Opening height'],['z','Middle, above floor']]" :key="f[0]"><label>{{ f[1] }}</label>
              <div class="fp-unit"><input type="number" min="0.05" step="0.05" :value="s.opening[f[0]]" @change="put_opening(f[0], $event.target.value)"><span>m</span></div></div>
          </div>
          <div class="fp-grid2" v-if="opening=='hinged'">
            <div class="fp-field"><label>Hinges at</label><select :value="s.opening.hung || 'side'" @change="put(['opening','hung'], $event.target.value=='top' ? 'top' : undefined)"><option value="side">The side</option><option value="top">The top or bottom</option></select></div>
            <div class="fp-field" title="For the overheating checks. If it is not entered, the window is taken to open outwards, no further than its handle can be reached"><label>Opens at most, for checks</label><div class="fp-unit"><input type="number" min="5" max="90" step="5" :value="s.opening.angle" :placeholder="Math.round(reach)" @change="num(['opening','angle'], $event.target.value, 5, 90)"><span>°</span></div></div>
          </div>

          <div class="cp-sub">Shades</div>
          <cooling-shades v-if="own_shades || rooflight || !house_shades.length" :list="s.measures || []" @change="put_shades"></cooling-shades>
          <p v-else class="fp-muted">As set for the whole house. <button class="fp-link" @click="put_shades(house_shades)">Change for this window</button></p>

          <details class="cp-fixed">
            <summary>Overhangs, fins and surroundings</summary>
            <p v-if="shape.sun" class="fp-muted">Figures from a 3D model are used.</p>
            <template v-else>
              <div class="fp-grid2" v-for="f in roofs" :key="f[0]">
                <div class="fp-field"><label>{{ f[1] }} depth</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="(shape[f[0]] || {}).depth" placeholder="none" @change="put_shape(f[0], 'depth', $event.target.value)"><span>m</span></div></div>
                <template v-if="shape[f[0]]">
                  <div class="fp-field"><label>Above window</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="shape[f[0]].above || 0" @change="put_shape(f[0], 'above', $event.target.value)"><span>m</span></div></div>
                  <div class="fp-field" v-for="side in ['left','right']" :key="side" title="As seen looking out. It goes no further than 0.3 m past the end of the outside wall, or on round the corner if a canopy on the next wall meets it there: enter a high figure for all of the wall"><label>Past the {{ side }} side</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="past(f[0], side)" @change="put_shape(f[0], side, $event.target.value)"><span>m</span></div></div>
                  <div class="fp-field" v-if="f[0]=='canopy'"><label>Light through</label><div class="fp-unit"><input type="number" min="0" max="100" step="5" :value="Math.round((shape.canopy.lets===undefined ? 0.15 : shape.canopy.lets)*100)" @change="put_shape('canopy', 'lets', Math.min(1, $event.target.value/100))"><span>%</span></div></div>
                </template>
              </div>
              <div class="fp-grid2" v-for="f in [['left_fin','left'],['right_fin','right']]" :key="f[0]">
                <div class="fp-field" title="A wall or fin that stands out beside the window. Left and right are as seen looking out"><label>Wall on the {{ f[1] }}, looking out</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="(shape[f[0]] || {}).depth" placeholder="none" @change="put_shape(f[0], 'depth', $event.target.value)"><span>m out</span></div></div>
                <div class="fp-field" v-if="shape[f[0]]"><label>Distance from window</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="shape[f[0]].gap || 0" @change="put_shape(f[0], 'gap', $event.target.value)"><span>m</span></div></div>
              </div>
              <div class="fp-grid2">
                <div class="fp-field" v-if="!rooflight"><label>Glass set back</label><div class="fp-unit"><input type="number" min="0" step="0.01" :value="shape.reveal" :placeholder="win.shading.reveal.toFixed(2)" @change="num(['shading','reveal'], $event.target.value, 0, 2)"><span>m</span></div></div>
                <div class="fp-field" title="How high houses, trees and hills reach from this window, if it differs from the rest of the house"><label>Surroundings reach up</label><div class="fp-unit"><input type="number" min="0" max="80" step="1" :value="Array.isArray(shape.horizon) ? undefined : shape.horizon" placeholder="as the house" @change="num(['shading','horizon'], $event.target.value, 0, 80)"><span>°</span></div></div>
              </div>
            </template>
          </details>
          <div class="fp-buttons">
            <button @click="$emit('copy', win.id)" title="Glass, opening and shades. Not overhangs or surroundings">Copy to all windows</button>
            <button v-if="Object.keys(s).length" @click="clear">Clear</button>
          </div>
        </div>`,
        methods: {
            put: function(key, v) { put(this.plan, ["windows", this.win.id].concat(key), v); this.$emit("change"); },
            num: function(key, v, low, high) { this.put(key, v==="" ? undefined : Math.min(high, Math.max(low, 1*v))); this.$forceUpdate(); },
            slope: function(v) {
                if (1*v>0 && this.s.azimuth===undefined && !(get(this.plan, ["rooms", this.win.room, "roof"]) || {}).azimuth) put(this.plan, ["windows", this.win.id, "azimuth"], 180);
                this.num("tilt", v, 0, 89);
            },
            set_opening: function(kind) {
                var W = this.win.width, H = this.win.height;
                this.put("opening", kind==="hinged" ? { kind: kind, width: Math.max(0.1, +(W-0.1).toFixed(2)), height: Math.max(0.1, +(H-0.1).toFixed(2)), z: 1.6 } :
                                    kind==="slide" ? { kind: kind, width: +(W/2).toFixed(2), height: H, z: +(H/2).toFixed(2) } : kind || undefined);
            },
            put_opening: function(key, v) { if (1*v>0) this.put(["opening", key], 1*v); else this.$forceUpdate(); },
            put_shape: function(part, key, v) {
                if (key==="depth" && !(1*v>0)) { this.put(["shading", part], undefined); return; }
                var q = Object.assign({}, this.shape[part]);
                q[key] = Math.max(0, 1*v);
                this.put(["shading", part], q);
                this.$forceUpdate();        // a side may show less than was entered
            },
            // How far it goes past a side of the window, as used: no further than the wall does
            past: function(part, side) { return +(((this.win.shading || {})[part] || this.shape[part])[side] || 0).toFixed(2); },
            // none is kept only where it says something: that the house's are not used here, or that a rooflight has been looked at
            put_shades: function(list) { this.put("measures", list.length || this.rooflight || this.house_shades.length ? clone(list) : undefined); },
            clear: function() { put(this.plan, ["windows", this.win.id], undefined); this.$emit("change"); }
        }
    };

    // ---------------------------------------------------------------------
    // A room over the five days round its warmest
    // ---------------------------------------------------------------------
    var chart = {
        props: { series: Array, t0: Number, at: Number },       // series: [{ name, colour, list }], at: hour to centre on
        data: function() { return { W: 400, H: 190, L: 26, B: 22, hover: null }; },
        computed: {
            from: function() { var n = this.series[0].list.length; return Math.max(0, Math.min(n-120, Math.floor(this.at/24)*24-48)); },
            range: function() {
                var low = 99, high = -99, from = this.from;
                this.series.forEach(function(s) { for (var i=from; i<from+120; i++) { low = Math.min(low, s.list[i]); high = Math.max(high, s.list[i]); } });
                return [Math.floor(low/5)*5, Math.ceil(high/5)*5];
            },
            ticks: function() { for (var t=this.range[0], out=[]; t<=this.range[1]; t+=5) out.push(t); return out; },
            days: function() { var self = this; return [0, 1, 2, 3, 4].map(function(d) { return new Date(self.t0+(self.from+d*24+12)*3600e3).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" }); }); },
            shown: function() { return this.hover===null ? null : this.from+this.hover; },
            label: function() { return this.shown===null ? "" : when(this.t0+this.shown*3600e3, true); }
        },
        template: `<div>
          <div class="cp-key"><span v-for="s in series" :key="s.name"><i :style="{background: s.colour}"></i>{{ s.name }} <b v-if="shown!==null">{{ s.list[shown].toFixed(1) }}</b></span><span v-if="shown!==null">{{ label }}</span></div>
          <svg class="cp-chart" :viewBox="'0 0 '+W+' '+H" role="img" :aria-label="'Temperatures over five days: '+series.map(function(s) { return s.name; }).join(', ')" @pointermove="move" @pointerdown="move" @pointerleave="hover=null">
            <g v-for="t in ticks" :key="t"><line class="grid" :x1="L" :x2="W" :y1="y(t)" :y2="y(t)"/><text :x="L-5" :y="y(t)+4" text-anchor="end">{{ t }}</text></g>
            <text v-for="(d,i) in days" :key="d" :x="x(i*24+12)" :y="H-5" text-anchor="middle">{{ d }}</text>
            <polyline v-for="s in series" :key="s.name" :points="line(s.list)" :stroke="s.colour"/>
            <line v-if="hover!==null" class="at" :x1="x(hover)" :x2="x(hover)" y1="6" :y2="H-B"/>
          </svg>
        </div>`,
        methods: {
            x: function(i) { return this.L+i/119*(this.W-this.L-2); },
            y: function(t) { return 6+(this.range[1]-t)/(this.range[1]-this.range[0])*(this.H-this.B-6); },
            line: function(list) { for (var i=0, out=[]; i<120; i++) out.push(this.x(i).toFixed(1)+","+this.y(list[this.from+i]).toFixed(1)); return out.join(" "); },
            move: function(e) {
                var box = e.currentTarget.getBoundingClientRect(), x = (e.clientX-box.left)/box.width*this.W;
                this.hover = Math.max(0, Math.min(119, Math.round((x-this.L)/(this.W-this.L-2)*119)));
            }
        }
    };

    // ---------------------------------------------------------------------
    // The tab
    // ---------------------------------------------------------------------
    var panel = {
        components: { "cooling-window": window_card, "cooling-gains": contents, "cooling-shades": shades, "cooling-chart": chart },
        props: { plan: Object, selected: Object },      // selected: { kind: "room" or "opening", id } or null
        emits: ["change", "pick", "paint", "coil"],
        data: function() { return { store: store, SPEEDS: SPEEDS, BUILDS: BUILDS, USES: USES, WAYS: WAYS, HORIZON: HORIZON, HOT_WATER: HOT_WATER, place_text: null, report_blocked: false }; },
        computed: {
            cooling: function() { return this.plan.cooling || {}; },
            site: function() { return this.cooling.site || {}; },
            house: function() { return this.cooling.house || {}; },
            placed: function() { return typeof this.site.lat==="number" && typeof this.site.lon==="number"; },
            year: function() { return this.site.year || 2022; },
            years: function() { for (var y=new Date().getFullYear()-1, out=[]; y>=2000; y--) out.push(y); return out; },
            weather: function() { var w = store.weather; return w && (w.key==="file" || w.key===place_key(this.site)) ? w : null; },
            // The plan read into the model's input. Before there is a place it is read as if in the middle of England, to list its windows
            read: function() {
                if (!store.loaded) return null;
                var text = JSON.stringify(this.plan), plan = JSON.parse(text);
                if (!plan.rooms.length) return { error: "Draw some rooms first." };
                if (!this.placed) plan.cooling = Object.assign({}, plan.cooling, { site: { lat: 52.5, lon: -1.5 } });
                try { return Object.freeze(cooling_plan.read(plan, this.weather ? Vue.toRaw(this.weather).data : null)); } catch (e) { return { error: e.message }; }
            },
            q: function() { return this.read && !this.read.error ? this.read : null; },
            // what sizing cannot rest on guesses for
            missing: function() {
                return this.q ? this.q.assumed.filter(function(x) { return /^Build-up/.test(x.what) || x.what==="Surroundings"; }).map(function(x) { return x.what==="Surroundings" ? "surroundings" : x.what.charAt(0).toLowerCase()+x.what.slice(1); }) : [];
            },
            sized: function() { return !this.missing.length; },
            cool_to: function() { return store.loaded ? cooling_plan.house_setpoint(this.cooling) : 25; },       // the house's, for rooms without their own
            units: function() { return this.q ? this.q.input.cooling.units : []; },
            rooms: function() { return this.plan.rooms.filter(function(r) { return r.heated; }); },
            room: function() { var s = this.selected; return s && s.kind==="room" ? this.plan.rooms.filter(function(r) { return r.id===s.id; })[0] || null : null; },
            emitter: function() {       // the radiator or fan coil selected: { room, rad }
                var s = this.selected, r = s && s.kind==="radiator" ? this.plan.rooms.filter(function(r) { return r.id===s.room; })[0] : null, rad = r && r.radiators.filter(function(q) { return q.id===s.id; })[0];
                return rad ? { room: r, rad: rad } : null;
            },
            emitter_fan: function() { var e = this.emitter; return e && this.q && this.q.fans[e.rad.id] || { power: cooling_plan.FAN, typical: true }; },
            emitter_shares: function() {
                var e = this.emitter, n = e ? M.same_unit(this.plan, e.rad).length-1 : 0;
                return n ? n+" other outlet"+(n>1 ? "s" : "")+" of "+e.rad.unit : "";
            },
            opening: function() { var s = this.selected; return s && s.kind==="opening" ? this.plan.openings.filter(function(o) { return o.id===s.id; })[0] || null : null; },
            opening_win: function() { var o = this.opening; return o && this.q ? this.q.input.windows.filter(function(w) { return w.id===o.id; })[0] || null : null; },
            has_roof: function() { var r = this.room; return !!(r && this.q && this.q.input.elements.some(function(e) { return e.a===r.id && e.type==="roof" && e.b==="air"; })); },
            rooflights: function() { var r = this.room; return r && this.q ? this.q.input.windows.filter(function(w) { return w.room===r.id && w.tilt!==undefined; }) : []; },
            passive: function() { return store.results.passive || null; },
            active: function() { return store.results.active || null; },
            // Cooled rooms are shown with the units entered, or held at their settings while there are none
            with_units: function() { return !!this.q && this.q.design.cooling.units.length>0; },
            cooled: function() { return this.with_units ? store.results.check || null : this.active; },
            // Rooms with all that is set in place, hottest first
            rows: function() {
                function top(r) { return (r.now || r.peak).value; }
                return this.rows_in(store.air).sort(function(x, y) { return top(y)-top(x); });
            },
            shown: function() { return this.shown_in(this.rows); },         // the room with its days drawn
            series: function() { return this.series_in(this.shown, store.air); },
            // text that changes when the results would
            key: function() {
                if (!this.q || !this.placed || !this.weather) return null;
                return this.weather.key+this.weather.label+JSON.stringify(Object.assign({}, this.q.input, { weather: null }))+JSON.stringify(this.q.design.cooling);
            },
            paint: function() {
                var out = {}, sized = this.sized, units = this.with_units;
                // with rooms cooled: hottest hour without cooling, then with it. Rooms beside a cooled one can change too
                this.rows.forEach(function(r) {
                    var now = (r.now || r.peak).value, a = r.peak.value.toFixed(1), b = now.toFixed(1);
                    out[r.id] = { value: (now-COLD)/(HOT-COLD), text: (a===b ? "" : a+" → ")+b+" °C", short: b+" °C", sub: units && r.unit===false ? "no fan coil" : !sized || r.load===null ? null : units ? r.unit && r.gives!==null ? "fan coil gives "+Math.round(r.gives)+" W" : null : "needs "+Math.round(r.load)+" W" };
                });
                return this.rows.length ? { from: COLD, air: store.air, to: HOT+"+ °C peak"+(this.cooled ? units ? ", no cooling → with your fan coils" : ", no cooling → held at setting" : ""), rooms: out } : null;
            },
            window_list: function() {
                var self = this, types = {};
                return this.q ? this.q.input.windows.filter(function(w) { return w.glass>0; }).map(function(w) {
                    var op = self.plan.openings.filter(function(o) { return o.id===w.id; })[0];
                    return { id: w.id, room: w.room, rooflight: !op, name: self.q.names[w.room], about: (op ? (op.kind==="door" ? "Door" : "Window") : "Rooflight")+(w.tilt===0 ? ", flat" : ", "+compass(w.azimuth)), area: w.glass, g: w.g,
                             shades: w.measures.map(function(m) { return m.kind==="canopy" ? "awning" : Math.round(m.share*100)+"%"; }).join(" + ") || "none", own: !!self.cooling.windows && !!self.cooling.windows[w.id] };
                }) : [];
            },
            assumed: function() { return this.q ? this.q.assumed : []; },
            notes: function() { return this.q ? this.q.notes.concat(this.passive ? this.passive.notes : []) : []; }
        },
        watch: {
            key: { immediate: true, handler: function() { this.schedule(); } },
            paint: { immediate: true, handler: function(p) { this.$emit("paint", p); } }
        },
        created: function() { var self = this; load().then(function() { self.restore_weather(); }); },
        beforeUnmount: function() { clearTimeout(this.timer); },
        template: `<div class="fp-panel cp">
          <p v-if="store.problem" class="fp-warning">{{ store.problem }}</p>
          <p v-else-if="!store.loaded" class="fp-muted">Loading…</p>
          <template v-else>
          <p v-if="read && read.error" class="fp-warn">{{ read.error }}</p>

          <!-- What is selected on the plan -->
          <div class="cp-card" v-if="q && opening">
            <h3>{{ opening.kind=='door' ? 'Door' : 'Window' }}</h3>
            <template v-if="opening_win">
              <p class="fp-muted">{{ q.names[opening_win.room] }}, faces {{ compass(opening_win.azimuth) }} ({{ Math.round(opening_win.azimuth) }}°), {{ opening_win.width }} × {{ opening_win.height }} m<template v-if="!opening_win.glass">. Taken as a solid door that is kept shut: enter its glass if it has any</template></p>
              <cooling-window :key="opening_win.id" :plan="plan" :win="opening_win" @change="$emit('change')" @copy="copy_window"></cooling-window>
            </template>
            <div class="fp-field" v-else-if="opening.kind=='door'"><label>Between rooms, it stands</label>
              <select :value="door_state" @change="set_door($event.target.value)"><option value="">As assumed for these rooms</option><option value="always">Open day and night</option><option value="day">Open by day, 7:00 to 22:00</option><option value="open">Always open, no door</option><option value="shut">Shut</option><option v-if="door_state=='own'" value="own">As set in the file</option></select></div>
            <p v-else class="fp-muted">This is not in an outside wall, so it has no sun and is not opened.</p>
          </div>
          <div class="cp-card" v-else-if="q && emitter">
            <h3>{{ emitter.rad.model=='fancoil' ? 'Fan coil' : 'Radiator' }}</h3>
            <p class="fp-muted">{{ emitter.rad.name }}, in {{ q.names[emitter.room.id] }}. Drag it on the plan to move it.<template v-if="emitter.rad.model!='fancoil'"> Radiators are not used for cooling.</template></p>
            <template v-if="emitter.rad.model=='fancoil'">
              <div class="fp-grid2">
                <div class="fp-field"><label>Fan speed</label><select :value="emitter.rad.speed || 'low'" @change="set_speed(emitter.rad, $event.target.value)"><option v-for="s in SPEEDS" :key="s">{{ s }}</option></select></div>
                <div class="fp-field"><label>Output at that speed</label><div class="fp-unit"><input type="number" min="0" step="0.1" :value="(emitter.rad.wk || {})[emitter.rad.speed || 'low']" @change="set_coil(emitter.rad, $event.target.value)"><span>W/K</span></div></div>
                <div class="fp-field"><label>Fan power at that speed</label><div class="fp-unit"><input type="number" min="0" step="1" :placeholder="emitter_fan.power+(emitter_fan.typical ? ', typical' : '')" :value="(emitter.rad.fan || {})[emitter.rad.speed || 'low']" @change="set_fan(emitter.rad, $event.target.value)"><span>W</span></div></div>
                <div class="fp-field"><label>Ducted unit</label><input type="text" placeholder="its own" title="Give the outlets of one ducted unit the same name here. They then share its fan and speed" :value="emitter.rad.unit" @change="set_unit(emitter.rad, $event.target.value)"></div>
              </div>
              <p class="fp-muted" v-if="emitter_shares">Shares its fan with {{ emitter_shares }}. Output is for this outlet, fan power for the whole unit.</p>
              <p class="fp-muted" v-if="!room_set(emitter.room).cooled">This room is not set to be cooled, so it is used only for heating.</p>
              <div class="fp-buttons"><button @click="remove_coil(emitter.room.id, emitter.rad)">Remove</button></div>
            </template>
          </div>
          <div class="cp-card" v-else-if="q && room">
            <h3>{{ q.names[room.id] }}</h3>
            <template v-if="room.heated">
              <div class="fp-grid3">
                <div class="fp-field"><label>Used as</label><select :value="q.uses[room.id]" @change="put(['rooms',room.id,'use'], $event.target.value)"><option v-for="u in USES" :key="u">{{ u }}</option></select></div>
                <div class="fp-field" v-if="q.uses[room.id]=='bedroom' && !room_set(room).items"><label>People sleeping</label><input type="number" min="0" max="6" :value="room_set(room).people" placeholder="assumed" @change="put(['rooms',room.id,'people'], $event.target.value==='' ? undefined : Math.max(0, 1*$event.target.value))"></div>
                <div class="fp-field"><label>Cool to</label><div class="fp-unit"><input type="number" step="0.5" min="18" max="30" :value="room_set(room).cooled ? room_set(room).setpoint || cool_to : undefined" placeholder="not cooled" @change="$event.target.value ? set_setpoint(room, $event) : set_cooled(room, false)"><span>°C</span></div></div>
              </div>
              <p class="fp-muted" v-if="room_set(room).gains!==undefined">Heat from people and appliances is set by the hour in the file: {{ fmt(gains_of(room.id)) }} W on average.</p>
              <cooling-gains v-else :items="room_set(room).items" :use="q.uses[room.id]" :people="sleeping(room)" :watts="gains_of(room.id)" @change="put(['rooms',room.id,'items'], $event)"></cooling-gains>
            </template>
            <div class="fp-grid2" v-if="has_roof">
              <div class="fp-field"><label>Roof slope</label><div class="fp-unit"><input type="number" min="0" max="80" step="5" :value="(room_set(room).roof || {}).tilt" placeholder="flat" @change="set_roof('tilt', $event.target.value)"><span>°</span></div></div>
              <div class="fp-field" v-if="(room_set(room).roof || {}).tilt>0"><label>Roof faces</label><div class="fp-unit"><input type="number" min="0" max="360" step="5" :value="room_set(room).roof.azimuth" @change="set_roof('azimuth', $event.target.value)"><span>° from N</span></div></div>
            </div>
            <template v-for="w in rooflights" :key="w.id">
              <button class="fp-link" @click="store.light = store.light==w.id ? null : w.id">{{ store.light==w.id ? '▾' : '▸' }} Rooflight, {{ w.area.toFixed(1) }} m²</button>
              <cooling-window v-if="store.light==w.id" :plan="plan" :win="w" rooflight @change="$emit('change')" @copy="copy_window"></cooling-window>
            </template>
          </div>

          <!-- Results -->
          <template v-if="!placed || !weather || !rows.length">
            <template v-if="!selected"><h3>Summer temperatures and cooling</h3>
            <p class="fp-muted">How warm each room gets through a real summer, what shades and open windows do about it, and the cooling that is left to provide.</p></template>
            <ol class="cp-todo" v-if="q && (!placed || !weather)"><li>Enter where the house is, and get the weather.</li><li>Choose how it is built, and what surrounds it.</li><li>Set shades and which rooms to cool. Click a window or room on the plan to set it alone.</li></ol>
          </template>
          <p v-if="store.error" class="fp-warn">{{ store.error }}</p>
          <p v-if="store.running && !rows.length" class="fp-muted">Calculating a year, ten minutes at a time…</p>
          <div v-if="rows.length && q" :class="{'cp-old': store.running || store.key!==key}">
            <div class="fp-results-head">
              <div><span>Warmest room</span><template v-if="rows[0].now"><b>{{ rows[0].now.value.toFixed(1) }} °C</b><span>{{ rows[0].name }}, {{ when(rows[0].now.time) }}</span></template><template v-else><b>–</b><span>calculating</span></template></div>
              <div v-if="show_loads && cooled"><span>Cooling, highest all together</span><b>{{ (cooled.peak.cooling.value/1000).toFixed(1) }} kW</b><span>{{ when(cooled.peak.cooling.time) }}</span></div>
              <div v-else><span>Cooling</span><b>–</b><span>{{ units.length ? (sized ? 'calculating' : 'see below') : 'no rooms cooled' }}</span></div>
            </div>
            <p class="fp-warn" v-if="units.length && !sized">Loads are not shown yet, as guesses here can put a bedroom's load out by nearly half. Set: {{ missing.join(", ") }}.</p>
            <div class="cp-shown"><span>Temperatures</span><span class="fp-toggle" role="group" aria-label="Temperatures shown"><button :class="{active: !store.air}" :aria-pressed="!store.air" @click="show_air(false)">As felt</button><button :class="{active: store.air}" :aria-pressed="store.air" @click="show_air(true)">Air</button></span></div>
            <table class="fp-table fp-clickable cp-results">
              <tr><th>Room</th><th class="num">Hottest hour °C</th><th class="num" v-if="show_loads">Cooling W</th></tr>
              <tr v-for="r in rows" :key="r.id" :class="{'cp-picked': shown && r.id==shown.id}" @click="$emit('pick', {kind:'room', id:r.id})">
                <td>{{ r.name }}</td><td class="num"><b>{{ r.now ? r.now.value.toFixed(1) : '–' }}</b></td><td class="num" v-if="show_loads">{{ r.gives>0 ? fmt(r.gives) : '' }}</td>
              </tr>
              <tr class="fp-total-row" v-if="show_loads && cooled"><td>All together</td><td></td><td class="num">{{ fmt(cooled.peak.cooling.value) }}</td></tr>
            </table>
            <p class="fp-muted">With your shades and window opening, and {{ with_units ? 'the fan coils on the plan' : units.length ? 'each cooled room held at its setting. Add fan coils to see what they would do' : 'no active cooling' }}. Temperatures are {{ store.air ? 'of the air, as a thermostat reads it. The overheating checks and the report use temperatures as felt' : 'as felt: the mean of the air and the surfaces round it'+(units.length ? ', so a room can feel warmer than its thermostat reads' : '') }}.<template v-if="show_loads && cooled"> Cooling W is the most {{ with_units ? 'the fan coils give' : 'each room takes' }} in any hour, with no margin. Rooms peak at different hours, so all together is less than their sum. About {{ fmt(Math.round(cooled.totals.cooling/10)*10) }} kWh of cooling in the year, good only to a factor of two in a low-energy house.</template></p>

            <h4 v-if="shown">{{ shown.name }} <small>warmest days</small></h4>
            <cooling-chart v-if="shown && series" :series="series" :t0="passive.t0" :at="(shown.peak.time-passive.t0)/3600e3"></cooling-chart>
            <p class="fp-muted" v-if="shown">With no active cooling, {{ store.air ? 'its air would reach' : 'it would feel' }} {{ shown.peak.value.toFixed(1) }} °C at most, and be over 26 °C for {{ fmt(shown.hours) }} hours of the year.<template v-if="show_loads && shown.load!==null"> Holding it at its setting takes up to {{ fmt(shown.load) }} W, at {{ when(shown.load_at) }}.</template></p>
          </div>

          <!-- Settings of the house -->
          <details class="fp-section" :open="store.open.place" @toggle="store.open.place=$event.target.open">
            <summary>Place and weather <small>{{ weather ? weather.label : 'needed' }}</small></summary>
            <div class="fp-field"><label>Latitude, longitude</label><input type="text" :value="place_text!==null ? place_text : placed ? site.lat+', '+site.lon : ''" placeholder="52.48, -1.90" inputmode="text" @change="set_place($event.target.value)"></div>
            <p v-if="place_text!==null" class="fp-warning">Enter two numbers in degrees, with a minus for west: 52.48, -1.90</p>
            <div class="cp-row">
              <div class="fp-field"><label>Summer of</label><select :value="year" @change="put(['site','year'], 1*$event.target.value)"><option v-for="y in years" :key="y">{{ y }}</option></select></div>
              <button class="primary" :disabled="!placed || store.fetching" @click="fetch_weather">{{ store.fetching ? 'Getting it…' : 'Get weather' }}</button>
              <button @click="$refs.epw.click()" title="A design year or other EnergyPlus weather file">Open EPW</button>
              <input type="file" ref="epw" style="display:none" accept=".epw" @change="open_epw">
            </div>
            <p v-if="store.weather_error" class="fp-warning">{{ store.weather_error }}</p>
            <p v-if="weather" class="fp-muted">Reaches {{ weather.summary.max.toFixed(1) }} °C outdoors, with {{ weather.summary.days_over_25 }} days of 25 °C or more.<template v-if="weather.key!='file'"> Weather data by <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0).</template></p>
            <p class="fp-muted">Get weather sends the place, rounded to about 1 km, and the year to open-meteo.com, and nothing else. It is <b>free for non-commercial use only</b>: for paid work, use a weather file. Design to a hot summer: try a few.</p>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.build" @toggle="store.open.build=$event.target.open">
            <summary>Build-up and surroundings <small>{{ sized ? 'set' : missing.length+' to set' }}</small></summary>
            <p class="fp-muted">Heavy surfaces indoors take up heat by day and give it back at night. U-values stay as they are on the plan.</p>
            <div class="fp-grid2">
              <div class="fp-field" v-for="b in BUILDS" :key="b[0]"><label>{{ b[1] }}</label>
                <select :value="(house.build || {})[b[0]] || ''" @change="put(['house','build',b[0]], $event.target.value)"><option value="">Choose…</option><option v-for="(t,k) in b[2]" :key="k" :value="k">{{ t }}</option></select></div>
              <div class="fp-field"><label>Insulation between timbers</label>
                <select :value="house.insulation || ''" @change="put(['house','insulation'], $event.target.value)"><option value="">Assumed: mineral wool</option><option v-for="k in insulations" :key="k" :value="k">{{ k=='mineral' ? 'mineral wool' : k }}</option></select></div>
            </div>
            <details class="cp-fixed" v-if="type_list.length">
              <summary>Set one construction on its own</summary>
              <table class="fp-table cp-types"><tr v-for="t in type_list" :key="t.name"><td>{{ t.name }}</td><td class="num"><select :value="((cooling.types || {})[t.name] || {}).build || ''" @change="put(['types',t.name,'build'], $event.target.value)"><option value="">As above</option><option value="light">Light</option><option value="medium">Medium</option><option value="heavy">Heavy</option></select></td></tr></table>
            </details>
            <div class="cp-sub">Surroundings</div>
            <p class="fp-muted">How far up houses, trees and hills hide the sky, in degrees, from a ground floor window. Open ground is about 5. Across a street it is often 20 to 30. A phone's level app can measure it.</p>
            <div class="fp-row">
              <div class="fp-field" style="margin:0"><select :value="horizon_kind" @change="set_horizon_kind($event.target.value)" aria-label="Surroundings"><option value="">Choose…</option><option value="one">The same all round</option><option value="eight">By direction</option><option v-if="horizon_kind=='own'" value="own">As set in the file</option></select></div>
              <div class="fp-unit fp-field" style="margin:0;flex-direction:row" v-if="horizon_kind=='one'"><input type="number" min="0" max="80" style="width:70px" aria-label="Degrees all round" :value="house.horizon" @change="set_horizon(null, $event.target.value)"><span>°</span></div>
            </div>
            <div class="fp-grid4" v-if="horizon_kind=='eight'"><div class="fp-field" v-for="(d,i) in HORIZON" :key="d"><label>{{ d }}</label><input type="number" min="0" max="80" :value="house.horizon[i]" @change="set_horizon(i, $event.target.value)"></div></div>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.windows" @toggle="store.open.windows=$event.target.open">
            <summary>Windows and shades <small>{{ window_list.length }}</small></summary>
            <p class="fp-muted">For every window with no setting of its own. Click a window below or on the plan to set it alone.</p>
            <div class="fp-field"><label>Windows are opened</label>
              <select :value="(house.open || []).join('+')" @change="put(['house','open'], $event.target.value ? $event.target.value.split('+') : undefined)"><option value="">Assumed: 100 mm when the room is warm</option><option v-for="w in WAYS" :key="w[0]" :value="w[0]">{{ w[1] }}</option></select>
              <small class="fp-muted">Never while it is warmer outside than in. Think of noise, safety and security at night.</small></div>
            <cooling-shades :list="house.measures || []" @change="put(['house','measures'], $event.length ? $event : undefined)"></cooling-shades>
            <table class="fp-table fp-clickable" style="margin-top:8px">
              <tr><th>Window</th><th class="num">Glass m²</th><th class="num" title="Share of the sun's heat the glass lets through">g</th><th title="Sun's heat let through when in use">Shades</th></tr>
              <tr v-for="w in window_list" :key="w.id" @click="pick_window(w)"><td>{{ w.name }}<br><small class="fp-muted">{{ w.about }}<template v-if="w.own">, own settings</template></small></td><td class="num">{{ w.area.toFixed(1) }}</td><td class="num">{{ w.g }}</td><td>{{ w.shades }}</td></tr>
            </table>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.rooms" @toggle="store.open.rooms=$event.target.open">
            <summary>Room use, gains and heating <small>{{ fmt(house_gains.mean) }} W</small></summary>
            <p class="fp-muted">People, lights and appliances warm the room they are in. Click a room below or on the plan to list what is in it. Those without a list are taken as typical for their use.</p>
            <table class="fp-table cp-rooms">
              <tr><th>Room</th><th>Used as</th><th class="num" title="Heat from people, lights and appliances, averaged over the year">Gains W</th><th class="num" title="Heat the room needs in the year of weather chosen, after its gains and the sun">Heating kWh</th></tr>
              <tr v-for="r in rooms" :key="r.id"><td><button class="fp-link cp-coil" @click="$emit('pick', { kind: 'room', id: r.id })">{{ q.names[r.id] }}</button></td><td><select :value="q.uses[r.id]" :aria-label="'Use of '+q.names[r.id]" @change="put(['rooms',r.id,'use'], $event.target.value)"><option v-for="u in USES" :key="u">{{ u }}</option></select></td><td class="num">{{ fmt(gains_of(r.id)) }}<br v-if="!listed(r)"><small v-if="!listed(r)" class="fp-muted">typical</small></td><td class="num">{{ heating_of(r.id) }}</td></tr>
              <tr><td><b>House</b></td><td></td><td class="num"><b>{{ fmt(house_gains.mean) }}</b></td><td class="num"><b>{{ heating_of(null) }}</b></td></tr>
            </table>
            <p class="fp-muted" v-if="house_gains.listed">In the rooms with a list: {{ fmt(house_gains.people) }} W from people and animals, {{ house_gains.electricity.toFixed(1) }} kWh of electricity a day, and at most {{ +house_gains.most.toFixed(1) }} people at once. Set these beside your meter, less the heat pump and car, and who lives there.</p>
            <div class="fp-grid2" style="margin-top:12px" v-if="q.input.heating.thermostat">
              <div class="fp-field"><label>Heating thermostat in</label><select :value="q.input.heating.thermostat" @change="put(['heating','thermostat'], $event.target.value)"><option v-for="r in rooms" :key="r.id" :value="r.id">{{ q.names[r.id] }}</option></select></div>
              <div class="fp-field"><label>Heats it to</label><div class="fp-unit"><input type="number" step="0.5" min="10" max="25" :value="q.input.heating.setpoint" @change="set_heating_to($event)"><span>°C</span></div></div>
            </div>
            <p class="fp-muted">Heating and cooling never run together. Heating runs only while this room is below its setting, and is off above {{ q.input.heating.off_above }} °C outdoors and for a day after any cooling.</p>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.units" @toggle="store.open.units=$event.target.open">
            <summary>Cooling <small>{{ units.length ? unit_summary : 'no rooms cooled' }}</small></summary>
            <div class="cp-row">
              <div class="fp-field"><label>Cool rooms to</label><div class="fp-unit"><input type="number" step="0.5" min="18" max="30" aria-label="Temperature of all cooled rooms" :value="cool_to" @change="set_cool_to($event)"><span>°C</span></div></div>
              <button @click="cool_lived_in">Cool bedrooms and living rooms</button><button v-if="units.length" @click="cool_none">None</button>
            </div>
            <table class="fp-table cp-rooms cp-units">
              <tr><th>Cool</th><th class="num" title="The air is held at this. Leave it empty to follow the house">Air at °C</th><th class="num" title="Load with the margin, and the size of fan coil that gives it with this water">Needs</th><th title="Its fan speed, and what it gives at the room's set temperature">Fan coil</th><th class="num" title="Warmest the air gets with these fan coils, and hours it is more than half a degree over its setting">Air reaches</th></tr>
              <tr v-for="r in cooling_rows" :key="r.id">
                <td><label class="cp-tick"><input type="checkbox" :checked="r.cooled" @change="set_cooled(r.room, $event.target.checked)"><span>{{ r.name }}</span></label></td>
                <td class="num"><template v-if="r.cooled"><input type="number" step="0.5" min="18" max="30" :class="{'cp-follows': !own_setpoint(r.room)}" :aria-label="'Temperature of '+r.name" :value="room_set(r.room).setpoint || cool_to" @change="set_setpoint(r.room, $event)"><br v-if="own_setpoint(r.room)"><button v-if="own_setpoint(r.room)" class="fp-link cp-coil" :title="'Back to '+cool_to+' °C, as the other rooms'" :aria-label="r.name+' back to the temperature of all rooms'" @click="clear_setpoint(r.room)">reset</button></template></td>
                <td class="num"><template v-if="r.unit"><b>{{ fmt(r.unit.need) }} W</b><br><small class="fp-muted">{{ r.unit.want===null ? 'water too warm' : r.unit.want.toFixed(0)+' W/K' }}</small></template><template v-else-if="r.cooled">–</template></td>
                <td>
                  <template v-if="r.cooled">
                    <div v-for="c in r.coils" :key="c.id" class="cp-coil-row"><select :value="c.speed || 'low'" :aria-label="'Fan speed in '+r.name" :title="c.name" @change="set_speed(c, $event.target.value)"><option v-for="s in SPEEDS" :key="s" :value="s" :title="fmt((c.wk || {})[s] || 0)+' W/K'">{{ s }}</option></select><button class="fp-x" :aria-label="'Remove the fan coil from '+r.name" title="Remove from the room" @click="remove_coil(r.id, c)">×</button></div>
                    <small :class="r.unit.has<r.unit.need ? 'cp-hot' : 'fp-muted'" v-if="r.unit && r.unit.wk">{{ fmt(r.unit.has) }} W, {{ fmt(r.unit.wk) }} W/K</small>
                    <template v-if="!r.coils.length"><button class="fp-link cp-coil" @click="$emit('coil', r.id)">+ Fan coil</button><br v-if="with_units"><small v-if="with_units" class="cp-hot">none in this room</small></template>
                  </template>
                  <small v-else-if="r.coils.length" class="fp-muted">for heating only</small>
                </td>
                <td class="num"><template v-if="r.reaches!==null"><component :is="r.cooled ? 'b' : 'span'" :class="{'cp-hot': r.over>0}">{{ r.reaches.toFixed(1) }} °C</component><template v-if="r.over"><br><small class="fp-muted">{{ r.over }} h over</small></template></template><template v-else>–</template></td>
              </tr>
            </table>
            <p v-if="units.length && !sized" class="fp-muted">What rooms need is shown once build-up and surroundings are set.</p>
            <p v-else-if="units.length && !sizing" class="fp-muted">Calculating…</p>
            <template v-if="units.length && sized && sizing">
            <p class="fp-muted">These are the fan coils on the floor plan: adding or removing one here does the same there, and it counts for heating too. Click one on the plan for its size. It gives its W/K times the difference between the room and the water, {{ q.design.system.water.toFixed(1) }} °C on average: more if the room gets warmer, less with warmer water. That W/K is from heating, so it is a first estimate for cooling.</p>

            <div class="cp-sub">Water and margin</div>
            <div class="fp-grid3">
              <div class="fp-field"><label>Water flow</label><div class="fp-unit"><input type="number" min="4" max="24" step="1" :value="sys.flow" @change="set_system('flow', $event.target.value, 4, 24)"><span>°C</span></div></div>
              <div class="fp-field"><label>Water return</label><div class="fp-unit"><input type="number" min="5" max="25" step="1" :value="sys.back" @change="set_system('back', $event.target.value, 5, 25)"><span>°C</span></div></div>
              <div class="fp-field"><label>Margin</label><div class="fp-unit"><input type="number" min="0" max="100" step="5" :value="Math.round(sys.margin*100)" @change="set_system('margin', $event.target.value===''? '' : $event.target.value/100, 0, 1)"><span>%</span></div></div>
            </div>
            <div class="fp-field"><label>Size on</label><select :value="sys.basis" @change="put(['system','basis'], $event.target.value=='peak' ? undefined : $event.target.value)"><option value="peak">The highest hour of the year</option><option value="ten">The load passed for 10 hours of the year</option></select></div>
            <p v-if="sys.back<sys.flow" class="fp-warning">In cooling, water comes back warmer than it went out.</p>

            <div class="cp-sub">Heat pump</div>
            <div class="fp-stats">
              <div><span>Air cooling, highest together</span><b>{{ (sizing.total/1000).toFixed(1) }} kW</b></div>
              <div><span>With drying and margin</span><b class="fp-big">{{ (sizing.pump/1000).toFixed(1) }} kW</b></div>
            </div>
            <div class="fp-grid2" style="margin-top:10px">
              <div class="fp-field"><label>Most it gives in cooling</label><div class="fp-unit"><input type="number" min="0.5" step="0.5" placeholder="no limit" :value="sys.pump ? sys.pump/1000 : undefined" @change="set_system('pump', $event.target.value==='' ? '' : $event.target.value*1000, 100, 200000)"><span>kW</span></div></div>
              <div class="fp-field"><label>Stops for hot water</label><select :value="hot_water" @change="set_hot_water($event.target.value)"><option value="">Not in hot weather</option><option v-for="t in HOT_WATER" :key="t[0]" :value="t[0]">{{ t[1] }}</option><option v-if="hot_water=='own'" value="own">As set in the file</option></select></div>
            </div>
            <p class="fp-muted">At {{ sys.flow }} °C flow, on the hottest days: heat pumps give less as it gets hotter. One fifth of the cooling is taken to go into drying the air, so it is not seen in the rooms.</p>
            <p v-if="fan_note" class="fp-muted">{{ fan_note }}</p>
            <p v-for="w in unit_warnings" :key="w" class="fp-warn">{{ w }}</p>
            </template>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.checks" @toggle="store.open.checks=$event.target.open">
            <summary>Overheating checks <small>Document O, TM59</small></summary>
            <p class="fp-muted">For new homes, as indications only. They are not a formal assessment, and say nothing about how accurate the loads above are.</p>
            <div class="fp-grid2">
              <div class="fp-field"><label>Approved Document O for</label><select :value="set.nation || ''" @change="put(['checks','nation'], $event.target.value)"><option value="">Choose…</option><option value="wales">Wales</option><option value="england">England</option></select></div>
              <div class="fp-field" v-if="set.nation=='england'"><label>Place</label><select :value="set.high_risk ? 1 : ''" @change="flag('high_risk', $event.target.value)"><option value="">Most of England</option><option value="1">High risk: much of London</option></select></div>
              <div class="fp-field" v-if="set.nation=='wales'"><label>Home</label><select :value="set.flat ? 1 : ''" @change="flag('flat', $event.target.value)"><option value="">House</option><option value="1">Flat</option></select></div>
            </div>
            <template v-if="set.nation">
            <div class="fp-grid2">
              <div class="fp-field"><label>Upstairs windows</label><select :value="set.guarded===undefined ? '' : set.guarded ? 'yes' : 'no'" @change="put(['checks','guarded'], {yes: true, no: false}[$event.target.value])"><option value="">Assumed guarded</option><option value="yes">Guarded to 1.1 m, so open fully</option><option value="no">Not guarded, so held to 100 mm</option></select></div>
              <div class="fp-field"><label>Bedroom windows at night</label><select :value="set.nights===false ? 'no' : ''" @change="put(['checks','nights'], $event.target.value ? false : undefined)"><option value="">Can be opened</option><option value="no">Shut: noise, security, fumes</option></select></div>
              <div class="fp-field"><label>Ground floor, empty or asleep</label><select :value="set.secure ? 1 : ''" @change="flag('secure', $event.target.value)"><option value="">Windows shut</option><option value="1">Can be left open safely</option></select></div>
              <div class="fp-field"><label>People</label><select :value="set.vulnerable ? 1 : ''" @change="flag('vulnerable', $event.target.value)"><option value="">Usual</option><option value="1">Vulnerable: stricter limits</option></select></div>
              <div class="fp-field"><label>Surroundings without trees</label><div class="fp-unit"><input type="number" min="0" max="80" :value="set.horizon" placeholder="as entered" @change="put(['checks','horizon'], $event.target.value==='' ? undefined : Math.min(80, Math.max(0, 1*$event.target.value)))"><span>°</span></div></div>
              <div class="fp-field"><label>Home is</label><select :value="set.existing ? 1 : ''" @change="flag('existing', $event.target.value)"><option value="">New</option><option value="1">Existing</option></select></div>
            </div>
            <table class="fp-table cp-rooms" v-if="bedrooms.length"><tr v-for="r in bedrooms" :key="r.id"><td>{{ q.names[r.id] }}</td><td class="num"><select :aria-label="'Bed in '+q.names[r.id]" :value="(set.beds || {})[r.id] || ''" @change="put(['checks','beds',r.id], $event.target.value ? 1*$event.target.value : undefined)"><option value="">Assumed by size</option><option value="2">Room for a double bed</option><option value="1">Single bed only</option></select></td></tr></table>

            <template v-if="document_o">
              <div class="cp-sub">{{ document_o.title }}</div>
              <p v-if="document_o.exempt" class="fp-muted"><b>The sums may not be needed.</b> Windows open on opposite sides, and Wales takes such a house to comply if it also meets Approved Document F and the rules on noise, pollution, security and falls (Table 1.1). Ask building control.</p>
              <table class="fp-table cp-check">
                <tr><th></th><th class="num">Now</th><th class="num">Limit</th><th></th></tr>
                <tr v-for="r in document_o.rows" :key="r.what"><td>{{ r.what }}<br><small class="fp-muted">{{ r.clause }}</small></td><td class="num">{{ amount(r, r.value) }}</td><td class="num">{{ r.at_least ? '≥' : '≤' }} {{ amount(r, r.limit) }}</td><td><span :class="r.ok ? 'cp-in' : 'cp-out'">{{ r.ok ? '✓ Meets' : '✕ Misses' }}</span></td></tr>
              </table>
              <p class="fp-muted">{{ document_o.about.join(" ") }} Floor area leaves out inside walls, so shares come out slightly high. Where this is missed, the other route is TM59.</p>
            </template>

            <div class="cp-sub">TM59, through the summer</div>
            <p v-if="check_error" class="fp-warn">{{ check_error }}</p>
            <p v-else-if="!sized" class="fp-muted">Set build-up and surroundings first.</p>
            <p v-else-if="!weather" class="fp-muted">Get the weather first.</p>
            <template v-else>
              <div class="fp-buttons"><button class="primary" :disabled="store.checks.running" @click="run_checks">{{ store.checks.running ? 'Running '+(tested.length+1)+' of '+store.checks.wanted+'…' : tested.length ? 'Run again' : 'Run '+check_cases.length+' tests' }}</button></div>
              <p v-if="store.checks.error" class="fp-warn">{{ store.checks.error }}</p>
              <p v-if="tested.length && !store.checks.running && store.checks.key!==checks_key" class="fp-warn">Something has changed since these were run.</p>
              <div v-for="t in tested" :key="t.id" :class="{'cp-old': store.checks.key!==checks_key}">
                <div class="cp-case"><b>{{ t.title }}</b><span :class="t.ok ? 'cp-in' : 'cp-out'">{{ t.ok ? '✓ Within limits' : '✕ Over limits' }}</span></div>
                <table class="fp-table cp-check">
                  <tr><th>Room</th><th class="num" v-for="h in heads(t)" :key="h.what">{{ h.what }}<br><small>at most {{ h.limit }}{{ h.unit=='%' ? '%' : '' }}</small></th></tr>
                  <tr v-for="r in t.rooms" :key="r.id"><td>{{ r.name }}</td><td class="num" v-for="h in heads(t)" :key="h.what"><template v-for="x in r.tests.filter(function(x) { return x.what==h.what; })" :key="x.what"><span :class="{'cp-out': !x.ok}">{{ x.ok ? '' : '✕ ' }}{{ x.unit=='%' ? near(x)+'%' : x.value }}</span></template></td></tr>
                </table>
                <p class="fp-muted">{{ heads(t).map(function(h) { return h.what+': '+h.clause; }).join('. ') }}. {{ t.about.join(" ") }}</p>
              </div>
              <p class="fp-muted">Run on the weather of {{ weather.label }}. TM59 asks for CIBSE's design year for the place (DSY1, 2020s for the 2017 edition and 2050s for the 2026 one), which you can buy and open above as an EPW file. People, appliances and window opening are TM59's, not yours, and are severe on purpose. A room close to a limit can fall either side of it.</p>
            </template>
            <details class="cp-fixed"><summary>Taken for granted, and not checked</summary>
              <ul class="cp-assumed"><li v-for="x in check_remarks" :key="x">{{ x }}</li></ul>
              <div class="cp-sub">Document O also asks about</div>
              <ul class="cp-assumed"><li v-for="x in REMINDERS" :key="x">{{ x }}</li></ul>
            </details>
            </template>
          </details>

          <details class="fp-section" v-if="q" :open="store.open.assumed" @toggle="store.open.assumed=$event.target.open">
            <summary>Assumed, please check <small>{{ assumed.length }}</small></summary>
            <ul class="cp-assumed"><li v-for="x in assumed" :key="x.what+x.value">{{ x.what }}: <b>{{ x.value }}</b><small class="fp-muted" v-if="x.where.length"> {{ x.where.length>3 ? x.where.length+' places' : x.where.join('; ') }}</small></li></ul>
            <template v-if="notes.length"><div class="cp-sub">Notes</div><ul class="cp-assumed"><li v-for="n in notes" :key="n">{{ n }}</li></ul></template>
          </details>
          <div class="cp-report" v-if="q && rows.length">
            <button class="primary" :disabled="!settled" @click="report">Report to print</button>
            <small class="fp-muted">{{ !settled ? 'Once the calculation is done.' : report_blocked ? 'The page was not allowed to open, so the report was downloaded instead.' : checks_current ? 'With the overheating checks above.' : 'Run the overheating checks first to have them in it.' }}</small>
          </div>
          <p class="fp-muted">An indication, not a compliance certificate. Humidity is not modelled, and results have not been compared with measurements in a real house. <a href="https://github.com/TrystanLea/heatlossjs/blob/master/docs/cooling-methodology.md" target="_blank" rel="noopener">Method and tests</a></p>
          </template>
        </div>`,
        methods: {
            fmt: function(x) { return Math.round(x).toLocaleString("en-GB"); },
            when: function(ms) { return when(ms); },
            compass: compass,
            put: function(path, v) { put(this.plan, path, v); this.$emit("change"); },
            show_air: function(on) { store.air = on; },
            // Results by room, hottest without active cooling first: temperatures of the air, or as felt
            // peak: without active cooling. now: with all that is set, null until that is calculated. load: W to hold its setting. gives: W with what is set
            rows_in: function(air) {
                if (!this.passive || !this.q) return [];
                var self = this, fitted = {};
                this.q.design.units.forEach(function(u) { fitted[u.room] = u.gives>0; });
                function at(result, id) { return result ? result.rooms.filter(function(r) { return r.id===id; })[0] || null : null; }
                function load(x) { return x && x.cooling_kwh>0 ? x.peak.cooling.value : null; }
                return this.passive.rooms.map(function(p) {
                    var a = at(self.active, p.id), c = at(self.cooled, p.id), peak = hottest(self.passive, p, air);
                    return { id: p.id, name: self.q.names[p.id] || "", peak: peak, hours: over(air ? p.air : p.temperature, 26), load: load(a), load_at: a && a.peak.cooling.time, kwh: a ? a.cooling_kwh : 0,
                             now: c ? hottest(self.cooled, c, air) : self.units.length ? null : peak, unit: fitted[p.id], gives: c && c.peak.cooling.value };
                }).sort(function(x, y) { return y.peak.value-x.peak.value; });
            },
            shown_in: function(rows) {
                var id = this.room ? this.room.id : this.opening_win ? this.opening_win.room : null;
                return rows.filter(function(r) { return r.id===id; })[0] || rows[0] || null;
            },
            series_in: function(s, air) {
                if (!s || !this.passive || !this.weather || this.weather.data.T.length!==this.passive.hours) return null;
                function of(result) { return result.rooms.filter(function(r) { return r.id===s.id; })[0][air ? "air" : "temperature"]; }
                var out = [{ name: "Outdoors", colour: COLOURS.outdoors, list: this.weather.data.T }, { name: "No cooling", colour: COLOURS.passive, list: of(this.passive) }];
                if (this.cooled && (this.with_units || s.load!==null)) out.push({ name: this.with_units ? "With your fan coils" : "Held at its setting", cooled: true, colour: COLOURS.active, list: of(this.cooled) });
                return out;
            },
            room_set: function(r) { return (this.cooling.rooms || {})[r.id] || {}; },
            gains_of: function(id) { var r = this.q.input.rooms.filter(function(r) { return r.id===id; })[0]; return r ? cooling_gains.mean(r.gains) : 0; },
            listed: function(r) { var s = this.room_set(r); return !!s.items || s.gains!==undefined; },
            sleeping: function(r) { return this.q.sleeping[r.id] || 0; },
            // kWh of heating in the year, of a room or of the house for null, with all that is set in place
            heating_of: function(id) {
                var result = this.cooled || this.passive, list = result ? result.rooms.filter(function(r) { return id===null || r.id===id; }) : [];
                return list.length ? this.fmt(Math.max(0, list.reduce(function(a, r) { return a+r.heating_kwh; }, 0))) : "–";
            },

            // ---- weather
            set_place: function(text) {
                var m = text.trim().match(/^(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)$/);
                if (!text.trim()) { this.place_text = null; put(this.plan, ["site", "lat"], undefined); this.put(["site", "lon"], undefined); return; }
                if (!m || Math.abs(m[1])>66 || Math.abs(m[2])>180) { this.place_text = text; return; }
                this.place_text = null;
                put(this.plan, ["site", "lat"], 1*m[1]);
                this.put(["site", "lon"], 1*m[2]);
                this.restore_weather();
            },
            // Weather fetched before is kept in the browser, so it need not be asked for again, and some years come with the app
            restore_weather: function() {
                if (!store.loaded || this.weather || !this.placed) return;
                var key = place_key(this.site);
                try {
                    var s = JSON.parse(localStorage.getItem(WEATHER_KEY));
                    if (s && s.key===key) return set_weather(s.data, s.key, s.label);
                } catch (e) {}
                if (KEPT[key]) this.fetch_weather();
            },
            fetch_weather: function() {
                var self = this, site = this.site, key = place_key(site), year = this.year;
                store.fetching = true;
                store.weather_error = null;
                var kept = KEPT[key] && fetch(KEPT[key]).then(function(r) { if (!r.ok) throw new Error("status "+r.status); return r.json(); }).then(cooling_weather.read_open_meteo);
                (kept || cooling_weather.fetch_year(site.lat, site.lon, year)).then(function(data) {
                    if (place_key(self.site)!==key) return;         // moved while it came
                    set_weather(data, key, String(year));
                    if (!kept) try { localStorage.setItem(WEATHER_KEY, JSON.stringify({ key: key, label: String(year), data: data })); } catch (e) {}
                }).catch(function(e) { store.weather_error = "The weather could not be fetched: "+e.message; }).then(function() { store.fetching = false; });
            },
            open_epw: function(e) {
                var self = this, file = e.target.files[0], reader = new FileReader();
                e.target.value = "";
                if (!file) return;
                reader.onload = function() {
                    try {
                        var data = cooling_weather.read_epw(reader.result);
                        set_weather(data, "file", file.name);
                        if (!self.placed) { put(self.plan, ["site", "lat"], data.lat); self.put(["site", "lon"], data.lon); self.place_text = null; }
                    } catch (err) { store.weather_error = err.message; }
                };
                reader.readAsText(file);
            },

            // ---- calculation
            schedule: function() {
                var self = this;
                clearTimeout(this.timer);
                if (!this.key || this.key===store.key) return;
                this.timer = setTimeout(function() { self.calculate(); }, 500);
            },
            calculate: function() {
                if (!this.key || this.key===store.key) return;
                store.key = this.key;
                var input = this.q.input, bare = Object.assign({}, input, { windows: input.windows.map(function(w) { return Object.assign({}, w, { measures: [], opening: undefined }); }) });
                function idle(x) { return Object.assign({}, x, { cooling: Object.assign({}, x.cooling, { units: [] }) }); }
                var jobs = [{ name: "passive", input: idle(input) }];
                if (input.cooling.units.length) jobs.push({ name: "active", input: input });
                if (this.q.design.cooling.units.length) jobs.push({ name: "check", input: Object.assign({}, input, { cooling: this.q.design.cooling }) });
                jobs.push({ name: "bare", input: idle(bare) });
                var weather = this.weather.key+this.weather.label;
                jobs.forEach(function(j) { j.key = weather+JSON.stringify(Object.assign({}, j.input, { weather: null })); });
                design.run(jobs);
            },
            // ---- overheating checks
            flag: function(key, v) { this.put(["checks", key], v ? true : undefined); },
            amount: function(r, x) { return (r.unit ? x.toFixed(1) : +x.toFixed(2))+(r.unit==="%" ? "%" : r.unit ? " "+r.unit : ""); },
            near: function(x) { return x.value.toFixed(Math.abs(x.value-x.limit)<0.05 ? 2 : 1); },        // so that 3.02 is not shown as 3.0
            heads: function(t) { var seen = {}; return [].concat.apply([], t.rooms.map(function(r) { return r.tests; })).filter(function(x) { var old = seen[x.what]; seen[x.what] = true; return !old; }); },
            run_checks: function() {
                var list = this.check_cases;
                store.checks.key = this.checks_key;
                store.checks.results = {};
                store.checks.wanted = list.length;
                store.checks.ran = Vue.markRaw({ cases: list, q: this.q });
                checks.run(list.map(function(c) { return { name: c.id, input: c.input }; }));
            },

            // ---- report
            report: function() {
                var self = this, rows = this.rows_in(false), s = this.shown_in(rows), series = this.series_in(s, false), bare = store.results.bare, set = this.set, tab;
                var html = cooling_report.page({
                    name: this.plan.project_name, date: new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }), plan: this.plan, q: this.q, weather: this.weather,
                    rows: rows.map(function(r) {
                        var b = bare && bare.rooms.filter(function(x) { return x.id===r.id; })[0];
                        return Object.assign({}, r, { bare: b ? b.peak.temperature.value : null });
                    }),
                    sizing: this.show_loads ? this.sizing : null, active: this.show_loads ? this.active : null, warnings: this.show_loads ? this.unit_warnings : [], missing: this.units.length ? this.missing : [],
                    series: series && series.filter(function(x) { return self.sized || !x.cooled; }), at: s && (s.peak.time-this.passive.t0)/3600e3, t0: this.passive.t0, shown: s && s.name,
                    document_o: this.document_o, tested: this.checks_current ? this.tested : [], remarks: set.nation ? this.check_remarks : [], reminders: cooling_checks.REMINDERS
                });
                tab = window.open("", "_blank");
                this.report_blocked = !tab;
                if (tab) { tab.document.write(html); tab.document.close(); return; }
                var a = document.createElement("a");
                a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
                a.download = "cooling_report.html";
                a.click();
            },

            // ---- units
            set_system: function(key, v, low, high) { this.put(["system", key], v==="" ? undefined : Math.min(high, Math.max(low, 1*v))); this.$forceUpdate(); },
            coils_in: function(id) { return this.plan.rooms.filter(function(r) { return r.id===id; })[0].radiators.filter(function(q) { return q.model==="fancoil"; }); },
            set_speed: function(coil, v) { M.same_unit(this.plan, coil).forEach(function(q) { q.speed = v; }); this.$emit("change"); },
            set_fan: function(coil, v) {        // of the whole unit, so all its outlets get it. Empty for a typical one
                var speed = coil.speed || "low";
                M.same_unit(this.plan, coil).forEach(function(q) {
                    var fan = Object.assign({}, q.fan);
                    if (v==="") delete fan[speed]; else fan[speed] = Math.max(0, 1*v || 0);
                    if (Object.keys(fan).length) q.fan = fan; else delete q.fan;
                });
                this.$emit("change");
            },
            set_unit: function(coil, v) {       // joining a unit takes its speed and fan
                v = v.trim();
                if (v) coil.unit = v; else delete coil.unit;
                var other = M.same_unit(this.plan, coil).filter(function(q) { return q!==coil; })[0];
                if (other) { coil.speed = other.speed; if (other.fan) coil.fan = Object.assign({}, other.fan); else delete coil.fan; }
                this.$emit("change");
            },
            set_coil: function(coil, v) { if (!coil.wk) coil.wk = {}; coil.wk[coil.speed || "low"] = Math.max(0, 1*v || 0); this.$emit("change"); },
            remove_coil: function(id, coil) {
                this.plan.rooms.forEach(function(r) { if (r.id===id) r.radiators.splice(r.radiators.indexOf(coil), 1); });
                this.$emit("change");
            },
            set_hot_water: function(v) { if (v!=="own") this.put(["system", "hot_water"], v ? HOT_WATER.filter(function(t) { return t[0]===v; })[0][2].slice() : undefined); },

            // ---- settings
            set_horizon_kind: function(kind) {
                if (kind==="own") return;
                var h = this.house.horizon, first = Array.isArray(h) ? Math.round(h.reduce(function(a, x) { return a+x; }, 0)/h.length) : h===undefined ? 10 : h;
                this.put(["house", "horizon"], kind==="one" ? first : kind==="eight" ? HORIZON.map(function() { return first; }) : undefined);
            },
            set_horizon: function(i, v) {
                v = Math.min(80, Math.max(0, 1*v || 0));
                if (i===null) { this.put(["house", "horizon"], v); return; }
                var list = this.house.horizon.slice();
                list[i] = v;
                this.put(["house", "horizon"], list);
            },
            own_setpoint: function(r) { var s = this.room_set(r); return !!s.cooled && s.setpoint>0 && (this.house.setpoint>0 || s.setpoint!==this.cool_to); },
            // Plans from before the house had a set temperature gave each room one: take those that are the same off the rooms
            keep_cool_to: function() {
                if (this.house.setpoint>0) return;
                var self = this, t = this.cool_to;
                this.plan.rooms.forEach(function(r) { if (self.room_set(r).setpoint===t) put(self.plan, ["rooms", r.id, "setpoint"], undefined); });
                put(this.plan, ["house", "setpoint"], t);
            },
            set_cool_to: function(e) {
                this.keep_cool_to();
                if (1*e.target.value>0) put(this.plan, ["house", "setpoint"], Math.min(30, Math.max(18, 1*e.target.value)));
                e.target.value = this.cool_to;
                this.$emit("change");
            },
            set_cooled: function(r, on) {
                this.keep_cool_to();
                put(this.plan, ["rooms", r.id, "setpoint"], undefined);
                this.put(["rooms", r.id, "cooled"], on || undefined);
            },
            // a room set to the same as the house goes with the house again, and so does one left empty
            set_setpoint: function(r, e) {
                this.keep_cool_to();
                var v = 1*e.target.value, t = v>0 ? Math.min(30, Math.max(18, v)) : this.cool_to;
                put(this.plan, ["rooms", r.id, "cooled"], true);
                this.put(["rooms", r.id, "setpoint"], t===this.cool_to ? undefined : t);
                e.target.value = t;
            },
            set_heating_to: function(e) {
                var v = 1*e.target.value;
                this.put(["heating", "setpoint"], v>0 ? Math.min(25, Math.max(10, v)) : undefined);
                e.target.value = v>0 ? Math.min(25, Math.max(10, v)) : 20;
            },
            clear_setpoint: function(r) { this.put(["rooms", r.id, "setpoint"], undefined); },
            cool_lived_in: function() {
                var self = this;
                this.keep_cool_to();
                this.rooms.forEach(function(r) {
                    if (LIVED_IN.indexOf(self.q.uses[r.id])<0 || self.room_set(r).cooled) return;
                    put(self.plan, ["rooms", r.id, "cooled"], true);
                });
                this.$emit("change");
            },
            cool_none: function() { var self = this; this.keep_cool_to(); this.rooms.forEach(function(r) { put(self.plan, ["rooms", r.id, "cooled"], undefined); put(self.plan, ["rooms", r.id, "setpoint"], undefined); }); this.$emit("change"); },
            set_roof: function(key, v) {
                var roof = Object.assign({ tilt: 0, azimuth: 180 }, this.room_set(this.room).roof);
                roof[key] = Math.max(0, Math.min(key==="tilt" ? 80 : 360, 1*v || 0));
                this.put(["rooms", this.room.id, "roof"], key==="tilt" && v==="" ? undefined : roof);
            },
            set_door: function(v) {
                if (v==="own") return;
                this.put(["doors", this.opening.id], { always: { kind: "door", open: [0, 24] }, day: { kind: "door", open: [7, 22] }, open: { kind: "open" }, shut: { kind: "shut" } }[v]);
            },
            // Glass, opening and shades of one window to all the rest. Where a window is, and what shades it there, stays its own
            copy_window: function(id) {
                var self = this, from = get(this.plan, ["windows", id]) || {}, light = !this.plan.openings.some(function(o) { return o.id===id; });
                this.q.input.windows.forEach(function(w) {
                    if (w.id===id || !(w.glass>0)) return;
                    var other = !self.plan.openings.some(function(o) { return o.id===w.id; });
                    ["panes", "g", "measures"].concat(light || other ? [] : ["open"]).forEach(function(k) { put(self.plan, ["windows", w.id, k], clone(from[k])); });
                });
                this.$emit("change");
            },
            pick_window: function(w) {
                if (w.rooflight) store.light = w.id;
                this.$emit("pick", w.rooflight ? { kind: "room", id: w.room } : { kind: "opening", id: w.id });
            }
        }
    };
    Object.assign(panel.computed, {
        // Heat from people and appliances in the house, and what the lists of its rooms add up to
        house_gains: function() {
            var self = this, out = { mean: 0, people: 0, electricity: 0, most: 0, listed: 0 }, home = [];
            for (var h=0; h<24; h++) home.push(0);
            this.q.input.rooms.forEach(function(r) { out.mean += cooling_gains.mean(r.gains); });
            this.plan.rooms.forEach(function(r) {
                var s = self.room_set(r), g;
                if (!s.items || s.gains!==undefined) return;
                g = cooling_gains.read(s.items);
                out.listed++; out.people += g.people; out.electricity += g.electricity;
                g.at_home.forEach(function(x, h) { home[h] += x; });
            });
            out.most = Math.max.apply(null, home);
            return out;
        },
        show_loads: function() { return this.sized && this.units.length>0 && !!this.active; },
        sys: function() { return this.q.design.system; },
        hot_water: function() { var h = this.sys.hot_water; return !h ? "" : (HOT_WATER.filter(function(t) { return same(t[2], h); })[0] || ["own"])[0]; },
        // What each room's unit should give, what it does give, and how the room does with it
        sizing: function() {
            var active = this.active, check = store.results.check, s = this.sys, q = this.q, scale = 1+s.margin;
            if (!active) return null;
            function load(list, peak) { return s.basis==="ten" ? Array.from(list).sort(function(a, b) { return b-a; })[10] : peak.value; }
            var total = load(active.cooling, active.peak.cooling), rooms = [];
            q.design.units.forEach(function(u) {
                function of(result) { return result && result.rooms.filter(function(r) { return r.id===u.room; })[0]; }
                var a = of(active), c = of(check);
                if (!a) return;
                var need = load(a.cooling, a.peak.cooling)*scale, d = u.setpoint-s.water;
                rooms.push({ id: u.room, name: q.names[u.room], setpoint: u.setpoint, wk: u.wk, has: u.gives, need: need, want: d>0 ? need/d : null,
                             reaches: c ? c.air.reduce(function(m, x) { return Math.max(m, x); }, -99) : null, over: c ? over(c.air, u.setpoint+OVER) : 0 });
            });
            rooms.sort(function(x, y) { return y.need-x.need; });
            return { rooms: rooms, total: total, pump: total*scale/active.settings.cooling.sensible };
        },
        // Every heated room, in the plan's order so that rows stay put when one is ticked. unit: its row in sizing. reaches: warmest its air gets, as things are set
        cooling_rows: function() {
            var self = this, sizing = this.sized ? this.sizing : null, now = this.units.length ? this.cooled : this.passive;
            return this.rooms.map(function(r) {
                var cooled = !!self.room_set(r).cooled, unit = cooled && sizing && sizing.rooms.filter(function(u) { return u.id===r.id; })[0] || null;
                var at = (!cooled || self.with_units) && now && now.rooms.filter(function(x) { return x.id===r.id; })[0];
                return { id: r.id, room: r, name: self.q.names[r.id], cooled: cooled, unit: unit, coils: self.coils_in(r.id), reaches: at ? hottest(now, at, true).value : null, over: unit ? unit.over : 0 };
            });
        },
        // What the fans take, each counted once
        fan_note: function() {
            var check = store.results.check, seen = {}, watts = 0, typical = 0;
            if (!check || !this.q.design.cooling.units.length) return "";
            this.q.design.cooling.units.forEach(function(u) { u.fans.forEach(function(f) { if (!seen[f.id]) { seen[f.id] = true; watts += f.power; if (f.typical) typical++; } }); });
            var n = Object.keys(seen).length;
            return (n>1 ? "The "+n+" fans take " : "The fan takes ")+Math.round(watts)+" W"+(n>1 ? " together" : "")+" at "+(n>1 ? "their" : "its")+" speed on the plan, "+check.fan_electricity.toFixed(1)+" kWh in the year for cooling."+
                (typical ? " "+(typical===n ? "That is" : typical+" of them "+(typical>1 ? "are" : "is"))+" taken as a typical "+cooling_plan.FAN+" W each: click a fan coil on the plan to enter its own." : "");
        },
        unit_summary: function() {
            if (!this.sized || !this.sizing) return "";
            if (!this.q.design.cooling.units.length) return "no fan coils yet";
            var bad = this.sizing.rooms.filter(function(u) { return u.over>0 || u.reaches===null; }).length;
            return store.results.check ? bad ? bad+" of "+this.sizing.rooms.length+" rooms not held" : "every room held" : "";
        },
        unit_warnings: function() {
            var out = [], q = this.q, s = this.sys, z = this.sizing, check = store.results.check, weather = this.weather;
            if (!z) return out;
            var none = z.rooms.filter(function(u) { return !(u.has>0); });
            if (none.length && none.length<z.rooms.length) out.push("No fan coil in "+none.map(function(u) { return u.name; }).join(", ")+". Cooling for "+(none.length>1 ? "them" : "it")+" comes only from next door. What rooms need is worked out as if "+(none.length>1 ? "they were" : "it was")+" held too, so rooms beside "+(none.length>1 ? "them" : "it")+" may need a little more than shown.");
            if (s.pump && s.pump<z.pump) out.push("The heat pump gives "+(s.pump/1000).toFixed(1)+" kW, less than the "+(z.pump/1000).toFixed(1)+" kW that the house needs with the margin.");
            if (check && z.rooms.some(function(u) { return u.over>0 && u.has>=u.need; })) out.push(s.hot_water ? "A room with a large enough fan coil still goes over: the stop for hot water, or the heat pump, is why." : "A room with a large enough fan coil still goes over, as the heat pump is short or rooms next door have none.");
            // condensation: a surface at the flow temperature, against the dew point of the air coming in from outdoors
            var list = (check || this.active).cooling, hours = 0, damp = 0, top = -99;
            if (weather && weather.data.dew.length===list.length) {
                for (var h=0; h<list.length; h++) if (list[h]>1) { hours++; top = Math.max(top, weather.data.dew[h]); if (weather.data.dew[h]>s.flow) damp++; }
                if (damp) out.push("Condensation: water at "+s.flow+" °C is below the dew point of the air outdoors for "+damp+" of "+hours+" hours of cooling (it reaches "+top.toFixed(0)+" °C). Coils need drains, and pipes need insulation that keeps damp out. People and cooking add more damp.");
                else if (hours) out.push("The dew point outdoors stays below "+s.flow+" °C while cooling, but people and cooking add damp, so plan for drains on the coils.");
            }
            if (q.input.rooms.some(function(r) { return r.heated; }) && this.plan.rooms.some(function(r) { return r.ufh.length; })) out.push("Do not cool through underfloor heating on these figures. Damp is not modelled, and a cold floor can be wet.");
            return out;
        },
        set: function() { return this.cooling.checks || {}; },
        settled: function() { return !store.running && !store.checks.running && store.key===this.key && !store.error; },
        checks_current: function() { return this.tested.length>0 && !store.checks.running && store.checks.key===this.checks_key; },
        bedrooms: function() { var q = this.q; return this.rooms.filter(function(r) { return q.uses[r.id]==="bedroom"; }); },
        document_o: function() { return this.set.nation ? cooling_checks.areas(this.q, this.set)[this.set.nation] || null : null; },
        check_made: function() {
            if (!this.q || !this.weather || !this.set.nation) return { cases: [] };
            try { return { cases: cooling_checks.cases(this.q, this.set) }; } catch (e) { return { cases: [], error: e.message }; }
        },
        check_cases: function() { return this.check_made.cases; },
        check_error: function() { return this.check_made.error; },
        check_remarks: function() { return cooling_checks.remarks(this.q, this.set); },
        REMINDERS: function() { return cooling_checks.REMINDERS; },
        checks_key: function() { return this.key+JSON.stringify(this.set); },
        tested: function() {
            var at = store.checks;
            return at.ran ? at.ran.cases.filter(function(c) { return at.results[c.id]; }).map(function(c) { return cooling_checks.test(c, at.results[c.id], at.ran.q); }) : [];
        },
        insulations: function() { return Object.keys(cooling_plan.INSULATION); },
        type_list: function() { var t = this.q.types; return Object.keys(t).sort().map(function(k) { return { name: k }; }); },
        horizon_kind: function() { var h = this.house.horizon; return h===undefined ? "" : !Array.isArray(h) ? "one" : h.length===8 ? "eight" : "own"; },
        door_state: function() {
            var s = get(this.plan, ["doors", this.opening.id]);
            return !s ? "" : s.kind==="open" || s.kind==="shut" ? s.kind : same(s.open, [0, 24]) ? "always" : same(s.open, [7, 22]) ? "day" : "own";
        }
    });

    // What shades a window, to draw on the plan: [{ kind: "inside", "outside", "roof" or "wall", title, and for the last two its size in m }]
    // ends: "overhang" or "canopy" for a roof that is to end where the wall does, see overhang_room() in floorplan_model.js
    // As cooling_plan.js reads them, which is not loaded until the tab is opened
    function shades_of(plan, op) {
        var own = get(plan, ["windows", op.id]) || {}, type = op.type || plan.defaults[op.kind], list = [], shape = own.shading || {};
        var solid = op.kind==="door" && !(op.width>=1.4 || /slid|patio|french|bi.?fold/i.test(type)) && !(own.glass>0);
        function roof(c, title, ends) { if (c && c.depth>0) list.push({ kind: "roof", ends: ends, depth: 1*c.depth, left: 1*c.left || 0, right: 1*c.right || 0, title: title+", "+c.depth+" m out" }); }
        (own.measures || (solid ? [] : get(plan, ["house", "measures"])) || []).forEach(function(m) {
            if (m.kind==="canopy") { roof((m.shading || {}).canopy, m.loose ? "Sail" : "Awning"); return; }
            var inside = m.inside!==undefined ? m.inside : m.share>0.45;
            list.push({ kind: inside ? "inside" : "outside", title: (inside ? "Inside" : "Outside")+" blind, lets "+Math.round(m.share*100)+"% of the sun through" });
        });
        roof(shape.overhang, "Overhang", "overhang"); roof(shape.canopy, "Canopy", "canopy");
        ["left", "right"].forEach(function(side) {
            var f = shape[side+"_fin"];
            if (f && f.depth>0) list.push({ kind: "wall", side: side, depth: 1*f.depth, gap: 1*f.gap || 0, title: "Wall on the "+side+" looking out, "+f.depth+" m out" });
        });
        return list;
    }

    return {
        shades_of: shades_of,
        // The canopies fixed to the house, for overhang_room()
        canopies: function(plan) {
            var w = get(plan, ["windows"]) || {}, list = {};
            for (var id in w) if (w[id].shading && !w[id].shading.sun && w[id].shading.canopy) list[id] = w[id].shading.canopy;
            return list;
        },
        register: function(app) { app.component("cooling-panel", panel); },
        reset: reset,
        show_air: function(on) { store.air = on; },
        type_renamed: function(plan, from, to) {
            var t = get(plan, ["types"]);
            if (t && t[from]) { t[to] = t[from]; delete t[from]; }
        },
        // Rooflights are known by their place in the room's list, so those after one that goes move up
        extra_removed: function(plan, room, i) {
            var w = get(plan, ["windows"]);
            if (!w) return;
            put(plan, ["windows", room.id+"/"+i], undefined);
            Object.keys(w).forEach(function(k) {
                var m = k.match(/^(.*)\/(\d+)$/);
                if (m && m[1]===room.id && 1*m[2]>i) { w[room.id+"/"+(m[2]-1)] = w[k]; delete w[k]; }
            });
        }
    };
})();
