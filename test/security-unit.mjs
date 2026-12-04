import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authenticated, safeImage, imageSignature, localServiceURL } from '../sidecars/pet/security.mjs';
const request = (method, headers = {}) => ({ method, headers });
const url = (path) => new URL(path, 'http://127.0.0.1:1234');
test('missing token fails closed; only matching header authorizes mutations', () => {
  assert.equal(authenticated(request('GET'), url('/api/state'), ''), false);
  assert.equal(authenticated(request('POST'), url('/api/interact?token=abc'), 'abc'), false);
  assert.equal(authenticated(request('POST', {'x-sidecar-token':'bad'}), url('/api/interact'), 'abc'), false);
  assert.equal(authenticated(request('POST', {'x-sidecar-token':'abc'}), url('/api/interact'), 'abc'), true);
});
test('only image and SSE GET routes accept query token', () => {
  for (const p of ['/api/pets/sheet','/api/ui/events']) assert.equal(authenticated(request('GET'), url(p+'?token=abc'), 'abc'), true);
  assert.equal(authenticated(request('GET'), url('/api/state?token=abc'), 'abc'), false);
  assert.equal(authenticated(request('GET', {'x-sidecar-token':'bad'}), url('/api/pets/sheet?token=abc'), 'abc'), false);
});
test('canonical image paths reject sibling prefix, symlink escape, scripts and directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-security-'));
  try {
    const pet = join(dir,'pet'), sibling = join(dir,'pet-other');
    mkdirSync(pet); mkdirSync(sibling);
    writeFileSync(join(pet,'image.png'), 'fixture');
    writeFileSync(join(sibling,'image.png'), 'fixture');
    writeFileSync(join(pet,'script.html'), 'fixture');
    mkdirSync(join(pet,'folder.png'));
    assert.ok(safeImage(pet,join(pet,'image.png')));
    assert.equal(safeImage(pet,join(sibling,'image.png')),null);
    assert.equal(safeImage(pet,join(pet,'script.html')),null);
    assert.equal(safeImage(pet,join(pet,'folder.png')),null);
    if (process.platform !== 'win32') {
      symlinkSync(join(sibling,'image.png'),join(pet,'link.png'));
      assert.equal(safeImage(pet,join(pet,'link.png')),null);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('upload checks declared image signature', () => {
  assert.equal(imageSignature(Buffer.from('89504e470d0a1a0a','hex'),'png'),true);
  assert.equal(imageSignature(Buffer.from('<html>'),'png'),false);
  assert.equal(imageSignature(Buffer.from([255,216,255]),'jpg'),true);
  assert.equal(imageSignature(Buffer.from('RIFF0000WEBP'),'webp'),true);
});
test('credentials may target only numeric loopback and explicit port', () => {
  assert.equal(localServiceURL('127.0.0.1:3456').hostname,'127.0.0.1');
  assert.equal(localServiceURL('[::1]:3456').hostname,'[::1]');
  for (const v of ['example.com:80','localhost:80','127.0.0.1:99999','127.0.0.1:80@other.test','127.0.0.1:80/path','127.0.0.1','127.0.0.1:80?x=1']) assert.equal(localServiceURL(v),null);
});
