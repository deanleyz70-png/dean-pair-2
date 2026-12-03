const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const pino = require('pino');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const QRCode = require('qrcode');

const app = express();
const PORT = Number(process.env.PORT || 1318);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_ROOT = path.join(__dirname, 'sessions');
const SHORT_ROOT = path.join(__dirname, 'short_sessions');

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });
const jobs = new Map();

app.use(express.json({ limit: '64kb' }));
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

function cleanNumber(value) { return String(value || '').replace(/[^0-9]/g, ''); }
function safeFileName(name) { return /^[A-Za-z0-9_.:-]+$/.test(name) && !name.includes('..'); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function encodeSessionLong(files) {
  const bundle = { format: 'DEAN-ULTRA-MULTIFILE-1', files };
  return 'DEAN-ULTRA~' + Buffer.from(JSON.stringify(bundle), 'utf8').toString('base64url');
}

async function encodeSessionShort(files) {
  await fsp.mkdir(SHORT_ROOT, { recursive: true });
  const shortCode = crypto.randomBytes(4).toString('base64url').replace(/[^A-Za-z0-9]/g, '').substring(0,6) || Math.random().toString(36).substring(2,8);
  const code = shortCode.length >= 6 ? shortCode : Math.random().toString(36).substring(2,8);
  const bundle = { format: 'DEAN-ULTRA-MULTIFILE-1', files };
  await fsp.writeFile(path.join(SHORT_ROOT, `${code}.json`), JSON.stringify(bundle, null, 2), 'utf8');
  return `DEAN-ULTRA~${code}`;
}

async function readSessionFiles(dir) {
  const files = {};
  async function walk(currentDir, relativeDir = '') {
    const names = await fsp.readdir(currentDir);
    for (const name of names) {
      if (!safeFileName(name)) continue;
      const full = path.join(currentDir, name);
      const stat = await fsp.stat(full);
      const relative = relativeDir ? path.join(relativeDir, name) : name;
      if (stat.isDirectory()) { await walk(full, relative); }
      else if (stat.isFile()) { files[relative.replace(/\\/g, '/')] = await fsp.readFile(full, 'utf8'); }
    }
  }
  await walk(dir);
  if (!files['creds.json']) throw new Error('WhatsApp credentials were not saved yet.');
  return files;
}

async function getLiveWaWebVersion() {
  const res = await fetch('https://web.whatsapp.com/sw.js', { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`WhatsApp Web version lookup failed (${res.status})`);
  const body = await res.text();
  const candidates = [];
  const patterns = [/(?:WA_VERSION|WABrowserVersion|version)\s*[:=]\s*["'](\d+\.\d+\.\d+)["']/gi,/(?:\[|\()\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:\]|\))/g];
  for (const re of patterns) { let m; while ((m = re.exec(body)) !== null) { const v = m[1].includes('.') ? m[1].split('.').map(Number) : [Number(m[1]), Number(m[2]), Number(m[3])]; if (v.length === 3 && v.every(Number.isFinite)) candidates.push(v); } }
  const valid = candidates.filter(v => v[0] === 2 && v[1] === 3000 && v[2] > 0);
  if (!valid.length) throw new Error('Could not determine the current WhatsApp Web version.');
  valid.sort((a, b) => a[2] - b[2]);
  return valid[valid.length - 1];
}

async function removeJob(job, removeDir = true) {
  if (!job) return;
  clearTimeout(job.timer);
  try { if (job.sock) job.sock.end(undefined); } catch {}
  if (removeDir) { try { await fsp.rm(job.dir, { recursive: true, force: true }); } catch {} }
  jobs.delete(job.id);
}

async function startPairing(phoneNumber) {
  await fsp.mkdir(SESSION_ROOT, { recursive: true });
  const id = crypto.randomBytes(18).toString('hex');
  const dir = path.join(SESSION_ROOT, id);
  await fsp.mkdir(dir, { recursive: true });
  const job = { id, dir, phoneNumber, code: null, qr: null, status: 'starting', sessionId: null, error: null, sock: null, timer: null, reconnecting: false, pairingRequested: false, pairingAttempts: 0, qrCount: 0 };
  jobs.set(id, job);
  const auth = await useMultiFileAuthState(dir);
  const state = auth.state;
  const saveCreds = auth.saveCreds;

  async function createSocket() {
    if (job.status === 'ready' || job.status === 'error') return;
    let version;
    try { version = await getLiveWaWebVersion(); }
    catch (err) { console.warn(`[${job.id}] live WA version lookup failed, using fallback`); version = [2, 3000, 1056109635]; }

    const sock = makeWASocket({
      auth: state, logger,
      ...(version ? { version } : {}),
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
    });
    job.sock = sock;
    job.reconnecting = false;

    sock.ev.on('creds.update', async () => { try { await saveCreds(); } catch (err) { console.error(`[${job.id}] credential save failed: ${err.message}`); } });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr, isNewLogin } = update;
      if (qr) {
        try { job.qr = await QRCode.toDataURL(qr, { margin: 1, width: 320 }); job.qrCount++; if (!job.code) job.status = 'qr'; }
        catch (err) { job.error = 'QR code could not be rendered.'; }
      }
      if (isNewLogin) job.status = 'restarting';
      if (connection === 'connecting' && !state.creds.registered && !job.code && !job.pairingRequested) {
        requestCode().catch(err => { job.pairingRequested = false; job.status = 'error'; job.error = err?.message || 'Could not generate the pairing code.'; });
      }
      if (connection === 'open') {
        try {
          await saveCreds();
          const files = await readSessionFiles(dir);
          const shortCode = await encodeSessionShort(files);
          const longId = encodeSessionLong(files);
          job.sessionId = longId;
console.log(`LONG sent: ${longId.length} chars | SHORT backup: ${shortCode}`);
          job.status = 'ready';
          job.code = null; job.qr = null;
          try {
            await sleep(1500);
            const userJid = phoneNumber + '@s.whatsapp.net';
            await sock.sendMessage(userJid, { text: `\`\`\`${job.sessionId}\`\`\`` });
            await sleep(800);
            await sock.sendMessage(userJid, { text: `*DEAN ULTRA - CONNECTED ✅*\n\nYour session has been sent above. Tap the Copy icon on it.\n\n*HOW TO DEPLOY:*\n1. Fork the repo: https://github.com/deanleyz70-png/DEAN-ULTRA-\n2. Deploy on Pterodactyl / Render\n3. Paste SESSION_ID in env as SESSION_ID\n4. Start bot\n5. In WhatsApp type \`.menu\` to see commands\n\n*NEED HELP?*\nSupport: https://wa.me/26777763889\n\n> Do NOT share your session with anyone.` });
            console.log(`[${job.id}] Session sent to ${phoneNumber}`);
          } catch (sendErr) { console.log(`[${job.id}] Failed to send session DM: ${sendErr.message}`); }
          setTimeout(() => removeJob(job), 2 * 60 * 1000).unref();
        } catch (err) { job.status = 'error'; job.error = err?.message || 'Connected, but the session could not be exported.'; }
        return;
      }
      if (connection === 'close' && job.status !== 'ready') {
        const code = new Boom(lastDisconnect?.error)?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) { job.status = 'error'; job.error = 'WhatsApp logged out before the session was created.'; return; }
        if (code === DisconnectReason.restartRequired || state.creds.registered || job.status === 'restarting') {
          if (!job.reconnecting) { job.reconnecting = true; job.status = 'restarting'; try { sock.end(undefined); } catch {} await sleep(100); await createSocket(); }
          return;
        }
        job.status = 'error'; job.error = `WhatsApp connection closed (code ${code || 'unknown'}). Start a new pairing and try again.`;
      }
    });
  }

  async function requestCode() {
    if (job.pairingRequested || state.creds.registered || job.code || job.status === 'error') return;
    job.pairingRequested = true; job.status = 'starting'; await sleep(2500);
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (state.creds.registered || job.code || job.status === 'error') return;
      job.pairingAttempts = attempt;
      try { const code = await job.sock.requestPairingCode(phoneNumber); if (code) { job.code = code; job.status = 'waiting'; return; } }
      catch (err) { job.error = err?.message || 'Pairing code request failed.'; if (attempt < 3) await sleep(1500); }
    }
    job.pairingRequested = false; job.status = 'error'; job.error = 'Could not generate a WhatsApp pairing code after several attempts. Start a new pairing and try again.';
  }

  await createSocket();
  job.timer = setTimeout(() => removeJob(job), 10 * 60 * 1000);
  job.timer.unref();
  return job;
}

app.post('/api/pair', async (req, res) => {
  try { const phone = cleanNumber(req.body?.phone); if (phone.length < 8 || phone.length > 15) return res.status(400).json({ error: 'Enter a valid WhatsApp number with country code, digits only.' }); const job = await startPairing(phone); res.json({ id: job.id }); }
  catch (err) { res.status(500).json({ error: err?.message || 'Unable to start pairing.' }); }
});

app.get('/api/pair/:id', (req, res) => { const job = jobs.get(req.params.id); if (!job) return res.status(404).json({ error: 'Pairing session expired or not found.' }); res.json({ status: job.status, code: job.code, qr: job.qr, qrCount: job.qrCount, error: job.error, sessionId: job.status === 'ready' ? job.sessionId : null }); });

app.delete('/api/pair/:id', async (req, res) => { const job = jobs.get(req.params.id); if (job) await removeJob(job); res.json({ ok: true }); });

app.get('/session/:code', async (req,res) => {
  try { const code = req.params.code.replace(/[^A-Za-z0-9_-]/g,''); const filePath = path.join(SHORT_ROOT, `${code}.json`); const data = await fsp.readFile(filePath, 'utf8'); const bundle = JSON.parse(data); const longId = encodeSessionLong(bundle.files); res.json({ short: `DEAN-ULTRA~${code}`, long: longId, bundle }); }
  catch(e){ res.status(404).json({ error: 'Session not found' }); }
});

app.get('/api/session/:code', async (req,res) => {
  try { const code = req.params.code.replace(/[^A-Za-z0-9_-]/g,''); const filePath = path.join(SHORT_ROOT, `${code}.json`); const data = await fsp.readFile(filePath, 'utf8'); res.type('application/json').send(data); }
  catch(e){ res.status(404).json({ error: 'Session not found' }); }
});

app.get('/health', (req, res) => res.json({ ok: true, service: 'DEAN-ULTRA PairSite', version: 'V5-SHORT-ID' }));

(async () => {
  await fsp.mkdir(SESSION_ROOT, { recursive: true });
  await fsp.mkdir(SHORT_ROOT, { recursive: true });
  app.listen(PORT, HOST, () => console.log(`DEAN-ULTRA PairSite V5 SHORT-ID listening on ${HOST}:${PORT}`));
})();
