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

header("Content-Type: application/json");

function fail($message) {
    http_response_code(502);
    echo json_encode(array("error" => $message));
    exit;
}

function cache_file($name) {
    $dir = sys_get_temp_dir()."/heatlossjs_hpmon_".md5(__DIR__);
    if (!is_dir($dir)) @mkdir($dir, 0700);
    return "$dir/$name.json";
}

// Cached data, or null. $any_age: also when out of date, for when the site can't be reached
function cache_read($name, $any_age = false) {
    $file = cache_file($name);
    if (!is_file($file)) return null;
    if (!$any_age && time()-filemtime($file) > CACHE_SECONDS) return null;
    return json_decode(file_get_contents($file), true);
}

function cache_write($name, $data) {
    $file = cache_file($name);
    $tmp = $file.".".getmypid();
    if (@file_put_contents($tmp, json_encode($data)) !== false) @rename($tmp, $file);
}

// Fetch several paths at once: { key: decoded json or null }
function fetch_all($paths) {
    $multi = curl_multi_init();
    curl_multi_setopt($multi, CURLMOPT_MAX_HOST_CONNECTIONS, 6);
    $handles = array();
    foreach ($paths as $key => $path) {
        $ch = curl_init(HPMON.$path);
        curl_setopt_array($ch, array(
            CURLOPT_RETURNTRANSFER => true, CURLOPT_ENCODING => "", CURLOPT_USERAGENT => "heatlossjs",
            CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 40
        ));
        curl_multi_add_handle($multi, $ch);
        $handles[$key] = $ch;
    }
    do {
        $status = curl_multi_exec($multi, $running);
        if ($running) curl_multi_select($multi, 1);
    } while ($running && $status == CURLM_OK);

    $out = array();
    foreach ($handles as $key => $ch) {
        $ok = curl_getinfo($ch, CURLINFO_HTTP_CODE) == 200;
        $data = $ok ? json_decode(curl_multi_getcontent($ch), true) : null;
        $out[$key] = is_array($data) ? $data : null;
        curl_multi_remove_handle($multi, $ch);
    }
    return $out;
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

    $r = fetch_all(array(
        'systems' => "system/list/public.json",
        'stats' => "system/stats/last365",
        'measurements' => "measurement/list.json"
    ));
    if (!$r['systems'] || !$r['stats'] || !$r['measurements']) {
        $old = cache_read("list", true);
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
    foreach ($paths ? fetch_all($paths) : array() as $id => $m) {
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

if (isset($_GET['ids'])) {
    // Only systems on the list can be asked for
    $ids = array_intersect(array_map('intval', explode(",", (string) $_GET['ids'])), array_column($list, 'id'));
    echo json_encode((object) system_details(array_slice(array_unique($ids), 0, MAX_IDS)));
} else {
    echo json_encode($list);
}
