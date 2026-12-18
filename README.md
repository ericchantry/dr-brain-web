# The Island of Dr. Brain — browser version

Runs the original 1992 DOS release (SIERRA.EXE and its data files, unmodified)
in the browser through [js-dos](https://js-dos.com) (DOSBox compiled to
WebAssembly). Each 320x200 frame is upscaled with an xBR edge-smoothing shader
and shown at the original 4:3 display shape.

- **Graphics:** "Smooth (xBR upscale)" or "Original pixels", switchable live.
- **Sound:** AdLib music + Sound Blaster effects, as the game was configured.
- **Saves:** stored automatically in the player's browser (IndexedDB), every
  minute and whenever the tab is hidden or closed.
- **Copy protection:** unchanged from the original. The game asks for map
  coordinates from page 5 of the printed *EncycloAlmanacTionaryOgraphy*.

## Files

| Path | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | The page, renderer, input, audio and saves |
| `game/drbrain.zip` | Original game files + `.jsdos/dosbox.conf` |
| `tools/build_bundle.py` | Rebuilds `game/drbrain.zip` from a game folder |
| `render.yaml` | Render Blueprint (static site, no build step) |

js-dos 8.5.4 loads from the jsDelivr CDN, so nothing needs installing or building.

## Run locally

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Then open http://127.0.0.1:8765. Opening `index.html` straight from disk will not
work; the page has to be served over HTTP.

## Deploy on Render

1. Put this folder in a GitHub (or GitLab) repository. Keep the repository **private**:
   it contains the commercial game data.
2. In Render: **New → Blueprint**, pick the repository. Render reads `render.yaml`
   and creates a static site named `island-of-dr-brain`.
   (Or **New → Static Site**: build command empty, publish directory `.`.)
3. Every push to the repository's default branch redeploys.

## Rebuild the game bundle

```powershell
python tools/build_bundle.py "C:\Users\ericc\Downloads\the-island-of-dr-brain"
```

DOSBox settings (CPU speed, sound card) are in `DOSBOX_CONF` in that script.
`cycles=25000` is roughly a fast 386 / slow 486. Raise it if animations feel slow.
