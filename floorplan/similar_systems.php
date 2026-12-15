<?php
// Public systems on heatpumpmonitor.org for the similar systems comparison
//
//   similar_systems.php            every comparable system, with list values from its form,
//                                  last 365 days' stats and Measurements card
//   similar_systems.php?ids=1,2    card measurements that are only available per system
//
// heatpumpmonitor.org does not allow requests from other sites in the browser, so they are
// made here and cached. Nothing about the design is sent: the matching is done in the browser.

const HPMON = "https://heatpumpmonitor.org/";
const CACHE_SECONDS = 43200;   // the stats and measurements are updated nightly
const MIN_DAYS = 330;
const MAX_IDS = 40;
const MAX_BYTES = 5000000;     // per response, about 10 times the largest
const FETCH_SECONDS = 20;      // for all the requests of one page load
const RETRY_SECONDS = 60;      // leave the site alone for this long after it could not be reached
const DETAIL_SLOTS = 4;        // page loads that can fetch system details at the same time

header("Content-Type: application/json");
header("X-Content-Type-Options: nosniff");

// Always answer with JSON, the details of a fault go to the server's error log
set_exception_handler(function($e) {
    error_log("similar_systems.php: ".$e->getMessage()." on line ".$e->getLine());
    fail("The similar systems search is not working on this server", 500);
});

function fail($message, $code = 502) {
    http_response_code($code);
    echo json_encode(array("error" => $message));
    exit;
}

// Cache folder, or null if there is none to be trusted: the temp folder can be shared, so a
// folder there that belongs to another user is not used
function cache_dir() {
    static $dir = false;
    if ($dir !== false) return $dir;
    $path = sys_get_temp_dir()."/heatlossjs_hpmon_".md5(__DIR__);
    if (!is_dir($path)) @mkdir($path, 0700);
    $dir = null;
    if (is_dir($path) && !is_link($path) && is_writable($path)) {
        // a new file belongs to the user this runs as
        $test = @tempnam($path, "t");
        if ($test) {
            if (fileowner($test) === fileowner($path)) $dir = $path;
            unlink($test);
        }
    }
    if (!$dir) error_log("similar_systems.php: no cache, can't use $path");
    return $dir;
}

function cache_file($name) {
    return cache_dir() ? cache_dir()."/$name.json" : null;
}

// Cached data, or null. $any_age: also when out of date, for when the site can't be reached
function cache_read($name, $any_age = false) {
    $file = cache_file($name);
    if (!$file || !is_file($file)) return null;
    if (!$any_age && time()-filemtime($file) > CACHE_SECONDS) return null;
    return json_decode(file_get_contents($file), true);
}

function cache_write($name, $data) {
    $file = cache_file($name);
    if (!$file) return;
    $tmp = $file.".".getmypid();
    if (@file_put_contents($tmp, json_encode($data)) !== false) @rename($tmp, $file);
}

// Whether this page load may fetch: not if $slots others are, so that a slow site can't tie up
// the server. The lock is held until the end of the page load.
function fetch_slot($name, $slots) {
    static $held = array();
    if (!cache_dir()) return true;
    for ($i=0; $i<$slots; $i++) {
        $lock = @fopen(cache_dir()."/$name$i.lock", "c");
        if ($lock && flock($lock, LOCK_EX | LOCK_NB)) {
            $held[] = $lock;
            return true;
        }
    }
    return false;
}

function failed_recently() {
    $file = cache_file("failed");
    return $file && is_file($file) && time()-filemtime($file) < RETRY_SECONDS;
}

// Fetch several paths: { key: decoded json or null }
function fetch_all($paths) {
    $bodies = function_exists('curl_multi_init') ? fetch_curl($paths) : fetch_streams($paths);
    $out = array();
    $reached = false;
    foreach ($paths as $key => $path) {
        $data = isset($bodies[$key]) ? json_decode($bodies[$key], true) : null;
        $out[$key] = is_array($data) ? $data : null;
        if ($out[$key] !== null) $reached = true;
    }
    if (!$reached) cache_write("failed", 1);
    return $out;
}

// All at once: { key: body }, without those that failed
function fetch_curl($paths) {
    $multi = curl_multi_init();
    curl_multi_setopt($multi, CURLMOPT_MAX_HOST_CONNECTIONS, 6);
    $handles = array();
    $bodies = array();
    foreach ($paths as $key => $path) {
        $bodies[$key] = "";
        $ch = curl_init(HPMON.$path);
        curl_setopt_array($ch, array(
            CURLOPT_ENCODING => "", CURLOPT_USERAGENT => "heatlossjs",
            CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => FETCH_SECONDS,
            // counts the size after decompression, returning less than was given ends the transfer
            CURLOPT_WRITEFUNCTION => function($ch, $data) use (&$bodies, $key) {
                if (strlen($bodies[$key])+strlen($data) > MAX_BYTES) return 0;
                $bodies[$key] .= $data;
                return strlen($data);
            }
        ));
        curl_multi_add_handle($multi, $ch);
        $handles[$key] = $ch;
    }
    do {
        $status = curl_multi_exec($multi, $running);
        if ($running) curl_multi_select($multi, 1);
    } while ($running && $status == CURLM_OK);

    foreach ($handles as $key => $ch) {
        if (curl_getinfo($ch, CURLINFO_HTTP_CODE) != 200) unset($bodies[$key]);
        curl_multi_remove_handle($multi, $ch);
    }
    return $bodies;
}

// One after the other, for servers without the curl extension
function fetch_streams($paths) {
    if (!ini_get('allow_url_fopen') || !extension_loaded('openssl')) {
        throw new Exception("needs the PHP curl extension, or openssl with allow_url_fopen on");
    }
    $bodies = array();
    $end = microtime(true)+FETCH_SECONDS;
    foreach ($paths as $key => $path) {
        $left = $end-microtime(true);
        if ($left <= 0) break;
        $context = stream_context_create(array('http' => array(
            'timeout' => min(10, $left), 'user_agent' => "heatlossjs", 'follow_location' => 0
        )));
        $f = @fopen(HPMON.$path, "r", false, $context);   // false unless the status is 200
        if (!$f) continue;
        $body = "";
        while (!feof($f) && strlen($body) <= MAX_BYTES && microtime(true) < $end) {
            $data = fread($f, 65536);
            if ($data === false || $data === "") break;
            $body .= $data;
        }
        if (feof($f) && strlen($body) <= MAX_BYTES) $bodies[$key] = $body;
        fclose($f);
    }
    return $bodies;
}

function number($row, $key) {
    return isset($row[$key]) && is_numeric($row[$key]) ? 1*$row[$key] : null;
}
// As number, with the 0 of an empty form field as null
function positive($row, $key) {
    $v = number($row, $key);
    return $v > 0 ? $v : null;
}

// The standard filter of the heatpumpmonitor.org performance analysis: public, MID metered,
// a year of data, air source, H4 boundary (all pumps and controls included), no cooling, and
// no data flag
function comparable($s, $st) {
    return number($s, 'mid_metering') == 1
        && number($st, 'combined_data_length') >= MIN_DAYS*86400
        && number($st, 'combined_cop') > 0
        && $s['hp_type'] == "Air Source"
        && number($s, 'metering_boundary_code') == 4
        && abs((float) number($st, 'cooling_heat_kwh')) < 1
        && !number($s, 'data_flag');
}

function system_list() {
    $cached = cache_read("list");
    if ($cached) return $cached;

    // out of date is better than nothing
    $old = cache_read("list", true);
    if (failed_recently()) {
        if ($old) return $old;
        fail("Could not load the systems from heatpumpmonitor.org, try again in a minute");
    }
    if (!fetch_slot("list", 1)) {
        if ($old) return $old;
        fail("The systems are being loaded, try again in a few seconds", 503);
    }

    $r = fetch_all(array(
        'systems' => "system/list/public.json",
        'stats' => "system/stats/last365",
        'measurements' => "measurement/list.json"
    ));
    if (!$r['systems'] || !$r['stats'] || !$r['measurements']) {
        if ($old) return $old;
        fail("Could not load the systems from heatpumpmonitor.org");
    }

    $list = array();
    foreach ($r['systems'] as $s) {
        $id = (int) $s['id'];
        $st = $r['stats'][$id] ?? null;
        $m = $r['measurements'][$id] ?? null;
        if (!$st || !$m || !comparable($s, $st)) continue;

        $year = 365*86400 / $st['combined_data_length'];
        $space = positive($st, 'space_heat_kwh');
        $list[] = array(
            'id' => $id,
            'location' => $s['location'],
            'make' => $s['hp_manufacturer'],
            'model' => $s['hp_model'],
            'hp_kw' => positive($s, 'hp_output'),
            'floor_area' => positive($s, 'floor_area'),
            // measured
            'heat_kw' => positive($m, 'm_heat_loss_design'),
            'flowT_coldest' => positive($m, 'm_flowT_coldest_days'),
            'design_outsideT' => number($m, 'm_design_outsideT_996'),
            'space_kwh' => $space ? round($space*$year) : null,
            'spf' => round($st['combined_cop'], 3),
            'space_cop' => positive($st, 'space_cop'),
            'water_cop' => positive($st, 'water_cop')
        );
    }
    cache_write("list", $list);
    return $list;
}

function system_details($ids) {
    $out = array();
    $paths = array();
    foreach ($ids as $id) {
        $cached = cache_read("system_$id");
        if ($cached) $out[$id] = $cached;
        else $paths[$id] = "measurement/system.json?id=$id";
    }
    if ($paths && !failed_recently()) {
        if (!fetch_slot("details", DETAIL_SLOTS)) fail("The server is busy, try again in a few seconds", 503);
        $fetched = fetch_all($paths);
    } else {
        $fetched = array_fill_keys(array_keys($paths), null);
    }
    foreach ($fetched as $id => $m) {
        if ($m === null) {
            $old = cache_read("system_$id", true);
            if ($old) $out[$id] = $old;
            continue;
        }
        $out[$id] = array(
            'flowT' => positive($m['flowT_design_inferred'] ?? array(), 'value'),
            'emitter_kw50' => positive($m['system_volume']['details'] ?? array(), 'emitter_kw50')
        );
        cache_write("system_$id", $out[$id]);
    }
    return $out;
}

$list = system_list();

if (isset($_GET['ids']) && is_string($_GET['ids'])) {
    // Only systems on the list can be asked for
    $ids = array_intersect(array_map('intval', explode(",", $_GET['ids'])), array_column($list, 'id'));
    echo json_encode((object) system_details(array_slice(array_unique($ids), 0, MAX_IDS)));
} else {
    echo json_encode($list);
}
