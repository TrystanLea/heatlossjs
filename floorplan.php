<?php $v = 30; ?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HeatLoss.js floor plan</title>
<link rel="stylesheet" type="text/css" href="floorplan/floorplan.css?v=<?php echo $v; ?>" />
<script src="misc/vue-3.5.47.global.prod.js"></script>
</head>
<body>

<div id="floorplan-mount"></div>

<script type="text/x-template" id="floorplan-template">
<div id="floorplan" class="fp">

  <!-- ============================== Top bar ============================== -->
  <header class="fp-top">
    <div class="fp-brand"><b>HeatLoss.js</b><span>floor plan</span></div>

    <div class="fp-tools">
      <button v-for="t in tools" :key="t.id" :class="['fp-tool', {active: tool==t.id}]" @click="set_tool(t.id)" :title="t.title">
        <svg viewBox="0 0 24 24" class="fp-icon"><path :d="icons[t.id]"/></svg>
        <span class="fp-tool-label">{{ t.label }}</span><kbd>{{ t.key }}</kbd>
      </button>
      <span class="fp-sep"></span>
      <button class="fp-tool" @click="undo" :disabled="history_index<=0" title="Undo (Ctrl+Z)"><svg viewBox="0 0 24 24" class="fp-icon"><path :d="icons.undo"/></svg></button>
      <button class="fp-tool" @click="redo" :disabled="history_index>=history.length-1" title="Redo (Ctrl+Y)"><svg viewBox="0 0 24 24" class="fp-icon"><path :d="icons.redo"/></svg></button>
    </div>

    <div class="fp-headline" v-if="calc" @click="tab='results'" title="Show results">
      <div><b>{{ fmt(calc.house.building_heatloss) }}</b> <small>W</small></div>
      <div class="fp-headline-sub">{{ fmt(calc.house.kwh) }} kWh/yr</div>
    </div>

    <div class="fp-file">
      <button @click="file_new">New</button>
      <button @click="$refs.open.click()">Open</button>
      <input type="file" ref="open" style="display:none" accept=".json,application/json" @change="file_open">
      <button @click="file_save">Save</button>
      <button @click="open_table" title="Open the generated calculation in the original table view">Table view</button>
    </div>
  </header>

  <div class="fp-main">

    <!-- ============================== Canvas ============================== -->
    <div class="fp-canvas" ref="canvas">

      <div class="fp-levels">
        <button v-for="l in plan.levels.slice().reverse()" :key="l.id" :class="['fp-level', {active: l.id==level.id}]"
          @click="set_level(l)" @dblclick="rename_level(l)" title="Double click to rename">{{ l.name }}</button>
        <button class="fp-level fp-level-add" @click="add_level" title="Add a floor above">+ Floor</button>
      </div>

      <svg ref="svg" class="fp-svg" :width="size.w" :height="size.h" :style="{cursor: cursor}"
        @pointerdown.prevent="on_down" @pointermove="on_move" @pointerup="on_up" @pointercancel="on_up"
        @pointerleave="hover=null; ghost=null; split_ghost=null" @wheel.prevent="on_wheel" @contextmenu.prevent>
        <defs>
          <pattern id="fp-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" class="hatch-bg"/>
            <line x1="0" y1="0" x2="0" y2="8" class="hatch-line"/>
          </pattern>
        </defs>

        <g class="fp-static">
          <path :d="grid.minor" class="grid-minor"/>
          <path :d="grid.major" class="grid-major"/>

          <polygon v-for="(w,i) in ghost_bands" :key="'gb'+i" :points="poly(w.band)" class="ghost-band"/>
          <polygon v-for="r in ghost_rooms" :key="'g'+r.id" :points="poly(r.points)" class="ghost"/>

          <!-- outlines under the wall fills, so only the outside edge of the walls is left showing -->
          <polygon v-for="(w,i) in level_bands" :key="'bo'+i" :points="poly(w.band)" class="band-outline"/>
          <polygon v-for="(w,i) in level_bands" :key="'b'+i" :points="poly(w.band)" :class="['band', 'band-'+wall_class(w)]"/>

          <polygon v-for="r in level_rooms" :key="r.id" :points="poly(r.points)" :fill="room_fill(r)"
            :class="['room', {hover: hover_room==r.id && !drag, multi: multi.indexOf(r.id)!=-1}]"/>

          <polygon v-for="o in level_opening_shapes" :key="'ob'+o.op.id" :points="poly(o.rect)" :class="['opening-band', 'opening-band-'+o.op.kind]"/>
          <g v-for="o in level_opening_shapes" :key="'og'+o.op.id">
            <line v-for="(l,i) in o.jambs" :key="'oj'+i" v-bind="l" :class="['opening-jamb', 'opening-jamb-'+o.op.kind]"/>
            <line v-for="(l,i) in o.lines" :key="'ol'+i" v-bind="l" :class="['opening-glass', 'opening-glass-'+o.op.kind]"/>
          </g>

          <line v-for="(w,i) in level_walls" :key="'w'+i" :x1="sx(w.x1)" :y1="sy(w.y1)" :x2="sx(w.x2)" :y2="sy(w.y2)"
            :class="['wall', 'wall-'+wall_class(w)]"/>

          <polygon v-for="r in level_radiators" :key="'rad'+r.rad.id" :points="poly(r.rect)"
            :class="['radiator', {selected: selected_radiator && selected_radiator.rad===r.rad}]"><title>{{ radiator_title(r.room, r.rad, r.index) }}</title></polygon>
          <polygon v-if="rad_ghost && radiator_rect(rad_ghost.room, rad_ghost.rad)" :points="poly(radiator_rect(rad_ghost.room, rad_ghost.rad))" class="radiator radiator-ghost"/>
          <template v-for="r in level_radiators" :key="'rl'+r.rad.id"><text v-if="radiator_label(r)" class="radiator-label" :transform="radiator_label(r).transform">{{ radiator_label(r).text }}</text></template>

          <polygon v-if="selected_room && selected_room.level==level.id" :points="poly(selected_room.points)" class="room-selected"/>
          <line v-if="selected_wall" :x1="sx(selected_wall.x1)" :y1="sy(selected_wall.y1)" :x2="sx(selected_wall.x2)" :y2="sy(selected_wall.y2)" class="wall-selected"/>

          <template v-for="o in level_opening_shapes" :key="'os'+o.op.id"><polygon v-if="selected_opening===o.op" :points="poly(o.rect)" class="opening-selected"/></template>
          <line v-for="op in level_loose_openings" :key="op.id" v-bind="opening_line(op)"
            :class="['opening', 'opening-'+op.kind, {selected: selected_opening===op}]"/>
          <polygon v-if="ghost && opening_rect(ghost)" :points="poly(opening_rect(ghost))" :class="['opening-band', 'opening-band-'+ghost.kind, 'opening-ghost']"/>
          <line v-else-if="ghost" v-bind="opening_line(ghost)" :class="['opening', 'opening-'+ghost.kind, 'opening-ghost']"/>
          <g v-if="split_ghost" class="split-ghost">
            <line v-bind="split_ghost_line(split_ghost)"/>
            <circle :cx="sx(split_ghost.x)" :cy="sy(split_ghost.y)" r="4"/>
          </g>

          <g v-for="r in level_rooms" :key="'l'+r.id" :class="['room-label', {small: room_label(r).small}]">
            <text v-for="(l,i) in room_label(r).lines" :key="i" :x="room_label(r).x" :y="room_label(r).y+i*16" :class="l.cls">{{ l.text }}</text>
          </g>

          <line v-for="(g,i) in guides" :key="'gd'+i" :x1="g.axis=='x' ? sx(g.v) : 0" :x2="g.axis=='x' ? sx(g.v) : size.w"
            :y1="g.axis=='y' ? sy(g.v) : 0" :y2="g.axis=='y' ? sy(g.v) : size.h" class="guide"/>

          <g v-if="draft">
            <rect :x="sx(Math.min(draft.x1,draft.x2))" :y="sy(Math.min(draft.y1,draft.y2))"
              :width="Math.abs(draft.x2-draft.x1)*view.scale" :height="Math.abs(draft.y2-draft.y1)*view.scale" class="draft"/>
            <text class="draft-dim" :x="sx((draft.x1+draft.x2)/2)" :y="sy(Math.min(draft.y1,draft.y2))-8">{{ Math.abs(draft.x2-draft.x1).toFixed(2) }} m</text>
            <text class="draft-dim" :x="sx(Math.max(draft.x1,draft.x2))+8" :y="sy((draft.y1+draft.y2)/2)" text-anchor="start">{{ Math.abs(draft.y2-draft.y1).toFixed(2) }} m</text>
            <text class="draft-area" :x="sx((draft.x1+draft.x2)/2)" :y="sy((draft.y1+draft.y2)/2)">{{ (Math.abs(draft.x2-draft.x1)*Math.abs(draft.y2-draft.y1)).toFixed(1) }} m²</text>
          </g>

          <g v-if="selected_room && selected_room.level==level.id && !drag">
            <circle v-for="(p,i) in selected_room.points" :key="'h'+i" :cx="sx(p[0])" :cy="sy(p[1])" r="5" class="handle"/>
          </g>
          <circle v-if="vertex_marker" :cx="sx(vertex_marker.x)" :cy="sy(vertex_marker.y)" r="7" class="vertex-hover"/>
        </g>

        <g v-for="d in room_dims" :key="'d'+d.edge" class="dim" @pointerdown.stop.prevent="edit_dim(d)">
          <title>Click to type an exact length</title>
          <rect :x="d.x-d.w/2" :y="d.y-10" :width="d.w" height="20" rx="4"/>
          <text :x="d.x" :y="d.y+4">{{ d.text }}</text>
        </g>

        <g class="north" :transform="'translate('+(size.w-44)+',44)'" @pointerdown.stop.prevent="start_north">
          <title>Drag to rotate north (hold shift for 1° steps)</title>
          <circle r="26"/>
          <g :transform="'rotate('+plan.north+')'">
            <path d="M0,-19 L7,7 L0,2 L-7,7 Z"/>
            <text y="-6" transform="translate(0,26)">N</text>
          </g>
        </g>

        <g class="scalebar" :transform="'translate(16,'+(size.h-22)+')'">
          <path :d="'M0 0V6H'+scale_bar.px+'V0'"/>
          <text :x="scale_bar.px+6" y="7">{{ scale_bar.m }} m</text>
        </g>
      </svg>

      <input v-if="dim_edit" ref="dim_input" class="fp-dim-input" :style="{left: (dim_edit.x-38)+'px', top: (dim_edit.y-14)+'px'}"
        v-model="dim_edit.value" @keydown.enter.prevent="apply_dim" @keydown.esc="dim_edit=null" @blur="apply_dim">

      <div class="fp-hint" v-if="!level_rooms.length && !draft">
        <template v-if="level_index>0 && ghost_rooms.length">The floor below is shown faintly so you can trace over it.<br></template>
        <template v-if="tool=='room'">Drag on the grid to draw a room</template>
        <template v-else>Press <kbd>R</kbd> or choose <b>Room</b>, then drag to draw a room</template>
      </div>

      <div class="fp-intro" v-if="show_intro">
        <b>Welcome!</b> This is the stone mid terrace from the main heatlossjs example, with its 550mm walls, to show how it works. Draw rooms, add windows and doors, and the
        heat loss is calculated as you go.
        <div class="fp-intro-buttons">
          <button class="primary" @click="file_new">Start my own plan</button>
          <button @click="show_intro=false">Explore the example</button>
        </div>
      </div>

      <div class="fp-solve">
        <button :class="['fp-solve-btn', {running: solver.running}]" @click="toggle_solver"
          title="Work out the temperature each room settles at with its radiators and the mean water temperature, then use those as the room temperatures (undo puts them back)">
          <svg viewBox="0 0 24 24" class="fp-icon"><path :d="solver.running ? icons.pause : icons.play"/></svg>
          {{ solver.running ? 'Pause' : 'Solve temperatures' }}
        </button>
        <span class="fp-solve-status" v-if="solver.steps">
          <template v-if="solver.running">Step {{ solver.steps }}</template>
          <template v-else-if="solver.balanced">Balanced after {{ solver.steps }} steps</template>
          <template v-else>Paused at step {{ solver.steps }}</template>
        </span>
      </div>

      <div class="fp-zoom">
        <button @click="zoom(1/1.25)" title="Zoom out (-)">−</button>
        <button @click="zoom(1.25)" title="Zoom in (+)">+</button>
        <button @click="fit" title="Fit to screen (F)">Fit</button>
        <label title="Snap grid for drawing and moving (hold Alt to turn off while dragging)">Snap
          <select v-model.number="plan.grid" @change="commit">
            <option :value="0">Off</option>
            <option :value="0.01">1 cm</option>
            <option :value="0.05">5 cm</option>
            <option :value="0.1">10 cm</option>
            <option :value="0.25">25 cm</option>
            <option :value="0.5">50 cm</option>
          </select>
        </label>
        <label title="Colour rooms by heat loss per m²"><input type="checkbox" v-model="show_heat"> Heat map</label>
      </div>

      <div class="fp-legend" v-if="show_heat && calc">
        <span>0</span><div class="fp-legend-bar"></div><span>{{ max_wm2 }}+ W/m²</span>
      </div>
    </div>

    <!-- ============================== Sidebar ============================== -->
    <aside class="fp-side">
      <nav class="fp-tabs">
        <button :class="{active: tab=='details'}" @click="tab='details'">Selection</button>
        <button :class="{active: tab=='building'}" @click="tab='building'">Building</button>
        <button :class="{active: tab=='emitters'}" @click="tab='emitters'">Emitters</button>
        <button :class="{active: tab=='results'}" @click="tab='results'">Results</button>
      </nav>

      <div class="fp-panel" v-if="tab=='details'">

        <!-- Several rooms -->
        <template v-if="multi_rooms.length>1">
          <h3>{{ multi_rooms.length }} rooms selected</h3>
          <p class="fp-muted">{{ multi_rooms.map(function(r){return r.name}).join(", ") }}</p>
          <div class="fp-buttons">
            <button class="primary" @click="merge_selected">Merge into one room</button>
            <button class="danger" @click="delete_selection">Delete</button>
          </div>
          <p class="fp-muted">Merging is how to make L-shaped rooms: draw two rectangles that touch, shift-click both, then merge.</p>
        </template>

        <!-- Room -->
        <template v-else-if="selected_room">
          <div class="fp-room-head">
            <input ref="room_name" class="fp-name" type="text" v-model="selected_room.name" @change="on_room_name(selected_room)" list="fp-room-names" title="Room name">
            <label class="fp-check"><input type="checkbox" :checked="selected_room.heated" @change="set_heated(selected_room, $event.target.checked)"> Heated</label>
          </div>
          <p class="fp-muted" v-if="!selected_room.heated">Unheated spaces like garages and porches count as the <i>unheated</i> boundary for rooms next to them.</p>

          <div class="fp-stats fp-stats4">
            <template v-if="room_calc(selected_room)">
              <div><span>Heat loss</span><b class="fp-big">{{ fmt(room_calc(selected_room).heat) }} W</b></div>
              <div><span>Per m²</span><b>{{ fmt(room_wm2(selected_room)) }} W/m²</b></div>
            </template>
            <div><span>Floor area</span><b>{{ fmt(room_area(selected_room),1) }} m²</b></div>
            <div><span>Volume</span><b>{{ fmt(room_area(selected_room)*room_height(selected_room),1) }} m³</b></div>
          </div>

          <template v-if="selected_room.heated">
            <div class="fp-grid3">
              <div class="fp-field">
                <label>Temperature</label>
                <div class="fp-unit"><input type="number" step="0.5" v-model.number="selected_room.temperature" @input="on_room_temperature(selected_room)" @change="commit"><span>°C</span></div>
              </div>
              <div class="fp-field">
                <label>Ceiling height</label>
                <div class="fp-unit"><input type="number" step="0.05" min="0" v-model.number="selected_room.height" :placeholder="level.height" @change="commit"><span>m</span></div>
              </div>
              <div class="fp-field" v-if="plan.ventilation_method!='en12831'">
                <label>Air changes</label>
                <div class="fp-unit"><input type="number" step="0.1" min="0" v-model.number="selected_room.ach" @change="commit"><span>/hr</span></div>
              </div>
            </div>

            <template v-if="plan.ventilation_method=='en12831'">
              <h4>Ventilation <small class="fp-muted">EN 12831 · air flows in m³/h</small></h4>
              <div class="fp-vent" v-if="room_calc(selected_room) && room_calc(selected_room).vent">
                <div :class="{used: calc.ventilation.room_heat_basis!='zone'}" title="Room value (formula 17), includes the orientation factor">
                  <span>Room</span><b>{{ fmt(room_calc(selected_room).vent.heat_room) }} W</b><small>{{ fmt(room_calc(selected_room).vent.ach_room,2) }} ACH</small>
                </div>
                <div :class="{used: calc.ventilation.room_heat_basis=='zone'}" title="Zone value (formula 16), this room's share of the whole building">
                  <span>Zone</span><b>{{ fmt(room_calc(selected_room).vent.heat_zone) }} W</b><small>{{ fmt(room_calc(selected_room).vent.ach_zone,2) }} ACH</small>
                </div>
                <div title="Area of this room's elements on the boundaries that make up the leakage envelope">
                  <span>Envelope</span><b>{{ fmt(room_calc(selected_room).envelope_area,1) }} m²</b>
                </div>
              </div>
              <div class="fp-grid5">
                <div class="fp-field" title="Minimum air change rate, /hr">
                  <label>Min ACH</label>
                  <input type="number" step="0.1" min="0" v-model.number="selected_room.n_min" @change="commit">
                </div>
                <div class="fp-field" title="Design air flow of air terminal devices, e.g trickle vents, m³/h">
                  <label>ATD</label>
                  <input type="number" step="1" min="0" v-model.number="selected_room.qv_ATD" @change="commit">
                </div>
                <div class="fp-field" title="Mechanical extract air flow, m³/h">
                  <label>Extract</label>
                  <input type="number" step="1" min="0" v-model.number="selected_room.qv_exh" @change="commit">
                </div>
                <div class="fp-field" title="Mechanical supply air flow, e.g MVHR, m³/h. Supplied at the temperature after heat recovery (set in Building).">
                  <label>Supply</label>
                  <input type="number" step="1" min="0" v-model.number="selected_room.qv_sup" @change="commit">
                </div>
                <div class="fp-field" title="Combustion air flow, e.g open fire or stove, m³/h">
                  <label>Combust.</label>
                  <input type="number" step="1" min="0" v-model.number="selected_room.qv_comb" @change="commit">
                </div>
              </div>
            </template>
          </template>

          <template v-if="room_calc(selected_room)">
            <h4>Heat loss breakdown <button class="fp-link fp-h4-right" @click="show_all_elements=!show_all_elements">{{ show_all_elements ? 'Group' : 'Show all elements' }}</button></h4>
            <table class="fp-table fp-breakdown">
              <tr><th>Element</th><th>To</th><th class="num">m²</th><th class="num">W</th></tr>
              <tr v-for="(row,i) in (show_all_elements ? breakdown(selected_room) : breakdown_grouped(selected_room))" :key="i">
                <td>{{ row.type }} <small class="fp-muted" v-if="row.count>1">×{{ row.count }}</small> <small class="fp-muted" v-if="row.orientation">{{ row.orientation }}</small></td>
                <td :title="row.title">{{ row.boundary }}</td>
                <td class="num">{{ row.A===null ? '' : fmt(row.A,1) }}</td>
                <td class="num">{{ fmt(row.heat) }}</td>
              </tr>
              <tr class="fp-total-row"><td colspan="3">Total</td><td class="num">{{ fmt(room_calc(selected_room).heat) }}</td></tr>
            </table>

            <h4>Radiators and fan coils <button class="fp-link" @click="add_radiator(selected_room)">+ Radiator</button> <button class="fp-link" @click="add_fan_coil(selected_room)">+ Fan coil</button></h4>
            <div v-for="(rad,i) in selected_room.radiators" :key="'rad'+i" class="fp-rad2">
              <div class="fp-rad">
                <input type="text" v-model="rad.name" @change="on_radiator_name(rad)">
                <button class="fp-x" @click="remove_item(selected_room.radiators,i)" title="Remove">×</button>
              </div>
              <div class="fp-rad">
                <div class="fp-unit" v-if="!rad.model || rad.model=='pow'"><input type="number" step="10" v-model.number="rad.heat50k" @change="commit"><span>W at ΔT50</span></div>
                <template v-else-if="rad.model=='fancoil'">
                  <select v-model="rad.speed" @change="commit" title="Fan speed at design conditions" aria-label="Fan speed"><option v-for="s in ['low','medium','high']" :key="s" :value="s">{{ s }} fan</option></select>
                  <div class="fp-unit"><input type="number" step="0.1" min="0" v-model.number="rad.wk[rad.speed]" @change="commit"><span>W/K</span></div>
                </template>
                <button v-if="!radiator_rect(selected_room, rad)" class="fp-link fp-place" @click="start_place_radiator(selected_room, rad)" title="Not on the plan yet, click then click against a wall to place it">Place on plan</button>
                <span class="fp-rad-out">{{ room_calc(selected_room).radiators[i] ? fmt(room_calc(selected_room).radiators[i].heat) : '' }} W</span>
              </div>
            </div>
            <h4>Underfloor heating <button class="fp-link" @click="add_ufh(selected_room)">+ Add</button></h4>
            <div v-for="(u,i) in selected_room.ufh" :key="'ufh'+i" class="fp-rad">
              <div class="fp-unit"><input type="number" step="0.1" v-model.number="u.area" @change="commit"><span>m²</span></div>
              <div class="fp-unit" title="Floor covering resistance"><input type="number" step="0.05" v-model.number="u.flooring" @change="commit"><span>m²K/W</span></div>
              <span class="fp-rad-out">{{ room_calc(selected_room).ufh[i] ? fmt(room_calc(selected_room).ufh[i].heat) : '' }} W</span>
              <button class="fp-x" @click="remove_item(selected_room.ufh,i)" title="Remove">×</button>
            </div>
            <div v-if="selected_room.radiators.length || selected_room.ufh.length"
              :class="['fp-emitter-check', room_calc(selected_room).total_heat_output>=room_calc(selected_room).heat-1 ? 'ok' : 'short']">
              Output {{ fmt(room_calc(selected_room).total_heat_output) }} W at {{ plan.heating_MWT }}°C MWT
              vs {{ fmt(room_calc(selected_room).heat) }} W needed
            </div>

            <details class="fp-advanced">
              <summary>Floor, ceiling and extra elements</summary>
              <p class="fp-muted">Floors and ceilings are worked out from the floors above and below. These settings apply to the parts not over or under another room.</p>
              <div class="fp-grid2">
                <div class="fp-field">
                  <label>Floor type</label>
                  <select :value="(selected_room.floor||{}).type || ''" @change="set_room_surface(selected_room,'floor','type',$event.target.value)">
                    <option value="">Default</option>
                    <option v-for="t in element_type_names" :key="t" :value="t">{{ t }}</option>
                  </select>
                </div>
                <div class="fp-field">
                  <label>Floor is to</label>
                  <select :value="(selected_room.floor||{}).boundary || ''" @change="set_room_surface(selected_room,'floor','boundary',$event.target.value)">
                    <option value="">Default</option>
                    <option v-for="b in boundary_names" :key="b" :value="b">{{ b }}</option>
                  </select>
                </div>
                <div class="fp-field">
                  <label>Ceiling type</label>
                  <select :value="(selected_room.ceiling||{}).type || ''" @change="set_room_surface(selected_room,'ceiling','type',$event.target.value)">
                    <option value="">Default</option>
                    <option v-for="t in element_type_names" :key="t" :value="t">{{ t }}</option>
                  </select>
                </div>
                <div class="fp-field">
                  <label>Ceiling is to</label>
                  <select :value="(selected_room.ceiling||{}).boundary || ''" @change="set_room_surface(selected_room,'ceiling','boundary',$event.target.value)">
                    <option value="">Default</option>
                    <option v-for="b in boundary_names" :key="b" :value="b">{{ b }}</option>
                  </select>
                </div>
              </div>
              <h4>Extra elements <button class="fp-link" @click="add_extra(selected_room)">+ Add</button></h4>
              <p class="fp-muted" v-if="!selected_room.extra.length">For anything not on the plan, e.g. roof lights.</p>
              <div v-for="(x,i) in selected_room.extra" :key="'x'+i" class="fp-rad">
                <select v-model="x.type" @change="commit"><option v-for="t in element_type_names" :key="t" :value="t">{{ t }}</option></select>
                <div class="fp-unit"><input type="number" step="0.1" v-model.number="x.area" @change="commit"><span>m²</span></div>
                <select v-model="x.boundary" @change="commit"><option v-for="b in boundary_names" :key="b" :value="b">{{ b }}</option></select>
                <button class="fp-x" @click="remove_item(selected_room.extra,i)" title="Remove">×</button>
              </div>
            </details>
          </template>

          <div class="fp-buttons">
            <button @click="copy_room_to_level(selected_room, 1)" title="Copy this room outline to the floor above">Copy to floor above</button>
            <button class="danger" @click="delete_selection">Delete room</button>
          </div>
        </template>

        <!-- Wall -->
        <template v-else-if="selected_wall">
          <h3>{{ wall_label(selected_wall) }}</h3>
          <p class="fp-muted">
            {{ room_name(selected_wall.room) }}<template v-if="selected_wall.other"> ↔ {{ room_name(selected_wall.other) }}</template>
            <template v-if="selected_wall.orientation"> · faces {{ selected_wall.orientation }}</template>
          </p>
          <div class="fp-field" v-if="selected_wall.axis!='d' && !selected_wall.other && selected_wall.kind!='junction'">
            <label>Wall thickness</label>
            <div class="fp-unit"><input type="number" step="0.01" min="0" :value="wall_thickness_override(selected_wall)" :placeholder="wall_default_thickness(selected_wall)"
              @change="set_wall_thickness(selected_wall, $event.target.value)"><span>m</span></div>
            <small class="fp-muted">Drawn outwards from the room. Leave blank for the default set in Building.</small>
          </div>
          <template v-if="selected_wall.item!==null">
            <div class="fp-field">
              <label>Construction</label>
              <select :value="selected_wall.type" @change="set_wall_type(selected_wall, $event.target.value)">
                <option v-for="t in element_type_names" :key="t" :value="t">{{ t }} ({{ plan.element_type[t].uvalue }})</option>
              </select>
            </div>
            <div class="fp-field" v-if="selected_wall.kind=='external'">
              <label>Other side is</label>
              <select :value="selected_wall.boundary" @change="set_wall_boundary(selected_wall, $event.target.value)">
                <option v-for="b in boundary_names" :key="b" :value="b">{{ b }} ({{ plan.T[b] }}°C)</option>
              </select>
              <small class="fp-muted">Use <i>neighbour</i> for a party wall with the house next door.</small>
            </div>
            <div class="fp-stats">
              <div><span>Length</span><b>{{ fmt(selected_wall.len,2) }} m</b></div>
              <div><span>Height</span><b>{{ fmt(room_height(room_by_id(selected_wall.room)),2) }} m</b></div>
              <div v-if="selected_wall.other"><span>Thickness</span><b>{{ fmt(selected_wall.dist,2) }} m</b></div>
              <template v-if="element_heat(selected_wall.room, selected_wall.item)">
                <div><span>Net area</span><b>{{ fmt(element_heat(selected_wall.room, selected_wall.item).A,1) }} m²</b></div>
                <div><span>Heat loss</span><b>{{ fmt(element_heat(selected_wall.room, selected_wall.item).heat) }} W</b></div>
              </template>
            </div>
            <div class="fp-buttons">
              <button @click="add_opening_to_wall(selected_wall,'window')">+ Window here</button>
              <button @click="add_opening_to_wall(selected_wall,'door')">+ Door here</button>
            </div>
          </template>
          <p v-else-if="selected_wall.kind=='junction'" class="fp-muted">This short stretch is where other walls meet this one, so it is not counted as an outside wall.</p>
          <p v-else class="fp-muted">This wall belongs to an unheated space and is not part of the calculation.</p>
          <p class="fp-muted" v-if="selected_wall.other">The thickness of a wall between rooms is the gap between them. Drag one face to change it, or the middle of the wall to move it.</p>
          <p class="fp-muted">Drag a wall to move it. Walls shared with other rooms move together, hold Alt to move just this one.</p>
        </template>

        <!-- Radiator -->
        <template v-else-if="selected_radiator">
          <h3>{{ selected_radiator.rad.model=='fancoil' ? 'Fan coil' : 'Radiator' }}</h3>
          <p class="fp-muted">In {{ selected_radiator.room.name }}<template v-if="room_calc(selected_radiator.room) && room_calc(selected_radiator.room).radiators[selected_radiator.index]">
            · {{ fmt(room_calc(selected_radiator.room).radiators[selected_radiator.index].heat) }} W at {{ plan.heating_MWT }}°C MWT</template></p>
          <div class="fp-field">
            <label>Name</label>
            <input type="text" v-model="selected_radiator.rad.name" @change="on_radiator_name(selected_radiator.rad)">
          </div>
          <div class="fp-grid2">
            <div class="fp-field" v-if="!selected_radiator.rad.model || selected_radiator.rad.model=='pow'">
              <label>Output at ΔT50</label>
              <div class="fp-unit"><input type="number" step="10" v-model.number="selected_radiator.rad.heat50k" @change="commit"><span>W</span></div>
            </div>
            <div class="fp-field">
              <label>Length on plan</label>
              <div class="fp-unit"><input type="number" step="0.1" min="0.2" v-model.number="selected_radiator.rad.length" @change="commit"><span>m</span></div>
            </div>
          </div>
          <template v-if="selected_radiator.rad.model=='fancoil'">
            <div class="fp-field"><label>Fan speed</label><select v-model="selected_radiator.rad.speed" @change="commit" title="Fan speed at design conditions" aria-label="Fan speed"><option v-for="s in ['low','medium','high']" :key="s" :value="s">{{ s }} fan</option></select></div>
            <div class="fp-grid2">
              <div class="fp-field" v-for="s in ['low','medium','high']" :key="s">
                <label>Output, {{ s }} fan</label>
                <div class="fp-unit"><input type="number" step="0.1" min="0" v-model.number="selected_radiator.rad.wk[s]" @change="commit"><span>W/K</span></div>
              </div>
            </div>
            <p class="fp-muted">W per degree between the mean water and the room: the datasheet output divided by that difference. 1460 W with 45/40°C water and 20°C air is 1460 / 22.5 = 64.9 W/K.</p>
          </template>
          <div class="fp-buttons">
            <button @click="unplace_radiator(selected_radiator.rad); sel={kind:'room', id:selected_radiator.room.id}">Take off plan</button>
            <button class="danger" @click="delete_selection">Delete</button>
          </div>
          <p class="fp-muted">Drag to move it along the walls or into another room. Taking it off the plan keeps it in the room's radiator list.</p>
        </template>

        <!-- Window or door -->
        <template v-else-if="selected_opening">
          <h3>{{ selected_opening.kind=='door' ? 'Door' : 'Window' }}</h3>
          <p class="fp-muted" v-if="opening_wall(selected_opening)">
            In {{ room_name(opening_wall(selected_opening).room) }}<template v-if="opening_wall(selected_opening).other"> / {{ room_name(opening_wall(selected_opening).other) }}</template>
            <template v-if="opening_wall(selected_opening).orientation">, faces {{ opening_wall(selected_opening).orientation }}</template>
          </p>
          <p class="fp-warning" v-else>Not on a heated room wall, so it is not counted. Drag it onto a wall.</p>
          <div class="fp-grid2">
            <div class="fp-field">
              <label>Width</label>
              <div class="fp-unit"><input type="number" step="0.05" min="0.1" v-model.number="selected_opening.width" @change="on_opening_size(selected_opening)"><span>m</span></div>
            </div>
            <div class="fp-field">
              <label>Height</label>
              <div class="fp-unit"><input type="number" step="0.05" min="0.1" v-model.number="selected_opening.height" @change="on_opening_size(selected_opening)"><span>m</span></div>
            </div>
          </div>
          <div class="fp-field">
            <label>Construction</label>
            <select :value="selected_opening.type || ''" @change="selected_opening.type = $event.target.value || null; commit()">
              <option value="">Default ({{ selected_opening.kind=='door' ? plan.defaults.door : plan.defaults.window }})</option>
              <option v-for="t in element_type_names" :key="t" :value="t">{{ t }} ({{ plan.element_type[t].uvalue }})</option>
            </select>
          </div>
          <div class="fp-row">
            <label class="fp-check"><input type="radio" value="window" v-model="selected_opening.kind" @change="commit"> Window</label>
            <label class="fp-check"><input type="radio" value="door" v-model="selected_opening.kind" @change="commit"> Door</label>
          </div>
          <div class="fp-buttons"><button class="danger" @click="delete_selection">Delete</button></div>
        </template>

        <!-- Nothing selected -->
        <template v-else>
          <h3>How to use</h3>
          <ol class="fp-help">
            <li><b>Draw rooms</b> with <kbd>R</kbd>: drag out each room. Draw rooms to their inside dimensions. Rooms that touch, or have a gap of up to {{ plan.wall_gap }} m for an internal wall, share a wall automatically. External walls are drawn outwards at the thickness set in Building.</li>
            <li><b>Name it</b>: type the name straight after drawing. Bedrooms get 18°C, living rooms 21°C and bathrooms 22°C automatically.</li>
            <li><b>Add windows and doors</b> with <kbd>W</kbd> and <kbd>D</kbd>: click on a wall. Place radiators with <kbd>H</kbd>: click against the inside of a wall.</li>
            <li><b>Add a floor</b> with <b>+ Floor</b>. The floor below shows faintly to trace over. Floors and ceilings between rooms are found from the overlap.</li>
            <li><b>Adjust</b>: drag walls or whole rooms. Drag a corner in any direction to angle the walls, hold <kbd>Shift</kbd> to keep them square. Click a wall to set party walls or its construction, and click a length to type an exact size. To put a step in a wall, cut it with the <b>Split</b> tool (<kbd>S</kbd>) and drag one part.</li>
          </ol>
          <p class="fp-muted">
            Pan by dragging empty space, zoom with the scroll wheel. Shift-click rooms to select several and merge them into L-shapes.
            <kbd>Alt</kbd> turns off snapping, <kbd>Del</kbd> deletes, <kbd>Ctrl+Z</kbd> undoes and arrow keys nudge.
          </p>
          <div class="fp-buttons"><button @click="file_example">Load example house</button></div>
        </template>
      </div>

      <!-- ============================== Building ============================== -->
      <div class="fp-panel" v-if="tab=='building'">
        <div class="fp-field">
          <label>Project name</label>
          <input type="text" v-model="plan.project_name" @change="commit">
        </div>

        <details class="fp-section" :open="sections.conditions" @toggle="sections.conditions=$event.target.open">
          <summary>Design conditions <small>{{ plan.T.external }}°C · {{ plan.degreedays }} degree days</small></summary>
        <table class="fp-table fp-edit">
          <tr v-for="(t,name) in plan.T" :key="name">
            <td>{{ name }}</td>
            <td class="num"><div class="fp-unit"><input type="number" step="0.5" v-model.number="plan.T[name]" @change="commit"><span>°C</span></div></td>
            <td class="fp-x-cell"><button class="fp-x" v-if="['external','ground','unheated'].indexOf(name)==-1" @click="delete_boundary(name)">×</button></td>
          </tr>
          <tr>
            <td><input type="text" placeholder="New boundary" v-model="new_boundary.name" @keydown.enter="add_boundary"></td>
            <td class="num"><div class="fp-unit"><input type="number" step="0.5" v-model.number="new_boundary.temperature"><span>°C</span></div></td>
            <td class="fp-x-cell"><button class="fp-link" @click="add_boundary">Add</button></td>
          </tr>
        </table>
        <div class="fp-grid2">
          <div class="fp-field">
            <label>Degree days</label>
            <input type="number" step="1" v-model.number="plan.degreedays" @change="commit">
          </div>
        </div>
        </details>

        <details class="fp-section" :open="sections.ventilation" @toggle="sections.ventilation=$event.target.open">
          <summary>Ventilation <small>{{ plan.ventilation_method=='en12831' ? 'EN 12831'+(plan.ventilation.q50>0 ? ', q50 '+plan.ventilation.q50 : ', no test result') : 'air changes per room' }}</small></summary>
          <div class="fp-field">
            <label>Method</label>
            <select v-model="plan.ventilation_method" @change="commit">
              <option value="ach">Air change rate entered for each room</option>
              <option value="en12831">EN 12831-1:2017 from air permeability</option>
            </select>
          </div>
          <div class="fp-grid2" v-if="plan.ventilation_method!='en12831'">
            <div class="fp-field">
              <label>Default air changes</label>
              <div class="fp-unit"><input type="number" step="0.1" min="0" v-model.number="plan.default_ach" @change="commit"><span>/hr</span></div>
            </div>
            <div class="fp-field">
              <label>&nbsp;</label>
              <button @click="apply_default_ach">Apply to all rooms</button>
            </div>
          </div>
          <template v-if="plan.ventilation_method=='en12831'">
            <div class="fp-grid2">
              <div class="fp-field" title="Air permeability test result at 50 Pa">
                <label>Test result q50</label>
                <div class="fp-unit"><input type="number" step="0.1" min="0" v-model.number="plan.ventilation.q50" @change="commit"><span>m³/h.m²</span></div>
              </div>
              <div class="fp-field" title="If the test used a different envelope area (e.g including party walls) the result is corrected to the envelope area here. Leave at 0 for no correction.">
                <label>Envelope area in test</label>
                <div class="fp-unit"><input type="number" step="1" min="0" v-model.number="plan.ventilation.test_envelope_area" @change="commit"><span>m²</span></div>
              </div>
            </div>
            <p class="fp-warn" v-if="!(plan.ventilation.q50>0)">Enter an air permeability test result: without one only the minimum air change rates are included.</p>
            <div class="fp-grid2">
              <div class="fp-field" title="Heat recovery efficiency of the mechanical supply air (MVHR). Supply air enters at T_e + efficiency x (extract air temperature - T_e). 0 for no heat recovery.">
                <label>MVHR heat recovery</label>
                <div class="fp-unit"><input type="number" step="1" min="0" max="100" v-model.number="plan.ventilation.heat_recovery" @change="commit"><span>%</span></div>
              </div>
              <div class="fp-field" v-if="calc && calc.house.vent && (calc.house.vent.qv_sup_z>0 || calc.house.vent.qv_exh_z>0)">
                <label>Supply / extract</label>
                <div class="fp-muted" style="padding-top:5px">{{ fmt(calc.house.vent.qv_sup_z) }} / {{ fmt(calc.house.vent.qv_exh_z) }} m³/h<template v-if="calc.house.vent.qv_sup_z>0">, supply at {{ fmt(calc.house.vent.T_sup,1) }}°C</template></div>
              </div>
            </div>
            <div class="fp-field">
              <label>Leakage envelope includes</label>
              <div class="fp-row">
                <label class="fp-check" v-for="(t,name) in plan.T" :key="'env'+name"><input type="checkbox" v-model="plan.ventilation.envelope[name]" @change="commit"> {{ name }}</label>
              </div>
            </div>
            <details class="fp-subsection" :open="sections.vent_advanced" @toggle="sections.vent_advanced=$event.target.open">
              <summary>EN 12831 factors <small class="fp-muted">f<sub>qv</sub> {{ plan.ventilation.fqv }} · f<sub>dir</sub> {{ plan.ventilation.fdir }} · {{ plan.ventilation.room_heat_basis=='zone' ? 'zone' : 'room' }} values</small></summary>
              <div class="fp-grid3">
                <div class="fp-field" title="Volume flow ratio, EN 12831 Table B.8">
                  <label>f<sub>qv</sub> (B.8)</label>
                  <input type="number" step="0.01" min="0" v-model.number="plan.ventilation.fqv" @change="commit">
                </div>
                <div class="fp-field">
                  <label>Exposed facades</label>
                  <select v-model.number="plan.ventilation.ffac" @change="commit">
                    <option :value="12">1</option>
                    <option :value="8">More than 1</option>
                  </select>
                </div>
                <div class="fp-field" title="Orientation factor, EN 12831 B.2.14">
                  <label>f<sub>dir</sub> (B.2.14)</label>
                  <input type="number" step="0.1" min="1" v-model.number="plan.ventilation.fdir" @change="commit">
                </div>
              </div>
              <div class="fp-field" title="EN 12831 gives a higher room value (wind facing rooms, formula 17, for sizing emitters) and a lower zone value (whole building average, formula 16). The building heat load and annual demand always use the zone value.">
                <label>Room heat losses use</label>
                <select v-model="plan.ventilation.room_heat_basis" @change="commit">
                  <option value="room">Room value (formula 17), for sizing emitters</option>
                  <option value="zone">Zone value (formula 16)</option>
                </select>
              </div>
            </details>
            <p class="fp-muted">Minimum air changes, trickle vents (ATD), extract, supply and combustion air are set for each room. See <a href="https://docs.openenergymonitor.org/heatpumps/air_change_rate_calculations.html#en12831-2017" target="_blank">air change rate calculations</a>.</p>
          </template>
        </details>

        <details class="fp-section" :open="sections.floors" @toggle="sections.floors=$event.target.open">
          <summary>Floors <small>{{ plan.levels.length }}</small></summary>
        <table class="fp-table fp-edit">
          <tr><th>Name</th><th class="num">Ceiling height</th><th></th></tr>
          <tr v-for="l in plan.levels.slice().reverse()" :key="l.id">
            <td><input type="text" v-model="l.name" @change="commit"></td>
            <td class="num"><div class="fp-unit"><input type="number" step="0.05" min="1" v-model.number="l.height" @change="commit"><span>m</span></div></td>
            <td class="fp-x-cell"><button class="fp-x" v-if="plan.levels.length>1" @click="delete_level(l)" title="Delete floor">×</button></td>
          </tr>
        </table>
        </details>

        <details class="fp-section" :open="sections.types" @toggle="sections.types=$event.target.open">
          <summary>Element types <small>U-value W/m²K</small></summary>
        <table class="fp-table fp-edit fp-types">
          <tr v-for="(t,name) in plan.element_type" :key="name">
            <td><input type="text" :value="name" @change="rename_type(name, $event)"></td>
            <td class="num"><input type="number" step="0.01" min="0" v-model.number="t.uvalue" @change="commit"></td>
            <td class="fp-x-cell"><button class="fp-x" @click="delete_type(name)" title="Delete">×</button></td>
          </tr>
        </table>
        <div class="fp-row">
          <button class="fp-link" @click="add_type">+ Add element type</button>
          <select v-model="lib_choice" @change="add_library_type" class="fp-lib">
            <option value="">+ Add typical construction…</option>
            <option v-for="l in library" :key="l.name" :value="l.name">{{ l.label }} ({{ l.uvalue }})</option>
          </select>
        </div>
        <p class="fp-muted">Typical values are a starting point, check them against the <a href="https://mcscertified.com/wp-content/uploads/2020/04/Guidance-on-U-Values-from-Domestic-Heating-Design-Guide.pdf" target="_blank">MCS U-value guidance</a>.</p>
        </details>

        <details class="fp-section" :open="sections.defaults" @toggle="sections.defaults=$event.target.open">
          <summary>Default constructions</summary>
        <div class="fp-grid2">
          <div class="fp-field" v-for="(label,key) in {wall_external:'External walls', wall_internal:'Internal walls', wall_party:'Party walls', window:'Windows', door:'Doors', floor_ground:'Ground floors', floor_intermediate:'Between floors', floor_exposed:'Exposed floors', roof:'Roof / top ceiling'}" :key="key">
            <label>{{ label }}</label>
            <select v-model="plan.defaults[key]" @change="commit">
              <option v-for="t in element_type_names" :key="t" :value="t">{{ t }}</option>
            </select>
          </div>
        </div>
        </details>

        <details class="fp-section" :open="sections.plan" @toggle="sections.plan=$event.target.open">
          <summary>Plan and walls <small>north {{ plan.north }}° · wall gap {{ plan.wall_gap }} m</small></summary>
        <div class="fp-grid3">
          <div class="fp-field">
            <label>North</label>
            <div class="fp-unit"><input type="number" step="15" v-model.number="plan.north" @change="commit"><span>°</span></div>
          </div>
          <div class="fp-field">
            <label>Snap grid</label>
            <select v-model.number="plan.grid" @change="commit">
              <option :value="0">Off</option>
              <option :value="0.01">1 cm</option>
              <option :value="0.05">5 cm</option>
              <option :value="0.1">10 cm</option>
              <option :value="0.25">25 cm</option>
              <option :value="0.5">50 cm</option>
            </select>
          </div>
          <div class="fp-field">
            <label>Max wall gap</label>
            <div class="fp-unit"><input type="number" step="0.05" min="0" v-model.number="plan.wall_gap" @change="commit"><span>m</span></div>
          </div>
        </div>
        <div class="fp-grid3">
          <div class="fp-field">
            <label>External walls</label>
            <div class="fp-unit"><input type="number" step="0.01" min="0" v-model.number="plan.wall_thickness.external" @change="commit"><span>m</span></div>
          </div>
          <div class="fp-field">
            <label>Party walls</label>
            <div class="fp-unit"><input type="number" step="0.01" min="0" v-model.number="plan.wall_thickness.party" @change="commit"><span>m</span></div>
          </div>
        </div>
        <p class="fp-muted">Rooms closer than the max wall gap share a wall, and the gap is that wall's thickness. External and party walls are drawn outwards at these thicknesses unless set on the wall. Floor and ceiling over a wall on the floor above or below is not counted as exposed. North can also be set by dragging the compass.</p>
        </details>
      </div>

      <!-- ============================== Emitters ============================== -->
      <div class="fp-panel" v-if="tab=='emitters' && calc">
        <p class="fp-muted" v-if="!has_radiators">No emitters yet. Use Auto size, place radiators on the plan with the Radiator tool, or select a room to add radiators or underfloor heating.</p>
        <template v-else>
          <div class="fp-results-head">
            <div :title="'Flow temperature that gives the mean water temperature at '+plan.heatpump_flow_rate+' L/min with all emitters at full output'"><span>Design flow temperature</span><b>{{ fmt(calc.heatpump_flow_temperature,1) }}°C</b></div>
            <div><span>Return temperature at {{ plan.heatpump_flow_rate }} L/min</span><b>{{ fmt(2*calc.heating_MWT-calc.heatpump_flow_temperature,1) }}°C</b></div>
            <div><span>Output at {{ plan.heating_MWT }}°C mean water temperature</span><b>{{ fmt(calc.house.total_heat_output) }} W</b></div>
            <div><span>Sum of room heat losses</span><b>{{ fmt(calc.house.heatloss) }} W</b></div>
          </div>
        </template>

        <div class="fp-field fp-basis" v-if="calc.ventilation_method=='en12831'" title="Also in Building, Ventilation. The zone value is each room's share of the whole building's heat loss, which is what the heat pump has to supply. The room value is higher: it allows for the most air any one room could see.">
          <label>Size emitters on</label>
          <select v-model="plan.ventilation.room_heat_basis" @change="commit">
            <option value="zone">Zone: each room's share of the building heat loss</option>
            <option value="room">Room: each room's own highest heat loss</option>
          </select>
        </div>

        <flow-uplift v-if="has_radiators && emitter_flow && calc.ventilation_method=='en12831'" :flow="emitter_flow" :design="calc.heatpump_flow_temperature" :rooms="plan.rooms"></flow-uplift>

        <button v-if="!show_sizer" class="primary" @click="open_sizer">Auto size radiators</button>
        <div v-else class="fp-sizer">
          <h4>Auto size <button class="fp-sizer-close" @click="show_sizer=false">Close</button></h4>
          <p class="fp-muted">The lowest cost radiators that meet each room's heat loss and fit on its walls. Nothing on the plan changes until you apply it.</p>
          <div class="fp-sizer-settings">
            <div class="fp-field"><label>Design flow temperature</label><div class="fp-unit"><input type="number" step="1" v-model.number="plan.sizing.flow" @change="commit"><span>°C</span></div></div>
            <div class="fp-field"><label>Flow to return difference</label><div class="fp-unit"><input type="number" step="1" min="1" v-model.number="plan.sizing.dT" @change="commit"><span>K</span></div></div>
            <div class="fp-field"><label>Extra output</label><div class="fp-unit"><input type="number" step="5" min="0" v-model.number="plan.sizing.margin" @change="commit"><span>%</span></div></div>
            <div class="fp-field" title="Labour, valves and pipework for each radiator. A higher figure favours one long radiator over two shorter ones. The default is a rough guess, use your own."><label>Fitting cost per radiator</label><div class="fp-unit"><span>£</span><input type="number" step="10" min="0" v-model.number="plan.sizing.fitting" @change="commit"></div></div>
          </div>

          <details class="fp-subsection">
            <summary>Radiator sizes and prices <small class="fp-muted">{{ plan.sizing.catalogue ? 'your prices' : prices_date }}</small></summary>
            <p class="fp-muted">Type 22 (K2) at Toolstation and Screwfix, inc VAT, {{ prices_date }}. Outputs are the lower of the common makes. Check both before ordering.</p>
            <table class="fp-table fp-catalogue">
              <tr><th v-if="plan.sizing.catalogue">Use</th><th>Length x height</th><th class="num">W at ΔT50</th><th class="num">£</th></tr>
              <tr v-for="(c,i) in sizing_catalogue" :key="i">
                <td v-if="plan.sizing.catalogue"><input type="checkbox" v-model="c.use" @change="commit"></td>
                <td>{{ c.length }}x{{ c.height }}</td>
                <td class="num"><input v-if="plan.sizing.catalogue" type="number" v-model.number="c.heat50k" @change="commit"><template v-else>{{ fmt(c.heat50k) }}</template></td>
                <td class="num"><input v-if="plan.sizing.catalogue" type="number" v-model.number="c.price" @change="commit"><template v-else>{{ fmt(c.price) }}</template></td>
              </tr>
            </table>
            <button v-if="!plan.sizing.catalogue" @click="edit_catalogue">Edit sizes and prices</button>
            <button v-else @click="reset_catalogue">Back to the standard prices</button>
          </details>

          <p class="fp-warn" v-if="sizing_problem">{{ sizing_problem }}</p>
          <template v-if="sizing">
            <p class="fp-warn" v-if="sizing.total.short">{{ sizing.total.short==1 ? 'One room is' : sizing.total.short+' rooms are' }} short of heat: no set of up to 4 radiators that fits on the walls is enough. Raise the flow temperature, or add underfloor heating.</p>
            <table class="fp-table fp-schedule">
              <thead><tr><th title="Untick to leave a room's emitters as they are">Size</th><th>Room</th><th class="num">Output W</th><th class="num">Needed W</th><th class="num">£</th></tr></thead>
              <tbody>
                <tr v-for="row in sizing.rows" :key="row.room.id">
                  <td><input type="checkbox" :checked="row.included" @change="set_sizing_room(row.room, $event.target.checked)" :aria-label="'Size '+row.room.name"></td>
                  <td><b>{{ row.room.name }}</b>
                    <div>{{ radiator_list(row.radiators) }}</div>
                    <small class="fp-muted" v-if="row.included && row.room.radiators.length && radiator_list(row.room.radiators)!=radiator_list(row.radiators)">now {{ radiator_list(row.room.radiators) }}</small>
                    <small class="fp-muted" v-if="row.room.ufh.length"> with underfloor heating</small></td>
                  <td :class="['num', row.included ? (row.short ? 'short' : 'ok') : '']">{{ fmt(row.output) }}</td>
                  <td class="num">{{ row.need>0 ? fmt(row.need) : '-' }}</td>
                  <td class="num">{{ row.included ? fmt(row.price) : '-' }}</td>
                </tr>
                <tr class="fp-total-row"><td></td><td>{{ sizing.total.radiators }} radiators</td><td class="num">{{ fmt(sizing.total.output) }}</td><td></td><td class="num">{{ fmt(sizing.total.price) }}</td></tr>
                <tr><td></td><td colspan="3">With fitting</td><td class="num">{{ fmt(sizing.total.cost) }}</td></tr>
                <tr v-if="sizing.total.current_radiators"><td></td><td colspan="3">Same rooms as they are now, bought new and fitted <small class="fp-muted">{{ sizing.total.current_radiators }} radiators</small></td><td class="num" :title="sizing.total.current_cost===null ? 'Some of the radiators on the plan are not in the price list' : ''">{{ sizing.total.current_cost===null ? 'not priced' : fmt(sizing.total.current_cost) }}</td></tr>
              </tbody>
            </table>
            <p class="fp-muted">The heat loss of rooms without emitters is added to the rooms next to them.</p>
            <flow-uplift v-if="calc.ventilation_method=='en12831'" :flow="sizing.flow" :design="plan.sizing.flow" :rooms="plan.rooms"></flow-uplift>
            <button class="primary" @click="apply_sizing">Apply to the plan</button>
            <p class="fp-muted">Replaces the radiators in the ticked rooms, keeps their fan coils, and sets the mean water temperature to {{ fmt(sizing.MWT,1) }}°C and the flow rate to {{ fmt(sizing.flow_rate,1) }} L/min. Undo puts them back.</p>
          </template>
        </div>

        <template v-if="has_radiators">
          <h4>Emitters by room</h4>
          <table class="fp-table fp-emitters">
            <thead><tr><th>Emitter</th><th class="num" title="Radiator output at a 50 K mean water to room difference">W at ΔT50</th><th class="num">Output W</th><th class="num">Needed W</th></tr></thead>
            <tbody v-for="g in emitter_rooms" :key="g.room.id">
              <tr class="fp-emitters-room" @click="goto_room(g.room)" title="Select this room">
                <td colspan="2"><b>{{ g.room.name }}</b> <small class="fp-muted">{{ g.room.temperature }}°C<template v-if="plan.levels.length>1"> · {{ level_name(g.room.level) }}</template></small></td>
                <td :class="['num', g.output>=g.heat-1 ? 'ok' : 'short']"><b>{{ fmt(g.output) }}</b></td>
                <td class="num">{{ fmt(g.heat) }}</td>
              </tr>
              <tr v-for="e in g.emitters" :key="e.key" @click="e.rad ? goto_radiator(g.room, e.rad) : goto_room(g.room)" :title="e.rad ? 'Select this emitter' : 'Select this room'">
                <td class="fp-emitters-name">{{ e.name }} <small class="fp-muted" v-if="e.note">{{ e.note }}</small></td>
                <td class="num">{{ e.heat50k>0 ? fmt(e.heat50k) : '-' }}</td>
                <td class="num">{{ e.heat===null ? '-' : fmt(e.heat) }}</td>
                <td></td>
              </tr>
            </tbody>
          </table>

          <template v-if="rooms_without_emitters.length">
            <h4>Rooms without emitters</h4>
            <table class="fp-table fp-emitters">
              <tbody>
                <tr v-for="r in rooms_without_emitters" :key="r.id" @click="goto_room(r)" title="Select this room">
                  <td>{{ r.name }} <small class="fp-muted">{{ r.temperature }}°C<template v-if="plan.levels.length>1"> · {{ level_name(r.level) }}</template></small></td>
                  <td class="num">{{ fmt(room_calc(r).heat) }} W needed</td>
                </tr>
              </tbody>
            </table>
          </template>

          <template v-if="radiator_schedule.length">
            <h4>Emitter quantities</h4>
            <table class="fp-table">
              <tr><th>Emitter</th><th class="num">W at ΔT50</th><th class="num">Quantity</th></tr>
              <tr v-for="s in radiator_schedule" :key="s.key"><td>{{ s.name }}</td><td class="num">{{ s.heat50k>0 ? fmt(s.heat50k) : '-' }}</td><td class="num">{{ s.count }}</td></tr>
              <tr class="fp-total-row"><td colspan="2">Total</td><td class="num">{{ radiator_schedule.reduce(function(n,s){ return n+s.count; }, 0) }}</td></tr>
            </table>
          </template>
        </template>
      </div>

      <!-- ============================== Results ============================== -->
      <div class="fp-panel" v-if="tab=='results' && calc">
        <div class="fp-results-head">
          <div><span>Heat loss at {{ plan.T.external }}°C</span><b>{{ fmt(calc.house.building_heatloss) }} W</b></div>
          <div><span>Annual heating demand</span><b>{{ fmt(calc.house.kwh) }} kWh</b></div>
          <div><span>Floor area</span><b>{{ fmt(calc.house.total_area,1) }} m²</b></div>
          <div><span>Heat loss per m²</span><b>{{ calc.house.total_area>0 ? fmt(calc.house.building_heatloss/calc.house.total_area) : '-' }} W/m²</b></div>
        </div>

        <ul class="fp-warnings" v-if="analysis.warnings.length">
          <li v-for="(w,i) in analysis.warnings" :key="i">{{ w }}</li>
        </ul>

        <h4>Rooms</h4>
        <table class="fp-table fp-clickable">
          <tr><th>Room</th><th class="num">°C</th><th class="num">m²</th><th class="num">W</th><th class="num">W/m²</th><th class="num" v-if="has_radiators">Emitters</th></tr>
          <template v-for="r in heated_rooms" :key="r.id"><tr @click="goto_room(r)" v-if="room_calc(r)">
            <td>{{ r.name }} <small class="fp-muted" v-if="plan.levels.length>1">{{ level_name(r.level) }}</small></td>
            <td class="num">{{ r.temperature }}</td>
            <td class="num">{{ fmt(room_calc(r).area,1) }}</td>
            <td class="num"><b>{{ fmt(room_calc(r).heat) }}</b></td>
            <td class="num">{{ fmt(room_wm2(r)) }}</td>
            <td class="num" v-if="has_radiators" :class="room_calc(r).total_heat_output>=room_calc(r).heat-1 ? 'ok' : 'short'">{{ fmt(room_calc(r).total_heat_output) }}</td>
          </tr></template>
        </table>

        <h4>Building fabric</h4>
        <table class="fp-table">
          <tr><td>Total volume</td><td class="num">{{ fmt(calc.house.total_volume,1) }} m³</td></tr>
          <tr><td>External boundary area</td><td class="num">{{ fmt(calc.house.total_external_boundary_area,1) }} m²</td></tr>
          <tr><td>Unheated boundary area</td><td class="num">{{ fmt(calc.house.total_unheated_boundary_area,1) }} m²</td></tr>
          <tr><td>Ground boundary area</td><td class="num">{{ fmt(calc.house.total_ground_boundary_area,1) }} m²</td></tr>
          <tr><td>Internal heat balance <small class="fp-muted">(should be zero)</small></td><td class="num">{{ fmt(calc.house.internal_heat_balance) }} W</td></tr>
        </table>

        <template v-if="calc.ventilation_method=='en12831' && calc.house.vent">
          <h4>Ventilation <small class="fp-muted">EN 12831-1:2017</small></h4>
          <p class="fp-warn" v-if="calc.house.vent.missing_q50">No air permeability test result: only the minimum air change rates are included. Enter it in Building.</p>
          <table class="fp-table">
            <tr><td>Leakage envelope area</td><td class="num">{{ fmt(calc.house.vent.envelope_area,1) }} m²</td></tr>
            <tr><td>Air permeability used</td><td class="num">{{ fmt(calc.house.vent.q_env50,2) }} m³/h.m² @ 50 Pa</td></tr>
            <tr><td>n50</td><td class="num">{{ fmt(calc.house.vent.n50,2) }} /hr @ 50 Pa</td></tr>
            <tr><td>Zone air flow <small class="fp-muted">through the envelope</small></td><td class="num">{{ fmt(calc.house.vent.qv_env_z) }} m³/h ({{ fmt(calc.house.vent.ach_z,2) }} ACH)</td></tr>
            <tr v-if="calc.house.vent.qv_sup_z>0 || calc.house.vent.qv_exh_z>0"><td>Mechanical supply / extract</td><td class="num">{{ fmt(calc.house.vent.qv_sup_z) }} / {{ fmt(calc.house.vent.qv_exh_z) }} m³/h</td></tr>
            <tr v-if="calc.house.vent.qv_sup_z>0"><td>Supply air temperature <small class="fp-muted">{{ fmt(calc.ventilation.heat_recovery) }}% heat recovery</small></td><td class="num">{{ fmt(calc.house.vent.T_sup,1) }}°C</td></tr>
            <tr><td>Ventilation heat loss, sum of rooms</td><td class="num">{{ fmt(calc.house.ventilation_heat_room) }} W</td></tr>
            <tr><td>Ventilation heat loss, zone</td><td class="num">{{ fmt(calc.house.ventilation_heat_zone) }} W</td></tr>
            <tr v-if="calc.ventilation.room_heat_basis=='room'"><td>Sum of room heat losses <small class="fp-muted">for sizing emitters</small></td><td class="num">{{ fmt(calc.house.heatloss) }} W</td></tr>
          </table>
        </template>

        <h4>Heat pump</h4>
        <div class="fp-grid2">
          <div class="fp-field">
            <label>Mean water temperature</label>
            <div class="fp-unit"><input type="number" step="0.5" v-model.number="plan.heating_MWT" @change="commit"><span>°C</span></div>
          </div>
          <div class="fp-field">
            <label>Flow rate</label>
            <div class="fp-unit"><input type="number" step="0.5" v-model.number="plan.heatpump_flow_rate" @change="commit"><span>L/min</span></div>
          </div>
          <div class="fp-field">
            <label>Vaillant aroTHERM plus</label>
            <select v-model="plan.heatpump_size" @change="commit">
              <option value="auto">Auto, {{ calc.house.scop.kw }} kW</option>
              <option v-for="u in arotherm_sizes" :value="u">{{ u }} kW</option>
            </select>
          </div>
          <div class="fp-field">
            <label>Hot water target</label>
            <div class="fp-unit"><input type="number" step="1" v-model.number="plan.hot_water_temperature" @change="commit"><span>°C</span></div>
          </div>
          <div class="fp-field">
            <label>Hot water demand</label>
            <div class="fp-unit"><input type="number" step="100" min="0" v-model.number="plan.hot_water_kwh" :placeholder="calc.house.scop.water_estimated ? Math.round(calc.house.scop.water_kwh) : ''" @change="commit"><span>kWh/yr</span></div>
          </div>
        </div>
        <template v-if="has_radiators">
          <table class="fp-table">
            <tr><td>Emitter output at MWT</td><td class="num">{{ fmt(calc.house.total_heat_output) }} W</td></tr>
            <tr><td>Flow temperature</td><td class="num">{{ fmt(calc.heatpump_flow_temperature,1) }} °C</td></tr>
          </table>
          <table class="fp-table" style="margin-top:10px">
            <tr><th>Annual performance</th><th class="num">Heat kWh</th><th class="num">SCOP</th><th class="num">Elec kWh</th></tr>
            <tr><td>Space heating</td><td class="num">{{ fmt(calc.house.scop.space_kwh) }}</td><td class="num">{{ calc.house.scop.space_scop===null ? '-' : fmt(calc.house.scop.space_scop,2) }}</td><td class="num">{{ calc.house.scop.space_elec===null ? '-' : fmt(calc.house.scop.space_elec) }}</td></tr>
            <tr><td>Hot water</td><td class="num">{{ fmt(calc.house.scop.water_kwh) }}</td><td class="num">{{ calc.house.scop.water_scop===null ? '-' : fmt(calc.house.scop.water_scop,2) }}</td><td class="num">{{ calc.house.scop.water_elec===null ? '-' : fmt(calc.house.scop.water_elec) }}</td></tr>
            <tr><td><b>Combined (SPF)</b></td><td class="num"><b>{{ fmt(calc.house.scop.space_kwh+calc.house.scop.water_kwh) }}</b></td><td class="num"><b>{{ calc.house.scop.spf===null ? '-' : fmt(calc.house.scop.spf,2) }}</b></td><td class="num"><b>{{ calc.house.scop.elec_kwh===null ? '-' : fmt(calc.house.scop.elec_kwh) }}</b></td></tr>
          </table>
          <p class="fp-warn" v-if="calc.house.scop.undersized">The {{ calc.house.scop.kw }} kW unit is smaller than the building heat loss.</p>
          <p class="fp-warn" v-if="calc.house.scop.space_scop===null || calc.house.scop.water_scop===null">No SCOP is declared above 55°C flow (a 50°C hot water target).</p>
          <p class="fp-muted">Vaillant's SCOP as declared to MCS (average climate), at the flow temperature for space heating and the hot water target + 5 K. Blank hot water demand is estimated from floor area.</p>
        </template>
        <p class="fp-muted" v-else>Add radiators or underfloor heating to rooms to see emitter output and heat pump performance.</p>

        <template v-if="has_radiators">
          <h4>Similar systems <small class="fp-muted">on heatpumpmonitor.org</small></h4>
          <p class="fp-muted">Monitored systems measured to need about the same heat and flow temperature at design conditions as this design. MID metered with at least 330 days of data, air source, all pumps metered, no cooling.</p>
          <div class="fp-similar-tools">
            <button @click="find_similar" :disabled="similar.loading">{{ similar.loading ? 'Searching…' : (similar.result ? 'Search again' : 'Find similar systems') }}</button>
            <label><input type="checkbox" v-model="similar.arotherm" @change="similar.result && find_similar()"> aroTHERM plus only</label>
          </div>
          <p class="fp-warn" v-if="similar.error">{{ similar.error }}</p>
          <template v-if="similar.result">
            <p class="fp-warn" v-if="similar.key!=similar_key">The design has changed since this search.</p>
            <table class="fp-table fp-similar">
              <tr><th v-for="c in similar_columns" :key="c.key" :class="{num: c.key!='name' && c.key!='match'}" :aria-sort="similar.sort==c.key ? (similar.desc ? 'descending' : 'ascending') : 'none'"><button @click="sort_similar(c)" :title="c.title" :class="{active: similar.sort==c.key}">{{ c.label }}<span class="fp-sort">{{ similar.sort==c.key ? (similar.desc ? '▼' : '▲') : '' }}</span><template v-if="c.unit"><br>{{ c.unit }}</template></button></th></tr>
              <tr class="fp-similar-design">
                <td></td>
                <td>This design <small class="fp-muted">SCOP estimate</small></td>
                <td class="num">{{ fmt(similar.result.target.heat_kw,1) }}</td>
                <td class="num">{{ fmt(similar.result.target.flowT,1) }}</td>
                <td class="num">{{ similar.result.target.emitter_kw50 ? fmt(similar.result.target.emitter_kw50,1) : '-' }}</td>
                <td class="num">{{ fmt(similar.result.target.space_kwh) }}</td>
                <td class="num"><b>{{ similar.spf===null ? '-' : fmt(similar.spf,2) }}</b></td>
              </tr>
              <tr v-for="s in similar_sorted" :key="s.id">
                <td class="fp-muted">{{ s.match }}</td>
                <td><a :href="'https://heatpumpmonitor.org/system/view?id='+s.id" target="_blank" rel="noopener">{{ s.make }} {{ s.model }}{{ s.hp_kw ? ' '+s.hp_kw+' kW' : '' }}</a><br><small class="fp-muted">{{ s.location }}<template v-if="s.floor_area"> · {{ fmt(s.floor_area) }} m²</template></small></td>
                <td class="num">{{ fmt(s.heat_kw,1) }}</td>
                <td class="num">{{ fmt(s.flowT,1) }}</td>
                <td class="num">{{ s.emitter_kw50 ? fmt(s.emitter_kw50,1) : '-' }}</td>
                <td class="num">{{ s.space_kwh ? fmt(s.space_kwh) : '-' }}</td>
                <td class="num"><b>{{ fmt(s.spf,2) }}</b></td>
              </tr>
              <tr><td></td><td colspan="5">Median of these {{ similar.result.systems.length }}</td><td class="num"><b>{{ fmt(similar.result.median_spf,2) }}</b></td></tr>
            </table>
            <p class="fp-muted">Click a heading to sort. # is how close the match is, 1 the closest, from {{ similar.result.count }} systems. The figures in the columns are measured, from the Measurements card and the last 365 days. Heat pump size and floor area, also used in the match, are from the system form. Measured heat demand is usually below the calculated heat loss, a median of 0.8 times the figure on the form, so the finished system may need a lower flow temperature than the design.</p>
          </template>
        </template>
      </div>
    </aside>
  </div>

  <datalist id="fp-room-names">
    <option>Living room</option><option>Kitchen</option><option>Dining room</option><option>Hall</option>
    <option>Landing</option><option>Bedroom 1</option><option>Bedroom 2</option><option>Bedroom 3</option>
    <option>Bathroom</option><option>En-suite</option><option>WC</option><option>Study</option><option>Utility</option>
  </datalist>
</div>
</script>

<script type="text/x-template" id="flow-uplift-template">
  <div :class="['fp-uplift', uplift===null || uplift>0.05 ? 'fp-uplift-on' : '']">
    <div class="fp-uplift-head"><span>Flow temperature uplift for the room heat losses</span><b>{{ uplift===null ? 'not possible' : '+'+uplift.toFixed(1)+' °C' }}</b></div>
    <p v-if="uplift===null">{{ name(flow.rooms[0].id) }} cannot reach its own heat loss at any flow temperature up to 90°C.</p>
    <p v-else-if="uplift>0.05">A flow temperature of {{ temp(flow.room) }}°C covers every room's own highest heat loss. {{ name(flow.rooms[0].id) }} sets it<template v-if="flow.rooms.length>1">, the next room needs {{ temp(flow.rooms[1].room) }}°C</template>. The zone heat losses need {{ temp(flow.zone) }}°C.</p>
    <p v-else>The design flow temperature already covers every room's own highest heat loss. The zone heat losses need {{ temp(flow.zone) }}°C.</p>
    <details>
      <summary>Flow temperature needed by room</summary>
      <table class="fp-table">
        <tr><th>Room</th><th class="num">Zone W</th><th class="num">Zone °C</th><th class="num">Room W</th><th class="num">Room °C</th></tr>
        <tr v-for="r in flow.rooms" :key="r.id"><td>{{ name(r.id) }}</td><td class="num">{{ Math.round(r.zone_heat) }}</td><td class="num">{{ temp(r.zone) }}</td><td class="num">{{ Math.round(r.room_heat) }}</td><td class="num"><b>{{ temp(r.room) }}</b></td></tr>
      </table>
    </details>
  </div>
</script>
<script type="text/javascript" src="heatlossjs/calc.js?v=<?php echo $v; ?>"></script>
<script type="text/javascript" src="floorplan/floorplan_model.js?v=<?php echo $v; ?>"></script>
<script type="text/javascript" src="floorplan/similar_systems.js?v=<?php echo $v; ?>"></script>
<script type="text/javascript" src="floorplan/auto_sizer.js?v=<?php echo $v; ?>"></script>
<script type="text/javascript" src="floorplan/floorplan.js?v=<?php echo $v; ?>"></script>
</body>
</html>
