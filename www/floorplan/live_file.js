// =========================================
// Live file: keeps the plan and a file on this computer the same, desktop version only
// =========================================
// The page is opened as floorplan.html?file=<id>. Changes made here are saved to the file, and
// changes made to the file by another program, e.g. an AI agent, are shown here.
//
// Each version of the file has a hash. A save says which version it is based on and is refused if
// the file has changed since, so neither side can overwrite the other without it being noticed.
//
// hooks: { load(contents, first), busy(), status(state) }
//   load: show new contents, throws an error if they can't be used
//   busy: true while something is being edited, new contents wait until it is not
//   status: called with { name, state, message }, state: "saved", "saving", "conflict" or "error"
function live_file(id, hooks) {
    var URL = "desktop-file?id="+encodeURIComponent(id);
    var POLL = 700;        // ms

    var name = "";
    var version = null;    // of the file that the plan here is based on
    var refused = null;    // version that could not be read, not tried again
    var unsaved = null;    // text to save
    var saving = false;
    var theirs = null;     // { version, text } that conflicts with changes here
    var polling = false;

    function status(state, message) { hooks.status({ name: name, state: state, message: message || "" }); }

    function parse(text) {
        try { return JSON.parse(text); } catch (e) { throw new Error("It is not valid JSON: "+e.message); }
    }

    // { name, version, text }, text only if the file is not at version known
    function fetch_file(known) {
        return fetch(URL+"&known="+encodeURIComponent(known || ""), { cache: "no-store" }).then(function(r) {
            if (r.status==404) throw new Error("heatlossjs was restarted, open the file again");
            return r.json().then(function(data) {
                if (!r.ok) throw new Error(data.error);
                return data;
            });
        }, function() { throw new Error("heatlossjs has stopped, changes are not being saved"); });
    }

    function use(file, first) {
        try {
            hooks.load(parse(file.text), first);
        } catch (e) {
            refused = file.version;
            status("error", "The file has a problem, showing the version before it. "+e.message);
            return false;
        }
        version = file.version;
        refused = null;
        status("saved");
        return true;
    }

    function poll() {
        if (polling || saving || theirs || hooks.busy()) return;
        polling = true;
        var known = refused || version;
        fetch_file(known).then(function(file) {
            name = file.name;
            if (file.version==known) {
                if (!refused && unsaved===null) status("saved");
                return;
            }
            // Edited here while it was being fetched, or not saved yet
            if (file.version==version) { refused = null; if (unsaved===null) status("saved"); return; }
            if (unsaved!==null) { conflict(file); return; }
            if (hooks.busy() || saving) return;   // the next poll gets it
            use(file, version===null);
        }).catch(function(e) {
            status("error", e.message);
        }).then(function() {
            polling = false;
            if (unsaved!==null && !saving && !theirs) send();
        });
    }

    function conflict(file) {
        theirs = file;
        status("conflict", "The file was changed by another program at the same time as here.");
    }

    function send() {
        saving = true;
        var text = unsaved;
        status("saving");
        fetch(URL+"&known="+encodeURIComponent(version), { method: "PUT", body: text }).then(function(r) {
            return r.json().then(function(data) {
                if (r.status==409) { conflict(data); return; }
                if (!r.ok) throw new Error(data.error);
                version = data.version;
                refused = null;
                if (unsaved===text) unsaved = null;
                status("saved");
            });
        }).catch(function(e) {
            status("error", "Could not save to the file. "+e.message);   // tried again at the next poll
        }).then(function() {
            saving = false;
        });
    }

    setInterval(poll, POLL);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("beforeunload", function(e) { if (unsaved!==null) e.preventDefault(); });
    poll();

    return {
        // Before the file has been read there is nothing to base a save on
        save: function(text) {
            if (version===null) return;
            unsaved = text;
            if (!saving && !polling && !theirs) send();
        },
        // After a conflict
        use_theirs: function() {
            var file = theirs;
            theirs = null;
            unsaved = null;
            use(file, false);
        },
        use_mine: function() {
            version = theirs.version;
            theirs = null;
            if (!polling) send();
        }
    };
}
