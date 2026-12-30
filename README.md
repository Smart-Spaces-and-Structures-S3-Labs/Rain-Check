# Rain Check

Where does the rain go on a building or a bridge, and what stays wet? Open a model or a scan, choose the rain and the
wind, and Rain Check follows the water down roofs, walls, sills and decks. It lists the places that stay wet, with the
names of the parts. Then try a fix, such as a gutter, an outlet, a drip edge or a new fall, and compare.

It runs in the browser. Files are read on your own computer and are not uploaded.

## Run it

Needs Node.js 22.23.4 or later.

```sh
npm ci
npm run dev      # http://localhost:4321
npm run verify   # format, types, tests and build
```

The page starts with a made-up house that has common mistakes, and offers three real examples. It opens IFC, OBJ, STL,
GLB and PLY models, and LAS, LAZ and PLY scans.

## How it works

1. **The ground.** What lies below it is cut away. It is the terrain in the file, or else 0.15 m below the ground floor,
   which is told by the names and heights of the storeys. The visitor can set another height.
2. **Rain with wind.** Drops of different sizes fall at different speeds, so wind drives the small ones further. A storm
   is a set of slanted rays, each with its share of the water. Every tile of surface looks for them from four places, so
   one that is partly covered gets a part of the rain.
3. **The way down.** A drop starts on every tile and follows the model's own faces, not a grid: down the slope, along an
   upstand, over an edge, back under a steep underside, or through the air to whatever is below.
4. **Hollows.** Where a drop has no way down, the ground around it is filled up until the water finds its lowest way out.
   That gives the depth and the litres. A level face is listed too, because it has no fall.
5. **Scans.** The points become a surface of squares, laid twice, half a square apart. A hollow counts if it is deeper
   than the noise around it, if the points show most of it and of its edge, and if both surfaces have it.
6. **Fixes.** A fix is a real part, fitted to the edge or the floor in question and added to the model. Then the whole
   check runs again, so a fix can also cause something new.

The rules, their numbers and their sources are on the page, and in `src/data/rain-check.ts`.

| Folder               | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/rain-check` | what a file holds (`input`, `ground`), what is outside (`world`, `sky`, `tiles`), rain (`rain`), the way of the water (`water`, `faces`, `paths`, `spread`), standing water (`pools`, `cells`), scans (`levels`, `tops`, `relief`, `skin`, `dips`, `sheet`), what to look at (`places`, `results`), fixes (`fixes`, `edges`), weather records (`place`, `records`, `zarr`), all steps in one (`analyse`), its worker, 3D view (`scene`, `draw`), wording (`tell`) and controls (`tool`, `fix-panel`, `weather-panel`) |
| `src/lib/spatial`    | file readers, 3D view and exports, with its own README. It is edited in [Passage](https://github.com/Smart-Spaces-and-Structures-S3-Labs/Passage)                                                                                                                                                                                                                                                                                                                                                                     |
| `src/components`     | the tool's controls and layout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/data`           | the page's words, assumptions and sources, and the examples with their credits                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `public`             | the real examples, the list of towns and the notices                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `test`               | cases with a known answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

`src/pages/index.astro` and `src/styles/global.css` are a plain page to work on the tool. The page on
<https://s3spatial.com> is in the website's own repository.

## Weather records

Rain and wind can be set by hand, or taken from the hourly records of the place where the building stands. They come from
[NASA POWER](https://power.larc.nasa.gov/) (CC BY 4.0), and only after a press of a button. The browser reads them
straight from the public archive on Amazon S3. The request names an area about 300 km across, never the place or the
model. The records are averages over cells of about 50 km, so they suit a whole year, not a cloudburst.

Towns are found in a list that comes with the page, made from [GeoNames](https://www.geonames.org/) (CC BY 4.0).

## Limits

It follows water over surfaces. It doesn't find leaks inside a wall, doesn't predict damp, doesn't size gutters and
checks no standard. It doesn't know how the wind bends around a building. It believes the model: a sill, a fall or an
outlet that nobody drew is missing here too. Of a scan, only the top counts. Nobody has compared an answer with a real
building in the rain yet. The page lists the rest.

The method is not new: water that flows over shapes has been simulated since
[1996](https://graphics.cs.yale.edu/sites/default/files/dorsey_flow.pdf), and a
[Revit add-in](https://github.com/richacquah1/RevitWindDrivenRain) maps wind-driven rain on facades.

## Examples

| Example                                   | Published by                                                                                                                                      | Licence   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| DigitalHub, Aachen                        | [RWTH Aachen University, E3D](https://github.com/RWTH-E3D/DigitalHub)                                                                             | MIT       |
| Truss of the Chesapeake Bay Bridge-Tunnel | [buildingSMART Community Projects](https://github.com/buildingsmart-community/Community-Sample-Test-Files), map data © OpenStreetMap contributors | MIT       |
| Road bridge (laser scan)                  | [SemanticBridge](https://zenodo.org/records/18738225), Kellner et al.                                                                             | CC BY 4.0 |

What we changed in them is in [licences.txt](public/licences.txt). Keep that file with them.

## Serving it

The workers use WebAssembly to read IFC and LAZ files. If your site sets a Content-Security-Policy, serve
`/_astro/worker/*` with `script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'`. For the weather records, the page
itself needs `connect-src 'self' https://nasa-power.s3.amazonaws.com`.

## Licence

[MIT](LICENSE), © 2026 Smart Spaces and Structures Labs (S3 Labs). The S3 Labs name and logo are not part of the licence.
The libraries, the example files, the list of towns and the weather records keep their own licences: see
[licences.txt](public/licences.txt).
