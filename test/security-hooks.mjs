import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  assert.equal(JSON.parse(readFileSync(join(data,'hook_state.json'),'utf8')).conversations['11111111-2222-3333-4444-555555555555'].mood,'waving');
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
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'{}');assert.equal(existsSync(join(data,'hook_state.json')),false);
}));
