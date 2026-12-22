# Dry Earth globe

A 3D globe of the Earth with all water, ice and plants removed: bare sand on a black background, lit by a low sun. Heights are real and not exaggerated, and more detail loads as you zoom in.

**See it here: <https://sup3rn0v.github.io/dry-earth-globe/>**

Drag to turn, scroll or pinch to zoom. "Country outlines" shows or hides borders and coasts in blue, and "Reset view" returns to the opening view over Europe.

## Sources

- Heights: [NOAA ETOPO 2022](https://www.ncei.noaa.gov/products/etopo-global-relief-model), bedrock version (land, seabed, and the rock beneath the ice). They have been resampled and slightly smoothed, by the same amount everywhere.
- Country outlines: [Natural Earth](https://www.naturalearthdata.com/), public domain. Its borders generally show who controls an area in practice.
- 3D drawing: [three.js](https://threejs.org/).

## Running it on your own computer

The page needs a web server, so opening `index.html` directly will not work. From this folder, run `python3 -m http.server` and open <http://localhost:8000/>.
