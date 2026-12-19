// Runs cooling_model.js away from the page, so that it stays usable meanwhile
// In:  { n, jobs: [{ name, input }] }
// Out: { n, name, result } or { n, name, error } for each job, as it is done
importScripts("cooling_model.js"+self.location.search);

onmessage = function(e) {
    e.data.jobs.forEach(function(job) {
        try { postMessage({ n: e.data.n, name: job.name, result: cooling_model.run(job.input) }); }
        catch (err) { postMessage({ n: e.data.n, name: job.name, error: err.message }); }
    });
};
