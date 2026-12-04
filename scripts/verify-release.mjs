#!/usr/bin/env node
// Produce a deterministic source manifest from a checked-out Git commit. No install or build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const git = (...args) => execFileSync('git', args, { maxBuffer: 16*1024*1024 });
if (git('status','--porcelain','--untracked-files=normal').toString().trim()) throw new Error('Release verification requires a clean checkout');
const commit = git('rev-parse','HEAD').toString().trim();
const tracked = git('ls-files','-z').toString().split('\0').filter(Boolean).sort();
const manifest = { commit, files: tracked.map(path=>({
  path, sha256:createHash('sha256').update(git('show',commit+':'+path)).digest('hex')
})) };
const plugin=JSON.parse(readFileSync('plugin.json','utf8')), sidecar=JSON.parse(readFileSync('sidecars/pet/package.json','utf8'));
if (plugin.version!==sidecar.version) throw new Error('Version mismatch');
if (tracked.some(p=>/(?:^|\/)(?:agy-pet-overlay|antigravity-pet-overlay)$|\.exe$|\.dylib$|\.dll$/i.test(p))) throw new Error('Unexpected tracked native binary');
console.log(JSON.stringify({version:plugin.version,...manifest},null,2));
