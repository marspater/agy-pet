// Integration tests for the patched backend. No real agent commands or credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const backend = fileURLToPath(new URL('../sidecars/pet/main.mjs', import.meta.url));
async function isolatedBackend(token, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-http-security-'));
  writeFileSync(join(dir,'profile.json'),'{}');
  const env = { ...process.env, HOME:dir, USERPROFILE:dir, PLUGIN_DATA:dir,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR:dir, ANTIGRAVITY_SIDECAR_WEB_PORT:'0',
    ANTIGRAVITY_PET_NO_AUTO_OVERLAY:'1', ANTIGRAVITY_SIDECAR_UI_TOKEN:token };
  for (const k of ['ANTIGRAVITY_LS_ADDRESS','ANTIGRAVITY_CSRF_TOKEN','ANTIGRAVITY_AGENTAPI_EXE','ANTIGRAVITY_CONVERSATION_ID','NODE_OPTIONS','NODE_PATH']) delete env[k];
  const child = spawn(process.execPath,[backend],{ env, stdio:['ignore','pipe','pipe'] });
  const exited = once(child,'exit');
  try {
    const base = await new Promise((resolve,reject) => {
      let out='',err='';
      const timer=setTimeout(()=>reject(new Error('Backend did not start: '+err)),5000);
      child.stdout.on('data', chunk=>{out+=chunk.toString();const m=out.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/); if(m){clearTimeout(timer);resolve(m[1]);}});
      child.stderr.on('data',chunk=>{err+=chunk.toString();});
      child.once('error',e=>{clearTimeout(timer);reject(e);});
      child.once('exit',()=>{clearTimeout(timer);reject(new Error('Backend exited: '+err));});
    });
    await fn(base);
  } finally { child.kill(); await exited; rmSync(dir,{recursive:true,force:true}); }
}
const post = (base,path,headers={}) => fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:'{}'});
test('no token: health remains available but protected routes reject', async()=>{
  await isolatedBackend('',async base=>{
    assert.equal((await fetch(base+'/healthz')).status,200);
    assert.equal((await fetch(base+'/api/state')).status,401);
    assert.equal((await post(base,'/api/interact')).status,401);
  });
});
test('header required on mutations; bogus uploads rejected', async()=>{
  await isolatedBackend('test-only-token',async base=>{
    const headers={'X-Sidecar-Token':'test-only-token'};
    assert.equal((await post(base,'/api/interact?token=test-only-token')).status,401);
    assert.equal((await fetch(base+'/api/overlay/status',{headers})).status,200);
    const bad=await fetch(base+'/api/pets/upload',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({name:'invalid',dataUrl:'data:image/png;base64,PGh0bWw+'})});
    assert.equal(bad.status,400);
    assert.equal(bad.headers.get('referrer-policy'),'no-referrer');
    assert.equal(bad.headers.get('x-content-type-options'),'nosniff');
  });
});
