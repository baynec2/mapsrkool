# Third-party notices

mapsrkool bundles the following software and fonts in `vendor/`. Each keeps its own licence.

| Component | Version | Licence | Licence text |
|---|---|---|---|
| [Leaflet](https://leafletjs.com) | 1.9.4 | BSD 2-Clause | `vendor/licenses/Leaflet-LICENSE.txt` |
| [Clipper (JavaScript port)](http://www.angusj.com/delphi/clipper.php) by Angus Johnson | 6.4.2 | Boost Software License 1.0 | header of `vendor/clipper.js` |
| [JSZip](https://stuk.github.io/jszip/) | 3.10.1 | MIT (dual MIT/GPLv3) | `vendor/licenses/JSZip-LICENSE.md` |
| [three.js](https://threejs.org) (core, OrbitControls, GLTFExporter) | r147 | MIT | `vendor/licenses/three.js-LICENSE.txt` |
| [opentype.js](https://opentype.js.org) | 1.3.4 | MIT | `vendor/licenses/opentype.js-LICENSE.txt` |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase | 2.0.4 | MIT | header of `vendor/qrcode.js` |
| [Oswald](https://github.com/googlefonts/OswaldFont) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-Oswald.txt` |
| [Montserrat](https://github.com/JulietaUla/Montserrat) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-Montserrat.txt` |
| [Playfair Display](https://github.com/clauseggers/Playfair) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-PlayfairDisplay.txt` |
| [Bebas Neue](https://github.com/dharmatype/Bebas-Neue) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-BebasNeue.txt` |
| [Cinzel](https://github.com/NDISCOVER/Cinzel) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-Cinzel.txt` |
| [Libre Baskerville](https://github.com/impallari/Libre-Baskerville) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-LibreBaskerville.txt` |
| [Alfa Slab One](https://github.com/jmsole/alfa-slab) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-AlfaSlabOne.txt` |
| [Pacifico](https://github.com/googlefonts/Pacifico) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-Pacifico.txt` |
| [Space Mono](https://github.com/googlefonts/spacemono) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-SpaceMono.txt` |
| [Big Shoulders Stencil](https://github.com/xotypeco/big_shoulders) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-BigShouldersStencil.txt` |
| [Saira Stencil One](https://github.com/Omnibus-Type/Saira) font | via @fontsource | SIL Open Font License 1.1 | `vendor/fonts/OFL-SairaStencilOne.txt` |

The fonts are embedded (base64 WOFF) in `vendor/fonts/fonts.js`.

## Icons found by search

Icon search uses the [Iconify](https://iconify.design) API (`api.iconify.design`) at runtime and only offers these solid icon sets: [Material Design Icons](https://pictogrammers.com/library/mdi/) (Apache License 2.0), [Material Symbols](https://fonts.google.com/icons) by Google (Apache License 2.0) and [Phosphor Icons](https://phosphoricons.com) (MIT). The shape of an icon you pick is saved with your design.

## Data

The map data downloaded at runtime is © OpenStreetMap contributors and available under the Open Database License (ODbL). The elevation and depth data comes from the AWS Terrain Tiles open dataset (see its sources: https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
