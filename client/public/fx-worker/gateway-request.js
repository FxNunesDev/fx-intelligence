// HTTPS client with a per-request Tailscale IP lookup; TLS still validates the .ts.net hostname.
'use strict';

const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const MAX = 1024 * 1024;
const chunks = [];
let size = 0;
process.stdin.on('data', (chunk) => {
  size += chunk.length;
  if (size > MAX) {
    process.stderr.write('request payload too large\n');
    process.exit(2);
  }
  chunks.push(chunk);
});
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { process.stderr.write('invalid request payload\n'); process.exit(2); }

  const host = String(input.host || '').replace(/\.$/, '').toLowerCase();
  const address = String(input.address || '');
  const reqPath = String(input.path || '');
  if (!/^[a-z0-9.-]+\.ts\.net$/.test(host) ||
      !/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:\d{1,3})\.(?:\d{1,3})$/.test(address)) {
    process.stderr.write('invalid gateway target\n'); process.exit(2); return;
  }

  let token = '';
  if (input.token) {
    token = String(input.token);
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) { process.stderr.write('invalid worker token\n'); process.exit(2); return; }
  }
  const lookup = (_hostname, options, callback) => options?.all
    ? callback(null, [{ address, family: 4 }])
    : callback(null, address, 4);

  // Modo download: artefatos portáteis (JDK/Ghidra/REA) em streaming para arquivo local.
  if (input.download && typeof input.download === 'object') {
    const out = typeof input.download.out === 'string' ? input.download.out : '';
    if (!/^\/v1\/workers\/[0-9a-f-]{36}\/artifacts\/[a-z0-9.-]+$/i.test(reqPath) || !token || !out) {
      process.stderr.write('invalid download target\n'); process.exit(2); return;
    }
    try { fs.mkdirSync(path.dirname(out), { recursive: true }); } catch { }
    const request = https.request({
      hostname: host, servername: host, port: 4752, path: reqPath, method: 'GET',
      headers: { authorization: `Bearer ${token}` }, lookup, timeout: 1_800_000,
    }, (response) => {
      if (response.statusCode < 200 || response.statusCode >= 300) {
        const parts = []; let n = 0;
        response.on('data', (chunk) => { n += chunk.length; if (n <= MAX) parts.push(chunk); });
        response.on('end', () => {
          let reason = '';
          try { reason = String(JSON.parse(Buffer.concat(parts).toString('utf8')).error || '').slice(0, 180); } catch { }
          process.stderr.write(`gateway HTTP ${response.statusCode}${reason ? `: ${reason}` : ''}\n`);
          process.exitCode = 1;
        });
        return;
      }
      let bytes = 0;
      const file = fs.createWriteStream(out);
      response.on('data', (chunk) => { bytes += chunk.length; });
      response.pipe(file);
      file.on('finish', () => file.close(() => {
        process.stdout.write(JSON.stringify({ ok: true, bytes }));
      }));
      file.on('error', (error) => { process.stderr.write(`download write failed: ${error.message}\n`); process.exitCode = 1; });
    });
    request.on('timeout', () => request.destroy(new Error('gateway download timed out')));
    request.on('error', (error) => {
      process.stderr.write(`gateway download failed: ${error.code || error.message}\n`);
      process.exitCode = 1;
    });
    request.end();
    return;
  }

  if (!/^\/v1\/(?:pair|workers\/[0-9a-f-]{36}\/(?:poll|heartbeat|report))$/.test(reqPath) ||
      !input.body || typeof input.body !== 'object' || Array.isArray(input.body)) {
    process.stderr.write('invalid gateway target or path\n'); process.exit(2); return;
  }

  const body = Buffer.from(JSON.stringify(input.body));
  const headers = { 'content-type': 'application/json', 'content-length': body.length };
  if (token) headers.authorization = `Bearer ${token}`;
  const request = https.request({
    hostname: host,
    servername: host,
    port: 4752,
    path: reqPath,
    method: 'POST',
    headers,
    lookup,
    timeout: 30_000,
  }, (response) => {
    const parts = [];
    let responseSize = 0;
    response.on('data', (chunk) => {
      responseSize += chunk.length;
      if (responseSize > MAX) { request.destroy(new Error('gateway response too large')); return; }
      parts.push(chunk);
    });
    response.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8');
      if (response.statusCode < 200 || response.statusCode >= 300) {
        let reason = '';
        try { reason = String(JSON.parse(text).error || '').slice(0, 180); } catch { }
        process.stderr.write(`gateway HTTP ${response.statusCode}${reason ? `: ${reason}` : ''}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(text);
    });
  });
  request.on('timeout', () => request.destroy(new Error('gateway request timed out')));
  request.on('error', (error) => {
    process.stderr.write(`gateway request failed: ${error.code || error.message}\n`);
    process.exitCode = 1;
  });
  request.end(body);
});
