const express = require('express');
const app = express();
const fs = require('fs');
const cors = require('cors');
const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, delay } = require('@whiskeysockets/baileys');
const pino = require('pino');

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>DEAN PAIR 2</title><style>body{background:#111;color:#fff;font-family:Arial;text-align:center;padding:20px}input{padding:15px;width:80%;max-width:300px;border-radius:10px;border:none;margin:10px;font-size:18px}button{padding:15px 30px;background:#25D366;color:#000;border:none;border-radius:10px;font-weight:bold;font-size:18px;cursor:pointer}#code{font-size:32px;margin:20px;font-weight:bold;color:#25D366;letter-spacing:5px;word-break:break-all}</style></head><body><h1>DEAN PAIR 2 🔥</h1><p>Enter WhatsApp number with country code</p><input id="num" placeholder="e.g. 26771234567" /><br><button onclick="getCode()">GET PAIR CODE</button><div id="code"></div><script>async function getCode(){let n=document.getElementById('num').value.replace(/[^0-9]/g,'');if(!n){alert('Enter number');return}document.getElementById('code').innerText='Please wait 15 sec...';let res=await fetch('/pair?number='+n);let data=await res.json();if(data.code){document.getElementById('code').innerText=data.code}else{document.getElementById('code').innerText=data.error||'Error - Try again'}}<\/script></body></html>`);
});

app.get('/pair', async (req, res) => {
  let num = req.query.number;
  if(!num) return res.json({error:'No number'});
  const authFolder = './auth-'+Date.now();
  try {
    const { state, saveCreds } = await useMultiFileAuthState(authFolder);
    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({level:'silent'})) },
      printQRInTerminal: false,
      logger: pino({level:'silent'}),
      browser: ['Dean','Chrome','1.0.0']
    });
    sock.ev.on('creds.update', saveCreds);
    await delay(3000);
    if(!sock.authState.creds.registered){
      let code = await sock.requestPairingCode(num);
      res.json({code:code});
    } else {
      res.json({error:'Already registered'});
    }
    setTimeout(()=>{ try{ fs.rmSync(authFolder,{recursive:true,force:true}); sock.ws.close(); }catch(e){} },10000);
  } catch(e){
    console.log(e);
    try{ fs.rmSync(authFolder,{recursive:true,force:true}); }catch(e){}
    res.json({error:e.message});
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Dean Pair 2 running on '+PORT));
