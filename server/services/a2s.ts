import dgram from 'dgram';
import dns from 'dns/promises';
import net from 'net';
import type { A2SPlayerEntry, A2SServerInfo } from '../../src/types/tracker.ts';
import { getSteamServersAtAddress } from './steam.ts';

const A2S_TIMEOUT_MS = 2800;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export async function resolvePublicIpv4(host: string): Promise<string> {
  const cleanHost = host.trim();
  if (!cleanHost) {
    throw new Error('Пустой адрес сервера');
  }
  if (net.isIPv4(cleanHost)) {
    if (isPrivateOrReservedIpv4(cleanHost)) {
      throw new Error('Запросы к локальным и приватным IP-адресам запрещены');
    }
    return cleanHost;
  }
  if (net.isIPv6(cleanHost)) {
    throw new Error('IPv6-адреса не поддерживаются для A2S');
  }
  const resolved = await dns.lookup(cleanHost, { family: 4 });
  if (isPrivateOrReservedIpv4(resolved.address)) {
    throw new Error('Домен указывает на приватный IP-адрес');
  }
  return resolved.address;
}

class ByteReader {
  private buf: Buffer;
  public offset = 0;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  readUInt8(): number {
    const val = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return val;
  }

  readUInt16LE(): number {
    const val = this.buf.readUInt16LE(this.offset);
    this.offset += 2;
    return val;
  }

  readInt32LE(): number {
    const val = this.buf.readInt32LE(this.offset);
    this.offset += 4;
    return val;
  }

  readFloatLE(): number {
    const val = this.buf.readFloatLE(this.offset);
    this.offset += 4;
    return val;
  }

  skip(bytes: number): void {
    this.offset = Math.min(this.buf.length, this.offset + bytes);
  }

  readCString(): string {
    const end = this.buf.indexOf(0x00, this.offset);
    if (end === -1) {
      const str = this.buf.toString('utf8', this.offset);
      this.offset = this.buf.length;
      return str;
    }
    const str = this.buf.toString('utf8', this.offset, end);
    this.offset = end + 1;
    return str;
  }

  hasRemaining(needed = 1): boolean {
    return this.offset + needed <= this.buf.length;
  }
}

/**
 * Supports single (-1) and Source Engine multi-packet split (-2) UDP responses.
 */
function sendUdpPacket(ip: string, port: number, payload: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const chunks = new Map<number, Buffer>();
    let expectedTotal: number | null = null;
    let settled = false;

    const finish = (buf: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(buf);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      reject(err);
    };

    const timer = setTimeout(() => {
      if (chunks.size > 0) {
        const ordered = Array.from(chunks.entries())
          .sort((a, b) => a[0] - b[0])
          .map((x) => x[1]);
        finish(Buffer.concat(ordered));
      } else {
        fail(new Error(`Таймаут ответа от ${ip}:${port}`));
      }
    }, A2S_TIMEOUT_MS);

    socket.on('error', (err) => fail(err));

    socket.on('message', (msg) => {
      if (msg.length < 5) return;
      const header = msg.readInt32LE(0);
      if (header === -1) {
        finish(msg);
        return;
      }
      if (header === -2 && msg.length >= 12) {
        const packetId = msg.readInt32LE(4);
        const total = msg.readUInt8(8);
        const packetNum = msg.readUInt8(9);
        const isCompressed = (packetId & 0x80000000) !== 0;
        const startOffset = isCompressed ? 18 : 12;
        if (msg.length > startOffset) {
          expectedTotal = total;
          chunks.set(packetNum, msg.subarray(startOffset));
          if (expectedTotal > 0 && chunks.size >= expectedTotal) {
            const ordered = Array.from(chunks.entries())
              .sort((a, b) => a[0] - b[0])
              .map((x) => x[1]);
            finish(Buffer.concat(ordered));
          }
        }
      }
    });

    socket.send(payload, port, ip, (err) => {
      if (err) fail(err);
    });
  });
}

function buildA2SInfoPacket(challenge?: Buffer): Buffer {
  const header = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]);
  const query = Buffer.from('Source Engine Query\0', 'ascii');
  if (challenge) {
    return Buffer.concat([header, query, challenge]);
  }
  return Buffer.concat([header, query]);
}

function buildA2SPlayerPacket(challenge: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x55]), challenge]);
}

function parseRustKeywords(keywords: string): {
  cp?: number;
  mp?: number;
  qp?: number;
  wipeAt?: string;
} {
  const out: { cp?: number; mp?: number; qp?: number; wipeAt?: string } = {};
  if (!keywords) return out;
  for (const tag of keywords.split(',')) {
    const t = tag.trim();
    if (/^cp\d+$/i.test(t)) {
      out.cp = Number(t.slice(2));
    } else if (/^mp\d+$/i.test(t)) {
      out.mp = Number(t.slice(2));
    } else if (/^qp\d+$/i.test(t)) {
      out.qp = Number(t.slice(2));
    } else if (/^born\d+$/i.test(t)) {
      const ts = Number(t.slice(4));
      if (ts > 1_500_000_000 && ts < 2_500_000_000) {
        out.wipeAt = new Date(ts * 1000).toISOString();
      }
    }
  }
  return out;
}

async function queryA2SInfoRaw(ip: string, port: number): Promise<{
  info: Omit<A2SServerInfo, 'playerList' | 'queriedAt'>;
}> {
  const start = Date.now();
  let res = await sendUdpPacket(ip, port, buildA2SInfoPacket());
  const pingMs = Date.now() - start;

  // Challenge response (0x41 'A')
  if (res.length >= 9 && res.readInt32LE(0) === -1 && res[4] === 0x41) {
    const challenge = res.subarray(5, 9);
    res = await sendUdpPacket(ip, port, buildA2SInfoPacket(challenge));
  }

  if (res.length < 6 || res.readInt32LE(0) !== -1 || res[4] !== 0x49) {
    throw new Error('Сервер вернул неподдерживаемый формат A2S_INFO');
  }

  const reader = new ByteReader(res.subarray(5));
  reader.readUInt8(); // protocol
  const name = reader.readCString();
  const map = reader.readCString();
  const folder = reader.readCString();
  const game = reader.readCString();
  const appId = reader.readUInt16LE();
  let players = reader.readUInt8();
  let maxPlayers = reader.readUInt8();
  const bots = reader.readUInt8();
  const serverTypeByte = reader.readUInt8();
  const envByte = reader.readUInt8();
  const visibility = reader.readUInt8();
  const vac = reader.readUInt8();
  const version = reader.hasRemaining() ? reader.readCString() : '';

  let edfGamePort: number | undefined;
  let queuePlayers: number | undefined;
  let wipeAt: string | null = null;
  let effectiveAppId = appId;

  // Parse Extended Data Flag (EDF) to fix Rust >255 player overflow & extract wipe/gamePort
  if (reader.hasRemaining(1)) {
    const edf = reader.readUInt8();
    if ((edf & 0x80) !== 0 && reader.hasRemaining(2)) {
      edfGamePort = reader.readUInt16LE();
    }
    if ((edf & 0x10) !== 0 && reader.hasRemaining(8)) {
      reader.skip(8); // SteamID
    }
    if ((edf & 0x40) !== 0 && reader.hasRemaining(2)) {
      reader.skip(2); // Spec port
      if (reader.hasRemaining()) reader.readCString(); // Spec name
    }
    if ((edf & 0x20) !== 0 && reader.hasRemaining()) {
      const keywords = reader.readCString();
      const rustMeta = parseRustKeywords(keywords);
      if (typeof rustMeta.cp === 'number' && rustMeta.cp >= 0) {
        players = rustMeta.cp;
      }
      if (typeof rustMeta.mp === 'number' && rustMeta.mp > 0) {
        maxPlayers = rustMeta.mp;
      }
      if (typeof rustMeta.qp === 'number') {
        queuePlayers = rustMeta.qp;
      }
      if (rustMeta.wipeAt) {
        wipeAt = rustMeta.wipeAt;
      }
    }
    if ((edf & 0x01) !== 0 && reader.hasRemaining(8)) {
      const low32 = reader.readInt32LE() >>> 0;
      reader.skip(4);
      const gameIdApp = low32 & 0x00ffffff;
      if (!effectiveAppId && gameIdApp > 0) {
        effectiveAppId = gameIdApp;
      }
    }
  }

  const serverType =
    serverTypeByte === 0x64
      ? 'Dedicated'
      : serverTypeByte === 0x6c
        ? 'Non-Dedicated'
        : 'SourceTV';
  const environment =
    envByte === 0x6c ? 'Linux' : envByte === 0x77 ? 'Windows' : 'macOS';

  return {
    info: {
      ip,
      port,
      gamePort: edfGamePort,
      name,
      map,
      folder,
      game,
      appId: effectiveAppId,
      players,
      maxPlayers,
      queuePlayers,
      bots,
      serverType,
      environment,
      passwordProtected: visibility === 1,
      vacEnabled: vac === 1,
      version,
      wipeAt,
      pingMs,
    },
  };
}

async function queryA2SPlayersRaw(ip: string, port: number): Promise<A2SPlayerEntry[]> {
  const initialChallenge = Buffer.from([0xff, 0xff, 0xff, 0xff]);
  let res = await sendUdpPacket(ip, port, buildA2SPlayerPacket(initialChallenge));

  if (res.length >= 9 && res.readInt32LE(0) === -1 && res[4] === 0x41) {
    const challenge = res.subarray(5, 9);
    res = await sendUdpPacket(ip, port, buildA2SPlayerPacket(challenge));
  }

  if (res.length < 6 || res.readInt32LE(0) !== -1 || res[4] !== 0x44) {
    return [];
  }

  const reader = new ByteReader(res.subarray(5));
  const count = reader.readUInt8();
  const players: A2SPlayerEntry[] = [];

  for (let i = 0; i < count && reader.hasRemaining(9); i++) {
    const index = reader.readUInt8();
    const name = reader.readCString();
    if (!reader.hasRemaining(8)) break;
    const score = reader.readInt32LE();
    const durationRaw = reader.readFloatLE();
    const durationSeconds =
      Number.isFinite(durationRaw) && durationRaw >= 0 && durationRaw < 1_000_000
        ? Math.round(durationRaw)
        : 0;
    if (name.trim()) {
      players.push({ index, name, score, durationSeconds });
    }
  }

  return players.sort((a, b) => b.durationSeconds - a.durationSeconds);
}

export async function queryA2SServer(host: string, port: number): Promise<A2SServerInfo> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Некорректный порт сервера (1–65535)');
  }
  const ip = await resolvePublicIpv4(host);

  let resolvedPort = port;
  let knownGamePort: number | undefined;
  let rawInfo: Omit<A2SServerInfo, 'playerList' | 'queriedAt'> | null = null;
  let lastError: Error | null = null;

  try {
    rawInfo = (await queryA2SInfoRaw(ip, port)).info;
  } catch (err) {
    lastError = err instanceof Error ? err : new Error('A2S error');
  }

  // Fallback: if user pasted a client.connect gamePort (e.g. 10000 or 28015), resolve real queryPort via Steam GetServersAtAddress + common offsets
  if (!rawInfo) {
    const candidatePorts = new Set<number>();
    const steamServers = await getSteamServersAtAddress(ip).catch(() => []);
    for (const s of steamServers) {
      const pMatch = s.addr.match(/:(\d+)$/);
      const qPort = pMatch ? Number(pMatch[1]) : 0;
      if (qPort > 0 && qPort <= 65535) {
        if (s.gameport === port) {
          knownGamePort = s.gameport;
          candidatePorts.add(qPort);
        }
      }
    }
    for (const s of steamServers) {
      const pMatch = s.addr.match(/:(\d+)$/);
      const qPort = pMatch ? Number(pMatch[1]) : 0;
      if (qPort > 0 && qPort <= 65535) {
        if (!knownGamePort && s.gameport) knownGamePort = s.gameport;
        candidatePorts.add(qPort);
      }
    }
    if (port + 1 <= 65535) candidatePorts.add(port + 1);
    if (port + 10 <= 65535) candidatePorts.add(port + 10);
    candidatePorts.delete(port);

    for (const altPort of candidatePorts) {
      try {
        rawInfo = (await queryA2SInfoRaw(ip, altPort)).info;
        resolvedPort = altPort;
        break;
      } catch {
        // Keep trying
      }
    }
  }

  if (!rawInfo) {
    throw lastError ?? new Error(`Сервер ${ip}:${port} не отвечает на A2S-запрос`);
  }

  if (!rawInfo.gamePort && knownGamePort) {
    rawInfo.gamePort = knownGamePort;
  }

  let playerList: A2SPlayerEntry[] = [];
  try {
    playerList = await queryA2SPlayersRaw(ip, resolvedPort);
  } catch {
    // Some servers disable A2S_PLAYER while keeping A2S_INFO active
  }

  return {
    ...rawInfo,
    port: resolvedPort,
    playerList,
    queriedAt: new Date().toISOString(),
  };
}
