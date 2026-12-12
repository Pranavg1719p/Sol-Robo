import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';
import { fileURLToPath } from 'url';
import { laptopStateStore, type TunnelConfig } from './stateStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

export type TunnelStatus = 'idle' | 'starting' | 'active' | 'error';

export type TunnelProvider = 'ngrok-fixed' | 'cloudflared-named' | 'custom-fixed' | 'tailscale' | 'cloudflared' | 'ngrok' | 'localhost.run' | 'cloud-host';

export interface PublicTunnelState {
  status: TunnelStatus;
  publicUrl: string | null;
  provider: TunnelProvider | null;
  isFixed: boolean;
  message: string;
}

class PublicTunnelManager {
  private child: ChildProcess | null = null;
  private state: PublicTunnelState = {
    status: 'idle',
    publicUrl: null,
    provider: null,
    isFixed: false,
    message: 'Set a Fixed Permanent Link or click Enable Any-Network Mode.',
  };
  private onUpdate?: (state: PublicTunnelState) => void;

  public setListener(cb: (state: PublicTunnelState) => void) {
    this.onUpdate = cb;
  }

  public getState(): PublicTunnelState {
    return { ...this.state };
  }

  public getEffectiveConfig(): TunnelConfig {
    const saved = laptopStateStore.getTunnelConfig();
    return {
      ngrokDomain: (saved.ngrokDomain || process.env.NGROK_DOMAIN || '').replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
      ngrokAuthToken: saved.ngrokAuthToken || process.env.NGROK_AUTHTOKEN || '',
      cloudflareToken: saved.cloudflareToken || process.env.CLOUDFLARE_TUNNEL_TOKEN || '',
      customFixedUrl: (saved.customFixedUrl || process.env.SOL_FIXED_URL || '').replace(/\/+$/, ''),
    };
  }

  private emit(partial: Partial<PublicTunnelState>) {
    this.state = { ...this.state, ...partial };
    this.onUpdate?.(this.getState());
  }

  private getBinaryName(): string {
    return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  }

  private getLocalBinaryPath(): string {
    return path.join(DATA_DIR, this.getBinaryName());
  }

  private getCloudflaredDownloadUrl(): string | null {
    const plat = process.platform;
    const arch = process.arch;
    if (plat === 'win32') {
      return arch === 'ia32'
        ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe'
        : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
    }
    if (plat === 'linux') {
      return arch === 'arm64'
        ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64'
        : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
    }
    if (plat === 'darwin') {
      return arch === 'arm64'
        ? 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-arm64.tgz'
        : 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64.tgz';
    }
    return null;
  }

  private async checkBinaryExists(cmd: string): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const proc = spawn(cmd, ['--version'], { stdio: 'ignore', windowsHide: true });
        proc.on('error', () => resolve(false));
        proc.on('close', (code) => resolve(code === 0));
      } catch {
        resolve(false);
      }
    });
  }

  private async runCommandCapture(cmd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        let out = '';
        const proc = spawn(cmd, args, { windowsHide: true });
        const timer = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // Ignore
          }
          resolve(null);
        }, timeoutMs);

        proc.stdout?.on('data', (d) => (out += d.toString()));
        proc.stderr?.on('data', (d) => (out += d.toString()));
        proc.on('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          resolve(code === 0 ? out : null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  private async detectTailscaleFunnelUrl(): Promise<string | null> {
    if (!(await this.checkBinaryExists('tailscale'))) return null;
    const out = await this.runCommandCapture('tailscale', ['funnel', 'status', '--json'], 3000);
    if (!out) return null;
    const match = out.match(/https:\/\/[a-z0-9.-]+\.ts\.net/i);
    return match?.[0] || null;
  }

  private async downloadFileFollowingRedirects(url: string, dest: string, depth = 0): Promise<void> {
    if (depth > 5) throw new Error('Too many redirects');
    await new Promise<void>((resolve, reject) => {
      const client = url.startsWith('https:') ? https : http;
      const req = client.get(url, { headers: { 'User-Agent': 'SOL-Laptop-Server' } }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          this.downloadFileFollowingRedirects(res.headers.location, dest, depth + 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`Download failed (${res.statusCode})`));
          return;
        }
        const tmp = `${dest}.tmp`;
        const file = fs.createWriteStream(tmp);
        res.pipe(file);
        file.on('finish', () => {
          file.close(() => {
            try {
              fs.renameSync(tmp, dest);
              if (process.platform !== 'win32') {
                fs.chmodSync(dest, 0o755);
              }
              resolve();
            } catch (e) {
              reject(e);
            }
          });
        });
        file.on('error', (err) => {
          fs.unlink(tmp, () => {});
          reject(err);
        });
      });
      req.on('error', reject);
      req.setTimeout(45000, () => {
        req.destroy(new Error('Download timed out'));
      });
    });
  }

  private async resolveCloudflaredCommand(): Promise<string | null> {
    if (await this.checkBinaryExists('cloudflared')) {
      return 'cloudflared';
    }
    const localBin = this.getLocalBinaryPath();
    if (fs.existsSync(localBin) && (await this.checkBinaryExists(localBin))) {
      return localBin;
    }
    const downloadUrl = this.getCloudflaredDownloadUrl();
    if (!downloadUrl || downloadUrl.endsWith('.tgz')) {
      return null;
    }
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      this.emit({ message: 'Downloading Cloudflare Tunnel client (~35MB)...' });
      await this.downloadFileFollowingRedirects(downloadUrl, localBin);
      if (await this.checkBinaryExists(localBin)) {
        return localBin;
      }
    } catch {
      // Fallback below
    }
    return null;
  }

  public async restartWithNewConfig(localPort: number): Promise<PublicTunnelState> {
    this.stop();
    return this.start(localPort);
  }

  public async start(
    localPort: number,
    preferred?: 'auto' | 'cloudflared' | 'ngrok' | 'localhost.run'
  ): Promise<PublicTunnelState> {
    if (this.state.status === 'active' && this.state.publicUrl) {
      return this.getState();
    }
    if (this.state.status === 'starting') {
      return this.getState();
    }

    this.stop();
    this.emit({
      status: 'starting',
      publicUrl: null,
      provider: null,
      isFixed: false,
      message: 'Connecting Any-Network HTTPS Tunnel...',
    });

    const cfg = this.getEffectiveConfig();

    // FIXED LINK PRIORITY 1: ngrok Static Free Domain (--domain=<your-fixed.ngrok-free.app>)
    if (cfg.ngrokDomain && (!preferred || preferred === 'auto' || preferred === 'ngrok')) {
      const fixedNg = await this.spawnNgrokFixed(localPort, cfg.ngrokDomain, cfg.ngrokAuthToken || undefined);
      if (fixedNg.status === 'active') return fixedNg;
    }

    // FIXED LINK PRIORITY 2: Cloudflare Named Tunnel Token
    if (cfg.cloudflareToken && (!preferred || preferred === 'auto' || preferred === 'cloudflared')) {
      const cfCmd = await this.resolveCloudflaredCommand();
      if (cfCmd) {
        const cfNamed = await this.spawnCloudflaredToken(cfCmd, cfg.cloudflareToken, cfg.customFixedUrl || null);
        if (cfNamed.status === 'active') return cfNamed;
      }
    }

    // FIXED LINK PRIORITY 3: User-configured custom fixed URL (e.g. Tailscale Funnel / reverse proxy / Cloudflare hostname)
    if (cfg.customFixedUrl && /^https?:\/\//i.test(cfg.customFixedUrl)) {
      this.emit({
        status: 'active',
        publicUrl: cfg.customFixedUrl,
        provider: 'custom-fixed',
        isFixed: true,
        message: '1 Fixed Permanent URL active! Save this once to iPhone Home Screen.',
      });
      return this.getState();
    }

    // FIXED LINK PRIORITY 4: Active Tailscale Funnel if already running on laptop
    if (!preferred || preferred === 'auto') {
      const tsUrl = await this.detectTailscaleFunnelUrl();
      if (tsUrl) {
        this.emit({
          status: 'active',
          publicUrl: tsUrl,
          provider: 'tailscale',
          isFixed: true,
          message: 'Permanent Tailscale Funnel URL active!',
        });
        return this.getState();
      }
    }

    // FALLBACKS (Dynamic quick URLs when no fixed domain/token has been configured yet)
    if (preferred === 'ngrok') {
      const ngStarted = await this.spawnNgrok(localPort);
      if (ngStarted.status === 'active') return ngStarted;
    }

    if (preferred === 'localhost.run') {
      const sshStarted = await this.spawnLocalhostRun(localPort);
      if (sshStarted.status === 'active') return sshStarted;
    }

    if (!preferred || preferred === 'auto' || preferred === 'cloudflared') {
      const cfCmd = await this.resolveCloudflaredCommand();
      if (cfCmd) {
        const started = await this.spawnCloudflared(cfCmd, localPort);
        if (started.status === 'active') return started;
      }
    }

    if ((!preferred || preferred === 'auto') && (await this.checkBinaryExists('ngrok'))) {
      const ngStarted = await this.spawnNgrok(localPort);
      if (ngStarted.status === 'active') return ngStarted;
    }

    if (!preferred || preferred === 'auto') {
      const sshStarted = await this.spawnLocalhostRun(localPort);
      if (sshStarted.status === 'active') return sshStarted;
    }

    this.emit({
      status: 'error',
      publicUrl: null,
      provider: null,
      isFixed: false,
      message:
        'Could not open automatic tunnel. Configure your 1 Fixed Link (ngrok static domain or Cloudflare token) or check internet.',
    });
    return this.getState();
  }

  private async spawnNgrokFixed(
    localPort: number,
    domain: string,
    authToken?: string
  ): Promise<PublicTunnelState> {
    const hasNgrok = await this.checkBinaryExists('ngrok');
    if (!hasNgrok) {
      this.emit({
        message: 'ngrok CLI not found on laptop. Install ngrok from ngrok.com/download for a 100% Fixed Permanent Link.',
      });
      return this.getState();
    }

    if (authToken) {
      await this.runCommandCapture('ngrok', ['config', 'add-authtoken', authToken], 5000);
    }

    const fixedUrl = `https://${domain}`;

    return new Promise((resolve) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeout: ReturnType<typeof setTimeout> | null = null;

      const done = (st: PublicTunnelState) => {
        if (!settled) {
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          if (timeout) clearTimeout(timeout);
          resolve(st);
        }
      };

      const proc = spawn('ngrok', ['http', `--domain=${domain}`, String(localPort), '--log=stdout'], {
        windowsHide: true,
      });
      this.child = proc;

      const parseText = (chunk: Buffer) => {
        const text = chunk.toString();
        if (text.includes('started tunnel') || text.includes(domain)) {
          this.emit({
            status: 'active',
            publicUrl: fixedUrl,
            provider: 'ngrok-fixed',
            isFixed: true,
            message: 'Fixed Permanent ngrok URL LIVE! Add to iPhone Home Screen once — never changes!',
          });
          done(this.getState());
        }
      };

      proc.stdout?.on('data', parseText);
      proc.stderr?.on('data', parseText);

      pollTimer = setInterval(() => {
        http
          .get('http://127.0.0.1:4040/api/tunnels', (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => {
              try {
                const json = JSON.parse(body);
                const httpsTunnel = (json.tunnels || []).find((t: any) =>
                  String(t.public_url || '').startsWith('https://')
                );
                if (httpsTunnel?.public_url) {
                  this.emit({
                    status: 'active',
                    publicUrl: httpsTunnel.public_url,
                    provider: 'ngrok-fixed',
                    isFixed: true,
                    message: 'Fixed Permanent ngrok URL LIVE! Add to iPhone Home Screen once — never changes!',
                  });
                  done(this.getState());
                }
              } catch {
                // Retry
              }
            });
          })
          .on('error', () => {});
      }, 700);

      proc.on('error', () => done(this.getState()));
      proc.on('close', () => {
        if (this.child === proc) this.child = null;
        if (this.state.status === 'active') {
          this.emit({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'Fixed ngrok tunnel stopped.',
          });
        }
        done(this.getState());
      });

      timeout = setTimeout(() => {
        if (!settled) {
          try {
            proc.kill();
          } catch {
            // Ignore
          }
          done(this.getState());
        }
      }, 12000);
    });
  }

  private spawnCloudflaredToken(
    cmd: string,
    token: string,
    configuredUrl: string | null
  ): Promise<PublicTunnelState> {
    return new Promise((resolve) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const done = (st: PublicTunnelState) => {
        if (!settled) {
          settled = true;
          if (timeout) clearTimeout(timeout);
          resolve(st);
        }
      };

      const proc = spawn(cmd, ['tunnel', '--no-autoupdate', 'run', '--token', token], {
        windowsHide: true,
      });
      this.child = proc;

      const handleOutput = (chunk: Buffer) => {
        const text = chunk.toString();
        if (text.includes('Registered tunnel connection') || text.includes('Connection registered')) {
          this.emit({
            status: 'active',
            publicUrl: configuredUrl || 'https://<your-cloudflare-domain>',
            provider: 'cloudflared-named',
            isFixed: true,
            message: 'Fixed Permanent Cloudflare Tunnel Connected!',
          });
          done(this.getState());
        }
      };

      proc.stdout?.on('data', handleOutput);
      proc.stderr?.on('data', handleOutput);
      proc.on('error', () => done(this.getState()));
      proc.on('close', () => {
        if (this.child === proc) this.child = null;
        if (this.state.status === 'active') {
          this.emit({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'Named Cloudflare tunnel stopped.',
          });
        }
        done(this.getState());
      });

      timeout = setTimeout(() => {
        if (!settled) {
          if (configuredUrl) {
            this.emit({
              status: 'active',
              publicUrl: configuredUrl,
              provider: 'cloudflared-named',
              isFixed: true,
              message: 'Fixed Cloudflare Tunnel running!',
            });
          }
          done(this.getState());
        }
      }, 10000);
    });
  }

  private async spawnNgrok(localPort: number): Promise<PublicTunnelState> {
    const hasNgrok = await this.checkBinaryExists('ngrok');
    if (!hasNgrok) return this.getState();

    return new Promise((resolve) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeout: ReturnType<typeof setTimeout> | null = null;

      const done = (st: PublicTunnelState) => {
        if (!settled) {
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          if (timeout) clearTimeout(timeout);
          resolve(st);
        }
      };

      const proc = spawn('ngrok', ['http', String(localPort), '--log=stdout'], {
        windowsHide: true,
      });
      this.child = proc;

      const parseText = (chunk: Buffer) => {
        const text = chunk.toString();
        const match = text.match(/https:\/\/[a-z0-9.-]+\.ngrok(?:-free)?\.(?:app|io|dev)/i);
        if (match && match[0]) {
          this.emit({
            status: 'active',
            publicUrl: match[0],
            provider: 'ngrok',
            isFixed: false,
            message: 'ngrok Tunnel active (tip: paste your free ngrok Static Domain to lock 1 permanent URL!).',
          });
          done(this.getState());
        }
      };

      proc.stdout?.on('data', parseText);
      proc.stderr?.on('data', parseText);

      pollTimer = setInterval(() => {
        http
          .get('http://127.0.0.1:4040/api/tunnels', (res) => {
            let body = '';
            res.on('data', (d) => (body += d));
            res.on('end', () => {
              try {
                const json = JSON.parse(body);
                const httpsTunnel = (json.tunnels || []).find((t: any) =>
                  String(t.public_url || '').startsWith('https://')
                );
                if (httpsTunnel?.public_url) {
                  this.emit({
                    status: 'active',
                    publicUrl: httpsTunnel.public_url,
                    provider: 'ngrok',
                    isFixed: false,
                    message: 'ngrok Tunnel active (tip: paste your free ngrok Static Domain to lock 1 permanent URL!).',
                  });
                  done(this.getState());
                }
              } catch {
                // Retry next tick
              }
            });
          })
          .on('error', () => {});
      }, 800);

      proc.on('error', () => done(this.getState()));
      proc.on('close', () => {
        if (this.child === proc) this.child = null;
        if (this.state.status === 'active') {
          this.emit({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'ngrok tunnel stopped.',
          });
        }
        done(this.getState());
      });

      timeout = setTimeout(() => {
        if (!settled) {
          try {
            proc.kill();
          } catch {
            // Ignore
          }
          done(this.getState());
        }
      }, 12000);
    });
  }

  private spawnCloudflared(cmd: string, localPort: number): Promise<PublicTunnelState> {
    return new Promise((resolve) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const done = (st: PublicTunnelState) => {
        if (!settled) {
          settled = true;
          if (timeout) clearTimeout(timeout);
          resolve(st);
        }
      };

      const proc = spawn(cmd, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`], {
        windowsHide: true,
      });
      this.child = proc;

      const handleOutput = (chunk: Buffer) => {
        const text = chunk.toString();
        const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && match[0]) {
          this.emit({
            status: 'active',
            publicUrl: match[0],
            provider: 'cloudflared',
            isFixed: false,
            message: 'Temporary Any-Network Link active (set a Free ngrok Static Domain below for 1 Fixed URL).',
          });
          done(this.getState());
        }
      };

      proc.stdout?.on('data', handleOutput);
      proc.stderr?.on('data', handleOutput);
      proc.on('error', () => done(this.getState()));
      proc.on('close', () => {
        if (this.child === proc) this.child = null;
        if (this.state.status === 'active') {
          this.emit({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'Public tunnel stopped.',
          });
        }
        done(this.getState());
      });

      timeout = setTimeout(() => {
        if (!settled) {
          try {
            proc.kill();
          } catch {
            // Ignore
          }
          done(this.getState());
        }
      }, 16000);
    });
  }

  private spawnLocalhostRun(localPort: number): Promise<PublicTunnelState> {
    return new Promise((resolve) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const done = (st: PublicTunnelState) => {
        if (!settled) {
          settled = true;
          if (timeout) clearTimeout(timeout);
          resolve(st);
        }
      };

      try {
        const proc = spawn(
          'ssh',
          [
            '-o',
            'BatchMode=yes',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            'UserKnownHostsFile=/dev/null',
            '-o',
            'ServerAliveInterval=30',
            '-R',
            `80:127.0.0.1:${localPort}`,
            'nokey@localhost.run',
          ],
          { windowsHide: true }
        );
        this.child = proc;

        const handleOutput = (chunk: Buffer) => {
          const text = chunk.toString();
          const match = text.match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
          if (match && match[0]) {
            this.emit({
              status: 'active',
              publicUrl: match[0],
              provider: 'localhost.run',
              isFixed: false,
              message: 'Any-Network SSH HTTPS Tunnel LIVE!',
            });
            done(this.getState());
          }
        };

        proc.stdout?.on('data', handleOutput);
        proc.stderr?.on('data', handleOutput);
        proc.on('error', () => done(this.getState()));
        proc.on('close', () => {
          if (this.child === proc) this.child = null;
          if (this.state.status === 'active') {
            this.emit({
              status: 'idle',
              publicUrl: null,
              provider: null,
              isFixed: false,
              message: 'Public tunnel closed.',
            });
          }
          done(this.getState());
        });

        timeout = setTimeout(() => {
          if (!settled) {
            try {
              proc.kill();
            } catch {
              // Ignore
            }
            done(this.getState());
          }
        }, 12000);
      } catch {
        done(this.getState());
      }
    });
  }

  public stop(): PublicTunnelState {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // Ignore
      }
      this.child = null;
    }
    this.emit({
      status: 'idle',
      publicUrl: null,
      provider: null,
      isFixed: false,
      message: 'Public Any-Network Tunnel stopped.',
    });
    return this.getState();
  }
}

export const publicTunnelManager = new PublicTunnelManager();
