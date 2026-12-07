// Integration tests for the patched backend. No real agent commands or credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeHookRecord } from '../sidecars/pet/hook-records.mjs';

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
  Object.assign(env, options.env || {});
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
  writeHookRecord(dir,cid,{mood:'working',activity:secret,lastEvent:'PostToolUse',updatedAt:Date.now()});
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

test('bundled passive preload ignores installed host SDK until explicitly enabled',async()=>{
  const seed=dir=>{
    const sdk=join(dir,'.gemini','config','node_modules','sidecar_sdk');mkdirSync(sdk,{recursive:true});
    writeFileSync(join(sdk,'preload.js'),'/* EXTERNAL_SDK_FIXTURE */');
  };
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await (await fetch(base+'/preload.js')).text()).includes('EXTERNAL_SDK_FIXTURE'),false);
  },{seed});
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await (await fetch(base+'/preload.js')).text()).includes('EXTERNAL_SDK_FIXTURE'),true);
  },{seed,env:{AGY_PET_ENABLE_HOST_SDK:'1'}});
});
test('language service sends local credentials directly and does not follow redirects',async()=>{
  let original=0, redirected=0;
  const destination=createServer((req,res)=>{redirected++;res.end('{}');});
  destination.listen(0,'127.0.0.1');await once(destination,'listening');
  const service=createServer((req,res)=>{
    original++;
    assert.equal(req.headers['x-antigravity-csrf-token'],'fixture-csrf');
    res.writeHead(302,{Location:'http://127.0.0.1:'+destination.address().port+'/redirect'});res.end();
  });
  service.listen(0,'127.0.0.1');await once(service,'listening');
  try{
    await isolatedBackend('test-only-token',async base=>{
      const response=await fetch(base+'/api/state',{headers:{'X-Sidecar-Token':'test-only-token'}});
      assert.equal(response.status,200);
      assert.ok(original>=1);assert.equal(redirected,0);
    },{env:{ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:'+service.address().port,ANTIGRAVITY_CSRF_TOKEN:'fixture-csrf'}});
  }finally{await Promise.all([new Promise(r=>service.close(r)),new Promise(r=>destination.close(r))]);}
});
test('opt-in agent requests reject unsafe inputs before any executable is resolved',async()=>{
  await isolatedBackend('test-only-token',async base=>{
    const headers={'X-Sidecar-Token':'test-only-token','Content-Type':'application/json'};
    for(const [route,body] of [
      ['/api/sessions/reply',{conversationId:'--help',message:'test'}],
      ['/api/sessions/new',{message:'--help'}],
      ['/_sidecar/new-conversation',{message:'test',model:'--help'}],
      ['/_sidecar/send-message',{conversationId:'--help',message:'test'}],
      ['/_sidecar/get-conversation-metadata',{conversationId:'--help'}]
    ]) assert.equal((await fetch(base+route,{method:'POST',headers,body:JSON.stringify(body)})).status,400);
  },{env:{AGY_PET_ENABLE_AGENT_ACTIONS:'1'}});
});

test('sessions load when the host gives its address as localhost',async()=>{
  const service=createServer((req,res)=>res.end(JSON.stringify({conversations:[{id:cid,state:{runState:'RUN_STATE_RUNNING'}}]})));
  service.listen(0,'127.0.0.1');await once(service,'listening');
  try{
    await isolatedBackend('test-only-token',async base=>{
      const state=await (await fetch(base+'/api/state',{headers:{'X-Sidecar-Token':'test-only-token'}})).json();
      assert.equal(state.sessionSummary.total,1);assert.equal(state.sessionSummary.running,1);
    },{env:{ANTIGRAVITY_LS_ADDRESS:'localhost:'+service.address().port,ANTIGRAVITY_CSRF_TOKEN:'fixture-csrf'}});
  }finally{await new Promise(r=>service.close(r));}
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const pollState=async base=>(await fetch(base+'/api/state',{headers:{'X-Sidecar-Token':'test-only-token'}})).json();
const hookEvent=(dir,lastEvent,age=0)=>writeHookRecord(dir,cid,{mood:'working',lastEvent,updatedAt:Date.now()-age});
test('hook silence is not reported as a completed task; Stop is',async()=>{
  let data;
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await pollState(base)).sessionSummary.running,1);
    await pause(2200);
    const quiet=await pollState(base);
    assert.equal(quiet.sessionSummary.running,0);assert.equal(quiet.alerts.length,0);
    hookEvent(data,'Stop');
    assert.deepEqual((await pollState(base)).alerts.map(a=>a.kind),['completed']);
  },{seed:dir=>{data=dir;hookEvent(dir,'PostToolUse',13000);}});
});
/** Answers the first session-list request with runState, then goes silent. */
async function oneShotService(runState,fn) {
  let calls=0;
  const service=createServer((req,res)=>{ if(calls++===0) res.end(JSON.stringify({conversations:[{id:cid,state:{runState}}]})); });
  service.listen(0,'127.0.0.1');await once(service,'listening');
  try{ await fn({ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:'+service.address().port,ANTIGRAVITY_CSRF_TOKEN:'fixture-csrf'}); }
  finally{ service.closeAllConnections(); await new Promise(r=>service.close(r)); }
}
test('a list fetched before a reply cannot complete the new turn',{skip:process.platform==='win32'},()=>oneShotService('RUN_STATE_IDLE',async serviceEnv=>{
  const env={...serviceEnv,AGY_PET_ENABLE_AGENT_ACTIONS:'1',ANTIGRAVITY_AGENTAPI_EXE:'/usr/bin/true'};
  let data;
  await isolatedBackend('test-only-token',async base=>{
    await pollState(base);
    const reply=await fetch(base+'/api/sessions/reply',{method:'POST',headers:{'X-Sidecar-Token':'test-only-token','Content-Type':'application/json'},body:JSON.stringify({conversationId:cid,message:'go on'})});
    assert.equal(reply.status,200);
    assert.equal((await pollState(base)).alerts.length,0);
    await pause(5);hookEvent(data,'Stop');
    assert.deepEqual((await pollState(base)).alerts.map(a=>a.kind),['completed']);
  },{env,seed:dir=>{data=dir;}});
}));
test('a Stop hook ends a turn when the service went silent while running',()=>oneShotService('RUN_STATE_RUNNING',async env=>{
  let data;
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await pollState(base)).sessionSummary.running,1);
    hookEvent(data,'Stop');
    await pause(10500);
    const state=await pollState(base);
    assert.equal(state.sessionSummary.running,0);
    assert.deepEqual(state.alerts.map(a=>a.kind),['completed']);
  },{env,seed:dir=>{data=dir;}});
}));
/** Like the host: a plain list has no agent-started conversations, a list by parent has only those. */
async function familyService(fn) {
  const host={parent:'RUN_STATE_RUNNING',children:[],childCalls:0}; // children: [runState, minutes since last activity]
  const service=createServer(async(req,res)=>{
    let body='';for await(const chunk of req) body+=chunk;
    const parentConversationId=JSON.parse(body).parentConversationId;
    if(parentConversationId) host.childCalls++;
    const conversations=parentConversationId
      ? host.children.map(([runState,age],i)=>({id:`aaaaaaaa-0000-0000-0000-00000000000${i}`,metadata:{parentConversationId},state:{runState,updateTime:new Date(Date.now()-age*60000).toISOString()}}))
      : [{id:cid,state:{runState:host.parent}}];
    res.end(JSON.stringify({conversations}));
  });
  service.listen(0,'127.0.0.1');await once(service,'listening');
  try{ await fn(host,{ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:'+service.address().port,ANTIGRAVITY_CSRF_TOKEN:'fixture-csrf'}); }
  finally{ service.closeAllConnections(); await new Promise(r=>service.close(r)); }
}
async function pollUntil(base,done,ms=12000) {
  const states=[];
  for(const end=Date.now()+ms;Date.now()<end;await pause(150)){ states.push(await pollState(base)); if(done(states.at(-1))) return states; }
  assert.fail('Timed out, last session: '+JSON.stringify(states.at(-1).sessions[0]));
}
const stopEvent=(dir,fullyIdle)=>writeHookRecord(dir,cid,{mood:'jumping',lastEvent:'Stop',fullyIdle,updatedAt:Date.now()});
for(const [name,hook,child] of [
  ['a subagent is running',true,['RUN_STATE_RUNNING',0]],
  ['a subagent waits for its own command',true,['RUN_STATE_IDLE',10]],
  ['a subagent is running and the Stop hook was lost',false,['RUN_STATE_RUNNING',0]],
]) test(`a session stays running while ${name}`,()=>familyService(async(host,env)=>{
  let data;
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await pollState(base)).sessionSummary.running,1);
    host.children=[child];host.parent='RUN_STATE_IDLE';
    if(hook) stopEvent(data,false);
    const start=Date.now();
    const waiting=await pollUntil(base,()=>Date.now()-start>5000);
    assert.ok(host.childCalls>0);
    assert.ok(waiting.every(s=>s.sessions[0].status==='running'&&s.alerts.length===0));
    assert.equal(waiting.at(-1).sessions[0].activity,'Subagents working...');
    assert.equal(waiting.at(-1).activity,'Subagents working...');
    host.children=[['RUN_STATE_IDLE',0]];stopEvent(data,true);
    const ended=await pollUntil(base,s=>s.sessionSummary.running===0);
    assert.deepEqual(ended.at(-1).alerts.map(a=>a.kind),['completed']);
  },{env,seed:dir=>{data=dir;}});
}));
test('a background command without active subagents does not keep a session running',()=>familyService(async(host,env)=>{
  let data;
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await pollState(base)).sessionSummary.running,1);
    host.children=[['RUN_STATE_IDLE',45]];host.parent='RUN_STATE_IDLE';stopEvent(data,false);
    const ended=await pollUntil(base,s=>s.sessionSummary.running===0);
    assert.ok(host.childCalls>0);
    assert.deepEqual(ended.at(-1).alerts.map(a=>a.kind),['completed']);
  },{env,seed:dir=>{data=dir;}});
}));
test('a fully idle Stop completes without asking for subagents',()=>familyService(async(host,env)=>{
  let data;
  await isolatedBackend('test-only-token',async base=>{
    assert.equal((await pollState(base)).sessionSummary.running,1);
    stopEvent(data,true);host.parent='RUN_STATE_IDLE';
    const ended=await pollUntil(base,s=>s.sessionSummary.running===0);
    assert.deepEqual(ended.at(-1).alerts.map(a=>a.kind),['completed']);
    assert.equal(host.childCalls,0);
  },{env,seed:dir=>{data=dir;}});
}));
test('opt-ins.json enables a setting and the environment overrides it',async()=>{
  const seed=dir=>writeFileSync(join(dir,'opt-ins.json'),'{"AGY_PET_ENABLE_AGENT_ACTIONS":"1"}');
  for(const [env,expected] of [[{AGY_PET_ENABLE_AGENT_ACTIONS:undefined},true],[{AGY_PET_ENABLE_AGENT_ACTIONS:'0'},false]])
    await isolatedBackend('test-only-token',async base=>{
      const state=await (await fetch(base+'/api/state',{headers:{'X-Sidecar-Token':'test-only-token'}})).json();
      assert.equal(state.capabilities.agentActions,expected);
      assert.equal(state.capabilities.transcriptMetrics,false);
    },{seed,env});
});
test('a slow service is not asked again until it has answered and rested',async()=>{
  let calls=0;
  const service=createServer((req,res)=>{calls++;setTimeout(()=>res.end(JSON.stringify({conversations:[{id:cid,state:{runState:'RUN_STATE_RUNNING'}}]})),5000);});
  service.listen(0,'127.0.0.1');await once(service,'listening');
  try{
    await isolatedBackend('test-only-token',async base=>{
      const end=Date.now()+8000;
      let state;
      while(Date.now()<end){state=await pollState(base);await pause(300);}
      assert.equal(calls,1);assert.equal(state.sessionSummary.running,1);
    },{env:{ANTIGRAVITY_LS_ADDRESS:'127.0.0.1:'+service.address().port,ANTIGRAVITY_CSRF_TOKEN:'fixture-csrf'}});
  }finally{service.closeAllConnections();await new Promise(r=>service.close(r));}
});
