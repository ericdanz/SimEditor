# SimEditor

Interactive 3D scene viewer and editor backed by **Blender** and served from **macOS** or **Linux** over local HTTPS to **Meta Quest 3** (and later **Apple Vision Pro**) via **WebXR**.

## Roadmap

1. **Stage 1 — Headset Scene Viewer (Done):** Blender `.blend` → `.glb` export pipeline, local HTTPS dev server (macOS & Linux) with live scene hot-reload, desktop preview, and Meta Quest 3 WebXR (`Enter VR` + `Enter Passthrough`, 6DOF walking + thumbstick locomotion).
2. **Stage 2 — Pointing, Gaze & Spatial Notes (Done):** Raycast object selection (hand pinch, controller trigger, gaze, desktop click), floating 3D comment bubbles anchored to Blender objects, deduplicated per object, persisted locally on the host.
3. **Stage 3 — Local Voice Dictation (Done):** Headset mic capture with automatic silence detection + local `whisper-cpp` transcription (~0.3 s on Apple Silicon / Linux GPU or CPU).
4. **Stage 4 — Live Astra Editing, Resolve & Undo (Done):** Dictated comments are sent via `amp -x --model openai/gpt-6-astra` to generate Blender `bpy` edits applied to `scenes/active.blend`, hot-reloading the live scene in Quest 3 with tappable 3D **`✓ Resolve`** and **`↩ Undo`** pills backed by `.history/` `.blend` snapshots.
5. **Stage 5 — Apple Vision Pro Support:** Tune Safari WebXR transient-pointer (gaze + pinch) and optional USDZ export.

## Quick Start

```bash
# 1. Install dependencies (re-run whenever switching between macOS and Linux)
npm install

# 2. (Optional) Set up local voice dictation via whisper-cpp + ffmpeg
# macOS:
brew install whisper-cpp ffmpeg
# Ubuntu/Debian Linux:
# sudo apt install ffmpeg   # and install whisper-cli from whisper.cpp (or set WHISPER_BIN)
npm run whisper:setup

# 3. Generate the starter Blender scene (scenes/starter.blend -> public/scenes/active.glb)
# Requires Blender installed (or set BLENDER_BIN=/path/to/blender)
npm run scene:starter

# 4. Start the local HTTPS server for Meta Quest 3 & desktop preview
npm run dev
```

### Linux Server Notes
- **Dependencies:** If you copied this repo from a Mac, run `rm -rf node_modules && npm install` so Vite's native binaries (`esbuild`, `rollup`) match Linux.
- **Blender:** Install Blender (e.g. from blender.org, snap, or apt) or set `BLENDER_BIN=/path/to/blender`. Headless `--background` mode works without a display server.
- **Firewall:** Allow TCP port `5173` (or your custom `SIMEDITOR_PORT`), e.g. `sudo ufw allow 5173/tcp`.
- **HTTPS Certificates:** `npm run dev` automatically detects the host's LAN/Tailscale IPv4 addresses and hostname and regenerates `.certs/` when they change. To include additional hostnames or IPs (e.g. a custom DNS name), set `SIMEDITOR_CERT_HOSTS="myserver.example.com,10.0.0.5"`.
- **Environment Overrides:** `SIMEDITOR_PORT` (default `5173`), `BLENDER_BIN`, `AMP_BIN`, `WHISPER_BIN`, `FFMPEG_BIN`, `WHISPER_MODEL_PATH`, `SIMEDITOR_CERT_HOSTS`.

## Viewing on Meta Quest 3

### Option A: Over Wi-Fi / LAN / Tailscale (Recommended)
1. Make sure your host (Mac or Linux server) and Meta Quest 3 can reach each other on the same network (or Tailscale).
2. Run `npm run dev` — it prints your server's HTTPS URLs, e.g. `https://192.168.1.42:5173`.
3. Open that URL in the **Meta Quest Browser**.
4. Tap **Advanced → Proceed** once to accept the local self-signed dev certificate (required by WebXR on LAN IPs).
5. Tap **Enter VR** (or **Enter Passthrough** to place the scene in your physical room).

### Option B: Over USB-C (`adb reverse`)
If your Quest 3 is plugged into your host via USB-C with Developer Mode enabled:
```bash
adb reverse tcp:5173 tcp:5173
```
Then open `https://localhost:5173` in the Meta Quest Browser.

### Quest 3 Controls
- **Walk physically:** 6DOF room-scale tracking (`local-floor`).
- **Left thumbstick:** Smooth walking in the direction you are looking.
- **Right thumbstick (left/right):** 30° snap turn.
- **Pinch thumb + index finger (hand tracking):** Places a 3D comment bubble on the pointed object.
- **Controller trigger:** Places a 3D comment bubble on the pointed object.
- **A / X button:** Gaze-mark — places a comment bubble on whatever object you are looking directly at.
- **B / Y button:** Undo the most recent comment bubble.
- **Desktop preview:** Click any object to mark it, press `M` to gaze-mark, or open the **Notes** panel to edit/delete notes live (synced with your headset and saved to `scenes/notes.json`).

## Loading Your Own Blender Scene

Export any `.blend` file into the live viewer (connected headsets hot-reload automatically without leaving VR):

```bash
npm run scene:export -- /path/to/your_scene.blend
```

To include Blender lights from the `.blend` file:

```bash
npm run scene:export -- /path/to/your_scene.blend --include-lights
```

> **Tip:** `npm run dev` automatically regenerates `.certs/` when your host IP/hostname changes, or you can force it anytime with `npm run cert:regen`.

## Project Structure

```
├── blender/
│   ├── create_starter_scene.py  # Generates scenes/starter.blend & active.glb
│   └── export_glb.py            # Exports any .blend file to GLB with custom props
├── public/scenes/
│   └── active.glb               # Active WebXR scene served to headsets
├── scenes/
│   └── starter.blend            # Starter Blender source scene
├── scripts/
│   ├── ensure-cert.mjs          # Generates local HTTPS cert via openssl
│   ├── platform-utils.mjs       # Cross-platform macOS/Linux binary & network helpers
│   └── run-blender.mjs          # Locates and runs local Blender CLI
└── src/
    ├── main.ts                  # Renderer, lighting, WebXR VR/AR session, HMR reload
    ├── sceneLoader.ts           # GLTFLoader + live hot-swap & memory cleanup
    ├── xrLocomotion.ts          # XR player rig, controller rays, thumbstick locomotion
    └── desktopControls.ts       # Desktop OrbitControls + WASD preview fallback
```
