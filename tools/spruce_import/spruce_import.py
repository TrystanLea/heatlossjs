#!/usr/bin/env python3
"""
Convert a Spruce "Heat Loss Report & System Design" PDF into a heatlossjs floor plan.

    python3 tools/spruce_import/spruce_import.py report.pdf [-o out.json] [--emitters existing|proposed]

Everything runs locally. Needs poppler-utils (pdftotext, pdfimages), python3 with
numpy and Pillow, and node to build and check the final heatlossjs file.

How it works
------------
Text, from `pdftotext -layout`:
  - design conditions (outdoor temperature, degree days, flow temperature, delta T)
  - for each room: temperature, ACH, height, and every element row (other side
    temperature, U-value, area, heat loss)
  - emitters, either those in the room now or the proposed ones

Geometry, from the "Heat loss by floor" page of each floor. Spruce draws the plan as a
PNG with an alpha mask (smask) laid over a second PNG of the 1m grid:
  - the inside of every room is filled at exactly alpha 128, the outside is alpha 0,
    and lines and text are drawn over that. Each connected alpha==128 region is a room.
  - the edges of the regions give the wall lines. The lines split the plan into a grid
    of cells, each cell is given to the room that fills it, and the outline of each
    room's cells is its polygon.
  - solid outer lines are external walls and dashed outer lines are party walls
    (the dashes show up as regular dips in alpha).
  - the blue "1W,1D" labels outside the walls give where the windows and doors are.
  - the grid image gives the scale (grid spacing is 1m) and its dot gives the origin,
    so the floors line up.

The plan image has no room names on it that we can read without OCR, so regions are
matched to the rooms in the text by area and by the lengths of external, party and
internal wall (a minimum cost assignment).

Spruce works out a different U-value and "other side" temperature for the ground floor
of each room (BS EN 12831), and some external walls are at -2C rather than -3C. To
reproduce its numbers, each distinct U-value becomes its own element type and each
distinct other side temperature becomes its own boundary in T.
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter, deque

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))


# =====================================================================================
# Text
# =====================================================================================

def run(cmd):
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def num(s):
    return float(s.replace(",", ""))


def split_cols(line):
    """Split a pdftotext -layout line into cells separated by 2+ spaces"""
    return [c for c in re.split(r"\s{2,}", line.strip()) if c]


ELEMENT_ROW = re.compile(
    r"^(?P<label>[A-Za-z][A-Za-z /&()-]*?)\s{2,}(?P<t>-?\d+(?:\.\d+)?) °C\s+(?P<u>\d+(?:\.\d+)?) W/m²K\s+"
    r"(?P<a>[\d,]+(?:\.\d+)?) m²\s+(?P<w>-?[\d,]+)\s?W\s*$")
VENT_ROW = re.compile(r"^Ventilation\s{2,}(?P<t>-?\d+(?:\.\d+)?) °C\s+(?P<w>-?[\d,]+)\s?W\s*$")
EMITTER_ROW = re.compile(r"^(?P<kind>Radiator|Underfloor heating|UFH|Fan coil)\s+(?P<out>[\d,]+) W\s+(?P<room>[\d,]+) W")
DIMS = re.compile(r"(\d+)\s*x\s*(\d+)\s*mm")


def parse_conditions(text, report):
    m = re.search(r"Design outdoor air temperature.*?(-?\d+(?:\.\d+)?) °C", text, re.S)
    if m: report["T_external"] = float(m.group(1))
    m = re.search(r"Design ground temperature.*?(-?\d+(?:\.\d+)?) °C", text, re.S)
    if m: report["T_ground"] = float(m.group(1))
    m = re.search(r"Heating degree days.*?(\d+) °C days", text, re.S)
    if m: report["degreedays"] = int(m.group(1))
    m = re.search(r"Flow temperature = (\d+(?:\.\d+)?) °C", text)
    if m: report["flow_temperature"] = float(m.group(1))
    m = re.search(r"Mean radiator temperature = (\d+(?:\.\d+)?) °C", text)
    if m: report["MWT"] = float(m.group(1))
    m = re.search(r"Capacity at [\d.]+ ?°C \(-?[\d.]+ ?°C\)\s+([\d.]+) kW", text)
    if m: report["heatpump_capacity"] = float(m.group(1))
    m = re.search(r"Total heat loss\s+(\d+) W", text)
    if m: report["total_heat_loss"] = int(m.group(1))


def parse_room_page(page):
    lines = page.split("\n")
    # room name is the first non empty line after the section header
    i = next(k for k, l in enumerate(lines) if l.strip() == "HEAT LOSS BY ROOM") + 1
    while not lines[i].strip(): i += 1
    room = {"name": lines[i].strip(), "elements": [], "emitters": []}
    m = re.search(r"^\s*(-?[\d,]+) W\s+(-?\d+(?:\.\d+)?) °C\s+(\d+(?:\.\d+)?)\s*$", page, re.M)
    room["heat"] = num(m.group(1)); room["temperature"] = float(m.group(2)); room["ach"] = float(m.group(3))
    m = re.search(r"^\s*(\d+(?:\.\d+)?) m²\s+(\d+(?:\.\d+)?) m\s+(\d+(?:\.\d+)?) m³\s*$", page, re.M)
    room["area"] = float(m.group(1)); room["height"] = float(m.group(2)); room["volume"] = float(m.group(3))

    for k, line in enumerate(lines):
        s = line.strip()
        m = ELEMENT_ROW.match(s)
        if m:
            room["elements"].append({"label": m.group("label"), "t": float(m.group("t")), "u": float(m.group("u")),
                                     "area": num(m.group("a")), "heat": num(m.group("w"))})
            continue
        m = VENT_ROW.match(s)
        if m:
            room["ventilation"] = {"t": float(m.group("t")), "heat": num(m.group("w"))}
            continue
        m = EMITTER_ROW.match(s)
        if m:
            room["emitters"].append(emitter_from(lines, k, m.group("kind"), num(m.group("out"))))
    return room


def emitter_from(lines, k, kind, output):
    """Emitter details are split over the line above (type) and below (dimensions)"""
    above = lines[k-1].strip() if k > 0 else ""
    below = lines[k+1].strip() if k+1 < len(lines) else ""
    e = {"kind": kind, "type": above, "output": output}
    m = DIMS.search(below) or DIMS.search(lines[k])
    if m: e["h"] = int(m.group(1)); e["l"] = int(m.group(2))
    return e


def parse_proposed(pages):
    """Rows of the "Proposed emitter changes" table. A row is a block of up to three
    lines (type above, main line, dimensions below), the room name can wrap."""
    out = []
    for page in pages:
        if "Proposed emitter changes" not in page: continue
        lines = page.split("\n")
        start = next(k for k, l in enumerate(lines) if "Proposed emitter changes" in l) + 1
        hdr = next(k for k in range(start, len(lines)) if lines[k].strip().startswith("ROOM"))
        status_col = lines[hdr].index("STATUS")
        blocks, cur = [], []
        for l in lines[hdr+2:]:
            if l.strip().startswith("*") or l.strip().startswith("**"): break
            if not l.strip():
                if cur: blocks.append(cur); cur = []
            else:
                cur.append(l)
        if cur: blocks.append(cur)
        current_room = None
        for b in blocks:
            main = next((l for l in b if re.search(r"\d+\s?W", l)), None)
            if main is None: continue
            # the status column starts a little left of its header, so find it by its words
            sm = re.search(r"\s{2,}(Replacement|New|Retained|Existing)\b", main)
            status = sm.group(1) if sm else None
            cut = sm.start() if sm else status_col
            name = " ".join(re.sub(r"\s{2,}.*", "", (l[:cut] if l is main else l[:status_col])).strip() for l in b)
            name = re.sub(r"\s+", " ", name).strip()
            rest = main[cut:]
            if name: current_room = name
            m = re.search(r"(Radiator|Underfloor heating|UFH|Fan coil)", rest)
            if not m: continue   # a room with no emitter, shown as a dash
            outputs = re.findall(r"([\d,]+)\s?W", rest)
            text = "\n".join(b)
            typ = ""
            for l in b:
                if l is main: continue
                seg = DIMS.sub("", l[status_col:]).strip()
                if seg: typ = (typ+" "+seg).strip()
            e = {"room": current_room, "status": status, "kind": m.group(1), "type": typ, "output": num(outputs[0])}
            d = DIMS.search(text)
            if d: e["h"] = int(d.group(1)); e["l"] = int(d.group(2))
            out.append(e)
    return out


def parse_floor_page(page):
    lines = page.split("\n")
    i = next(k for k, l in enumerate(lines) if l.strip() == "HEAT LOSS BY FLOOR") + 1
    while not lines[i].strip(): i += 1
    name = lines[i].strip()
    # legend of room names follows the "Heat loss by room" line, up to the first blank line
    k = next(k for k, l in enumerate(lines) if "Heat loss by room" in l) + 1
    while not lines[k].strip(): k += 1
    legend = []
    while k < len(lines) and lines[k].strip():
        legend.append(lines[k].strip()); k += 1
    # names in the legend can be separated by a single space, so they are matched
    # against the room names from the room pages later
    return {"name": name, "legend": " ".join(legend)}


def legend_rooms(legend, names):
    """Room names found in a legend, longest first so "Bedroom 1 (spare)" wins over "Bedroom 1" """
    found = []
    text = " " + re.sub(r"\s+", " ", legend) + " "
    for n in sorted(names, key=len, reverse=True):
        key = " " + n + " "
        if key in text:
            found.append(n)
            text = text.replace(key, "  ", 1)
    return found


def parse_report(pdf):
    text = run(["pdftotext", "-layout", pdf, "-"])
    pages = text.split("\f")
    report = {"rooms": [], "floors": []}
    parse_conditions(text, report)
    m = re.search(r"Prepared for\s.*\n\s*\S.*?\n(.+?)\s{2,}", text)
    report["title"] = m.group(1).strip() if m else os.path.basename(pdf)
    for p, page in enumerate(pages):
        head = [l.strip() for l in page.split("\n") if l.strip()][:3]
        if "HEAT LOSS BY ROOM" in head:
            r = parse_room_page(page); r["page"] = p+1
            report["rooms"].append(r)
        elif "HEAT LOSS BY FLOOR" in head:
            f = parse_floor_page(page); f["page"] = p+1
            report["floors"].append(f)
    report["proposed"] = parse_proposed(pages)
    names = [r["name"] for r in report["rooms"]]
    for f in report["floors"]:
        f["rooms"] = legend_rooms(f["legend"], names)
    return report


# =====================================================================================
# Images
# =====================================================================================

def page_images(pdf, page, tmp):
    """(rgb, alpha) pairs on a page, largest first"""
    listing = run(["pdfimages", "-f", str(page), "-l", str(page), "-list", pdf]).split("\n")[2:]
    prefix = os.path.join(tmp, "p%d" % page)
    run(["pdfimages", "-f", str(page), "-l", str(page), "-png", pdf, prefix])
    files = sorted(f for f in os.listdir(tmp) if f.startswith("p%d-" % page))
    rows = [l.split() for l in listing if l.strip()]
    pairs = []
    for idx, row in enumerate(rows):
        if row[2] == "image" and idx+1 < len(rows) and rows[idx+1][2] == "smask":
            rgb = np.asarray(Image.open(os.path.join(tmp, files[idx])).convert("RGB")).astype(int)
            alpha = np.asarray(Image.open(os.path.join(tmp, files[idx+1])).convert("L")).astype(int)
            pairs.append((rgb, alpha))
    pairs.sort(key=lambda p: -p[1].size)
    return pairs


def find_plan_and_grid(pairs):
    big = [p for p in pairs if p[1].shape[0] > 300]
    plan = max(big, key=lambda p: (p[1] == 128).mean())
    grids = [p for p in big if p is not plan]
    return plan, (grids[0] if grids else None)


def grid_geometry(grid):
    """Grid spacing (px per metre) and origin (the dot where two grid lines cross)"""
    a = grid[1].astype(float)
    peaks = {}
    for axis in (0, 1):
        prof = a.mean(axis=axis)
        thr = prof.mean() + (prof.max()-prof.mean())*0.3
        pk = [i for i in range(1, len(prof)-1) if prof[i] > thr and prof[i] >= prof[i-1] and prof[i] > prof[i+1]]
        # centroid of each peak for sub pixel positions
        pk = [sum(j*prof[j] for j in range(i-1, i+2))/sum(prof[j] for j in range(i-1, i+2)) for i in pk]
        peaks[axis] = pk
    xs, ys = peaks[0], peaks[1]
    spacing = []
    for pk in (xs, ys):
        if len(pk) > 2: spacing.append((pk[-1]-pk[0])/(len(pk)-1))
    scale = sum(spacing)/len(spacing)
    # the origin dot is the blob that is wider than a grid line
    mask = a > 128
    origin = None
    best = 0
    for y in range(2, mask.shape[0]-2):
        row = mask[y]
        for x in range(2, mask.shape[1]-2):
            if not row[x]: continue
            n = mask[y-2:y+3, x-2:x+3].sum()
            if n > best: best, origin = n, (x, y)
    if best < 20: origin = None
    return scale, origin


def components(alpha):
    mask = alpha == 128
    H, W = mask.shape
    lab = -np.ones((H, W), int)
    comps = []
    for y0 in range(H):
        for x0 in range(W):
            if not mask[y0, x0] or lab[y0, x0] >= 0: continue
            q = deque([(y0, x0)]); lab[y0, x0] = len(comps)
            n, x1, y1, x2, y2 = 0, x0, y0, x0, y0
            while q:
                y, x = q.popleft(); n += 1
                x1 = min(x1, x); x2 = max(x2, x); y1 = min(y1, y); y2 = max(y2, y)
                for ny, nx in ((y+1, x), (y-1, x), (y, x+1), (y, x-1)):
                    if 0 <= ny < H and 0 <= nx < W and mask[ny, nx] and lab[ny, nx] < 0:
                        lab[ny, nx] = len(comps); q.append((ny, nx))
            comps.append({"n": n, "bbox": (x1, y1, x2, y2)})
    return lab, comps


def cluster(values, tol):
    values = sorted(values)
    groups = [[values[0]]]
    for v in values[1:]:
        if v-groups[-1][-1] <= tol: groups[-1].append(v)
        else: groups.append([v])
    return [sum(g)/len(g) for g in groups]


def trace(cells, xs, ys, edge_class):
    """Outline of a set of grid cells, clockwise on screen. edge_class(a, b) gives a
    label for each unit edge so that vertices are kept where the label changes."""
    nxt = {}
    for (i, j) in cells:
        for a, b, n in (((i, j), (i+1, j), (i, j-1)), ((i+1, j), (i+1, j+1), (i+1, j)),
                        ((i+1, j+1), (i, j+1), (i, j+1)), ((i, j+1), (i, j), (i-1, j))):
            if n not in cells: nxt[a] = (b, edge_class(a, b, n))
    if not nxt: return []
    start = min(nxt)
    loop = [start]; v = start
    while True:
        v = nxt[v][0]
        if v == start: break
        loop.append(v)
    # remove vertices in the middle of straight runs with the same edge class
    pts = []
    n = len(loop)
    for k in range(n):
        p, v, q = loop[k-1], loop[k], loop[(k+1) % n]
        straight = (p[0] == v[0] == q[0]) or (p[1] == v[1] == q[1])
        if straight and nxt[p][1] == nxt[v][1]: continue
        pts.append(v)
    return pts


def analyse_plan(rgb, alpha, scale, origin):
    lab, comps = components(alpha)
    rooms = [k for k, c in enumerate(comps) if c["n"] > 0.4*scale*scale]   # bigger than 0.4 m2

    # wall lines sit one pixel outside the edges of the regions
    xs = cluster([v for k in rooms for v in (comps[k]["bbox"][0]-1, comps[k]["bbox"][2]+1)], 4)
    ys = cluster([v for k in rooms for v in (comps[k]["bbox"][1]-1, comps[k]["bbox"][3]+1)], 4)

    # give each cell to the region that fills most of it
    owner = {}
    for i in range(len(xs)-1):
        for j in range(len(ys)-1):
            x1, x2 = int(math.ceil(xs[i]+1)), int(math.floor(xs[i+1]-1))
            y1, y2 = int(math.ceil(ys[j]+1)), int(math.floor(ys[j+1]-1))
            if x2 < x1 or y2 < y1: continue
            block = lab[y1:y2+1, x1:x2+1]
            counts = Counter(v for v in block.flatten().tolist() if v in rooms)
            inside = (alpha[y1:y2+1, x1:x2+1] > 0).mean()
            if counts and inside > 0.5:
                owner[(i, j)] = counts.most_common(1)[0][0]

    def line_kind(a, b):
        """'solid' or 'dashed' for the wall line between two grid vertices"""
        (i1, j1), (i2, j2) = a, b
        if j1 == j2:
            y = int(round(ys[j1])); lo, hi = sorted((xs[i1], xs[i2]))
            prof = [alpha[max(0, y-1):y+2, x].max() for x in range(int(lo)+3, int(hi)-2)]
        else:
            x = int(round(xs[i1])); lo, hi = sorted((ys[j1], ys[j2]))
            prof = [alpha[y, max(0, x-1):x+2].max() for y in range(int(lo)+3, int(hi)-2)]
        if not prof: return "solid"
        gaps = sum(1 for v in prof if v < 140)/len(prof)
        return "dashed" if gaps > 0.08 else "solid"

    out = []
    for k in rooms:
        cells = {c for c, o in owner.items() if o == k}
        if not cells: continue

        def edge_class(a, b, n):
            if n in owner: return "shared"
            return line_kind(a, b)

        loop = trace(cells, xs, ys, edge_class)
        px = [(xs[i], ys[j]) for i, j in loop]
        # lengths by class, in metres
        lengths = Counter()
        classes = []
        for idx, v in enumerate(loop):
            w = loop[(idx+1) % len(loop)]
            # the class of the first unit edge after v along this side
            step = ((w[0] > v[0]) - (w[0] < v[0]), (w[1] > v[1]) - (w[1] < v[1]))
            u = (v[0]+step[0], v[1]+step[1])
            cell = {(1, 0): (v[0], v[1]-1), (0, 1): (v[0], v[1]), (-1, 0): (u[0], v[1]), (0, -1): (v[0]-1, u[1])}[step]
            c = "shared" if cell in owner else line_kind(v, u)
            classes.append(c)
            lengths[c] += math.hypot(xs[w[0]]-xs[v[0]], ys[w[1]]-ys[v[1]])/scale
        area = sum(((xs[i+1]-xs[i])*(ys[j+1]-ys[j])) for i, j in cells)/scale**2
        out.append({"comp": k, "px": px, "classes": classes, "area": area,
                    "external": lengths["solid"], "party": lengths["dashed"], "shared": lengths["shared"]})
    return out, lab


def find_labels(rgb, alpha):
    """Blue "1W,1D" labels: list of {cx, cy, w, h, glyphs}"""
    # the labels are a strong blue (79,70,229), the room details text is a paler blue grey
    blue = (rgb[:, :, 2] > rgb[:, :, 0]+110) & (rgb[:, :, 2] > rgb[:, :, 1]+110) & (alpha > 60)
    H, W = blue.shape
    seen = np.zeros_like(blue)
    labels = []
    for y0 in range(H):
        for x0 in range(W):
            if not blue[y0, x0] or seen[y0, x0]: continue
            q = deque([(y0, x0)]); seen[y0, x0] = True; pts = []
            while q:
                y, x = q.popleft(); pts.append((y, x))
                for dy in range(-6, 7):
                    for dx in range(-6, 7):
                        ny, nx = y+dy, x+dx
                        if 0 <= ny < H and 0 <= nx < W and blue[ny, nx] and not seen[ny, nx]:
                            seen[ny, nx] = True; q.append((ny, nx))
            if len(pts) < 15: continue
            ys_, xs_ = zip(*pts)
            x1, x2, y1, y2 = min(xs_), max(xs_), min(ys_), max(ys_)
            sub = blue[y1:y2+1, x1:x2+1]
            vertical = (y2-y1) > (x2-x1)
            if vertical: sub = np.rot90(sub, -1)   # text runs bottom to top, turn it to read left to right
            labels.append({"cx": (x1+x2)/2, "cy": (y1+y2)/2, "vertical": vertical, "glyphs": read_glyphs(sub)})
    return labels


def read_glyphs(sub):
    """Split label into glyphs on empty columns and read them: '1', ',', 'W', 'D' or '?'.
    W is about 12px wide and D about 7px at Spruce's report scale; height normalises."""
    cols = sub.any(axis=0)
    h = sub.shape[0]
    runs, s = [], None
    for x, c in enumerate(list(cols)+[False]):
        if c and s is None: s = x
        if not c and s is not None: runs.append((s, x-1)); s = None
    out = []
    for a, b in runs:
        g = sub[:, a:b+1]
        rows = np.nonzero(g.any(axis=1))[0]
        gh = rows[-1]-rows[0]+1
        gw = b-a+1
        if gh < 0.5*h: out.append(","); continue
        r = gw/gh
        if r < 0.45: out.append("1")
        elif r > 1.05: out.append("W")
        elif g[:, 0].sum() > 0.8*gh or g[:, :2].any(axis=1).sum() > 0.9*gh: out.append("D")
        else: out.append("?")
    return "".join(out)


def label_counts(glyphs):
    """'1W,1D' -> {'window': 1, 'door': 1}. Digits other than 1 read as '?' and count as 1"""
    counts = {}
    for letter in re.findall(r"[WD]", glyphs):
        kind = "window" if letter == "W" else "door"
        counts[kind] = counts.get(kind, 0)+1
    return counts


# =====================================================================================
# Matching regions to rooms
# =====================================================================================

def hungarian(cost):
    """Minimum cost assignment for a square matrix, returns col for each row"""
    n = len(cost)
    INF = float("inf")
    u = [0]*(n+1); v = [0]*(n+1); p = [0]*(n+1); way = [0]*(n+1)
    for i in range(1, n+1):
        p[0] = i; j0 = 0
        minv = [INF]*(n+1); used = [False]*(n+1)
        while True:
            used[j0] = True; i0 = p[j0]; delta = INF; j1 = 0
            for j in range(1, n+1):
                if used[j]: continue
                cur = cost[i0-1][j-1]-u[i0]-v[j]
                if cur < minv[j]: minv[j] = cur; way[j] = j0
                if minv[j] < delta: delta = minv[j]; j1 = j
            for j in range(n+1):
                if used[j]: u[p[j]] += delta; v[j] -= delta
                else: minv[j] -= delta
            j0 = j1
            if p[j0] == 0: break
        while True:
            j1 = way[j0]; p[j0] = p[j1]; j0 = j1
            if j0 == 0: break
    res = [0]*n
    for j in range(1, n+1):
        if p[j]: res[p[j]-1] = j-1
    return res


def element_sum(room, *labels):
    return sum(e["area"] for e in room["elements"] if e["label"] in labels)


def room_signature(room):
    h = room["height"]
    return {
        "area": room["area"],
        "external": element_sum(room, "External Walls", "Windows", "External doors")/h,
        "party": element_sum(room, "Party Walls")/h,
        "shared": element_sum(room, "Internal Walls")/h,
    }


def match_rooms(regions, rooms):
    n = max(len(regions), len(rooms))
    sig = [room_signature(r) for r in rooms]
    cost = [[1000.0]*n for _ in range(n)]
    for i, g in enumerate(regions):
        for j, s in enumerate(sig):
            cost[i][j] = ((g["area"]-s["area"])/(0.3+0.03*s["area"]))**2 \
                + ((g["external"]-s["external"])/0.3)**2 \
                + ((g["party"]-s["party"])/0.3)**2 \
                + 0.25*((g["shared"]-s["shared"])/0.3)**2
    res = hungarian(cost)
    return [(i, res[i], cost[i][res[i]]) for i in range(len(regions)) if res[i] < len(rooms)]


# =====================================================================================
# Plan
# =====================================================================================

def fmt(v):
    return ("%.2f" % v).rstrip("0").rstrip(".")


def build_plan(report, floors, emitter_set):
    T = {"external": report.get("T_external", -3)}
    element_type = {}
    warnings = []

    def etype(prefix, u):
        name = "%s %s" % (prefix, fmt(u))
        element_type[name] = {"uvalue": u}
        return name

    def boundary(kind, t):
        """Boundary name for an other side temperature, reusing the standard names first"""
        if kind == "external" and abs(t-T["external"]) < 0.05: return "external"
        base = {"external": "outside", "ground": "ground", "neighbour": "neighbour"}[kind]
        if base in T and abs(T[base]-t) < 0.05: return base
        if base not in T and kind != "external":
            T[base] = t; return base
        name = "%s %s" % (base, fmt(t))
        T[name] = t
        return name

    # the most common ground and party temperatures take the standard names
    for label, kind in (("Ground Floor", "ground"), ("Party Walls", "neighbour")):
        ts = Counter(e["t"] for r in report["rooms"] for e in r["elements"] if e["label"] == label)
        if ts: T[kind] = ts.most_common(1)[0][0]
    T.setdefault("ground", report.get("T_ground", 10))
    T.setdefault("neighbour", 10)
    T.setdefault("unheated", 10)

    MWT = report.get("MWT", 37.5)
    plan = {
        "floorplan_version": 1,
        "project_name": re.sub(r"[^A-Za-z0-9]+", "_", report["title"].split(",")[0]).strip("_").lower() or "spruce",
        "degreedays": report.get("degreedays", 2000),
        "heating_MWT": MWT,
        "heatpump_flow_rate": 10,
        "heatpump_capacity": report.get("heatpump_capacity", 5),
        "cop_calculation_method": "ecodan",
        "T": T,
        "element_type": element_type,
        "defaults": {},
        "default_ach": 0.6,
        "north": 0,
        "grid": 0.01,
        "wall_gap": 0.1,
        "wall_thickness": {"external": 0.3, "party": 0.25},
        "levels": [],
        "rooms": [],
        "openings": [],
        "next_id": 1,
    }

    def next_id(p):
        plan["next_id"] += 1
        return "%s%d" % (p, plan["next_id"]-1)

    # defaults, used for anything the report does not give for a room
    def most_common(label, prefix, fallback):
        us = Counter(e["u"] for r in report["rooms"] for e in r["elements"] if e["label"] == label)
        return etype(prefix, us.most_common(1)[0][0] if us else fallback)
    plan["defaults"] = {
        "wall_external": most_common("External Walls", "Wall:External", 0.3),
        "wall_internal": most_common("Internal Walls", "Wall:Internal", 1.7),
        "wall_party": most_common("Party Walls", "Wall:Party", 0.5),
        "window": most_common("Windows", "Window", 1.6),
        "door": most_common("External doors", "Door", 1.6),
        "floor_ground": most_common("Ground Floor", "Floor:Ground", 0.6),
        "floor_intermediate": etype("Floor:Intermediate", 1.7),
        "floor_exposed": etype("Floor:Exposed", 0.5),
        "roof": most_common("Roof", "Roof", 0.15),
    }

    proposed = {}
    for e in report["proposed"]:
        proposed.setdefault(e["room"], []).append(e)

    # shift so the plan starts near 0,0 across all floors
    minx = min(p[0] for f in floors for g in f["regions"] for p in g["m"])
    miny = min(p[1] for f in floors for g in f["regions"] for p in g["m"])

    def to_plan(p):
        return [round(p[0]-minx+0.5, 2), round(p[1]-miny+0.5, 2)]

    for f in floors:
        heights = Counter(r["height"] for r in f["rooms_data"])
        level_height = heights.most_common(1)[0][0] if heights else 2.4
        lid = next_id("L")
        plan["levels"].append({"id": lid, "name": f["name"], "height": level_height})

        for g in f["regions"]:
            R = g["room"]
            if R is None: continue
            el = {e["label"]: e for e in R["elements"]}
            pts = [to_plan(p) for p in g["m"]]
            room = {
                "id": next_id("r"), "level": lid, "name": R["name"], "heated": True,
                "temperature": R["temperature"], "temp_auto": False, "ach": R["ach"],
                "height": None if R["height"] == level_height else R["height"],
                "points": pts, "edges": {}, "floor": None, "ceiling": None, "extra": [],
                "radiators": [], "ufh": []
            }
            if "Ground Floor" in el:
                room["floor"] = {"type": etype("Floor:Ground", el["Ground Floor"]["u"]),
                                 "boundary": boundary("ground", el["Ground Floor"]["t"])}
            if "Roof" in el:
                room["ceiling"] = {"type": etype("Roof", el["Roof"]["u"]),
                                   "boundary": boundary("external", el["Roof"]["t"])}
            ext = el.get("External Walls") or el.get("Windows")
            for i, c in enumerate(g["classes"]):
                if c == "solid":
                    p = {}
                    if "External Walls" in el: p["ext_type"] = etype("Wall:External", el["External Walls"]["u"])
                    if ext: p["boundary"] = boundary("external", ext["t"])
                    room["edges"][str(i)] = p
                elif c == "dashed":
                    pw = el.get("Party Walls")
                    room["edges"][str(i)] = {"boundary": boundary("neighbour", pw["t"]) if pw else "neighbour",
                                             "ext_type": etype("Wall:Party", pw["u"]) if pw else plan["defaults"]["wall_party"]}
                    if not pw: warnings.append("%s: dashed outside wall but no party wall in the report" % R["name"])

            # emitters
            if emitter_set == "proposed" and R["name"] in proposed:
                ems = proposed[R["name"]]
            else:
                ems = R["emitters"]
            for e in ems:
                dT = MWT-R["temperature"]
                if e["kind"] != "Radiator" or dT <= 0: continue
                heat50k = e["output"]/math.pow(dT/50, 1.3)
                name = e["type"] or "Radiator"
                if "l" in e: name += " %dx%d" % (e["l"], e["h"])   # heatlossjs reads the first number as length
                room["radiators"].append({"id": next_id("q"), "name": name, "heat50k": round(heat50k),
                                          "length": (e["l"]/1000.0) if "l" in e else 1.0})
            plan["rooms"].append(room)

            # windows and doors, on the outside walls the labels point at
            for kind, label, default_h in (("window", "Windows", 1.2), ("door", "External doors", 2.0)):
                if label not in el: continue
                total = el[label]["area"]
                spots = [s for s in g["openings"] if s["counts"].get(kind)]
                if not spots:
                    # no label read: put it on the longest outside wall
                    edges = [(i, e) for i, e in enumerate(room_edges(pts)) if g["classes"][i] == "solid"]
                    if not edges:
                        warnings.append("%s: %s with no outside wall to put them on" % (R["name"], label)); continue
                    i, e = max(edges, key=lambda t: t[1]["len"])
                    spots = [{"edge": i, "counts": {kind: 1}}]
                    warnings.append("%s: no label found for %s, placed on the longest outside wall" % (R["name"], label.lower()))
                n = sum(s["counts"][kind] for s in spots)
                for s in spots:
                    for _ in range(s["counts"][kind]):
                        s.setdefault("items", []).append({"kind": kind, "area": total/n, "h": default_h})
            for s in g["openings"]:
                items = s.get("items", [])
                if not items: continue
                e = room_edges(pts)[s["edge"]]
                # make the openings fit side by side in 90% of the wall
                width = sum(it["area"]/it["h"] for it in items)
                stretch = max(1.0, width/(0.9*e["len"]))
                height = room["height"] or level_height
                x = 0.05*e["len"]
                for it in items:
                    h = min(it["h"]*stretch, 0.95*height)
                    w = it["area"]/h
                    t = x+w/2; x += w
                    px, py = e["x1"]+e["ux"]*t, e["y1"]+e["uy"]*t
                    plan["openings"].append({"id": next_id("o"), "level": lid, "kind": it["kind"],
                                             "x": round(px, 3), "y": round(py, 3), "axis": e["axis"],
                                             "width": round(w, 3), "height": round(h, 3), "type": None})
                pad = (e["len"]-(x-0.05*e["len"]))/2-0.05*e["len"]
                if pad > 0:   # centre the group on the wall
                    for op in plan["openings"][-len(items):]:
                        op["x"] = round(op["x"]+e["ux"]*pad, 3); op["y"] = round(op["y"]+e["uy"]*pad, 3)
    return plan, warnings


def room_edges(pts):
    out = []
    for i in range(len(pts)):
        p, q = pts[i], pts[(i+1) % len(pts)]
        dx, dy = q[0]-p[0], q[1]-p[1]
        l = math.hypot(dx, dy)
        out.append({"x1": p[0], "y1": p[1], "len": l, "ux": dx/l if l else 1, "uy": dy/l if l else 0,
                    "axis": "h" if abs(dy) < 1e-6 else ("v" if abs(dx) < 1e-6 else "d")})
    return out


def assign_labels(region_list, labels, scale):
    """Attach each label to the outside wall it sits next to"""
    for g in region_list: g["openings"] = []
    for lb in labels:
        best = None
        for g in region_list:
            px = g["px"]
            for i in range(len(px)):
                if g["classes"][i] == "shared": continue
                a, b = px[i], px[(i+1) % len(px)]
                if abs(a[1]-b[1]) < 0.5:   # horizontal
                    lo, hi = sorted((a[0], b[0]))
                    if not (lo <= lb["cx"] <= hi) or lb["vertical"]: continue
                    d = abs(lb["cy"]-a[1])
                else:
                    lo, hi = sorted((a[1], b[1]))
                    if not (lo <= lb["cy"] <= hi) or not lb["vertical"]: continue
                    d = abs(lb["cx"]-a[0])
                if d < 1.0*scale and (best is None or d < best[0]): best = (d, g, i)
        if best:
            best[1]["openings"].append({"edge": best[2], "counts": label_counts(lb["glyphs"]), "glyphs": lb["glyphs"]})
        else:
            lb["unplaced"] = True


# =====================================================================================

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("pdf")
    ap.add_argument("-o", "--out")
    ap.add_argument("--emitters", choices=["existing", "proposed"], default="existing")
    ap.add_argument("--debug", action="store_true", help="print the regions, labels and matching")
    args = ap.parse_args()

    report = parse_report(args.pdf)
    by_name = {r["name"]: r for r in report["rooms"]}
    print("Report: %s, %d rooms, %d floors, %s W" % (report["title"], len(report["rooms"]), len(report["floors"]),
                                                     report.get("total_heat_loss")))

    tmp = tempfile.mkdtemp(prefix="spruce_")
    floors = []
    try:
        for f in report["floors"]:
            pairs = page_images(args.pdf, f["page"], tmp)
            (rgb, alpha), grid = find_plan_and_grid(pairs)
            scale, origin = grid_geometry(grid) if grid else (None, None)
            regions, _ = analyse_plan(rgb, alpha, scale, origin)
            labels = find_labels(rgb, alpha)
            assign_labels(regions, labels, scale)
            ox, oy = origin or (0, 0)
            for g in regions:
                g["m"] = [((x-ox)/scale, (y-oy)/scale) for x, y in g["px"]]
            rooms_data = [by_name[n] for n in f["rooms"] if n in by_name]
            for i, j, c in match_rooms(regions, rooms_data):
                regions[i]["room"] = rooms_data[j]; regions[i]["cost"] = c
            for g in regions: g.setdefault("room", None)
            f["regions"] = regions; f["rooms_data"] = rooms_data
            floors.append(f)

            print("\n%s: %.2f px/m, origin %s, %d regions for %d rooms, %d labels" %
                  (f["name"], scale, origin, len(regions), len(rooms_data), len(labels)))
            print("  %-20s %7s %7s  %6s %6s  %6s %6s  %5s  %s" % ("room", "area", "report", "ext", "report", "party", "report", "cost", "labels"))
            for g in sorted(regions, key=lambda g: g["room"]["name"] if g["room"] else ""):
                R = g["room"]; s = room_signature(R) if R else {}
                print("  %-20s %7.2f %7.2f  %6.2f %6.2f  %6.2f %6.2f  %5.1f  %s" % (
                    R["name"] if R else "?", g["area"], s.get("area", 0), g["external"], s.get("external", 0),
                    g["party"], s.get("party", 0), g.get("cost", 0), " ".join(o["glyphs"] for o in g["openings"])))
            for lb in labels:
                if lb.get("unplaced"): print("  label %s at %d,%d is not next to a wall" % (lb["glyphs"], lb["cx"], lb["cy"]))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    plan, warnings = build_plan(report, floors, args.emitters)
    for w in warnings: print("warning:", w)

    out = args.out or os.path.splitext(args.pdf)[0]+".heatlossjs.json"
    reference = {
        "source": os.path.basename(args.pdf),
        "total_heat_loss": report.get("total_heat_loss"),
        "rooms": {r["name"]: {"heat": r["heat"], "area": r["area"], "temperature": r["temperature"]} for r in report["rooms"]},
    }
    plan_file = out+".plan.tmp"
    with open(plan_file, "w") as fh:
        json.dump({"floorplan": plan, "spruce_reference": reference}, fh)
    try:
        if shutil.which("node"):
            subprocess.run(["node", os.path.join(HERE, "build.js"), plan_file, out], check=True)
        else:
            os.replace(plan_file, out)
            print("node not found, wrote the plan only (open it in floorplan.html to finish)")
    finally:
        if os.path.exists(plan_file): os.remove(plan_file)


if __name__ == "__main__":
    main()
