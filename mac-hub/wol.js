/* ===========================================================================
 * FishPet Mac Hub —— 零依赖 Wake-on-LAN（局域网唤醒）与主机在线探测模块
 * =========================================================================== */
'use strict';

const dgram = require('dgram');
const net = require('net');
const { execFile } = require('child_process');

function parseMacAddress(raw) {
  const clean = String(raw || '').trim().replace(/[:-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(clean)) return null;
  const buf = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) {
    buf[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return buf;
}

function formatMacAddress(raw) {
  const buf = parseMacAddress(raw);
  if (!buf) return '';
  return [...buf].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':');
}

function buildMagicPacket(macRaw) {
  const macBuf = parseMacAddress(macRaw);
  if (!macBuf) throw new Error('无效的 MAC 地址：' + macRaw);
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    macBuf.copy(packet, 6 + i * 6);
  }
  return packet;
}

async function sendUdpOnce(packet, address, port) {
  return await new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (err) => {
      try { sock.close(); } catch {}
      reject(err);
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch {}
      sock.send(packet, 0, packet.length, port, address, (err) => {
        try { sock.close(); } catch {}
        if (err) reject(err);
        else resolve();
      });
    });
  });
}

async function sendMagicPacket(macRaw, options = {}) {
  const packet = buildMagicPacket(macRaw);
  const targets = [];
  if (options.subnetBroadcast) targets.push(String(options.subnetBroadcast).trim());
  targets.push(String(options.broadcast || '255.255.255.255').trim());
  const uniqueTargets = [...new Set(targets.filter(Boolean))];
  const ports = Array.isArray(options.ports) && options.ports.length ? options.ports : [9, 7];
  const pulses = Math.max(1, Math.min(5, Number(options.pulses) || 3));

  let sentCount = 0;
  let lastErr = null;
  for (let p = 0; p < pulses; p++) {
    for (const addr of uniqueTargets) {
      for (const port of ports) {
        try {
          await sendUdpOnce(packet, addr, port);
          sentCount++;
        } catch (err) {
          lastErr = err;
        }
      }
    }
    if (p < pulses - 1) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  if (!sentCount && lastErr) throw lastErr;
  return { ok: true, mac: formatMacAddress(macRaw), sentCount, targets: uniqueTargets };
}

function tcpProbe(ip, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', (err) => {
      // ECONNREFUSED means the host OS TCP stack actively responded -> host IS online!
      finish(Boolean(err && err.code === 'ECONNREFUSED'));
    });
    sock.connect(port, ip);
  });
}

function icmpPing(ip, timeoutMs = 1800) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const args = isWin
      ? ['-n', '1', '-w', String(timeoutMs), ip]
      : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ip];
    execFile('ping', args, { timeout: timeoutMs + 1000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

async function probeHostOnline(ip, options = {}) {
  const host = String(ip || '').trim();
  if (!host) return false;
  const timeoutMs = Number(options.timeoutMs) || 1600;
  if (await icmpPing(host, timeoutMs)) return true;
  const ports = Array.isArray(options.tcpPorts) && options.tcpPorts.length
    ? options.tcpPorts
    : [445, 3389, 135, 47989];
  const results = await Promise.all(ports.map((p) => tcpProbe(host, p, timeoutMs)));
  return results.some(Boolean);
}

async function wakeAndWait({ mac, ip, subnetBroadcast = '192.168.1.255', maxWaitSec = 90, intervalSec = 5 } = {}) {
  const sendRes = await sendMagicPacket(mac, { subnetBroadcast });
  if (!ip) return { ...sendRes, online: null, waitedSec: 0 };
  const started = Date.now();
  const deadline = started + maxWaitSec * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
    const up = await probeHostOnline(ip);
    if (up) {
      return { ...sendRes, online: true, waitedSec: Math.round((Date.now() - started) / 1000) };
    }
  }
  return { ...sendRes, online: false, waitedSec: maxWaitSec };
}

module.exports = {
  parseMacAddress,
  formatMacAddress,
  buildMagicPacket,
  sendMagicPacket,
  probeHostOnline,
  wakeAndWait,
};
