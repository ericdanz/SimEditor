# SimEditor

Interactive 3D scene viewer and editor backed by **Blender** and served from macOS over local HTTPS to **Meta Quest 3** (and later **Apple Vision Pro**) via **WebXR**.

## Roadmap

1. **Stage 1 — Headset Scene Viewer (Done):** Blender `.blend` → `.glb` export pipeline, local HTTPS Mac dev server with live scene hot-reload, desktop preview, and Meta Quest 3 WebXR (`Enter VR` + `Enter Passthrough`, 6DOF walking + thumbstick locomotion).
2. **Stage 2 — Pointing, Gaze & Spatial Notes (Done):** Raycast object selection (hand pinch, controller trigger, gaze, desktop click), floating 3D comment bubbles anchored to Blender objects, deduplicated per object, persisted locally on the Mac.
3. **Stage 3 — Local Voice Dictation (Done):** Headset mic capture with automatic silence detection + local Apple Silicon `whisper-cpp` transcription (~0.3 s).
4. **Stage 4 — Live Astra Editing, Resolve & Undo (Done):** Dictated comments are sent via `amp -x --model openai/gpt-6-astra` to generate Blender `bpy` edits applied to `scenes/active.blend`, hot-reloading the live scene in Quest 3 with tappable 3D **`✓ Resolve`** and **`↩ Undo`** pills backed by `.history/` `.blend` snapshots.
5. **Stage 5 — Apple Vision Pro Support:** Tune Safari WebXR transient-pointer (gaze + pinch) and optional USDZ export.

## Quick Start (Stage 1)

```bash
# 1. Install dependencies
npm install

# 2. (Optional) Set up local voice dictation on macOS via whisper-cpp
brew install whisper-cpp ffmpeg
npm run whisper:setup

# 3. Generate the starter Blender scene (scenes/starter.blend -> public/scenes/active.glb)
npm run scene:starter

# 4. Start the local HTTPS server for Meta Quest 3 & desktop preview
npm run dev
```

## Viewing on Meta Quest 3

### Option A: Over Wi-Fi (Recommended)
1. Make sure your Mac and Meta Quest 3 are on the same Wi-Fi network.
2. Run `npm run dev` — it prints your Mac's LAN HTTPS URL, e.g. `https://192.168.1.42:5173`.
3. Open that URL in the **Meta Quest Browser**.
4. Tap **Advanced → Proceed** once to accept the local self-signed dev certificate (required by WebXR on LAN IPs).
5. Tap **Enter VR** (or **Enter Passthrough** to place the scene in your physical room).

### Option B: Over USB-C (`adb reverse`)
If your Quest 3 is plugged into your Mac via USB-C with Developer Mode enabled:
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

> **Tip:** If your Mac's Wi-Fi IP address changes later, regenerate the local HTTPS cert with `npm run cert:regen`.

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
│   └── run-blender.mjs          # Locates and runs local Blender CLI
└── src/
    ├── main.ts                  # Renderer, lighting, WebXR VR/AR session, HMR reload
    ├── sceneLoader.ts           # GLTFLoader + live hot-swap & memory cleanup
    ├── xrLocomotion.ts          # XR player rig, controller rays, thumbstick locomotion
    └── desktopControls.ts       # Mac OrbitControls + WASD preview fallback
```
