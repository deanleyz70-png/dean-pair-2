const express = require('express');
const app = express();
const fs = require('fs');
const { default: makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore, delay, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const cors = require('cors');

app.use(cors());
app.use(express.json());

app.get('/', (req,res)=>{
res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>DEAN PAIR 2</title><style>body{background:#0a0a0a;color:#fff;font-family:sans-serif;text-align:center;padding-top:50px}input{padding:15px;border-radius:12px;border:none;width:80%;max-width:320px;font-size:18px}button{margin-top:15px;padding:14px 28px;background:#25D366;border:none;border-radius:12px;font-weight:bold;font-size:18px}#code{margin-top:25px;color:#25D366;font-size:32px;font-weight:bold;letter-spacing:2px}</style></head><body><h1>DEAN PAIR 2 🔥</h1><p>Enter number with country code</p><input id="n" placeholder="2677xxxxxxx"/><br><button onclick="pair()">GET PAIR CODE</button><div id="code"></div><script>async function pair(){let num=document.getElementById('n').value.replace(/[^0-9]/g,'');if(!num)return alert('Enter number');document.getElementById('code').innerText='Please wait... 20 sec';try{let r=await fetch('/pair?number='+num);let d=await r.json();document.getElementById('code').innerText=d.code||d.error||'Error'}catch(e){document.getElementById('code').innerText='Server starting, try again in 30 sec'}}</script></body></html>`);
});

app.get('/pair', async (req,res)=>{
let num = req.query.number?.replace(/[^0-9]/g,'');
if(!num) return res.json({error:'Enter number'});
let dir = './auth-'+Date.now();
try{
let {state, saveCreds} = await useMultiFileAuthState(dir);
let sock = makeWASocket({
auth:{creds:state.creds, keys:makeCacheableSignalKeyStore(state.keys, pino({level:'silent'}))},
logger:pino({level:'silent'}),
browser:['Chrome','Windows','10'],
printQRInTerminal:false,
markOnlineOnConnect:false,
syncFullHistory:false,
connectTimeoutMs:60000,
keepAliveIntervalMs:10000
});
sock.ev.on('creds.update', saveCreds);

await delay(4000);

if(!sock.authState.creds.registered){
let code = await sock.requestPairingCode(num);
let formatted = code?.match(/.{1,4}/g)?.join('-') || code;
if(!formatted) throw new Error('Failed to get code - WhatsApp blocked IP, try again in 2 mins');
res.json({code:formatted});
} else {
res.json({error:'Number already linked'});
}

setTimeout(()=>{
try{fs.rmSync(dir,{recursive:true,force:true}); sock.ws.close();}catch{}
},20000);

}catch(err){
console.log('PAIR FAIL:',err.message);
res.json({error: err.message.includes('Connection Closed') ? 'Connection Closed - Render IP blocked. Wait 2 mins and try 1 time only!' : err.message});
try{fs.rmSync(dir,{recursive:true,force:true});}catch{}
}
});

app.listen(process.env.PORT||3000, ()=>console.log('DEAN PAIR 2 LIVE'));
