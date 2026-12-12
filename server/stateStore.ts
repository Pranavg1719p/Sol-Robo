import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { decryptVaultJson, encryptVaultJson } from './cryptoVault.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'sol-state.json');

export interface TaskItemData {
  id: string;
  title: string;
  completed: boolean;
  createdAt: number;
}

export interface UpcomingTaskData {
  title: string;
  time: string;
  dateLabel: string;
}

export interface EnrolledFaceSample {
  id: string;
  name: string;
  descriptor: number[];
  source?: 'camera' | 'folder';
  fileName?: string;
  createdAt: number;
}

export interface TunnelConfig {
  ngrokDomain?: string;
  ngrokAuthToken?: string;
  cloudflareToken?: string;
  customFixedUrl?: string;
}

export interface SolServerState {
  tasks: TaskItemData[];
  reminder: string;
  upcomingTask: UpcomingTaskData;
  selectedModel: string;
  productiveByDate: Record<string, number>;
  ownerName: string;
  enrolledFaces: EnrolledFaceSample[];
  tunnelConfig?: TunnelConfig;
  updatedAt: number;
}

const DEFAULT_STATE: SolServerState = {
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
  productiveByDate: {},
  ownerName: 'Pranav',
  enrolledFaces: [],
  tunnelConfig: {},
  updatedAt: Date.now(),
};

export function getTodayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

class LaptopStateStore {
  private state: SolServerState;

  constructor() {
    this.state = this.loadFromDisk();
  }

  private ensureDataDir() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private loadFromDisk(): SolServerState {
    try {
      this.ensureDataDir();
      if (fs.existsSync(STATE_FILE)) {
        const raw = fs.readFileSync(STATE_FILE, 'utf-8');
        const { data: parsed, wasEncrypted } = decryptVaultJson<Partial<SolServerState>>(raw);
        const hydrated: SolServerState = {
          ...DEFAULT_STATE,
          ...parsed,
          selectedModel:
            parsed.selectedModel === 'gemini-3.8-flash' ||
            parsed.selectedModel === 'gemini-4-argon' ||
            parsed.selectedModel === 'gemini-3.1-flash-lite' ||
            parsed.selectedModel === 'gemini-flash-latest'
              ? 'gemini-4-hydrogen'
              : parsed.selectedModel || 'gemini-4-hydrogen',
          productiveByDate: parsed.productiveByDate || {},
          enrolledFaces: Array.isArray(parsed.enrolledFaces) ? parsed.enrolledFaces : [],
          ownerName: typeof parsed.ownerName === 'string' && parsed.ownerName ? parsed.ownerName : 'Pranav',
          tunnelConfig: parsed.tunnelConfig || {},
        };
        if (!wasEncrypted) {
          // Transparently migrate legacy plaintext state file to AES-256-GCM encrypted vault
          fs.writeFileSync(STATE_FILE, encryptVaultJson(hydrated), 'utf-8');
        }
        return hydrated;
      }
    } catch (err) {
      console.warn('Could not read state file, using defaults:', err);
    }
    return { ...DEFAULT_STATE };
  }

  private saveToDisk() {
    try {
      this.ensureDataDir();
      fs.writeFileSync(STATE_FILE, encryptVaultJson(this.state), 'utf-8');
    } catch (err) {
      console.warn('Could not persist state file:', err);
    }
  }

  public getState(): SolServerState {
    return this.state;
  }

  public getPublicState(): Omit<SolServerState, 'enrolledFaces'> & { enrolledCount: number } {
    const { enrolledFaces, ...rest } = this.state;
    return {
      ...rest,
      enrolledCount: enrolledFaces.length,
    };
  }

  public updateState(partial: Partial<SolServerState>): SolServerState {
    this.state = {
      ...this.state,
      ...partial,
      updatedAt: Date.now(),
    };
    this.saveToDisk();
    return this.state;
  }

  public getTunnelConfig(): TunnelConfig {
    return this.state.tunnelConfig || {};
  }

  public setTunnelConfig(cfg: TunnelConfig): TunnelConfig {
    const clean: TunnelConfig = {
      ngrokDomain: cfg.ngrokDomain?.trim() || '',
      ngrokAuthToken: cfg.ngrokAuthToken?.trim() || '',
      cloudflareToken: cfg.cloudflareToken?.trim() || '',
      customFixedUrl: cfg.customFixedUrl?.trim() || '',
    };
    this.state = {
      ...this.state,
      tunnelConfig: clean,
      updatedAt: Date.now(),
    };
    this.saveToDisk();
    return clean;
  }

  public getEnrolledFaces(): EnrolledFaceSample[] {
    return this.state.enrolledFaces || [];
  }

  public addEnrolledFace(name: string, descriptor: number[]): EnrolledFaceSample[] {
    const cleanName = name.trim() || this.state.ownerName || 'Pranav';
    const sample: EnrolledFaceSample = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      descriptor,
      source: 'camera',
      createdAt: Date.now(),
    };
    const nextSamples = [...(this.state.enrolledFaces || []), sample].slice(-8);
    this.state = {
      ...this.state,
      ownerName: cleanName,
      enrolledFaces: nextSamples,
      updatedAt: Date.now(),
    };
    this.saveToDisk();
    return nextSamples;
  }

  public clearEnrolledFaces(): void {
    this.state = {
      ...this.state,
      enrolledFaces: [],
      updatedAt: Date.now(),
    };
    this.saveToDisk();
  }

  public getTodayProductiveSeconds(): number {
    const key = getTodayDateKey();
    return this.state.productiveByDate[key] || 0;
  }

  public incrementTodayProductiveSeconds(deltaSeconds: number): number {
    const key = getTodayDateKey();
    const current = this.state.productiveByDate[key] || 0;
    const next = current + deltaSeconds;
    this.state.productiveByDate[key] = next;
    this.state.updatedAt = Date.now();
    this.saveToDisk();
    return next;
  }
}

export const laptopStateStore = new LaptopStateStore();
