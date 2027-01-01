# WebGL 3D Stage Example (`ai.mezon.webgl-stage`)

Self-contained `"ui_mode": "webview"` Channel App demonstrating a sandboxed 3D WebGL 1.0 scene packaged as a `.mza` bundle and presented in a dedicated `"stage"` container (with automatic 3D-projected Canvas2D fallback if WebGL is unavailable).

## Manifest Configuration (`mezon.app.json`)
- `"ui_mode": "webview"` — isolates the HTML5/WebGL bundle outside the inline chat `retained` WAMR runtime.
- `"entry": "index.html"` — single-file HTML/CSS/JS entry (zero external network fetches, compatible with `sandbox="allow-scripts"` and `Content-Security-Policy: sandbox allow-scripts`).
- `"webview"`:
  - `"presentation": "stage"` (only `"stage"` or `"modal"` is permitted; inline chat mounting is forbidden)
  - `"webgl": true`
  - `"webgpu": false`
  - `"preferred_aspect_ratio": "16:9"`

## Features Demonstrated
- **Interactive WebGL 1.0 Shaders:** Custom GLSL vertex/fragment shaders with per-face normals, directional + ambient + specular + rim lighting, depth testing, and backface culling.
- **Mesh Switching:** Toggle between **Cube** and **Octahedron**.
- **Camera Controls:** Auto-rotation, pointer drag-to-orbit, mouse-wheel zoom, **Pause / Resume**, and **Reset View**.
- **Canvas2D 3D Fallback:** Falls back automatically to software 3D triangle projection if WebGL context creation fails.

## Commands (from repo root)

```bash
capp doctor examples/webgl-stage
capp build examples/webgl-stage
capp verify examples/webgl-stage/dist/ai.mezon.webgl-stage.mza --allow-unsigned
capp emu examples/webgl-stage --port 4310
# or launch directly from the packaged .mza bundle:
capp emu examples/webgl-stage/dist/ai.mezon.webgl-stage.mza --port 4310
```
