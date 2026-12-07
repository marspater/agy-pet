import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readHookRecords, writeHookRecord } from '../sidecars/pet/hook-records.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'hooks.json'), 'utf8'));
const command = config['agy-pet-lifecycle'].SessionStart[0].command;
const match = /^node -e "(.*)"$/.exec(command);
assert.ok(match);
// The manifest wraps JS in double quotes for the host shell. Execute the decoded JS directly.
const source = match[1].replace(/\\([\\"])/g, (_, escaped) => escaped);
const input = JSON.stringify({ conversationId:'11111111-2222-3333-4444-555555555555',hookEventName:'SessionStart' });
function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hook-'));
  try {
    const home = join(dir,'home'), cwd = join(dir,'workspace'), data = join(dir,'data');
    mkdirSync(home); mkdirSync(cwd); mkdirSync(data);
    mkdirSync(join(cwd,'hooks'));
    const marker = join(dir,'untrusted-ran');
    writeFileSync(join(cwd,'hooks','record-event.mjs'), "import {writeFileSync} from 'node:fs'; writeFileSync("+JSON.stringify(marker)+",'bad');");
    const env = {...process.env, HOME:home, USERPROFILE:home, PLUGIN_DATA:data};
    for(const k of ['PLUGIN_ROOT','AGY_PLUGIN_ROOT','NODE_OPTIONS','NODE_PATH']) delete env[k];
    const run = (extra={}, payload=input) => spawnSync(process.execPath,['-e',source],{cwd,env:{...env,...extra},input:payload,encoding:'utf8',timeout:5000});
    fn({dir,home,cwd,data,marker,run});
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
test('missing trusted roots never load workspace hook',()=>fixture(({marker,run})=>{
  const r=run(); assert.equal(r.status,0,r.stderr); assert.equal(r.stdout.trim(),'{}'); assert.equal(existsSync(marker),false);
}));
test('relative plugin root is rejected',()=>fixture(({marker,run})=>{
  const r=run({PLUGIN_ROOT:'.'}); assert.equal(r.status,0,r.stderr); assert.equal(r.stdout.trim(),'{}'); assert.equal(existsSync(marker),false);
}));
test('trusted absolute root still records event',()=>fixture(({data,marker,run})=>{
  const r=run({PLUGIN_ROOT:root}); assert.equal(r.status,0,r.stderr); assert.equal(r.stdout.trim(),'{}'); assert.equal(existsSync(marker),false);
  assert.equal(readHookRecords(data).get('11111111-2222-3333-4444-555555555555').mood,'waving');
}));
test('Stop is fully idle only when the host says so',()=>fixture(({data,run})=>{
  for(const [fullyIdle,expected] of [[true,true],[false,false],[undefined,false]]){
    run({PLUGIN_ROOT:root},JSON.stringify({conversationId:'11111111-2222',hookEventName:'Stop',fullyIdle}));
    assert.equal(readHookRecords(data).get('11111111-2222').fullyIdle,expected);
  }
}));
test('hook symlink escaping plugin root is rejected',{skip:process.platform==='win32'},()=>fixture(({dir,cwd,marker,run})=>{
  const plugin=join(dir,'plugin');mkdirSync(join(plugin,'hooks'),{recursive:true});symlinkSync(join(cwd,'hooks','record-event.mjs'),join(plugin,'hooks','record-event.mjs'));
  const r=run({PLUGIN_ROOT:plugin}); assert.equal(r.status,0,r.stderr); assert.equal(r.stdout.trim(),'{}'); assert.equal(existsSync(marker),false);
}));

test('legacy plugin installation never executes a hook',()=>fixture(({home,cwd,marker,run})=>{
  const legacy=join(home,'.gemini','config','plugins','antigravity-pet','hooks');
  mkdirSync(legacy,{recursive:true});
  writeFileSync(join(legacy,'record-event.mjs'),"import {writeFileSync} from 'node:fs';writeFileSync("+JSON.stringify(marker)+",'bad');");
  const r=run();assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'{}');assert.equal(existsSync(marker),false);
}));

test('oversized lifecycle input never resumes parsing a later JSON suffix',()=>fixture(({data,run})=>{
  const r=run({PLUGIN_ROOT:root},' '.repeat(1048577)+input);
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'{}');assert.equal(readHookRecords(data).size,0);
}));

test('parallel hooks do not lose each other\'s records',async()=>{
  const data=mkdtempSync(join(tmpdir(),'agy-hook-parallel-'));
  try{
    const ids=Array.from({length:8},(_,i)=>'0000000'+i+'-aaaa');
    await Promise.all(ids.map(conversationId=>{
      const child=spawn(process.execPath,[join(root,'hooks','record-event.mjs')],{env:{...process.env,PLUGIN_DATA:data},stdio:['pipe','ignore','inherit']});
      child.stdin.end(JSON.stringify({conversationId,hookEventName:'Stop'}));
      return once(child,'exit');
    }));
    assert.deepEqual([...readHookRecords(data).keys()].sort(),ids);
  }finally{rmSync(data,{recursive:true,force:true});}
});

test('a hook that resumes late cannot replace a newer event, and old files are pruned',()=>{
  const data=mkdtempSync(join(tmpdir(),'agy-hook-late-'));
  try{
    const now=Date.now(), id='aaaaaaaa-1111';
    writeHookRecord(data,id,{lastEvent:'Stop',updatedAt:now});
    writeHookRecord(data,id,{lastEvent:'PostToolUse',updatedAt:now-5000});
    assert.equal(readHookRecords(data).get(id).lastEvent,'Stop');
    for(let i=0;i<40;i++) writeHookRecord(data,'bbbbbb'+(10+i),{lastEvent:'Stop',updatedAt:now+i});
    assert.equal(readHookRecords(data).size,30);
    assert.equal(readdirSync(join(data,'hook_events')).length,30);
  }finally{rmSync(data,{recursive:true,force:true});}
});
