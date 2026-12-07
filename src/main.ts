import './styles.css';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  type BubbleActionTarget,
  CommentBubbleManager,
  formatObjectName,
} from './commentBubbles';
import { DesktopControls } from './desktopControls';
import { ObjectMarker } from './objectMarker';
import { SceneManager } from './sceneLoader';
import type { SceneNote } from './types';
import { VoiceRecorder } from './voiceRecorder';
import { XRLocomotion } from './xrLocomotion';

const DEFAULT_SCENE_URL = '/scenes/active.glb';
const VR_BACKGROUND_COLOR = new THREE.Color('#131722');

const appRoot = document.getElementById('app')!;
const statusEl = document.getElementById('scene-status')!;
const metaEl = document.getElementById('scene-meta')!;
const autoApplyBtn = document.getElementById('btn-auto-apply') as HTMLButtonElement;
const voiceToggleBtn = document.getElementById('btn-voice-toggle') as HTMLButtonElement;
const enterVrBtn = document.getElementById('btn-enter-vr') as HTMLButtonElement;
const enterArBtn = document.getElementById('btn-enter-ar') as HTMLButtonElement;
const notesToggleBtn = document.getElementById('btn-notes-toggle') as HTMLButtonElement;
const notesPanel = document.getElementById('notes-panel') as HTMLElement;
const notesListEl = document.getElementById('notes-list') as HTMLElement;
const undoSceneBtn = document.getElementById('btn-undo-scene') as HTMLButtonElement;
const clearNotesBtn = document.getElementById('btn-clear-notes') as HTMLButtonElement;

// 1. Renderer configured for crisp PBR + Quest 3 WebXR (VR & Passthrough AR)
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
appRoot.appendChild(renderer.domElement);

// 2. Scene, Studio IBL Environment, and Lighting
const scene = new THREE.Scene();
scene.background = VR_BACKGROUND_COLOR;

const pmrem = new THREE.PMREMGenerator(renderer);
const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTexture;
pmrem.dispose();

const hemiLight = new THREE.HemisphereLight(0xf6f8ff, 0x3b3530, 0.7);
hemiLight.position.set(0, 6, 0);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff5e4, 1.8);
sunLight.position.set(4.5, 7.5, 4.0);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 0.5;
sunLight.shadow.camera.far = 22;
const shadowExtent = 6.5;
sunLight.shadow.camera.left = -shadowExtent;
sunLight.shadow.camera.right = shadowExtent;
sunLight.shadow.camera.top = shadowExtent;
sunLight.shadow.camera.bottom = -shadowExtent;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);

const lampFill = new THREE.PointLight(0xffcf8b, 1.4, 8, 2);
lampFill.position.set(-2.75, 1.72, -2.75);
scene.add(lampFill);

const grid = new THREE.GridHelper(20, 20, 0x2c3445, 0x1d2330);
grid.position.y = -0.002;
let gridEnabled = new URLSearchParams(window.location.search).get('grid') === '1';
grid.visible = gridEnabled;
scene.add(grid);

window.addEventListener('keydown', (event) => {
  if (
    document.activeElement instanceof HTMLInputElement ||
    document.activeElement instanceof HTMLTextAreaElement
  ) {
    return;
  }
  if (event.code === 'KeyG') {
    gridEnabled = !gridEnabled;
    grid.visible = gridEnabled && activeMode !== 'immersive-ar';
  }
});

// 3. Camera, XR Rig, Controls, Scene Loader, Bubbles, Voice, and Astra Editor
const camera = new THREE.PerspectiveCamera(
  65,
  window.innerWidth / window.innerHeight,
  0.05,
  120
);

const sceneManager = new SceneManager(scene);
const commentBubbles = new CommentBubbleManager(scene);

let whisperReady = false;
let voiceEnabled = true;
let editorReady = false;
let autoApplyEnabled = true;
let activeDictationNoteId: string | null = null;

function updateAutoApplyButton(): void {
  if (!editorReady) {
    autoApplyBtn.textContent = 'Astra: Unavailable';
    autoApplyBtn.disabled = true;
    return;
  }
  autoApplyBtn.disabled = false;
  autoApplyBtn.textContent = autoApplyEnabled ? 'Auto-Apply: On' : 'Auto-Apply: Off';
}

function updateVoiceButton(): void {
  voiceToggleBtn.classList.remove('btn-recording', 'btn-transcribing');

  if (!whisperReady) {
    voiceToggleBtn.textContent = 'Voice: Setup Needed';
    voiceToggleBtn.disabled = true;
    return;
  }

  voiceToggleBtn.disabled = false;
  if (voiceRecorder.currentPhase === 'listening') {
    voiceToggleBtn.textContent = 'Listening… (Tap to Stop)';
    voiceToggleBtn.classList.add('btn-recording');
  } else if (voiceRecorder.currentPhase === 'transcribing') {
    voiceToggleBtn.textContent = 'Transcribing…';
    voiceToggleBtn.classList.add('btn-transcribing');
  } else {
    voiceToggleBtn.textContent = voiceEnabled ? 'Voice: On' : 'Voice: Off';
  }
}

const voiceRecorder = new VoiceRecorder({
  onPhaseChange: (phase) => {
    updateVoiceButton();
    if (!activeDictationNoteId) return;
    if (phase === 'listening') {
      commentBubbles.setBubbleVisualState(activeDictationNoteId, 'listening');
    } else if (phase === 'transcribing') {
      commentBubbles.setBubbleVisualState(activeDictationNoteId, 'transcribing');
    } else {
      commentBubbles.setBubbleVisualState(activeDictationNoteId, 'normal');
    }
  },
});

async function checkBackendStatus(): Promise<void> {
  try {
    const [whisperRes, editorRes] = await Promise.all([
      fetch('/api/transcribe/status').catch(() => null),
      fetch('/api/editor/status').catch(() => null),
    ]);

    if (whisperRes?.ok) {
      const data = (await whisperRes.json()) as { ready?: boolean };
      whisperReady = Boolean(data.ready);
    }
    if (editorRes?.ok) {
      const data = (await editorRes.json()) as { ready?: boolean };
      editorReady = Boolean(data.ready);
    }
  } catch {
    // Keep defaults
  }
  updateVoiceButton();
  updateAutoApplyButton();
}

async function applyNoteWithFeedback(noteId: string): Promise<void> {
  const note = commentBubbles.allNotes.find((n) => n.id === noteId);
  const label = note ? `#${note.number} ${formatObjectName(note.objectName)}` : 'note';
  setStatus(`Sending ${label} to Astra…`);

  const result = await commentBubbles.applyNote(noteId);
  if (result.ok) {
    setStatus(`Applied ${label}: ${result.summary ?? 'Scene updated'}`);
  } else {
    setStatus(`Edit failed for ${label}: ${result.error}`, true);
  }
}

async function handleActionPill(target: BubbleActionTarget): Promise<void> {
  const note = commentBubbles.allNotes.find((n) => n.id === target.noteId);
  const label = note ? `#${note.number} ${formatObjectName(note.objectName)}` : 'note';

  if (target.action === 'resolve') {
    const ok = await commentBubbles.resolveNote(target.noteId);
    if (ok) setStatus(`Resolved ${label}`);
    return;
  }

  if (target.action === 'undo') {
    setStatus(`Undoing ${label}…`);
    const result = await commentBubbles.undoNote(target.noteId);
    if (result.ok) {
      setStatus(`Undid scene change for ${label}`);
    } else {
      setStatus(`Undo failed: ${result.error}`, true);
    }
    return;
  }

  if (target.action === 'apply') {
    await applyNoteWithFeedback(target.noteId);
    return;
  }

  if (target.action === 'dismiss') {
    await commentBubbles.deleteNote(target.noteId);
    setStatus(`Dismissed ${label}`);
  }
}

async function dictateForNote(note: SceneNote): Promise<void> {
  if (!voiceEnabled || !whisperReady) return;
  if (voiceRecorder.currentPhase !== 'idle') return;

  activeDictationNoteId = note.id;
  const label = formatObjectName(note.objectName);
  setStatus(`Listening for #${note.number} ${label}…`);

  let transcribedText = '';
  try {
    const result = await voiceRecorder.recordAndTranscribe();
    if (result && result.text) {
      transcribedText = result.text;
      await commentBubbles.updateNoteText(note.id, result.text);
      setStatus(`#${note.number} ${label}: "${result.text}" (${result.durationMs}ms)`);
    } else {
      setStatus(`Marked #${note.number} ${label} (no speech detected)`);
    }
  } catch (err) {
    console.error('[SimEditor] Voice dictation error:', err);
    setStatus(`Voice error: ${(err as Error).message}`, true);
  } finally {
    if (activeDictationNoteId) {
      commentBubbles.setBubbleVisualState(activeDictationNoteId, 'normal');
      activeDictationNoteId = null;
    }
    updateVoiceButton();
  }

  if (transcribedText && autoApplyEnabled && editorReady) {
    await applyNoteWithFeedback(note.id);
  }
}

autoApplyBtn.addEventListener('click', () => {
  autoApplyEnabled = !autoApplyEnabled;
  updateAutoApplyButton();
});

voiceToggleBtn.addEventListener('click', () => {
  if (voiceRecorder.isRecording) {
    voiceRecorder.stopRecording();
    return;
  }
  voiceEnabled = !voiceEnabled;
  if (voiceEnabled) {
    void voiceRecorder.warmUpPermission();
  }
  updateVoiceButton();
});

let objectMarker: ObjectMarker | null = null;

const xrLocomotion = new XRLocomotion(renderer, camera, new THREE.Vector3(0, 0, 2.3), {
  onGazeMark: () => {
    if (voiceRecorder.isRecording) {
      voiceRecorder.stopRecording();
      return;
    }
    void objectMarker?.markFromGaze();
  },
  onUndoNote: () => {
    void commentBubbles.undoLastNote();
  },
});
scene.add(xrLocomotion.rig);

const desktopControls = new DesktopControls(camera, renderer.domElement);

let baseMetaText = '';
let hoveredObjectLabel: string | null = null;
let sceneSpawnPos = new THREE.Vector3(0, 0, 2.3);
let sceneSpawnYaw = 0;
let initialSceneLoaded = false;

function renderMetaLine(): void {
  if (hoveredObjectLabel) {
    metaEl.textContent = `Target: ${hoveredObjectLabel}`;
  } else {
    metaEl.textContent = baseMetaText;
  }
}

objectMarker = new ObjectMarker({
  scene,
  renderer,
  camera,
  sceneRoot: sceneManager.root,
  bubbles: commentBubbles,
  xrLocomotion,
  onBeforeMark: () => {
    if (voiceRecorder.isRecording) {
      voiceRecorder.stopRecording();
      return true;
    }
    if (voiceRecorder.currentPhase === 'transcribing') {
      return true;
    }
    return false;
  },
  onActionPillSelected: (target) => {
    void handleActionPill(target);
  },
  onMarked: (note) => {
    if (voiceEnabled && whisperReady) {
      void dictateForNote(note);
    } else {
      setStatus(`Marked #${note.number} ${formatObjectName(note.objectName)}`);
    }
  },
  onHoverChanged: (name) => {
    hoveredObjectLabel = name;
    renderMetaLine();
  },
});

// 4. Desktop Notes Panel (live-synced with Quest 3 via /api/notes + WS)
function renderNotesList(notes: SceneNote[]): void {
  notesToggleBtn.textContent = `Notes (${notes.length})`;
  notesListEl.innerHTML = '';

  if (notes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'notes-empty';
    empty.textContent =
      'Pinch an object in Quest 3 or click any object on desktop, then speak what to change.';
    notesListEl.appendChild(empty);
    return;
  }

  for (const note of [...notes].reverse()) {
    const card = document.createElement('div');
    card.className = 'note-card';

    const top = document.createElement('div');
    top.className = 'note-card-top';

    const titleWrap = document.createElement('div');
    const badge = document.createElement('span');
    badge.className = 'note-badge';
    badge.textContent = `#${note.number}`;
    const title = document.createElement('span');
    title.className = 'note-title';
    title.textContent = formatObjectName(note.objectName);
    titleWrap.append(badge, title);

    const delBtn = document.createElement('button');
    delBtn.className = 'note-delete';
    delBtn.type = 'button';
    delBtn.title = 'Dismiss note';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', () => void commentBubbles.deleteNote(note.id));

    top.append(titleWrap, delBtn);

    const input = document.createElement('input');
    input.className = 'note-input';
    input.type = 'text';
    input.value = note.text;
    input.placeholder = 'Describe change…';
    input.disabled = note.status === 'applying';
    input.addEventListener('change', () => {
      void commentBubbles.updateNoteText(note.id, input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        input.blur();
      }
    });

    card.append(top, input);

    if (note.status === 'applying') {
      const summary = document.createElement('div');
      summary.className = 'note-summary applying';
      summary.textContent = 'Astra is editing the scene…';
      card.appendChild(summary);
    } else if (note.status === 'applied' && note.lastSummary) {
      const summary = document.createElement('div');
      summary.className = 'note-summary';
      summary.textContent = `✓ ${note.lastSummary}`;
      card.appendChild(summary);
    } else if (note.status === 'error' && note.lastError) {
      const summary = document.createElement('div');
      summary.className = 'note-summary error';
      summary.textContent = `Error: ${note.lastError}`;
      card.appendChild(summary);
    }

    const actions = document.createElement('div');
    actions.className = 'note-actions';

    if (note.status === 'applied') {
      const resolveBtn = document.createElement('button');
      resolveBtn.className = 'note-btn note-btn-resolve';
      resolveBtn.type = 'button';
      resolveBtn.textContent = '✓ Resolve';
      resolveBtn.addEventListener('click', () =>
        void handleActionPill({ noteId: note.id, action: 'resolve' })
      );

      const undoBtn = document.createElement('button');
      undoBtn.className = 'note-btn note-btn-undo';
      undoBtn.type = 'button';
      undoBtn.textContent = '↩ Undo';
      undoBtn.addEventListener('click', () =>
        void handleActionPill({ noteId: note.id, action: 'undo' })
      );

      actions.append(resolveBtn, undoBtn);
    } else {
      const applyBtn = document.createElement('button');
      applyBtn.className = 'note-btn note-btn-apply';
      applyBtn.type = 'button';
      applyBtn.disabled = !editorReady || note.status === 'applying';
      applyBtn.textContent =
        note.status === 'applying'
          ? 'Applying…'
          : note.status === 'error'
            ? '↻ Retry Astra'
            : '✦ Apply with Astra';
      applyBtn.addEventListener('click', () =>
        void handleActionPill({ noteId: note.id, action: 'apply' })
      );
      actions.appendChild(applyBtn);
    }

    card.appendChild(actions);
    notesListEl.appendChild(card);
  }
}

commentBubbles.onChange(renderNotesList);

notesToggleBtn.addEventListener('click', () => {
  notesPanel.hidden = !notesPanel.hidden;
});

undoSceneBtn.addEventListener('click', async () => {
  setStatus('Undoing last scene change…');
  const res = await commentBubbles.undoLastSceneChange();
  if (res.ok) {
    setStatus('Restored previous scene snapshot');
  } else {
    setStatus(res.error || 'Nothing to undo', true);
  }
});

clearNotesBtn.addEventListener('click', () => {
  void commentBubbles.clearAll();
});

// 5. Scene Loading + Live Reload (works without leaving VR!)
function getRequestedSceneUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('scene') || DEFAULT_SCENE_URL;
}

function setStatus(message: string, isError = false): void {
  statusEl.textContent = message;
  statusEl.classList.toggle('error', isError);
}

async function loadActiveScene(url: string, cacheBust = false): Promise<void> {
  setStatus(`Loading ${url}…`);
  try {
    const stats = await sceneManager.load(url, cacheBust);
    commentBubbles.reanchorToScene(sceneManager.root);

    if (stats.spawn) {
      sceneSpawnPos.set(...stats.spawn.xrPosition);
      sceneSpawnYaw = stats.spawn.xrYawRad;
      desktopControls.setDefaultView(
        new THREE.Vector3(...stats.spawn.desktopPosition),
        new THREE.Vector3(...stats.spawn.desktopTarget),
        !initialSceneLoaded && !renderer.xr.isPresenting
      );
    }
    initialSceneLoaded = true;

    const filename = url.split('/').pop() ?? url;
    setStatus(`Loaded ${filename} — ready for headset`);
    baseMetaText = `${stats.meshCount} meshes · ${stats.size.x.toFixed(1)}×${stats.size.y.toFixed(1)}×${stats.size.z.toFixed(1)}m`;
    renderMetaLine();
  } catch (err) {
    console.error('[SimEditor] Failed to load scene:', err);
    setStatus(
      `Could not load ${url}. Run "npm run scene:starter" to generate the starter GLB.`,
      true
    );
    baseMetaText = '';
    renderMetaLine();
  }
}

void loadActiveScene(getRequestedSceneUrl());
void commentBubbles.loadFromServer();
void checkBackendStatus();

if (import.meta.hot) {
  import.meta.hot.on('simeditor:scene-updated', (payload: { url: string }) => {
    const currentUrl = getRequestedSceneUrl();
    if (payload.url === currentUrl) {
      void loadActiveScene(currentUrl, true);
    }
  });

  import.meta.hot.on('simeditor:notes-updated', (payload: { notes: SceneNote[] }) => {
    if (Array.isArray(payload.notes)) {
      commentBubbles.syncNotes(payload.notes);
    }
  });
}

// 6. WebXR Session Setup (Meta Quest 3 VR + Passthrough AR)
let activeSession: XRSession | null = null;
let activeMode: XRSessionMode | null = null;

async function startXRSession(mode: XRSessionMode): Promise<void> {
  if (!navigator.xr) return;

  if (activeSession) {
    await activeSession.end();
    return;
  }

  try {
    if (voiceEnabled && whisperReady && !voiceRecorder.hasMicPermission) {
      await voiceRecorder.warmUpPermission();
    }

    const session = await navigator.xr.requestSession(mode, {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
    });

    activeSession = session;
    activeMode = mode;

    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
    xrLocomotion.reset(sceneSpawnPos, sceneSpawnYaw);
    desktopControls.enabled = false;
    notesPanel.hidden = true;

    if (mode === 'immersive-ar') {
      scene.background = null;
      grid.visible = false;
      renderer.setClearAlpha(0);
    } else {
      scene.background = VR_BACKGROUND_COLOR;
      grid.visible = gridEnabled;
      renderer.setClearAlpha(1);
    }

    session.addEventListener('end', () => {
      activeSession = null;
      activeMode = null;
      scene.background = VR_BACKGROUND_COLOR;
      grid.visible = gridEnabled;
      renderer.setClearAlpha(1);
      desktopControls.enabled = true;
      desktopControls.reset();
      updateXRButtons();
    });

    await renderer.xr.setSession(session);
    updateXRButtons();
  } catch (err) {
    console.error(`[SimEditor] Failed to start ${mode} session:`, err);
    setStatus(`Unable to start ${mode}: ${(err as Error).message}`, true);
  }
}

let vrSupported = false;
let arSupported = false;

function updateXRButtons(): void {
  if (!window.isSecureContext) {
    enterVrBtn.textContent = 'HTTPS Required for WebXR';
    enterVrBtn.disabled = true;
    enterArBtn.hidden = true;
    return;
  }

  if (activeSession) {
    enterVrBtn.textContent = activeMode === 'immersive-vr' ? 'Exit VR' : 'Enter VR';
    enterVrBtn.disabled = activeMode !== 'immersive-vr';
    if (arSupported) {
      enterArBtn.hidden = false;
      enterArBtn.textContent =
        activeMode === 'immersive-ar' ? 'Exit Passthrough' : 'Enter Passthrough';
      enterArBtn.disabled = activeMode !== 'immersive-ar';
    }
    return;
  }

  if (vrSupported) {
    enterVrBtn.textContent = 'Enter VR';
    enterVrBtn.disabled = false;
  } else {
    enterVrBtn.textContent = 'WebXR Headset Not Detected';
    enterVrBtn.disabled = true;
  }

  if (arSupported) {
    enterArBtn.hidden = false;
    enterArBtn.textContent = 'Enter Passthrough';
    enterArBtn.disabled = false;
  } else {
    enterArBtn.hidden = true;
  }
}

async function detectXRSupport(): Promise<void> {
  if (!window.isSecureContext || !navigator.xr) {
    updateXRButtons();
    return;
  }

  try {
    [vrSupported, arSupported] = await Promise.all([
      navigator.xr.isSessionSupported('immersive-vr'),
      navigator.xr.isSessionSupported('immersive-ar'),
    ]);
  } catch {
    vrSupported = false;
    arSupported = false;
  }
  updateXRButtons();
}

enterVrBtn.addEventListener('click', () => void startXRSession('immersive-vr'));
enterArBtn.addEventListener('click', () => void startXRSession('immersive-ar'));
void detectXRSupport();

// 7. Resize & Main Render Loop
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();

renderer.setAnimationLoop(() => {
  const delta = Math.min(clock.getDelta(), 0.1);
  if (renderer.xr.isPresenting) {
    xrLocomotion.update(delta);
  } else {
    desktopControls.update(delta);
  }
  objectMarker?.update();
  const activeCamera = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  commentBubbles.update(delta, activeCamera);
  renderer.render(scene, camera);
});
