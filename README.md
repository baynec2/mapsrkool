# mapsrkool

**[Open mapsrkool in your browser →](https://baynec2.github.io/mapsrkool/)** No install needed.

**Turn any place in the world into a layered, laser-cut wooden street map with ready-to-cut files for an Epilog Fusion Pro, or into a multi-colour 3D-printed city model.**

Frame a location on the map, choose a size, shape and number of layers, and mapsrkool produces one true-size cut file per board, plus a step-by-step instruction sheet for the Epilog Software Suite.

![mapsrkool app showing a street-lattice preview of San Francisco](docs/app-preview.png)

<p>
  <img src="docs/example-circle.png" width="49%" alt="Round street-lattice map with a curved title">
  <img src="docs/example-depth.png" width="49%" alt="San Francisco Bay with water-depth layers">
</p>

## Features

- **Any location.** Search for a place (or type `lat, lon`), then pan and zoom. Whatever is inside the frame becomes the map.
- **Size and shape.** Inch or mm presets or a custom size; rectangle, circle or hexagon; a solid border; and a check against your laser bed (Fusion Pro 24/32/36/48).
- **Three styles:**
  - **Street lattice** (default): the streets are the wood, cut as one connected piece that sits on a painted backer board. Major roads can be raised a layer higher than local streets.
  - **Layered blocks**: city blocks are the pieces, and streets and water are cut away to reveal lower layers.
  - **Topographic**: the land is the wood. Each layer is the ground above one height, so hills and mountains rise board by board (up to 12 layers). Choose where the heights are split (equal areas, equal steps or your own elevations), how much to smooth the contours, and optional finer contour lines scored between the cut edges. Water sits below the lowest land, flat or in depth bands, and streets are engraved on whichever layer they cross.
- **Any number of layers (1–8).** For each feature (water, parks, major, local and service roads, paths, rail, buildings), choose which layer it sits on, or have it engraved or outlined with a light score line.
- **Per-layer materials.** Choose birch, maple, cherry, walnut, or a painted colour for each layer, or a preset scheme such as *Birch on walnut* or *Walnut on white*. The preview shows it, and the instructions include a shopping list.
- **Interactive 3D view.** Orbit and zoom around the finished piece in its real woods, with real layer heights and shadows. *Explode layers* pulls them apart to show how they stack, and *Save image* exports a PNG. The ZIP also includes `model.glb`, a real-size 3D model anyone can open in a 3D viewer.
- **3D print mode.** Switch the header to *3D print* to make a printable model instead: real terrain (with adjustable hill height), every building at its OpenStreetMap height, and raised roads, water, parks, rail, title and icons. You get a multi-colour **3MF** with one part per feature (ready for an AMS/MMU in Bambu Studio, OrcaSlicer or PrusaSlicer), a single-colour STL, and separate STLs. Every part is a watertight mesh, and parts never overlap, so each colour stays clean.
- **3D-printed colour backer (lattice style).** Tick *3D-print the backer* to print layer 1 in colour on an AMS instead of cutting it: land, water, parks, buildings, title and icons each get their own filament and show through the gaps between the wooden streets. The city blocks stand slightly proud so the lattice drops into place, water can sink below the streets (flat, or following the real sea floor), and a plate bigger than your bed is split into tiles along seams that run under the wood. You get one multi-part 3MF per tile, STLs, and a tile layout sheet. Already cut the wood? *Make a base for wood you've already cut* reads the ZIP it came from and fits a new base to those exact cut files.
- **Water depth charts.** Depth turns seas *and lakes* into stepped depth bands (layered blocks and topographic styles, and the printed backer). Depth is measured from each lake's own surface. Surveyed depth comes from NOAA (the Great Lakes, US coasts and the lakes along them, and ocean data worldwide). For the many lakes nobody has surveyed, the bottom is estimated from the shoreline, deepest farthest from shore, down to the lake's maximum depth from Wikidata (or a depth you type). The app lists which source each lake used.
- **Title on the border.** The place name and coordinates, engraved or cut out; curved along the rim on circles.
- **Icons.** Drop hearts, stars, pins, houses and more at specific spots: solid, cut in, or engraved.
- **Cut-friendly geometry.** A minimum strip width, removal of slivers and loose fragments, and optional score lines that show where each piece is glued.
- **Ready-to-cut output.** A ZIP containing:
  - `00_START_HERE.html`: cutting and assembly instructions written for that specific map
  - `pdf/Layer-N-of-M_*.pdf` and `svg/…`: one true-size file per board
  - `by-operation/…_1-engrave.svg`, `_2-score.svg`, `_3-cut.svg`: each board split into one file per laser operation, for Inkscape + the Epilog print driver (which engraves everything in a raster job)
  - an all-layers-on-one-sheet file, when everything fits on your bed
  - `model.glb`: a real-size 3D model (open it at [3dviewer.net](https://3dviewer.net), in Windows 3D Viewer or Blender)
  - `preview.svg` and `settings.json`

## Run it locally

You can also run it on your own computer. There's no build step, no install and no API keys. You need Python 3 (preinstalled on macOS) and an internet connection.

```bash
git clone https://github.com/baynec2/mapsrkool.git
cd mapsrkool
./start.command                 # opens http://localhost:8765
# or: python3 -m http.server 8765  and open http://localhost:8765
```

On macOS you can also double-click `start.command` in Finder.

## Making a map

1. **Find a place.** Search, or pan and zoom until your area is inside the frame.
2. **Size & shape.** Pick the finished size, shape and border width.
3. **Style & layers.** Choose the style, the number of layers, the board thickness and the bottom-layer finish. Then decide how each map feature is treated.
4. *(Optional)* Adjust the **title** text, and **add icons** by clicking *Add icon* and then the map.
5. **Build preview.** Check the assembled stack, and click each layer to see its laser file.
6. **Download** the ZIP and open `00_START_HERE.html`.

### Laser colour key

The files use Epilog's split-by-colour convention:

| In the file | Epilog process | Purpose |
|---|---|---|
| Red hairline (`#FF0000`) | Vector, full power | Cut through |
| Blue hairline (`#0000FF`) | Vector, low power | Score lines: glue guides, water and park outlines |
| Black fill | Raster engrave | Engraved areas and text |

In the Epilog Software Suite: **Import** the PDF at 100%, set **Split by: Color**, and order the processes Engrave → Blue → Red. Start from Epilog's material presets and do a test cut first.

## How it works

| File | Role |
|---|---|
| `js/osm.js` | Builds the Overpass query, downloads OpenStreetMap data (with mirror fallback and retry), and projects Web Mercator to millimetres |
| `js/geom.js` | Clipper wrappers (booleans, offsets, connected pieces), polyline clipping, coastline-to-sea polygons |
| `js/build.js` | The layer models (see below) |
| `js/bathy.js` | Elevation (terrain tiles, NOAA) → grids → water depth below each lake's surface (surveyed or estimated from the shoreline) → smoothed marching-squares contours, for depth bands and topographic layers |
| `js/text.js` | Title layout: opentype.js glyph outlines, straight or curved along the rim |
| `js/icons.js` | Icon shapes |
| `js/render3d.js` | three.js 3D preview (extruded layers, wood textures, explode view) and GLB export |
| `js/print.js` | 3D-print model: terrain base, draped feature parts, buildings, STL/3MF writers |
| `js/printbase.js` | Printed colour backer for the lattice: seat/blocks/water heights, colour regions, tiling along hidden seams |
| `js/export.js` | PDF and SVG writers, stacked preview, instruction sheet, ZIP |
| `js/app.js` | User interface (Leaflet map, controls, live frame overlay) |

The two layer models are:
- **Blocks:** `board[k] = shape − features with depth < k`
- **Lattice:** `board[k] = rim ∪ features raised to ≥ k`
- **Topographic:** the blocks model, where the land below each contour level is one more feature cut away

Either way, every layer's pieces sit fully on the layer below.

Everything runs in the browser. Settings, icons and the title are saved in `localStorage`.

## Data sources and limits

- **Streets, water, parks and buildings:** [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, via the public Overpass API. These servers are free and sometimes busy; the app retries and falls back to mirrors. Very large areas (more than about 100 km²) may be slow or rejected.
- **Land elevation:** the public [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (SRTM, USGS 3DEP, GMTED and others).
- **Water depth:** [NOAA NCEI's DEM Global Mosaic](https://www.ncei.noaa.gov/products/coastal-elevation-models) (Great Lakes bathymetry, 1/9 arc-second CUDEM coastal models that include many US lakes, and GEBCO/ETOPO oceans), falling back to the terrain tiles if NOAA is unavailable.
- **Lake maximum depths:** [Wikidata](https://www.wikidata.org) (“vertical depth”, P4511), matched through each lake's OSM `wikidata` tag, or the lake's OSM `depth` tag. Unsurveyed lakes are shaped from their shoreline in the spirit of [GLOBathy](https://www.nature.com/articles/s41597-022-01132-9): good-looking, but an estimate, not a survey.
- **Place search:** [Nominatim](https://nominatim.org).
- **Base map:** OpenStreetMap standard tiles. Please follow the [tile usage policy](https://operations.osmfoundation.org/policies/tiles/), which allows light personal use.

Please credit "© OpenStreetMap contributors" on anything you sell or share. The instruction sheet in each ZIP includes this line.

## License

mapsrkool is released under the [MIT License](LICENSE). The bundled libraries and fonts keep their own licences; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
