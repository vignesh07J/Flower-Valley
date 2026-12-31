export type ExperiencePhase =
  | 'loading'
  | 'welcome'
  | 'space'
  | 'clouds'
  | 'valley_reveal'
  | 'valley_ready'
  | 'walking'
  | 'letterbox_ready'
  | 'letterbox_opening'
  | 'envelope_ready'
  | 'letter_extracting'
  | 'letter_open'
  | 'ending';

export type QualityTier = 'high';

export interface EngineCallbacks {
  onLoadProgress: (progress: number, label: string) => void;
  onPhaseChange: (phase: ExperiencePhase) => void;
  onError: (message: string) => void;
}
