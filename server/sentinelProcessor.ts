import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as tf from '@tensorflow/tfjs';
import * as tfWasm from '@tensorflow/tfjs-backend-wasm';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { type EnrolledFaceSample, laptopStateStore } from './stateStore.ts';

const tfApi: typeof tf = typeof (tf as any).setBackend === 'function' ? tf : ((tf as any).default || tf);
const setWasmPathsFn: (path: string) => void =
  typeof (tfWasm as any).setWasmPaths === 'function'
    ? (tfWasm as any).setWasmPaths
    : (tfWasm as any).default?.setWasmPaths;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MODELS_DIR = path.resolve(__dirname, '..', 'public', 'models');
const FACES_DIR = path.resolve(__dirname, '..', 'faces');
const FACES_PEOPLE_JSON = path.join(FACES_DIR, 'people.json');
const FACES_README_TXT = path.join(FACES_DIR, 'README.txt');
const WASM_DIR = path.resolve(__dirname, '..', 'node_modules', '@tensorflow', 'tfjs-backend-wasm', 'dist') + path.sep;

function formatPersonNameFromFile(fileName: string): string {
  const base = path.basename(fileName, path.extname(fileName));
  const cleaned = base
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/[_-]\d+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Owner';
  return cleaned
    .split(' ')
    .map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  score: number;
  label?: string;
  isRecognized?: boolean;
  distance?: number;
}

export interface FolderPersonSummary {
  name: string;
  count: number;
  files: string[];
}

export type TrackingStatus = 'loading' | 'studying' | 'away' | 'intruder';

export interface SentinelResult {
  trackingStatus: TrackingStatus;
  isAlert: boolean;
  detectedCount: number;
  userBox: NormalizedBox | null;
  intruderBox: NormalizedBox | null;
  productiveSeconds: number;
  clearProgress: number;
  inferenceMs: number;
  processedOn: 'laptop-server';
  modelReady: boolean;
  recognitionReady: boolean;
  enrolledCount: number;
  ownerName: string;
  matchedName: string | null;
  recognizedUser: boolean;
  folderPeople: FolderPersonSummary[];
  facesDir: string;
  timestamp: number;
}

const FACE_MATCH_THRESHOLD = 0.62;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png']);

function euclideanDistance(a: Float32Array | number[], b: number[]): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function dist2d(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeEyeAspectRatio(eyePts: Array<{ x: number; y: number }>): number {
  if (!eyePts || eyePts.length < 6) return 0.25;
  const v1 = dist2d(eyePts[1], eyePts[5]);
  const v2 = dist2d(eyePts[2], eyePts[4]);
  const h = dist2d(eyePts[0], eyePts[3]);
  if (h <= 0.001) return 0.25;
  return (v1 + v2) / (2 * h);
}

class LaptopSentinelProcessor {
  private faceapi: any = null;
  private detectorOptions: any = null;
  private fallbackDetectorOptions: any = null;
  private folderDetectorOptions: any = null;
  private isInitializing = false;
  private isReady = false;
  private recognitionReady = false;
  private isProcessingFrame = false;

  private folderFaces: EnrolledFaceSample[] = [];
  private folderSummaries: FolderPersonSummary[] = [];
  private lastFacesSignature = '';
  private syncPromise: Promise<{ ok: boolean; totalSamples: number; people: FolderPersonSummary[] }> | null = null;

  private trackingStatus: TrackingStatus = 'loading';
  private isAlert = false;
  private isManualAlert = false;
  private detectedCount = 0;
  private userBox: NormalizedBox | null = null;
  private intruderBox: NormalizedBox | null = null;
  private recognizedUser = false;
  private lastMatchedName: string | null = null;
  private lastUserCenter: { x: number; y: number } | null = null;
  private awayStreak = 0;
  private intruderStreak = 0;
  private clearStreak = 0;
  private clearProgress = 0;
  private lastInferenceMs = 0;
  private lastProductiveTickAt = 0;

  private latestFrameBuffer: Buffer | null = null;
  private latestClientConnectedAt = 0;

  public async init(): Promise<void> {
    if (this.isReady || this.isInitializing) return;
    this.isInitializing = true;

    try {
      if (typeof setWasmPathsFn === 'function') {
        setWasmPathsFn(WASM_DIR);
      }
      await tfApi.setBackend('wasm');
      await tfApi.ready();

      this.faceapi = await import('@vladmandic/face-api/dist/face-api.node-wasm.js');
      await this.faceapi.nets.tinyFaceDetector.loadFromDisk(MODELS_DIR);
      this.detectorOptions = new this.faceapi.TinyFaceDetectorOptions({
        inputSize: 320,
        scoreThreshold: 0.28,
      });
      this.fallbackDetectorOptions = new this.faceapi.TinyFaceDetectorOptions({
        inputSize: 416,
        scoreThreshold: 0.2,
      });
      this.folderDetectorOptions = new this.faceapi.TinyFaceDetectorOptions({
        inputSize: 416,
        scoreThreshold: 0.22,
      });

      try {
        await Promise.all([
          this.faceapi.nets.faceLandmark68TinyNet.loadFromDisk(MODELS_DIR),
          this.faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_DIR),
        ]);
        this.recognitionReady = true;
      } catch (recErr) {
        console.warn('Face recognition weights unavailable, using count-based detection:', (recErr as any)?.message);
        this.recognitionReady = false;
      }

      const warmup = tfApi.zeros([216, 384, 3], 'int32');
      if (this.recognitionReady) {
        await this.faceapi.detectAllFaces(warmup, this.detectorOptions).withFaceLandmarks(true).withFaceDescriptors();
      } else {
        await this.faceapi.detectAllFaces(warmup, this.detectorOptions);
      }
      warmup.dispose();

      this.isReady = true;
      this.trackingStatus = 'away';

      await this.syncFacesFolder();

      console.log(
        `Laptop Sentinel AI initialized (backend: ${tfApi.getBackend()}, faceRecognition: ${this.recognitionReady}, folderSamples: ${this.folderFaces.length})`
      );
    } catch (err) {
      console.error('Failed to initialize Laptop Sentinel AI:', err);
    } finally {
      this.isInitializing = false;
    }
  }

  public getFacesDir(): string {
    return FACES_DIR;
  }

  public getFolderSummary(): FolderPersonSummary[] {
    return this.folderSummaries;
  }

  public getAllKnownFaces(): EnrolledFaceSample[] {
    return [...this.folderFaces, ...laptopStateStore.getEnrolledFaces()];
  }

  private decodeImageToTensor(buffer: Buffer): { tensor: tf.Tensor3D; width: number; height: number } {
    const isPng =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;

    if (isPng) {
      const png = PNG.sync.read(buffer);
      const { width, height, data } = png;
      const pixelCount = width * height;
      const rgb = new Int32Array(pixelCount * 3);
      for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
        rgb[j] = data[i];
        rgb[j + 1] = data[i + 1];
        rgb[j + 2] = data[i + 2];
      }
      return {
        tensor: tfApi.tensor3d(rgb, [height, width, 3], 'int32'),
        width,
        height,
      };
    }

    const decoded = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
    const { width, height, data } = decoded;
    const pixelCount = width * height;
    const rgb = new Int32Array(pixelCount * 3);
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      rgb[j] = data[i];
      rgb[j + 1] = data[i + 1];
      rgb[j + 2] = data[i + 2];
    }
    return {
      tensor: tfApi.tensor3d(rgb, [height, width, 3], 'int32'),
      width,
      height,
    };
  }

  private decodeAndResizeIfNeeded(buffer: Buffer): { tensor: tf.Tensor3D; width: number; height: number } {
    const { tensor, width, height } = this.decodeImageToTensor(buffer);
    const maxDim = Math.max(width, height);
    if (maxDim <= 640) {
      return { tensor, width, height };
    }
    const scale = 640 / maxDim;
    const targetH = Math.max(120, Math.round(height * scale));
    const targetW = Math.max(120, Math.round(width * scale));
    const resized = tfApi.tidy(() =>
      tfApi.image.resizeBilinear(tensor.toFloat(), [targetH, targetW]).cast('int32') as tf.Tensor3D
    );
    tensor.dispose();
    return { tensor: resized, width: targetW, height: targetH };
  }

  private matchDescriptor(descriptor: Float32Array | number[], knownFaces: EnrolledFaceSample[]) {
    let minDist = Infinity;
    let bestName: string | null = null;
    for (const sample of knownFaces) {
      const dist = euclideanDistance(descriptor, sample.descriptor);
      if (dist < minDist) {
        minDist = dist;
        bestName = sample.name;
      }
    }
    const isKnown = minDist < FACE_MATCH_THRESHOLD && Boolean(bestName);
    return { isKnown, bestName, minDist };
  }

  private ensureFacesScaffold() {
    if (!fs.existsSync(FACES_DIR)) {
      fs.mkdirSync(FACES_DIR, { recursive: true });
    }
    if (!fs.existsSync(FACES_README_TXT)) {
      try {
        fs.writeFileSync(
          FACES_README_TXT,
          [
            'SOL LOCAL FACES & PERSONAL DATA FOLDER (/faces)',
            '=================================================',
            '',
            'Put photos directly here named after the person (e.g. pranav.png, rohan.jpg)',
            'or inside subfolders (/faces/Pranav/photo1.jpg).',
            'Edit people.json or create <name>.txt to attach personal context for AI.',
            '',
          ].join('\n'),
          'utf-8'
        );
      } catch {
        // Ignore read-only error
      }
    }
    if (!fs.existsSync(FACES_PEOPLE_JSON)) {
      try {
        fs.writeFileSync(
          FACES_PEOPLE_JSON,
          JSON.stringify(
            {
              Pranav: {
                role: 'Creator & Owner',
                preferredLanguage: 'Hinglish',
                interests: 'Robotics, AI, Coding, Electronics',
                notes: 'Main owner of SOL robot. Connect active tasks and reminders when recognized.',
              },
            },
            null,
            2
          ),
          'utf-8'
        );
      } catch {
        // Ignore read-only error
      }
    }
  }

  private computeFacesSignature(): string {
    try {
      if (!fs.existsSync(FACES_DIR)) return '';
      const entries = fs.readdirSync(FACES_DIR, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      const parts: string[] = [];
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(FACES_DIR, entry.name);
        if (entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
          const st = fs.statSync(full);
          parts.push(`f:${entry.name}:${st.size}:${Math.round(st.mtimeMs)}`);
        } else if (entry.isDirectory()) {
          const subFiles = fs
            .readdirSync(full)
            .filter((f) => IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase()))
            .sort();
          for (const sf of subFiles) {
            const st = fs.statSync(path.join(full, sf));
            parts.push(`d:${entry.name}/${sf}:${st.size}:${Math.round(st.mtimeMs)}`);
          }
        }
      }
      return parts.join('|');
    } catch {
      return '';
    }
  }

  public async syncFacesIfChanged(): Promise<void> {
    this.ensureFacesScaffold();
    const sig = this.computeFacesSignature();
    if (sig !== this.lastFacesSignature) {
      await this.syncFacesFolder();
    }
  }

  private async extractDescriptorFromFile(filePath: string): Promise<number[] | null> {
    if (!this.recognitionReady || !this.faceapi) return null;
    let tensor: tf.Tensor3D | null = null;
    try {
      const fileBuffer = fs.readFileSync(filePath);
      const decoded = this.decodeAndResizeIfNeeded(fileBuffer);
      tensor = decoded.tensor;

      let results = await this.faceapi
        .detectAllFaces(tensor, this.folderDetectorOptions || this.detectorOptions)
        .withFaceLandmarks(true)
        .withFaceDescriptors();

      if (!results || results.length === 0) {
        const looseOpts = new this.faceapi.TinyFaceDetectorOptions({
          inputSize: 512,
          scoreThreshold: 0.16,
        });
        results = await this.faceapi
          .detectAllFaces(tensor, looseOpts)
          .withFaceLandmarks(true)
          .withFaceDescriptors();
      }

      if (results && results.length > 0) {
        const largest = [...results].sort(
          (a: any, b: any) =>
            b.detection.box.width * b.detection.box.height - a.detection.box.width * a.detection.box.height
        )[0];
        return Array.from(largest.descriptor as Float32Array);
      }
      return null;
    } finally {
      if (tensor) tensor.dispose();
    }
  }

  public async syncFacesFolder(): Promise<{
    ok: boolean;
    totalSamples: number;
    people: FolderPersonSummary[];
  }> {
    if (this.syncPromise) {
      return this.syncPromise;
    }

    this.syncPromise = (async () => {
      this.ensureFacesScaffold();
      if (!this.isReady) {
        await this.init();
      }

      const nextSamples: EnrolledFaceSample[] = [];
      const summaryMap = new Map<string, { name: string; count: number; files: string[] }>();

      const addToSummary = (personName: string, fileLabel: string, matched: boolean) => {
        const key = personName.toLowerCase();
        const existing = summaryMap.get(key) || { name: personName, count: 0, files: [] };
        existing.files.push(fileLabel);
        if (matched) existing.count += 1;
        summaryMap.set(key, existing);
      };

      try {
        const entries = fs.readdirSync(FACES_DIR, { withFileTypes: true });

        // 1. Flat image files directly inside /faces/ (e.g., /faces/pranav.png -> "Pranav")
        const flatFiles = entries.filter(
          (e) => e.isFile() && !e.name.startsWith('.') && IMAGE_EXTENSIONS.has(path.extname(e.name).toLowerCase())
        );

        for (const fileEntry of flatFiles) {
          const personName = formatPersonNameFromFile(fileEntry.name);
          const filePath = path.join(FACES_DIR, fileEntry.name);
          let matched = false;
          try {
            const desc = await this.extractDescriptorFromFile(filePath);
            if (desc) {
              nextSamples.push({
                id: `flat-${personName}-${fileEntry.name}`,
                name: personName,
                descriptor: desc,
                source: 'folder',
                fileName: fileEntry.name,
                createdAt: Date.now(),
              });
              matched = true;
            }
          } catch (imgErr) {
            console.warn(`Skipped flat face photo ${fileEntry.name}:`, (imgErr as any)?.message);
          }
          addToSummary(personName, fileEntry.name, matched);
        }

        // 2. Subfolder layout (/faces/<PersonName>/*.jpg|png)
        const personDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.'));
        for (const dirEntry of personDirs) {
          const personName = dirEntry.name.trim();
          const personPath = path.join(FACES_DIR, dirEntry.name);
          const files = fs
            .readdirSync(personPath)
            .filter((f) => IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase()));

          for (const file of files) {
            const filePath = path.join(personPath, file);
            let matched = false;
            try {
              const desc = await this.extractDescriptorFromFile(filePath);
              if (desc) {
                nextSamples.push({
                  id: `folder-${personName}-${file}`,
                  name: personName,
                  descriptor: desc,
                  source: 'folder',
                  fileName: file,
                  createdAt: Date.now(),
                });
                matched = true;
              }
            } catch (imgErr) {
              console.warn(`Skipped face photo ${personName}/${file}:`, (imgErr as any)?.message);
            }
            addToSummary(personName, `${dirEntry.name}/${file}`, matched);
          }

          if (files.length === 0 && !summaryMap.has(personName.toLowerCase())) {
            summaryMap.set(personName.toLowerCase(), { name: personName, count: 0, files: [] });
          }
        }
      } catch (err) {
        console.warn('Error scanning /faces folder:', (err as any)?.message);
      }

      const nextSummary = Array.from(summaryMap.values());
      this.folderFaces = nextSamples;
      this.folderSummaries = nextSummary;
      this.lastFacesSignature = this.computeFacesSignature();

      return {
        ok: true,
        totalSamples: nextSamples.length,
        people: nextSummary,
      };
    })();

    try {
      return await this.syncPromise;
    } finally {
      this.syncPromise = null;
    }
  }

  public getPersonDataContext(personName: string): {
    profile: Record<string, any> | null;
    noteText: string;
    contextString: string;
  } {
    const clean = (personName || '').trim();
    const lower = clean.toLowerCase();
    let profile: Record<string, any> | null = null;
    let noteText = '';

    try {
      if (fs.existsSync(FACES_PEOPLE_JSON)) {
        const parsed = JSON.parse(fs.readFileSync(FACES_PEOPLE_JSON, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          const matchKey = Object.keys(parsed).find((k) => k.trim().toLowerCase() === lower);
          if (matchKey && parsed[matchKey] && typeof parsed[matchKey] === 'object') {
            profile = parsed[matchKey];
          }
        }
      }
    } catch {
      // Ignore malformed people.json
    }

    try {
      if (fs.existsSync(FACES_DIR)) {
        const entries = fs.readdirSync(FACES_DIR, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isFile() && entry.name.toLowerCase().endsWith('.txt') && entry.name.toLowerCase() !== 'readme.txt') {
            const stem = formatPersonNameFromFile(entry.name).toLowerCase();
            if (stem === lower) {
              noteText = fs.readFileSync(path.join(FACES_DIR, entry.name), 'utf-8').trim().slice(0, 600);
              break;
            }
          }
        }
      }
    } catch {
      // Ignore txt read error
    }

    const storeState = laptopStateStore.getState();
    const pendingTasks = (storeState.tasks || [])
      .filter((t) => !t.completed)
      .slice(0, 5)
      .map((t) => t.title);
    const productiveMins = Math.round(laptopStateStore.getTodayProductiveSeconds() / 60);

    const parts: string[] = [];
    if (profile) {
      parts.push(`Person Profile (/faces/people.json): ${JSON.stringify(profile)}`);
    }
    if (noteText) {
      parts.push(`Personal Notes (/faces/${clean}.txt): ${noteText}`);
    }
    parts.push(
      `User App Data -> Owner: ${storeState.ownerName}, Reminder: "${storeState.reminder}", Upcoming: ${JSON.stringify(
        storeState.upcomingTask
      )}, Pending Tasks: ${JSON.stringify(pendingTasks)}, Study Today: ${productiveMins} mins.`
    );

    return {
      profile,
      noteText,
      contextString: parts.join('\n'),
    };
  }

  public async saveUploadedFacePhoto(
    personName: string,
    imageBuffer: Buffer,
    ext: 'jpg' | 'png' = 'jpg'
  ): Promise<{ ok: boolean; message: string; people: FolderPersonSummary[]; totalSamples: number }> {
    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length < 128 || imageBuffer.length > 10 * 1024 * 1024) {
      return {
        ok: false,
        message: 'Invalid image payload size.',
        people: this.folderSummaries,
        totalSamples: this.folderFaces.length,
      };
    }

    const isJpeg = imageBuffer[0] === 0xff && imageBuffer[1] === 0xd8 && imageBuffer[2] === 0xff;
    const isPng =
      imageBuffer[0] === 0x89 &&
      imageBuffer[1] === 0x50 &&
      imageBuffer[2] === 0x4e &&
      imageBuffer[3] === 0x47;
    if (!isJpeg && !isPng) {
      return {
        ok: false,
        message: 'Only valid JPEG or PNG images are accepted.',
        people: this.folderSummaries,
        totalSamples: this.folderFaces.length,
      };
    }

    const safeExt: 'jpg' | 'png' = isPng ? 'png' : ext === 'png' && isPng ? 'png' : 'jpg';
    const rawClean = (personName || 'Owner').replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    const cleanName = !rawClean || rawClean === '.' || rawClean === '..' ? 'Owner' : rawClean.slice(0, 40);
    const facesRoot = path.resolve(FACES_DIR);
    const personDir = path.resolve(facesRoot, cleanName);
    if (!personDir.startsWith(facesRoot + path.sep)) {
      return {
        ok: false,
        message: 'Invalid person folder path.',
        people: this.folderSummaries,
        totalSamples: this.folderFaces.length,
      };
    }

    if (!fs.existsSync(personDir)) {
      fs.mkdirSync(personDir, { recursive: true });
    }

    const fileName = `face_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${safeExt}`;
    const fullPath = path.resolve(personDir, fileName);
    if (!fullPath.startsWith(personDir + path.sep)) {
      return {
        ok: false,
        message: 'Invalid target file path.',
        people: this.folderSummaries,
        totalSamples: this.folderFaces.length,
      };
    }
    fs.writeFileSync(fullPath, imageBuffer);

    const syncResult = await this.syncFacesFolder();
    const personEntry = syncResult.people.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
    const faceFound = personEntry ? personEntry.files.includes(fileName) || personEntry.count > 0 : false;

    if (faceFound) {
      laptopStateStore.updateState({ ownerName: cleanName });
    }

    return {
      ok: faceFound,
      message: faceFound
        ? `Saved & indexed photo in /faces/${cleanName}/ (${personEntry?.count || 0} active face sample${
            (personEntry?.count || 0) === 1 ? '' : 's'
          })`
        : `Photo saved in /faces/${cleanName}/${fileName}, but no clear face detected inside that photo.`,
      people: syncResult.people,
      totalSamples: syncResult.totalSamples,
    };
  }

  public deleteFolderPerson(personName: string): { ok: boolean; people: FolderPersonSummary[] } {
    const cleanName = personName.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
    if (!cleanName || cleanName === '.' || cleanName === '..') {
      return { ok: false, people: this.folderSummaries };
    }
    const facesRoot = path.resolve(FACES_DIR);
    const targetDir = path.resolve(facesRoot, cleanName);
    if (!targetDir.startsWith(facesRoot + path.sep)) {
      return { ok: false, people: this.folderSummaries };
    }
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    this.folderFaces = this.folderFaces.filter((s) => s.name.toLowerCase() !== cleanName.toLowerCase());
    this.folderSummaries = this.folderSummaries.filter((p) => p.name.toLowerCase() !== cleanName.toLowerCase());
    return { ok: true, people: this.folderSummaries };
  }

  public setManualAlert(active: boolean): SentinelResult {
    this.isManualAlert = active;
    this.isAlert = active;
    this.clearStreak = 0;
    this.clearProgress = 0;

    if (active) {
      this.trackingStatus = 'intruder';
      if (!this.intruderBox) {
        this.intruderBox = {
          x: 0.34,
          y: 0.22,
          w: 0.32,
          h: 0.42,
          cx: 0.5,
          cy: 0.43,
          score: 0.99,
          label: 'Intruder Alert',
          isRecognized: false,
        };
      }
    } else {
      this.intruderBox = null;
      this.intruderStreak = 0;
      this.trackingStatus = this.lastUserCenter ? 'studying' : 'away';
    }

    return this.getSnapshot();
  }

  public getLatestFrame(): { buffer: Buffer | null; timestamp: number } {
    return {
      buffer: this.latestFrameBuffer,
      timestamp: this.latestClientConnectedAt,
    };
  }

  public getSnapshot(): SentinelResult {
    const knownFaces = this.getAllKnownFaces();
    return {
      trackingStatus: this.trackingStatus,
      isAlert: this.isAlert,
      detectedCount: this.detectedCount,
      userBox: this.userBox,
      intruderBox: this.intruderBox,
      productiveSeconds: laptopStateStore.getTodayProductiveSeconds(),
      clearProgress: this.clearProgress,
      inferenceMs: this.lastInferenceMs,
      processedOn: 'laptop-server',
      modelReady: this.isReady,
      recognitionReady: this.recognitionReady,
      enrolledCount: knownFaces.length,
      ownerName: this.lastMatchedName || laptopStateStore.getState().ownerName || 'Pranav',
      matchedName: this.lastMatchedName,
      recognizedUser: this.recognizedUser,
      folderPeople: this.folderSummaries,
      facesDir: FACES_DIR,
      timestamp: Date.now(),
    };
  }

  public async enrollFaceFromBuffer(
    name: string,
    customBuffer?: Buffer
  ): Promise<{ ok: boolean; message: string; enrolledCount: number; snapshot: SentinelResult }> {
    if (!this.isReady) {
      await this.init();
    }
    if (!this.isReady || !this.recognitionReady) {
      return {
        ok: false,
        message: 'Face recognition model is still loading on laptop.',
        enrolledCount: this.getAllKnownFaces().length,
        snapshot: this.getSnapshot(),
      };
    }

    const frame = customBuffer || this.latestFrameBuffer;
    if (!frame) {
      return {
        ok: false,
        message: 'No camera frame received from iPhone yet. Make sure iPhone camera is active.',
        enrolledCount: this.getAllKnownFaces().length,
        snapshot: this.getSnapshot(),
      };
    }

    let tensor: tf.Tensor3D | null = null;
    try {
      const decoded = this.decodeAndResizeIfNeeded(frame);
      tensor = decoded.tensor;
      let results = await this.faceapi
        .detectAllFaces(tensor, this.detectorOptions)
        .withFaceLandmarks(true)
        .withFaceDescriptors();

      if (!results || results.length === 0) {
        results = await this.faceapi
          .detectAllFaces(tensor, this.fallbackDetectorOptions)
          .withFaceLandmarks(true)
          .withFaceDescriptors();
      }

      if (!results || results.length === 0) {
        return {
          ok: false,
          message: 'No face seen right now. Look straight at the camera in good light and tap again.',
          enrolledCount: this.getAllKnownFaces().length,
          snapshot: this.getSnapshot(),
        };
      }

      const largest = [...results].sort(
        (a: any, b: any) =>
          b.detection.box.width * b.detection.box.height - a.detection.box.width * a.detection.box.height
      )[0];

      const descriptor = Array.from(largest.descriptor as Float32Array);
      laptopStateStore.addEnrolledFace(name, descriptor);
      this.isAlert = false;
      this.isManualAlert = false;
      this.intruderBox = null;
      this.intruderStreak = 0;

      const totalCount = this.getAllKnownFaces().length;
      return {
        ok: true,
        message: `Enrolled ${name}'s Face ID (${totalCount} sample${totalCount > 1 ? 's' : ''})!`,
        enrolledCount: totalCount,
        snapshot: this.getSnapshot(),
      };
    } catch (err: any) {
      return {
        ok: false,
        message: err?.message || 'Could not extract face descriptor.',
        enrolledCount: this.getAllKnownFaces().length,
        snapshot: this.getSnapshot(),
      };
    } finally {
      if (tensor) tensor.dispose();
    }
  }

  // Used by both Startup & continuous Dashboard Background Face Greeting
  public async identifyFaceSilently(jpegBuffer: Buffer): Promise<{
    recognized: boolean;
    matchedName: string | null;
    ownerName: string;
    faceDetected: boolean;
    distance?: number;
  }> {
    const defaultOwner = laptopStateStore.getState().ownerName || 'Pranav';
    if (!this.isReady) {
      await this.init();
    }
    await this.syncFacesIfChanged();
    if (!this.isReady) {
      return { recognized: false, matchedName: null, ownerName: defaultOwner, faceDetected: false };
    }

    let tensor: tf.Tensor3D | null = null;
    try {
      const { tensor: decoded } = this.decodeAndResizeIfNeeded(jpegBuffer);
      tensor = decoded;

      const knownFaces = this.getAllKnownFaces();
      if (this.recognitionReady && knownFaces.length > 0) {
        let results = await this.faceapi
          .detectAllFaces(tensor, this.detectorOptions)
          .withFaceLandmarks(true)
          .withFaceDescriptors();

        if (!results || results.length === 0) {
          results = await this.faceapi
            .detectAllFaces(tensor, this.fallbackDetectorOptions)
            .withFaceLandmarks(true)
            .withFaceDescriptors();
        }

        if (!results || results.length === 0) {
          return { recognized: false, matchedName: null, ownerName: defaultOwner, faceDetected: false };
        }

        // Prioritize matching the largest/closest face in front of SOL
        const sorted = [...results].sort(
          (a: any, b: any) =>
            b.detection.box.width * b.detection.box.height - a.detection.box.width * a.detection.box.height
        );

        let bestMatch = { isKnown: false, bestName: null as string | null, minDist: Infinity };
        for (const det of sorted) {
          const m = this.matchDescriptor(det.descriptor, knownFaces);
          if (m.minDist < bestMatch.minDist) {
            bestMatch = m;
          }
        }

        if (bestMatch.isKnown && bestMatch.bestName) {
          this.lastMatchedName = bestMatch.bestName;
        }

        return {
          recognized: bestMatch.isKnown,
          matchedName: bestMatch.isKnown ? bestMatch.bestName : null,
          ownerName: (bestMatch.isKnown ? bestMatch.bestName : null) || defaultOwner,
          faceDetected: true,
          distance: Number(bestMatch.minDist.toFixed(3)),
        };
      }

      const faces = await this.faceapi.detectAllFaces(tensor, this.detectorOptions);
      return {
        recognized: faces.length === 1,
        matchedName: faces.length === 1 ? defaultOwner : null,
        ownerName: defaultOwner,
        faceDetected: faces.length > 0,
      };
    } catch {
      return { recognized: false, matchedName: null, ownerName: defaultOwner, faceDetected: false };
    } finally {
      if (tensor) tensor.dispose();
    }
  }

  // Meditation Eye-Open Check using 68-point facial landmarks (Eye Aspect Ratio)
  public async analyzeMeditationEyes(jpegBuffer: Buffer): Promise<{
    faceDetected: boolean;
    eyesOpen: boolean;
    ear: number;
  }> {
    if (!this.isReady) {
      await this.init();
    }
    if (!this.isReady || !this.recognitionReady) {
      return { faceDetected: false, eyesOpen: false, ear: 0 };
    }

    let tensor: tf.Tensor3D | null = null;
    try {
      const { tensor: decoded } = this.decodeAndResizeIfNeeded(jpegBuffer);
      tensor = decoded;

      let detections = await this.faceapi
        .detectAllFaces(tensor, this.detectorOptions)
        .withFaceLandmarks(true);

      if (!detections || detections.length === 0) {
        detections = await this.faceapi
          .detectAllFaces(tensor, this.fallbackDetectorOptions)
          .withFaceLandmarks(true);
      }

      if (!detections || detections.length === 0) {
        return { faceDetected: false, eyesOpen: false, ear: 0 };
      }

      const largest = [...detections].sort(
        (a: any, b: any) =>
          b.detection.box.width * b.detection.box.height - a.detection.box.width * a.detection.box.height
      )[0];

      const leftEye = largest.landmarks?.getLeftEye?.() || [];
      const rightEye = largest.landmarks?.getRightEye?.() || [];
      const leftEar = computeEyeAspectRatio(leftEye);
      const rightEar = computeEyeAspectRatio(rightEye);
      const avgEar = Number(((leftEar + rightEar) / 2).toFixed(3));

      // Typically open eyes EAR is ~0.23-0.36 (or ~0.21 from lower chest camera angle); closed eyes EAR is < 0.19
      const eyesOpen = avgEar > 0.205;

      return {
        faceDetected: true,
        eyesOpen,
        ear: avgEar,
      };
    } catch {
      return { faceDetected: false, eyesOpen: false, ear: 0 };
    } finally {
      if (tensor) tensor.dispose();
    }
  }

  public async processJpegFrame(jpegBuffer: Buffer): Promise<SentinelResult> {
    this.latestFrameBuffer = jpegBuffer;
    this.latestClientConnectedAt = Date.now();

    if (!this.isReady) {
      await this.init();
      if (!this.isReady) return this.getSnapshot();
    }

    if (this.isProcessingFrame) {
      return this.getSnapshot();
    }

    this.isProcessingFrame = true;
    const t0 = Date.now();
    let rgbTensor: tf.Tensor3D | null = null;

    try {
      const { tensor, width, height } = this.decodeImageToTensor(jpegBuffer);
      rgbTensor = tensor;

      const knownFaces = this.getAllKnownFaces();
      const defaultOwner = laptopStateStore.getState().ownerName || 'Pranav';
      const useRecognition = this.recognitionReady && knownFaces.length > 0;

      let boxes: NormalizedBox[] = [];

      if (useRecognition) {
        let detections = await this.faceapi
          .detectAllFaces(rgbTensor, this.detectorOptions)
          .withFaceLandmarks(true)
          .withFaceDescriptors();

        if ((!detections || detections.length === 0) && this.fallbackDetectorOptions) {
          detections = await this.faceapi
            .detectAllFaces(rgbTensor, this.fallbackDetectorOptions)
            .withFaceLandmarks(true)
            .withFaceDescriptors();
        }

        boxes = detections
          .map((item: any) => {
            const b = item.detection.box;
            const nx = Math.max(0, Math.min(1, b.x / width));
            const ny = Math.max(0, Math.min(1, b.y / height));
            const nw = Math.max(0.05, Math.min(1 - nx, b.width / width));
            const nh = Math.max(0.05, Math.min(1 - ny, b.height / height));

            const { isKnown, bestName, minDist } = this.matchDescriptor(item.descriptor, knownFaces);

            return {
              x: nx,
              y: ny,
              w: nw,
              h: nh,
              cx: nx + nw / 2,
              cy: ny + nh / 2,
              score: item.detection.score,
              label: isKnown ? (bestName || defaultOwner) : 'Stranger',
              isRecognized: isKnown,
              distance: Number(minDist.toFixed(3)),
            };
          })
          .sort((a: NormalizedBox, b: NormalizedBox) => b.w * b.h - a.w * a.h);
      } else {
        const detections = await this.faceapi.detectAllFaces(rgbTensor, this.detectorOptions);
        boxes = detections
          .map((d: any) => {
            const b = d.box;
            const nx = Math.max(0, Math.min(1, b.x / width));
            const ny = Math.max(0, Math.min(1, b.y / height));
            const nw = Math.max(0.05, Math.min(1 - nx, b.width / width));
            const nh = Math.max(0.05, Math.min(1 - ny, b.height / height));
            return {
              x: nx,
              y: ny,
              w: nw,
              h: nh,
              cx: nx + nw / 2,
              cy: ny + nh / 2,
              score: d.score,
              label: 'Person',
              isRecognized: false,
            };
          })
          .sort((a: NormalizedBox, b: NormalizedBox) => b.w * b.h - a.w * a.h);
      }

      this.detectedCount = boxes.length;
      const now = Date.now();

      if (useRecognition) {
        const ownerFaces = boxes
          .filter((b) => b.isRecognized)
          .sort((a, b) => (a.distance ?? 1) - (b.distance ?? 1));
        const strangers = boxes.filter((b) => !b.isRecognized);

        const primaryOwner = ownerFaces[0] || null;
        this.recognizedUser = Boolean(primaryOwner);
        if (primaryOwner?.label) {
          this.lastMatchedName = primaryOwner.label;
        }

        if (strangers.length > 0) {
          this.awayStreak = 0;
          this.clearStreak = 0;
          this.clearProgress = 0;
          this.lastProductiveTickAt = 0;

          if (primaryOwner) {
            this.lastUserCenter = { x: primaryOwner.cx, y: primaryOwner.cy };
            this.userBox = primaryOwner;
          } else {
            this.userBox = null;
          }

          this.intruderBox = strangers[0];
          this.intruderStreak += 1;

          if (!this.isAlert && (this.intruderStreak >= 2 || strangers[0].score > 0.48)) {
            this.isAlert = true;
            this.isManualAlert = false;
            this.trackingStatus = 'intruder';
          }
        } else if (primaryOwner) {
          this.awayStreak = 0;
          this.intruderStreak = 0;
          this.lastUserCenter = { x: primaryOwner.cx, y: primaryOwner.cy };
          this.userBox = primaryOwner;

          if (this.isAlert && !this.isManualAlert) {
            this.clearStreak += 1;
            this.clearProgress = Math.min(100, Math.round((this.clearStreak / 5) * 100));
            if (this.clearStreak >= 5) {
              this.setManualAlert(false);
            }
          } else if (!this.isAlert) {
            this.intruderBox = null;
            this.trackingStatus = 'studying';

            if (this.lastProductiveTickAt === 0) {
              this.lastProductiveTickAt = now;
            } else if (now - this.lastProductiveTickAt >= 1000) {
              const elapsedSec = Math.floor((now - this.lastProductiveTickAt) / 1000);
              laptopStateStore.incrementTodayProductiveSeconds(elapsedSec);
              this.lastProductiveTickAt += elapsedSec * 1000;
            }
          }
        } else {
          this.awayStreak += 1;
          this.intruderStreak = 0;
          if (this.awayStreak >= 3) {
            this.userBox = null;
            this.recognizedUser = false;
            this.lastProductiveTickAt = 0;

            if (this.isAlert && !this.isManualAlert) {
              this.clearStreak += 1;
              this.clearProgress = Math.min(100, Math.round((this.clearStreak / 5) * 100));
              if (this.clearStreak >= 5) {
                this.setManualAlert(false);
              }
            } else if (!this.isAlert) {
              this.trackingStatus = 'away';
            }
          }
        }
      } else {
        this.recognizedUser = false;
        if (boxes.length === 0) {
          this.awayStreak += 1;
          this.intruderStreak = 0;

          if (this.awayStreak >= 3) {
            this.userBox = null;
            this.lastProductiveTickAt = 0;

            if (this.isAlert && !this.isManualAlert) {
              this.clearStreak += 1;
              this.clearProgress = Math.min(100, Math.round((this.clearStreak / 5) * 100));
              if (this.clearStreak >= 5) {
                this.setManualAlert(false);
              }
            } else if (!this.isAlert) {
              this.trackingStatus = 'away';
            }
          }
        } else if (boxes.length === 1) {
          const primary = { ...boxes[0], label: defaultOwner };
          this.awayStreak = 0;
          this.intruderStreak = 0;
          this.lastUserCenter = { x: primary.cx, y: primary.cy };
          this.userBox = primary;

          if (this.isAlert && !this.isManualAlert) {
            this.clearStreak += 1;
            this.clearProgress = Math.min(100, Math.round((this.clearStreak / 5) * 100));
            if (this.clearStreak >= 5) {
              this.setManualAlert(false);
            }
          } else if (!this.isAlert) {
            this.intruderBox = null;
            this.trackingStatus = 'studying';

            if (this.lastProductiveTickAt === 0) {
              this.lastProductiveTickAt = now;
            } else if (now - this.lastProductiveTickAt >= 1000) {
              const elapsedSec = Math.floor((now - this.lastProductiveTickAt) / 1000);
              laptopStateStore.incrementTodayProductiveSeconds(elapsedSec);
              this.lastProductiveTickAt += elapsedSec * 1000;
            }
          }
        } else {
          this.awayStreak = 0;
          this.clearStreak = 0;
          this.clearProgress = 0;
          this.lastProductiveTickAt = 0;

          let primaryIdx = 0;
          if (this.lastUserCenter) {
            let minDist = Infinity;
            boxes.forEach((box, idx) => {
              const dist = Math.hypot(box.cx - this.lastUserCenter!.x, box.cy - this.lastUserCenter!.y);
              if (dist < minDist) {
                minDist = dist;
                primaryIdx = idx;
              }
            });
          }

          const primaryUser = { ...boxes[primaryIdx], label: defaultOwner };
          const otherPerson = { ...(boxes.find((_, idx) => idx !== primaryIdx) || boxes[1]), label: 'Other Person' };

          this.lastUserCenter = { x: primaryUser.cx, y: primaryUser.cy };
          this.userBox = primaryUser;
          this.intruderBox = otherPerson;

          this.intruderStreak += 1;
          if (!this.isAlert && (this.intruderStreak >= 2 || otherPerson.score > 0.48)) {
            this.isAlert = true;
            this.isManualAlert = false;
            this.trackingStatus = 'intruder';
          }
        }
      }

      this.lastInferenceMs = Date.now() - t0;
    } catch (err) {
      console.warn('Frame decode/inference skipped:', (err as any)?.message);
    } finally {
      if (rgbTensor) rgbTensor.dispose();
      this.isProcessingFrame = false;
    }

    return this.getSnapshot();
  }
}

export const laptopSentinelProcessor = new LaptopSentinelProcessor();
