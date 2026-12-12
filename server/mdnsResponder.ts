import dgram from 'dgram';
import os from 'os';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const HOSTNAMES = ['sol-robot.local', 'sol-laptop.local'];

function getPrimaryLanIpv4(): string | null {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];

  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || String(net.family) === '4';
      if (isV4 && !net.internal && net.address) {
        candidates.push(net.address);
      }
    }
  }

  if (candidates.length === 0) return null;
  // Prefer typical home/office Wi-Fi LAN ranges (192.168.x.x, 10.x.x.x)
  const preferred =
    candidates.find((ip) => ip.startsWith('192.168.')) ||
    candidates.find((ip) => ip.startsWith('10.')) ||
    candidates.find((ip) => /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip));
  return preferred || candidates[0];
}

function encodeDnsName(hostname: string): Buffer {
  const labels = hostname
    .replace(/\.$/, '')
    .split('.')
    .filter(Boolean);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    const len = Buffer.from([buf.length]);
    parts.push(len, buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function decodeDnsName(packet: Buffer, offset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let pos = offset;
  let jumped = false;
  let endOffset = offset;
  let guard = 0;

  while (pos < packet.length && guard++ < 64) {
    const len = packet[pos];
    if (len === 0) {
      if (!jumped) endOffset = pos + 1;
      return { name: labels.join('.').toLowerCase(), nextOffset: endOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= packet.length) return null;
      const ptr = ((len & 0x3f) << 8) | packet[pos + 1];
      if (!jumped) endOffset = pos + 2;
      jumped = true;
      pos = ptr;
      continue;
    }
    if (pos + 1 + len > packet.length) return null;
    labels.push(packet.subarray(pos + 1, pos + 1 + len).toString('utf8'));
    pos += 1 + len;
    if (!jumped) endOffset = pos;
  }
  return null;
}

function buildMdnsAResponse(txId: number, hostname: string, ipv4: string): Buffer | null {
  const octets = ipv4.split('.').map((n) => Number(n));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }

  const header = Buffer.alloc(12);
  header.writeUInt16BE(txId, 0); // Transaction ID (0 for mDNS)
  header.writeUInt16BE(0x8400, 2); // Standard response, Authoritative Answer (AA=1)
  header.writeUInt16BE(0, 4); // QDCOUNT
  header.writeUInt16BE(1, 6); // ANCOUNT
  header.writeUInt16BE(0, 8); // NSCOUNT
  header.writeUInt16BE(0, 10); // ARCOUNT

  const nameBuf = encodeDnsName(hostname);
  const rrTail = Buffer.alloc(14);
  rrTail.writeUInt16BE(1, 0); // TYPE = A
  rrTail.writeUInt16BE(0x8001, 2); // CLASS = IN + cache flush
  rrTail.writeUInt32BE(60, 4); // TTL = 60s (fast handoff when switching laptops)
  rrTail.writeUInt16BE(4, 8); // RDLENGTH = 4
  rrTail[10] = octets[0];
  rrTail[11] = octets[1];
  rrTail[12] = octets[2];
  rrTail[13] = octets[3];

  return Buffer.concat([header, nameBuf, rrTail]);
}

export class SolMdnsResponder {
  private socket: dgram.Socket | null = null;
  private announceTimer: NodeJS.Timeout | null = null;
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;

    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = sock;

      sock.on('error', (err) => {
        console.warn(`[SOL mDNS] UDP 5353 unavailable (${err.message}). ESP32 can still use LAN IP or tunnel.`);
      });

      sock.on('message', (msg, rinfo) => {
        if (msg.length < 12) return;
        const flags = msg.readUInt16BE(2);
        // Only answer queries (QR bit 0x8000 == 0)
        if ((flags & 0x8000) !== 0) return;

        const qdCount = msg.readUInt16BE(4);
        if (qdCount === 0 || qdCount > 16) return;

        let offset = 12;
        const txId = msg.readUInt16BE(0);
        const lanIp = getPrimaryLanIpv4();
        if (!lanIp) return;

        for (let i = 0; i < qdCount; i++) {
          const decoded = decodeDnsName(msg, offset);
          if (!decoded || decoded.nextOffset + 4 > msg.length) break;
          const qType = msg.readUInt16BE(decoded.nextOffset);
          const qClassRaw = msg.readUInt16BE(decoded.nextOffset + 2);
          const unicastRequested = (qClassRaw & 0x8000) !== 0;
          offset = decoded.nextOffset + 4;

          const matchedHost = HOSTNAMES.find((h) => decoded.name === h);
          if (matchedHost && (qType === 1 || qType === 255)) {
            const resp = buildMdnsAResponse(txId, matchedHost, lanIp);
            if (!resp) continue;
            const destAddr = unicastRequested ? rinfo.address : MDNS_ADDR;
            const destPort = unicastRequested ? rinfo.port : MDNS_PORT;
            sock.send(resp, destPort, destAddr, () => {});
          }
        }
      });

      sock.bind(MDNS_PORT, '0.0.0.0', () => {
        try {
          sock.addMembership(MDNS_ADDR);
          sock.setMulticastTTL(255);
          sock.setMulticastLoopback(true);
        } catch {
          // Non-fatal on restricted interfaces
        }

        const ip = getPrimaryLanIpv4();
        if (ip) {
          console.log(`[SOL mDNS] Advertising http://sol-robot.local -> ${ip} (Zero ESP32 re-code across Windows/Linux!)`);
          this.announce();
        }
        this.announceTimer = setInterval(() => this.announce(), 25000);
      });
    } catch (err) {
      console.warn('[SOL mDNS] Init warning:', (err as Error)?.message || err);
    }
  }

  announce(): void {
    if (!this.socket) return;
    const lanIp = getPrimaryLanIpv4();
    if (!lanIp) return;
    for (const host of HOSTNAMES) {
      const packet = buildMdnsAResponse(0, host, lanIp);
      if (packet) {
        this.socket.send(packet, MDNS_PORT, MDNS_ADDR, () => {});
      }
    }
  }

  stop(): void {
    if (this.announceTimer) {
      clearInterval(this.announceTimer);
      this.announceTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore
      }
      this.socket = null;
    }
    this.started = false;
  }
}

export const solMdnsResponder = new SolMdnsResponder();
