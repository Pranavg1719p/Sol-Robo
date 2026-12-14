import { SolAction } from '../types';

export interface ParseResult {
  isLocalMatch: boolean;
  action?: SolAction;
  replyText?: string;
  silent?: boolean;
  isCameraRequest?: boolean;
  isHiddenJoke?: boolean;
  isCloseCommand?: boolean;
  isWakeOnly?: boolean;
}

export function stripWakePrefix(input: string): { stripped: string; hadWakeOnly: boolean } {
  const clean = input.trim().replace(/[.!?।]+$/, '');
  const lower = clean.toLowerCase();

  if (/^(?:hey|ok|okay|hi|hello|suno|yo)?\s*(?:sol|soul)$/i.test(lower)) {
    return { stripped: '', hadWakeOnly: true };
  }

  const afterWake = clean.replace(/^(?:hey|ok|okay|hi|hello|suno|yo)?\s*\b(?:sol|soul)\b[\s,.:;!?-]*/i, '').trim();
  return {
    stripped: afterWake || clean,
    hadWakeOnly: false,
  };
}

export function parseQuickVoiceCommand(input: string): ParseResult {
  const { stripped, hadWakeOnly } = stripWakePrefix(input);

  if (hadWakeOnly) {
    return {
      isLocalMatch: true,
      isWakeOnly: true,
      action: { type: 'OPEN_ASSISTANT' },
      replyText: 'Haan boliye, main sun raha hoon.',
    };
  }

  const clean = stripped.replace(/[.!?।]+$/, '').trim();
  const lower = clean.toLowerCase();

  if (!lower) return { isLocalMatch: false };

  // Hidden joke easter egg — spoken reply
  if (
    lower.includes('gf for my fd') ||
    lower.includes('girlfriend for my fd') ||
    lower.includes('gf for fd') ||
    lower.includes('find gf') ||
    lower.includes('girlfriend')
  ) {
    return {
      isLocalMatch: true,
      isHiddenJoke: true,
      replyText: 'Vo to bhagwan ne hi nahi di, use main kaha se dhundu!',
    };
  }

  // Global / Section Voice Mute Controls (always silent feedback)
  if (
    lower === 'mute all' ||
    lower === 'voice mute' ||
    lower === 'mute voice' ||
    lower === 'aawaz band' ||
    lower === 'awaz band' ||
    lower === 'chup ho jao' ||
    lower === 'silence all'
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'MUTE_ALL', silent: true },
    };
  }

  if (
    lower === 'unmute' ||
    lower === 'unmute all' ||
    lower === 'voice on' ||
    lower === 'aawaz chalu' ||
    lower === 'awaz chalu' ||
    lower === 'speak now'
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'UNMUTE_ALL', silent: true },
    };
  }

  if (
    lower === 'chup' ||
    lower === 'shant' ||
    lower === 'quiet' ||
    lower === 'stop talking' ||
    lower === 'stop speaking'
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_SPEAKING', silent: true },
    };
  }

  if (lower.includes('mute study')) {
    return { isLocalMatch: true, silent: true, action: { type: 'MUTE_SECTION', section: 'study', muted: true, silent: true } };
  }
  if (lower.includes('mute fun') || lower.includes('mute dance')) {
    return { isLocalMatch: true, silent: true, action: { type: 'MUTE_SECTION', section: 'fun', muted: true, silent: true } };
  }
  if (lower.includes('mute meditation')) {
    return { isLocalMatch: true, silent: true, action: { type: 'MUTE_SECTION', section: 'meditation', muted: true, silent: true } };
  }

  // Dismiss Intruder Alert (silent execution — alarm cuts immediately)
  if (
    lower.includes('intruder left') ||
    lower.includes('chala gaya') ||
    lower.includes('dismiss alert')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'DISMISS_ALERT', silent: true },
    };
  }

  // Toggle Study "Jaldi Hato" Alarm (silent toggle)
  if (
    lower.includes('jaldi hato off') ||
    lower.includes('hato alarm off') ||
    lower.includes('alarm off') ||
    lower.includes('alarm band') ||
    lower.includes('stop alarm')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'TOGGLE_STUDY_ALARM', enabled: false, silent: true },
    };
  }

  if (
    lower.includes('jaldi hato on') ||
    lower.includes('hato alarm on') ||
    lower.includes('alarm on') ||
    lower.includes('alarm chalu')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'TOGGLE_STUDY_ALARM', enabled: true, silent: true },
    };
  }

  // Close / Return Home (silent execution)
  if (
    lower === 'close' ||
    lower === 'exit' ||
    lower === 'band karo' ||
    lower === 'wapas jao' ||
    lower === 'go home' ||
    lower === 'home' ||
    lower === 'dashboard' ||
    lower === 'dashboard mode' ||
    lower === 'bye sol' ||
    lower === 'bye'
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      isCloseCommand: true,
      action: { type: 'GO_DASHBOARD', silent: true },
    };
  }

  // Meditation Mode (with environment choice, silent launch)
  if (
    lower.includes('stop meditation') ||
    lower.includes('meditation off') ||
    lower.includes('meditation band') ||
    lower.includes('exit meditation')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_MEDITATION_MODE', silent: true },
    };
  }

  if (
    lower.includes('meditation') ||
    lower.includes('meditate') ||
    lower.includes('dhyan') ||
    lower.includes('relax') ||
    lower.includes('stress free') ||
    lower.includes('mountain mode') ||
    lower.includes('forest mode') ||
    lower.includes('beach mode')
  ) {
    const env = lower.includes('mountain') || lower.includes('pahad')
      ? 'mountain'
      : lower.includes('beach') || lower.includes('samundar') || lower.includes('sea')
      ? 'beach'
      : 'forest';
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_MEDITATION_MODE', env, silent: true },
    };
  }

  // Chill Mode (silent switch)
  if (
    lower.includes('stop chill') ||
    lower.includes('chill off') ||
    lower.includes('chill band') ||
    lower.includes('exit chill')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_CHILL_MODE', silent: true },
    };
  }

  if (
    lower.includes('chill mode') ||
    lower.includes('start chill') ||
    lower.includes('chill karo') ||
    lower.includes('surroundings') ||
    lower.includes('look around')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_CHILL_MODE', silent: true },
    };
  }

  // Study Mode (silent switch)
  if (
    lower.includes('stop study') ||
    lower.includes('study mode off') ||
    lower.includes('study off') ||
    lower.includes('study band')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_STUDY_MODE', silent: true },
    };
  }

  if (
    lower.includes('study mode') ||
    lower.includes('start study') ||
    lower.includes('padhai shuru') ||
    lower.includes('study on')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_STUDY_MODE', silent: true },
    };
  }

  // Dance Mode & Track Selection (silent switch — audio music plays cleanly)
  if (lower.includes('stop dance') || lower.includes('dance off') || lower.includes('dance band')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_DANCE_MODE', silent: true },
    };
  }

  if (
    lower.includes('bezubaan') ||
    lower.includes('bezuban') ||
    lower.includes('raghav') ||
    lower.includes('slow mo')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_DANCE_MODE', track: 'bezubaan_slowed', silent: true },
    };
  }

  if (lower.includes('beat dance') || lower.includes('beat video') || lower.includes('full dance')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_DANCE_MODE', track: 'uploaded_video', silent: true },
    };
  }

  if (lower.includes('dance') || lower.includes('naacho') || lower.includes('nacho')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_DANCE_MODE', silent: true },
    };
  }

  if (lower.includes('tic tac toe') || lower.includes('zero cross') || lower.includes('kanta zero')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_TTT_GAME', silent: true },
    };
  }

  if (lower.includes('rock paper') || lower.includes('stone paper') || lower.includes('scissors')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_RPS_GAME', silent: true },
    };
  }

  if (
    lower.includes('air piano') ||
    lower.includes('play piano') ||
    lower.includes('open piano') ||
    lower.includes('piano mode') ||
    lower.includes('piano bajao') ||
    lower.includes('piano')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_PIANO_MODE', silent: true },
    };
  }

  if (lower.includes('fun mode') || lower.includes('open fun')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'OPEN_FUN_MODE', silent: true },
    };
  }

  if (
    lower.includes('stop normal') ||
    lower.includes('normal mode off') ||
    lower.includes('exit normal')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'STOP_NORMAL_MODE', silent: true },
    };
  }

  if (
    lower.includes('normal mode') ||
    lower.includes('insect mode') ||
    lower.includes('eye mode') ||
    lower.includes('laser eye')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_NORMAL_MODE', silent: true },
    };
  }

  // Robot Vision / Games triggers (silent switch)
  if (
    lower.includes('game khel') ||
    lower.includes('khelte hain') ||
    lower.includes('khelenge') ||
    lower.includes('play game') ||
    lower.includes('open game') ||
    lower.includes('robot vision') ||
    lower.includes('vision mode')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'OPEN_GAME_MENU', silent: true },
    };
  }

  if (lower.includes('open control me') || lower.includes('start control me') || lower.includes('control mode')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_CONTROL_GAME', silent: true },
    };
  }

  if (
    lower.includes('open object detection') ||
    lower.includes('start object detection') ||
    lower.includes('object detection') ||
    lower.includes('find bottle') ||
    lower.includes('find bag')
  ) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'START_OBJECT_GAME', silent: true },
    };
  }

  // Camera Vision question (spoken response needed)
  if (
    lower.includes('what is this') ||
    lower.includes('have a look') ||
    lower.includes('look at this') ||
    lower.includes('see this') ||
    lower.includes('what do you see') ||
    lower.includes('open cam') ||
    lower.includes('open camera') ||
    lower.includes('ye kya hai') ||
    lower.includes('kya hai ye') ||
    lower.includes('camera kholo') ||
    lower.includes('dekh ke batao')
  ) {
    return {
      isLocalMatch: true,
      isCameraRequest: true,
      action: { type: 'OPEN_CAMERA' },
      replyText: 'Haan, dekh ke batata hoon.',
    };
  }

  if (lower.includes('open assistant') || lower.includes('assistant kholo') || lower.includes('open sol')) {
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'OPEN_ASSISTANT', silent: true },
    };
  }

  // Boost / Reminder (spoken feedback genuinely needed)
  if (lower.includes('boost') || lower.includes('motivat') || lower.includes('pep talk') || lower.includes('josh')) {
    return {
      isLocalMatch: true,
      action: { type: 'BOOST_ME' },
    };
  }

  if (lower.includes('read reminder') || lower.includes('what is my reminder') || lower.includes('reminder sunao') || lower.includes('reminder kya hai')) {
    return {
      isLocalMatch: true,
      action: { type: 'READ_REMINDER' },
    };
  }

  // Task CRUD (silent visual update — no unnecessary chatter)
  const addMatch = clean.match(
    /^(?:add\s+task|add\s+a\s+task(?:\s+to)?|create\s+task|new\s+task|naya\s+task|task\s+add\s+karo|add\s+karo|add)\s+(.+)$/i
  );
  if (addMatch && addMatch[1]) {
    const title = addMatch[1].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'ADD_TASK', title, silent: true },
    };
  }

  const completeMatch = clean.match(
    /^(?:complete|finish|check\s+off|done\s+with|mark\s+done|task\s+complete\s+karo|complete\s+karo|ho\s+gaya)\s+(?:task\s+)?(.+)$/i
  );
  if (completeMatch && completeMatch[1]) {
    const title = completeMatch[1].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'COMPLETE_TASK', title, silent: true },
    };
  }

  const deleteMatch = clean.match(/^(?:delete|remove|hatao|hata\s+do|delete\s+karo)\s+(?:task\s+)?(.+)$/i);
  if (deleteMatch && deleteMatch[1]) {
    const title = deleteMatch[1].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'DELETE_TASK', title, silent: true },
    };
  }

  const editTaskMatch = clean.match(/^(?:edit|rename|change)\s+task\s+(.+?)\s+to\s+(.+)$/i);
  if (editTaskMatch && editTaskMatch[1] && editTaskMatch[2]) {
    const oldTitle = editTaskMatch[1].trim();
    const newTitle = editTaskMatch[2].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'EDIT_TASK', title: oldTitle, text: newTitle, silent: true },
    };
  }

  const upcomingMatch = clean.match(
    /^(?:set\s+upcoming\s+(?:task\s+)?|update\s+upcoming\s+(?:task\s+)?|change\s+upcoming\s+(?:task\s+)?|upcoming\s+(?:task\s+)?)(.+?)\s+(?:at|pe|baje|to)\s+([0-9:]+\s*(?:am|pm)?)$/i
  );
  if (upcomingMatch && upcomingMatch[1] && upcomingMatch[2]) {
    const title = upcomingMatch[1].trim();
    const time = upcomingMatch[2].trim().toUpperCase();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'SET_UPCOMING', title, time, silent: true },
    };
  }

  const upcomingSimpleMatch = clean.match(
    /^(?:set\s+upcoming\s+(?:task\s+)?(?:to\s+)?|update\s+upcoming\s+(?:task\s+)?(?:to\s+)?|change\s+upcoming\s+(?:task\s+)?(?:to\s+)?)(.+)$/i
  );
  if (upcomingSimpleMatch && upcomingSimpleMatch[1]) {
    const title = upcomingSimpleMatch[1].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'SET_UPCOMING', title, silent: true },
    };
  }

  const reminderMatch = clean.match(
    /^(?:change|set|update|badlo|badal\s+do)\s+(?:the\s+|my\s+)?reminder\s+(?:to\s+)?(.+)$/i
  );
  if (reminderMatch && reminderMatch[1]) {
    const text = reminderMatch[1].trim();
    return {
      isLocalMatch: true,
      silent: true,
      action: { type: 'SET_REMINDER', text, silent: true },
    };
  }

  return { isLocalMatch: false };
}
