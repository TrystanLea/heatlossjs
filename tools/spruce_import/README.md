# Spruce report import

Turns a Spruce "Heat Loss Report & System Design" PDF into a heatlossjs file with a floor plan, which opens in [floorplan.html](../../www/floorplan.html) and the table view.

    python3 tools/spruce_import/spruce_import.py "report.pdf" -o out.heatlossjs.json [--emitters existing|proposed] [--debug]

Runs locally. Needs poppler-utils (`pdftotext`, `pdfimages`), python3 with numpy and Pillow, and node.

## How it works

**Text** (`pdftotext -layout`): design conditions, and for each room its temperature, ACH, height, element rows (other side temperature, U-value, area, W) and emitters. Proposed emitters come from the "Proposed emitter changes" table.

**Geometry**: the "Heat loss by floor" page has the plan as a PNG with an alpha mask, over a second PNG of the 1 m grid.

- Room interiors are filled at exactly alpha 128 and the outside is alpha 0. Each connected alpha==128 region is a room.
- The edges of the regions give the wall lines. The lines cut the plan into cells, each cell goes to the region that fills it, and the room polygon is the outline of its cells. This handles L-shaped and T-shaped rooms.
- Solid outer lines are external walls. Dashed outer lines (regular dips in alpha) are party walls.
- The blue `1W,1D` labels outside walls are read glyph by glyph (W is wide, D narrow) to put windows and doors on the right walls. Their sizes come from each room's window and door areas in the text.
- The grid gives the scale (39.77 px/m) and its dot gives the origin, so floors line up with each other.

Room names on the plan are raster text. Rather than use OCR, regions are matched to rooms by a minimum cost assignment on area and on the lengths of external, party and internal wall.

**Matching Spruce's numbers**: Spruce gives each room's ground floor its own U-value and other side temperature (EN 12831), and some external walls are at -2 °C. Each distinct U-value becomes an element type (e.g. `Floor:Ground 0.64`) and each distinct temperature becomes a boundary in `T` (e.g. `outside -2`, `ground 5`).

`build.js` runs the plan through `floorplan_model.analyse()` and `calc.js` and prints room by room heat loss next to the report. The reference figures are kept in the saved file under `spruce_reference`.

## Limits

- Only tested on one single-storey report so far. Multi-storey plans should line up using the grid origin, but this is untested.
- Dimensions are read from a 750 px raster, so they are good to about ±2 cm. Room areas come out about 1% small.
- Window and door counts other than 1 are not read (digits other than 1 show as `?`). Each label counts as one opening and the room's total area is shared between them. Heat loss is unaffected.
- An opening takes its wall's boundary temperature. Where Spruce puts a window and its wall at different temperatures, the result differs slightly.
- Radiator positions are not in the report, so radiators are added to rooms without being placed. `heat50k` is worked back from Spruce's output at the design mean water temperature with n = 1.3.
- Angled walls, UFH and unheated rooms are not handled yet.
