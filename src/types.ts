export type NoteSource = 'hand-pinch' | 'controller-trigger' | 'gaze' | 'desktop-click';

export interface SceneNote {
  id: string;
  number: number;
  objectName: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  text: string;
  source: NoteSource;
  createdAt: string;
}

export interface CreateNoteInput {
  objectName: string;
  simId?: string;
  simCategory?: string;
  worldPosition: [number, number, number];
  surfaceNormal: [number, number, number];
  localPosition?: [number, number, number];
  text?: string;
  source: NoteSource;
}
