import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'sol-state.json');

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

export interface EnrolledFaceSample {
  id: string;
  name: string;
  descriptor: number[];
  source?: 'enrolled' | 'folder' | 'manual';
  fileName?: string;
  createdAt?: number;
  enrolledAt?: number;
}

export interface TunnelConfig {
  ngrokDomain: string;
  ngrokAuthToken: string;
  cloudflareToken: string;
  customFixedUrl: string;
}

export interface LaptopPersistedState {
  tasks: TaskItem[];
  reminder: string;
  upcomingTask: UpcomingTask;
  selectedModel: string;
  ownerName: string;
  enrolledFaces: EnrolledFaceSample[];
  productiveDate: string;
  todayProductiveSeconds: number;
  tunnelConfig: TunnelConfig;
  updatedAt: number;
}

function getTodayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function createDefaultState(): LaptopPersistedState {
  return {
    tasks: [
      { id: '1', title: 'Study AI', completed: true, createdAt: Date.now() - 3600000 },
      { id: '2', title: 'Build SOL', completed: false, createdAt: Date.now() - 1800000 },
      { id: '3', title: 'Workout', completed: false, createdAt: Date.now() },
    ],
    reminder: 'Keep going!',
    upcomingTask: {
      title: 'Drink Water',
      time: '8:00 PM',
      dateLabel: 'Today',
    },
    selectedModel: 'gemini-4-hydrogen',
    ownerName: 'Pranav',
    enrolledFaces: [],
    productiveDate: getTodayDateKey(),
    todayProductiveSeconds: 0,
    tunnelConfig: {
      ngrokDomain: '',
      ngrokAuthToken: '',
      cloudflareToken: '',
      customFixedUrl: '',
    },
    updatedAt: Date.now(),
  };
}

class LaptopStateStore {
  private state: LaptopPersistedState;

  constructor() {
    this.state = this.loadFromDisk();
  }

  private ensureDataDir() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private loadFromDisk(): LaptopPersistedState {
    const def = createDefaultState();
    try {
      if (!fs.existsSync(STATE_FILE)) return def;
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
      const today = getTodayDateKey();
      const sameDay = raw?.productiveDate === today;

      return {
        tasks: Array.isArray(raw?.tasks) && raw.tasks.length > 0 ? raw.tasks : def.tasks,
        reminder: typeof raw?.reminder === 'string' ? raw.reminder : def.reminder,
        upcomingTask: raw?.upcomingTask && typeof raw.upcomingTask === 'object' ? raw.upcomingTask : def.upcomingTask,
        selectedModel: typeof raw?.selectedModel === 'string' ? raw.selectedModel : def.selectedModel,
        ownerName: typeof raw?.ownerName === 'string' && raw.ownerName.trim() ? raw.ownerName.trim() : def.ownerName,
        enrolledFaces: Array.isArray(raw?.enrolledFaces) ? raw.enrolledFaces : [],
        productiveDate: today,
        todayProductiveSeconds: sameDay ? Math.max(0, Number(raw?.todayProductiveSeconds || 0)) : 0,
        tunnelConfig: {
          ngrokDomain: String(raw?.tunnelConfig?.ngrokDomain || ''),
          ngrokAuthToken: String(raw?.tunnelConfig?.ngrokAuthToken || ''),
          cloudflareToken: String(raw?.tunnelConfig?.cloudflareToken || ''),
          customFixedUrl: String(raw?.tunnelConfig?.customFixedUrl || ''),
        },
        updatedAt: Number(raw?.updatedAt || Date.now()),
      };
    } catch {
      return def;
    }
  }

  private saveToDisk() {
    try {
      this.ensureDataDir();
      fs.writeFileSync(STATE_FILE, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch {
      // Non-fatal disk write error
    }
  }

  private rolloverDateIfNeeded() {
    const today = getTodayDateKey();
    if (this.state.productiveDate !== today) {
      this.state.productiveDate = today;
      this.state.todayProductiveSeconds = 0;
      this.saveToDisk();
    }
  }

  public getState(): LaptopPersistedState {
    this.rolloverDateIfNeeded();
    return this.state;
  }

  public getPublicState() {
    const s = this.getState();
    return {
      tasks: s.tasks,
      reminder: s.reminder,
      upcomingTask: s.upcomingTask,
      selectedModel: s.selectedModel,
      ownerName: s.ownerName,
      enrolledCount: s.enrolledFaces.length,
      productiveDate: s.productiveDate,
      updatedAt: s.updatedAt,
    };
  }

  public updateState(partial: Partial<LaptopPersistedState>): LaptopPersistedState {
    this.rolloverDateIfNeeded();
    this.state = {
      ...this.state,
      ...partial,
      updatedAt: Date.now(),
    };
    this.saveToDisk();
    return this.state;
  }

  public getTodayProductiveSeconds(): number {
    this.rolloverDateIfNeeded();
    return Math.round(this.state.todayProductiveSeconds);
  }

  public incrementTodayProductiveSeconds(deltaSec: number): number {
    this.rolloverDateIfNeeded();
    if (Number.isFinite(deltaSec) && deltaSec > 0) {
      this.state.todayProductiveSeconds += deltaSec;
      this.state.updatedAt = Date.now();
      this.saveToDisk();
    }
    return Math.round(this.state.todayProductiveSeconds);
  }

  public getEnrolledFaces(): EnrolledFaceSample[] {
    return this.state.enrolledFaces || [];
  }

  public addEnrolledFace(name: string, descriptor: number[]) {
    const cleanName = (name || this.state.ownerName || 'Pranav').trim().slice(0, 40) || 'Pranav';
    const sample: EnrolledFaceSample = {
      id: `face_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      descriptor,
      enrolledAt: Date.now(),
    };
    this.state.enrolledFaces = [...(this.state.enrolledFaces || []).slice(-19), sample];
    this.state.ownerName = cleanName;
    this.state.updatedAt = Date.now();
    this.saveToDisk();
  }

  public clearEnrolledFaces() {
    this.state.enrolledFaces = [];
    this.state.updatedAt = Date.now();
    this.saveToDisk();
  }

  public getTunnelConfig(): TunnelConfig {
    return { ...this.state.tunnelConfig };
  }

  public setTunnelConfig(cfg: Partial<TunnelConfig>): TunnelConfig {
    this.state.tunnelConfig = {
      ngrokDomain: String(cfg.ngrokDomain ?? this.state.tunnelConfig.ngrokDomain).trim(),
      ngrokAuthToken: String(cfg.ngrokAuthToken ?? this.state.tunnelConfig.ngrokAuthToken).trim(),
      cloudflareToken: String(cfg.cloudflareToken ?? this.state.tunnelConfig.cloudflareToken).trim(),
      customFixedUrl: String(cfg.customFixedUrl ?? this.state.tunnelConfig.customFixedUrl).trim(),
    };
    this.state.updatedAt = Date.now();
    this.saveToDisk();
    return this.getTunnelConfig();
  }
}

export const laptopStateStore = new LaptopStateStore();
