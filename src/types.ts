export interface TaskItem {
  id: string;
  title: string;
  completed: boolean;
  createdAt: number;
}

export interface UpcomingTask {
  title: string;
  time: string;
  dateLabel: string;
}

export type VoiceSection =
  | 'dashboard'
  | 'study'
  | 'fun'
  | 'meditation'
  | 'vision'
  | 'chill'
  | 'assistant'
  | 'normal';

export type ChestMode = 'dashboard' | 'normal' | 'study' | 'chill' | 'meditation' | 'fun' | 'vision';
export type FunSubMode = 'menu' | 'dance' | 'tictactoe' | 'rps' | 'piano';
export type GameSubMode = 'menu' | 'object_detection' | 'control_me';
export type MeditationEnv = 'mountain' | 'forest' | 'beach';
export type DanceTrackId = 'bezubaan_slowed' | 'uploaded_video';

export interface ChestSyncState {
  activeMode: ChestMode;
  funSubMode: FunSubMode;
  gameSubMode: GameSubMode;
  meditationEnv: MeditationEnv;
  meditationActive: boolean;
  danceTrack: DanceTrackId;
  dancePlaying: boolean;
  globalMuted: boolean;
  sectionMutes: Record<VoiceSection, boolean>;
  studyAlarmEnabled: boolean;
  updatedAt: number;
}

export type EyeMood =
  | 'normal'
  | 'happy'
  | 'blink'
  | 'wink'
  | 'look-left'
  | 'look-right'
  | 'sleepy'
  | 'surprised'
  | 'curious'
  | 'alert'
  | 'meditate'
  | 'dance'
  | 'win'
  | 'sad';

export type OledEyeAnim =
  | 'idle'
  | 'study'
  | 'alert'
  | 'wall'
  | 'dance'
  | 'win'
  | 'sad'
  | 'wink'
  | 'meditate'
  | 'rps'
  | 'rps_rock'
  | 'rps_paper'
  | 'rps_scissors'
  | 'tictactoe'
  | 'control'
  | 'confused';

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  hasImage?: boolean;
}

export interface SolAction {
  type:
    | 'ADD_TASK'
    | 'COMPLETE_TASK'
    | 'DELETE_TASK'
    | 'EDIT_TASK'
    | 'SET_UPCOMING'
    | 'SET_REMINDER'
    | 'READ_REMINDER'
    | 'BOOST_ME'
    | 'OPEN_CAMERA'
    | 'OPEN_GAME_MENU'
    | 'START_OBJECT_GAME'
    | 'START_CONTROL_GAME'
    | 'START_STUDY_MODE'
    | 'STOP_STUDY_MODE'
    | 'TOGGLE_STUDY_ALARM'
    | 'OPEN_FUN_MODE'
    | 'START_DANCE_MODE'
    | 'STOP_DANCE_MODE'
    | 'START_TTT_GAME'
    | 'START_RPS_GAME'
    | 'START_PIANO_MODE'
    | 'START_NORMAL_MODE'
    | 'STOP_NORMAL_MODE'
    | 'START_MEDITATION_MODE'
    | 'STOP_MEDITATION_MODE'
    | 'START_CHILL_MODE'
    | 'STOP_CHILL_MODE'
    | 'GO_DASHBOARD'
    | 'MUTE_ALL'
    | 'UNMUTE_ALL'
    | 'MUTE_SECTION'
    | 'OPEN_ASSISTANT'
    | 'DISMISS_ALERT'
    | 'STOP_SPEAKING';
  title?: string;
  time?: string;
  text?: string;
  section?: VoiceSection;
  muted?: boolean;
  env?: MeditationEnv;
  track?: DanceTrackId;
  enabled?: boolean;
  silent?: boolean;
}

export type HardwareDirection = 'STOP' | 'FORWARD' | 'BACKWARD' | 'LEFT' | 'RIGHT';

export interface HardwareCommand {
  dir: HardwareDirection;
  leftMotor: number; // -255..255
  rightMotor: number; // -255..255
  laser: boolean;
  pan: number; // 0..180 servo angle
  tilt: number; // 0..180 servo angle
  eyeAnim?: OledEyeAnim;
  lookX?: number; // -1..1
  lookY?: number; // -1..1
  source: 'autonomous' | 'controller' | 'dance' | 'game' | 'idle';
  speedScale?: number;
  timestamp: number;
}
