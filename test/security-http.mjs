// Integration tests for the patched backend. No real agent commands or credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const backend = fileURLToPath(new URL('../sidecars/pet/main.mjs', import.meta.url));
async function isolatedBackend(token, fn, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-http-security-'));
  writeFileSync(join(dir,'profile.json'),'{}');
  options.seed?.(dir);
  const env = { ...process.env, HOME:dir, USERPROFILE:dir, PLUGIN_DATA:dir,
    ANTIGRAVITY_EXECUTABLE_DATA_DIR:dir, ANTIGRAVITY_SIDECAR_WEB_PORT:'0',
    ANTIGRAVITY_PET_NO_AUTO_OVERLAY:'1', ANTIGRAVITY_SIDECAR_UI_TOKEN:token,
    AGY_PET_ENABLE_TRANSCRIPTS: options.transcripts ? '1' : '0', AGY_PET_ENABLE_AGENT_ACTIONS:'0', AGY_PET_SHOW_SESSION_TITLES:'0', AGY_PET_ENABLE_HOST_SDK:'0' };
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

const cid = '22222222-3333-4444-5555-666666666666';
const secret = 'PRIVATE_FIXTURE_DO_NOT_EXPOSE';
function seed(dir) {
  const logs = join(dir,'brain',cid,'.system_generated','logs');
  mkdirSync(logs,{recursive:true});
  writeFileSync(join(logs,'transcript.jsonl'),JSON.stringify({
    type:'PLANNER_RESPONSE',input_tokens:1000,cache_read_tokens:2000,output_tokens:100,
    response:secret,tool_calls:[{name:'run_command',args:{toolSummary:secret}}]
  })+'\n');
  writeFileSync(join(dir,'hook_state.json'),JSON.stringify({conversations:{[cid]:{
    mood:'working',activity:secret,lastEvent:'PostToolUse',updatedAt:Date.now()
  }}}));
}
test('privacy defaults disable transcript metrics and all agent endpoints', async()=>{
  await isolatedBackend('test-only-token', async base=>{
    const headers={'X-Sidecar-Token':'test-only-token'};
    const state=await (await fetch(base+'/api/state?conversationId='+cid,{headers})).json();
    assert.equal(state.capabilities.transcriptMetrics,false);
    assert.equal(state.capabilities.agentActions,false);
    assert.equal(state.stats.contextTokens,0);
    assert.equal(JSON.stringify(state).includes(secret),false);
    for(const route of ['/api/sessions/reply','/api/sessions/new','/_sidecar/send-message','/_sidecar/new-conversation','/_sidecar/get-conversation-metadata'])
      assert.equal((await post(base,route,headers)).status,403);
  },{seed});
});
test('opt-in transcript metrics do not expose response or tool-argument text', async()=>{
  await isolatedBackend('test-only-token',async base=>{
    const headers={'X-Sidecar-Token':'test-only-token'};
    const state=await (await fetch(base+'/api/state?conversationId='+cid,{headers})).json();
    assert.equal(state.capabilities.transcriptMetrics,true);
    assert.equal(state.stats.contextTokens,3100);
    assert.equal(JSON.stringify(state).includes(secret),false);
  },{seed,transcripts:true});
});

test('native overlay document uses isolated preload and restrictive CSP', async()=>{
  await isolatedBackend('test-only-token', async base=>{
    const overlay=await fetch(base+'/?overlay=1');
    assert.equal(overlay.status,200);
    const csp=overlay.headers.get('content-security-policy');
    for(const rule of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'"]) assert.ok(csp.includes(rule));
    const page=await overlay.text();
    assert.ok(page.includes('src="/overlay-preload.js"'));
    assert.ok(page.includes('src="/boot.js"'));
    assert.ok(!page.includes('<script>'));
    const preload=await (await fetch(base+'/overlay-preload.js')).text();
    assert.ok(preload.includes('__AGY_OVERLAY_TOKEN'));
    assert.ok(preload.includes('Cross-origin request rejected'));
    assert.equal((await fetch(base+'/boot.js')).status,200);
    const hostPage=await fetch(base+'/');
    assert.ok((await hostPage.text()).includes('src="/preload.js"'));
    assert.ok(!hostPage.headers.get('content-security-policy').includes('frame-ancestors'));
  });
});

test('invalid pet selection and conversation keys do not persist arbitrary fields',async()=>{
  await isolatedBackend('test-only-token',async base=>{
    const headers={'X-Sidecar-Token':'test-only-token','Content-Type':'application/json'};
    const state=await (await fetch(base+'/api/interact',{method:'POST',headers,body:JSON.stringify({action:'select-pet',petId:'../../secret',conversationId:'__proto__'})})).json();
    assert.ok(state.pets.some(p=>p.id===state.profile.activePetId));
    assert.notEqual(state.conversationId,'__proto__');
  });
});

test('full auth token never works in resource URLs; read token cannot mutate',async()=>{
  await isolatedBackend('test-only-token',async base=>{
    const headers={'X-Sidecar-Token':'test-only-token'};
    const result=await (await fetch(base+'/api/read-token',{headers})).json();
    assert.match(result.token,/^[0-9a-f]{64}$/);
    assert.notEqual(result.token,'test-only-token');
    assert.equal((await fetch(base+'/api/pets/sheet?token=test-only-token')).status,401);
    assert.equal((await fetch(base+'/api/pets/sheet?token='+result.token)).status,404);
    for(const route of ['/api/state','/api/read-token'])assert.equal((await fetch(base+route,{headers:{'X-Sidecar-Token':result.token}})).status,401);
    assert.equal((await post(base,'/api/interact',{'X-Sidecar-Token':result.token})).status,401);
    assert.ok((await fetch(base+'/')).headers.get('content-security-policy').includes("connect-src 'self'"));
  });
});
