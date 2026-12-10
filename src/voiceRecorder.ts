export type RecorderPhase = 'idle' | 'listening' | 'transcribing';

export interface VoiceRecorderEvents {
  onPhaseChange?: (phase: RecorderPhase) => void;
  onLevel?: (rms: number) => void;
}

const SPEECH_THRESHOLD = 0.02;
const SILENCE_AFTER_SPEECH_MS = 1350;
const MAX_WAIT_FOR_SPEECH_MS = 4500;
const MAX_RECORD_MS = 15000;

function pickSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return undefined;
}

/**
 * Captures short voice notes via MediaRecorder with Web Audio silence detection (VAD)
 * and sends them to the server's local /api/transcribe endpoint (whisper-cpp).
 */
export class VoiceRecorder {
  private readonly events: VoiceRecorderEvents;
  private phase: RecorderPhase = 'idle';
  private permissionGranted = false;

  private activeStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private audioContext: AudioContext | null = null;
  private vadTimer: ReturnType<typeof setInterval> | null = null;
  private stopResolve: ((blob: Blob | null) => void) | null = null;
  private chunks: BlobPart[] = [];

  constructor(events: VoiceRecorderEvents = {}) {
    this.events = events;
  }

  get currentPhase(): RecorderPhase {
    return this.phase;
  }

  get isRecording(): boolean {
    return this.phase === 'listening';
  }

  get hasMicPermission(): boolean {
    return this.permissionGranted;
  }

  /**
   * Requests microphone permission up front (ideally on the 2D page before entering VR)
   * so Meta Quest Browser doesn't block or pop up a 2D prompt mid-VR session.
   */
  async warmUpPermission(): Promise<boolean> {
    if (this.permissionGranted) return true;
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      stream.getTracks().forEach((t) => t.stop());
      this.permissionGranted = true;
      return true;
    } catch (err) {
      console.warn('[SimEditor] Microphone permission denied/unavailable:', err);
      return false;
    }
  }

  stopRecording(): void {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }
  }

  async recordAndTranscribe(): Promise<{ text: string; durationMs: number } | null> {
    if (this.phase !== 'idle') {
      return null;
    }

    const blob = await this.captureClip();
    if (!blob || blob.size < 800) {
      this.setPhase('idle');
      return null;
    }

    this.setPhase('transcribing');
    try {
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: {
          'Content-Type': blob.type || 'audio/webm',
        },
        body: blob,
      });

      if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errPayload.error || `HTTP ${res.status}`);
      }

      const data = (await res.json()) as { text?: string; durationMs?: number };
      return {
        text: (data.text ?? '').trim(),
        durationMs: data.durationMs ?? 0,
      };
    } finally {
      this.setPhase('idle');
    }
  }

  private async captureClip(): Promise<Blob | null> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('Microphone recording is not supported in this browser');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.permissionGranted = true;
    this.activeStream = stream;
    this.chunks = [];

    const mimeType = pickSupportedMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    this.mediaRecorder = recorder;

    return new Promise<Blob | null>((resolve) => {
      this.stopResolve = resolve;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          this.chunks.push(event.data);
        }
      };

      recorder.onerror = () => {
        this.cleanupRecording();
        this.finishCapture(null);
      };

      recorder.onstop = () => {
        const blob = new Blob(this.chunks, {
          type: recorder.mimeType || mimeType || 'audio/webm',
        });
        this.cleanupRecording();
        this.finishCapture(blob);
      };

      this.setPhase('listening');
      recorder.start(150);
      this.startSilenceDetection(stream);
    });
  }

  private startSilenceDetection(stream: MediaStream): void {
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) return;

      const ctx = new AudioContextCtor();
      this.audioContext = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const samples = new Float32Array(analyser.fftSize);
      const startedAt = performance.now();
      let speechDetected = false;
      let lastSpeechAt = startedAt;

      this.vadTimer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i += 1) {
          sumSq += samples[i] * samples[i];
        }
        const rms = Math.sqrt(sumSq / samples.length);
        this.events.onLevel?.(rms);

        const now = performance.now();
        if (rms >= SPEECH_THRESHOLD) {
          speechDetected = true;
          lastSpeechAt = now;
        }

        const elapsed = now - startedAt;
        if (elapsed >= MAX_RECORD_MS) {
          this.stopRecording();
        } else if (speechDetected && now - lastSpeechAt >= SILENCE_AFTER_SPEECH_MS) {
          this.stopRecording();
        } else if (!speechDetected && elapsed >= MAX_WAIT_FOR_SPEECH_MS) {
          this.stopRecording();
        }
      }, 60);
    } catch {
      // Fallback hard stop if AudioContext isn't available
      this.vadTimer = setTimeout(() => this.stopRecording(), 6000);
    }
  }

  private cleanupRecording(): void {
    if (this.vadTimer !== null) {
      clearInterval(this.vadTimer);
      clearTimeout(this.vadTimer);
      this.vadTimer = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    if (this.activeStream) {
      this.activeStream.getTracks().forEach((track) => track.stop());
      this.activeStream = null;
    }
    this.mediaRecorder = null;
    this.events.onLevel?.(0);
  }

  private finishCapture(blob: Blob | null): void {
    const resolve = this.stopResolve;
    this.stopResolve = null;
    resolve?.(blob);
  }

  private setPhase(phase: RecorderPhase): void {
    this.phase = phase;
    this.events.onPhaseChange?.(phase);
  }
}
