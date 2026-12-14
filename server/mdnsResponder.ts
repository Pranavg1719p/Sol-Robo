import dgram from 'dgram';
import os from 'os';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const TARGET_HOST = 'sol-robot.local';

function getPrimaryLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const fam = String(net.family);
      if ((fam === 'IPv4' || fam === '4') && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

function encodeDnsName(host: string): Buffer {
  const labels = host.split('.').filter(Boolean);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const b = Buffer.from(label, 'utf-8');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function buildMdnsAResponse(txId: number, host: string, ipv4: string): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(txId, 0);
  header.writeUInt16BE(0x8400, 2); // Standard authoritative response
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(1, 6); // 1 answer
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  const qname = encodeDnsName(host);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(1, 0); // Type A
  meta.writeUInt16BE(0x8001, 2); // Class IN + cache flush
  meta.writeUInt32BE(120, 4); // TTL 120s
  meta.writeUInt16BE(4, 8); // IPv4 length

  const ipBytes = Buffer.from(ipv4.split('.').map((n) => parseInt(n, 10) & 0xff));
  return Buffer.concat([header, qname, meta, ipBytes]);
}

function parseFirstQuestionName(msg: Buffer): string {
  if (msg.length < 13) return '';
  let idx = 12;
  const labels: string[] = [];
  while (idx < msg.length) {
    const len = msg[idx];
    if (len === 0) break;
    if ((len & 0xc0) === 0xc0) break;
    idx += 1;
    if (idx + len > msg.length) break;
    labels.push(msg.subarray(idx, idx + len).toString('utf-8'));
    idx += len;
  }
  return labels.join('.').toLowerCase();
}

class SolMdnsResponder {
  private socket: dgram.Socket | null = null;
  private running = false;

  public start() {
    if (this.running) return;
    const ip = getPrimaryLanIpv4();
    if (!ip) return;

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', () => {
        this.stop();
      });

      sock.on('message', (msg) => {
        if (msg.length < 12) return;
        const flags = msg.readUInt16BE(2);
        if ((flags & 0x8000) !== 0) return; // Ignore responses
        const qname = parseFirstQuestionName(msg);
        if (qname === TARGET_HOST) {
          const currentIp = getPrimaryLanIpv4();
          if (!currentIp) return;
          const resp = buildMdnsAResponse(msg.readUInt16BE(0), TARGET_HOST, currentIp);
          try {
            sock.send(resp, 0, resp.length, MDNS_PORT, MDNS_ADDR);
          } catch {
            // Ignore transient send error
          }
        }
      });

      sock.bind(MDNS_PORT, () => {
        this.running = true;
        try {
          sock.addMembership(MDNS_ADDR);
          sock.setMulticastLoopback(true);
        } catch {
          // Ignore multicast membership error
        }
        console.log(`[SOL mDNS] Advertising http://${TARGET_HOST} -> ${ip} (Zero ESP32 re-code across Windows/Linux!)`);
      });
    } catch {
      this.running = false;
    }
  }

  public stop() {
    this.running = false;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore
      }
      this.socket = null;
    }
  }
}

export const solMdnsResponder = new SolMdnsResponder();
