import { spawn, type ChildProcess } from 'child_process';
import { laptopStateStore } from './stateStore.ts';

export type TunnelStatus = 'idle' | 'starting' | 'active' | 'error';

export interface PublicTunnelState {
  status: TunnelStatus;
  publicUrl: string | null;
  provider: string | null;
  isFixed?: boolean;
  message: string;
}

class PublicTunnelManager {
  private proc: ChildProcess | null = null;
  private state: PublicTunnelState = {
    status: 'idle',
    publicUrl: null,
    provider: null,
    isFixed: false,
    message: 'Starts a free encrypted HTTPS tunnel from your laptop — no hotspot needed.',
  };

  public getState(): PublicTunnelState {
    return { ...this.state };
  }

  public getEffectiveConfig() {
    const saved = laptopStateStore.getTunnelConfig();
    const customFixedUrl = saved.customFixedUrl || process.env.SOL_FIXED_PUBLIC_URL || '';
    const cloudflareToken = saved.cloudflareToken || process.env.CLOUDFLARE_TUNNEL_TOKEN || '';
    const ngrokAuthToken = saved.ngrokAuthToken || process.env.NGROK_AUTHTOKEN || '';
    const ngrokDomain = saved.ngrokDomain || process.env.NGROK_DOMAIN || '';
    return {
      hasCustomFixedUrl: Boolean(customFixedUrl),
      hasCloudflareToken: Boolean(cloudflareToken),
      hasNgrokConfig: Boolean(ngrokAuthToken),
      ngrokDomain,
      customFixedUrl,
    };
  }

  public stop(): PublicTunnelState {
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      this.proc = null;
    }
    this.state = {
      status: 'idle',
      publicUrl: null,
      provider: null,
      isFixed: false,
      message: 'Public tunnel stopped.',
    };
    return this.getState();
  }

  public async restartWithNewConfig(port: number): Promise<PublicTunnelState> {
    this.stop();
    return await this.start(port);
  }

  public async start(port: number, preferredProvider?: string): Promise<PublicTunnelState> {
    const cfg = laptopStateStore.getTunnelConfig();
    const customUrl = (cfg.customFixedUrl || process.env.SOL_FIXED_PUBLIC_URL || '').trim();
    const cfToken = (cfg.cloudflareToken || process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
    const ngrokDomain = (cfg.ngrokDomain || process.env.NGROK_DOMAIN || '').trim();
    const ngrokToken = (cfg.ngrokAuthToken || process.env.NGROK_AUTHTOKEN || '').trim();

    if (customUrl && /^https?:\/\//i.test(customUrl)) {
      this.state = {
        status: 'active',
        publicUrl: customUrl.replace(/\/+$/, ''),
        provider: 'custom-fixed',
        isFixed: true,
        message: 'Connected via fixed public HTTPS URL.',
      };
      return this.getState();
    }

    this.stop();
    this.state = {
      status: 'starting',
      publicUrl: null,
      provider: preferredProvider || (cfToken || !ngrokToken ? 'cloudflared' : 'ngrok'),
      isFixed: Boolean(cfToken || ngrokDomain),
      message: 'Starting encrypted public tunnel...',
    };

    if (preferredProvider === 'ngrok' || (!cfToken && ngrokToken && preferredProvider !== 'cloudflared')) {
      return await this.spawnNgrok(port, ngrokToken, ngrokDomain);
    }

    return await this.spawnCloudflared(port, cfToken);
  }

  private async spawnCloudflared(port: number, token: string): Promise<PublicTunnelState> {
    const args = token
      ? ['tunnel', '--no-autoupdate', 'run', '--token', token]
      : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];

    return await new Promise<PublicTunnelState>((resolve) => {
      let settled = false;
      const done = (next: PublicTunnelState) => {
        if (settled) return;
        settled = true;
        this.state = next;
        resolve(this.getState());
      };

      try {
        const child = spawn('cloudflared', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.proc = child;

        const timer = setTimeout(() => {
          done({
            status: token ? 'active' : 'error',
            publicUrl: null,
            provider: 'cloudflared',
            isFixed: Boolean(token),
            message: token
              ? 'Named Cloudflare tunnel running (open your Cloudflare hostname).'
              : 'cloudflared tunnel timed out.',
          });
        }, 9000);

        const handleLine = (chunk: Buffer) => {
          const text = chunk.toString('utf-8');
          const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
          if (match) {
            clearTimeout(timer);
            done({
              status: 'active',
              publicUrl: match[0],
              provider: 'cloudflared',
              isFixed: false,
              message: 'Public HTTPS tunnel active.',
            });
          }
        };

        child.stdout?.on('data', handleLine);
        child.stderr?.on('data', handleLine);
        child.on('error', () => {
          clearTimeout(timer);
          this.proc = null;
          done({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'cloudflared not installed on laptop; use LAN HTTPS (:3443) or install cloudflared.',
          });
        });
        child.on('exit', () => {
          if (this.proc === child) this.proc = null;
        });
      } catch {
        done({
          status: 'idle',
          publicUrl: null,
          provider: null,
          isFixed: false,
          message: 'Could not launch cloudflared.',
        });
      }
    });
  }

  private async spawnNgrok(port: number, token: string, domain: string): Promise<PublicTunnelState> {
    const args = ['http', String(port), '--log=stdout'];
    if (domain) args.push(`--domain=${domain}`);
    const env = token ? { ...process.env, NGROK_AUTHTOKEN: token } : process.env;

    return await new Promise<PublicTunnelState>((resolve) => {
      let settled = false;
      const done = (next: PublicTunnelState) => {
        if (settled) return;
        settled = true;
        this.state = next;
        resolve(this.getState());
      };

      try {
        const child = spawn('ngrok', args, { stdio: ['ignore', 'pipe', 'pipe'], env });
        this.proc = child;

        const timer = setTimeout(() => {
          done({
            status: domain ? 'active' : 'error',
            publicUrl: domain ? `https://${domain}` : null,
            provider: 'ngrok',
            isFixed: Boolean(domain),
            message: domain ? `Fixed ngrok domain active.` : 'ngrok timed out.',
          });
        }, 8000);

        const handleOutput = (chunk: Buffer) => {
          const text = chunk.toString('utf-8');
          const match = text.match(/url=(https:\/\/[^\s]+)/);
          if (match) {
            clearTimeout(timer);
            done({
              status: 'active',
              publicUrl: match[1],
              provider: 'ngrok',
              isFixed: Boolean(domain),
              message: 'ngrok HTTPS tunnel active.',
            });
          }
        };

        child.stdout?.on('data', handleOutput);
        child.stderr?.on('data', handleOutput);
        child.on('error', () => {
          clearTimeout(timer);
          this.proc = null;
          done({
            status: 'idle',
            publicUrl: null,
            provider: null,
            isFixed: false,
            message: 'ngrok not found on laptop.',
          });
        });
        child.on('exit', () => {
          if (this.proc === child) this.proc = null;
        });
      } catch {
        done({
          status: 'idle',
          publicUrl: null,
          provider: null,
          isFixed: false,
          message: 'Could not launch ngrok.',
        });
      }
    });
  }
}

export const publicTunnelManager = new PublicTunnelManager();
