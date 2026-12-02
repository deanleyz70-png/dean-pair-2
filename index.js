const express = require('express');
const app = express();
const fs = require('fs');
const cors = require('cors');
const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, delay } = require('@whiskeysockets/baileys');
const pino = require('pino');

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>DEAN PAIR 2</title><style>body{background:#111;color:#fff;font-family:Arial;text-align:center;padding:20px}input{padding:15px;width:80%;max-width:300px;border-radius:10px;border:none;margin:10px;font-size:18px}button{padding:15px 30px;background:#25D366;color:#000;border:none;border-radius:10px;font-weight:bold;font-size:18px;cursor:pointer}#code{font-size:28px;margin:20px;font-weight:bold;color:#25D366;letter-spacing:3px;word-break:break-all}</style></head><body><h1>DEAN PAIR 2 🔥</h1><p>Enter WhatsApp number with country code</p><input id="num" placeholder="2677xxxxxxx" /><br><button onclick="getCode()">GET PAIR CODE</button><div id="code"></div><script>async function getCode(){let n=document.getElementById('num').value.replace(/[^0-9]/g,'');if(!n){alert('Enter number');return}document.getElementById('code').innerText='Waiting 20 sec... DO NOT REFRESH';let res=await fetch('/pair?number='+n);let data=await res.json();document.getElementById('code').innerText=data.code||data.error||'Try again after 1 min'}<\/script></body></html>`);
});

app.get('/pair', async (req, res) => {
  let num = req.query.number?.replace(/[^0-9]/g,'');
  if(!num) return res.json({error:'No number'});
  const authFolder = './temp-'+Date.now();
  let sock;
  try {
    const { state, saveCreds } = await useMultiFileAuthState(authFolder);
    sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({level:'silent'})) },
      printQRInTerminal: false,
      logger: pino({level:'silent'}),
      browser: ['Ubuntu','Chrome','20.0.04'],
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 10000
    });
    sock.ev.on('creds.update', saveCreds);
    await delay(5000);
    if(sock.authState.creds.registered){
      throw new Error('Number already registered, use different number');
    }
    let code = await sock.requestPairingCode(num);
    if(!code) throw new Error('Failed to get code, try again in 30 sec');
    code = code.match(/.{1,4}/g)?.join('-') || code;
    res.json({code:code});
    await delay(15000);
    try{ fs.rmSync(authFolder,{recursive:true,force:true}); sock.ws.close(); }catch{}
  } catch(e){
    console.log('PAIR ERROR:', e.message);
    res.json({error: e.message || 'Connection Closed - Try again after 30 seconds'});
    try{ if(sock) sock.ws.close(); fs.rmSync(authFolder,{recursive:true,force:true}); }catch{}
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Running '+PORT));
