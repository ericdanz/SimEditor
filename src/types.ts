export type NoteSource = 'hand-pinch' | 'controller-trigger' | 'gaze' | 'desktop-click';
export type NoteStatus = 'open' | 'applying' | 'applied' | 'resolved' | 'error';

export interface SceneNote {
  id: string;
  number: number;
  objectName: string;
  blenderName?: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  cameraPosition?: [number, number, number];
  cameraForward?: [number, number, number];
  cameraRight?: [number, number, number];
  text: string;
  source: NoteSource;
  status: NoteStatus;
  lastRevisionId?: string;
  lastSummary?: string;
  lastError?: string;
  createdAt: string;
}

export interface CreateNoteInput {
  objectName: string;
  blenderName?: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  cameraPosition?: [number, number, number];
  cameraForward?: [number, number, number];
  cameraRight?: [number, number, number];
  text?: string;
  source: NoteSource;
}
