import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {digest,selectRelease,verifyBytes,fetchBytes,verifyRegistry,publishRelease} from '../scripts/release.mjs';
const manifest=JSON.parse(readFileSync(new URL('../releases.json',import.meta.url)));
const tag=manifest.releases[0].tag;
test('approved immutable publication pins and registry record are consistent',()=>selectRelease(manifest,tag));
for(const [name,change] of [
 ['duplicate tags',m=>m.releases.push({...m.releases[0]})],
 ['path traversal',m=>m.releases[0].asset='../secret.zip'],
 ['non-hex digest',m=>m.releases[0].sha256='z'.repeat(64)],
 ['zero byte claim',m=>m.releases[0].bytes=0],
 ['private source',m=>m.releases[0].sourceUrl='https://github.com/private/source.zip'],
 ['credentials in URL',m=>m.releases[0].sourceUrl='https://user:password@acefoundry.io/ace-systems/downloads/releases/file.zip'],
 ['unbound server hash',m=>m.releases[0].server.packages[0].fileSha256='0'.repeat(64)],
 ['wrong registry version',m=>m.releases[0].server.version='0.3.0'],
 ['wrong-case namespace',m=>m.releases[0].server.name='io.github.thryvebaseline/agent-services'],
 ['wrong repository',m=>m.repository='Other/repo'],
]) test(`rejects ${name}`,()=>{const m=structuredClone(manifest);change(m);assert.throws(()=>selectRelease(m,tag));});
test('rejects unknown release',()=>assert.throws(()=>selectRelease(manifest,'unapproved-v1.0.0')));
test('byte verification rejects same-length mutation and truncation',()=>{const b=Buffer.from('approved');const r={bytes:b.length,sha256:digest(b)};verifyBytes(r,b);assert.throws(()=>verifyBytes(r,Buffer.from('changed!')));assert.throws(()=>verifyBytes(r,b.subarray(1)));});
test('anonymous download refuses redirected untrusted origin',async()=>assert.rejects(()=>fetchBytes('https://github.com/asset',5,async()=>new Response(null,{status:302,headers:{location:'https://evil.example/file'}}))));
test('anonymous download refuses oversized body',async()=>assert.rejects(()=>fetchBytes('https://github.com/asset',3,async()=>new Response('1234'))));
test('anonymous download reports failures, does not accept error page',async()=>assert.rejects(()=>fetchBytes('https://github.com/asset',10,async()=>new Response('missing',{status:404}))));
test('anonymous public download verifies ordinary bytes',async()=>assert.equal((await fetchBytes('https://github.com/asset',4,async()=>new Response('1234'))).toString(),'1234'));
test('registry readback verifies exact identity/version/hash and rejects drift',async()=>{const r=selectRelease(manifest,tag);await verifyRegistry(r,async()=>Response.json({server:r.server}));const bad=structuredClone(r.server);bad.packages[0].fileSha256='0'.repeat(64);await assert.rejects(()=>verifyRegistry(r,async()=>Response.json({server:bad})));});
test('second approved ZIP needs no registry and workflow makes registry steps conditional',async()=>{
 const r=selectRelease(manifest,'receipt-lens-v2026.12.19');assert.equal(r.server,undefined);
 assert.deepEqual(await verifyRegistry(r,()=>{throw Error('Should not request registry');}),{registry:'not_applicable'});
 const workflow=readFileSync(new URL('../.github/workflows/publish-mcp.yml',import.meta.url),'utf8');
 assert.equal((workflow.match(/if: steps.verify.outputs.registry == 'true'/g)||[]).length,4);
});
function fixture(existing=true){
 const bytes=Buffer.from('approved'); const r={tag:'demo-v1.0.0',asset:'demo.zip',bytes:bytes.length,sha256:digest(bytes),notes:'Public notes',title:'Demo'};
 const side=r.sha256+'  '+r.asset+'\n'; const calls=[];
 const assets=[{name:r.asset,size:r.bytes},{name:r.asset+'.sha256',size:side.length}];
 const opts={
  run:(p,args)=>{calls.push([p,...args]);if(p==='git'){if(args[0]==='status')return '';if(args[0]==='ls-remote')return 'abc\trefs/tags/'+r.tag;return 'abc';}if(args[0]==='api')return JSON.stringify([existing?[{tag_name:r.tag,draft:false,assets}]:[]]);return 'https://github.com/ThryveBaseline/ace-mcp-releases/releases/tag/'+r.tag;},
  read:async p=>p.endsWith('.sha256')?side:p.endsWith('notes.md')?r.notes+'\n':bytes,
  fetcher:async u=>new Response(String(u).endsWith('.sha256')?side:bytes)
 };return {r,opts,calls,assets};
}
test('identical existing release verifies bytes without any mutation',async()=>{const f=fixture();assert.equal((await publishRelease(f.r,f.opts)).publication,'existing_verified');assert.ok(!f.calls.some(c=>c[0]==='gh'&&c[1]==='release'));});
test('new release invokes fixed create with exact staged files',async()=>{const f=fixture(false);assert.equal((await publishRelease(f.r,f.opts)).publication,'published');const c=f.calls.find(c=>c[1]==='release');assert.ok(c.includes('--verify-tag'));assert.ok(!c.includes('--clobber'));});
test('existing incomplete release is refused without mutations',async()=>{const f=fixture();f.assets.pop();await assert.rejects(()=>publishRelease(f.r,f.opts));assert.ok(!f.calls.some(c=>c[1]==='release'));});
test('existing changed artifact fails readback and is never replaced',async()=>{const f=fixture();f.opts.fetcher=async()=>new Response('changed!');await assert.rejects(()=>publishRelease(f.r,f.opts));assert.ok(!f.calls.some(c=>c[1]==='release'));});
test('remote tag drift prevents release',async()=>{const f=fixture(false);const base=f.opts.run;f.opts.run=(p,a)=>a[0]==='ls-remote'?'wrong\trefs/tags/'+f.r.tag:base(p,a);await assert.rejects(()=>publishRelease(f.r,f.opts));assert.ok(!f.calls.some(c=>c[1]==='release'));});
test('receipt uploads explicitly include only generated hidden JSON paths',()=>{for(const file of ['publish-mcp.yml','verify.yml']){const w=readFileSync(new URL('../.github/workflows/'+file,import.meta.url),'utf8');assert.match(w,/path: \.evidence\/\*\.json\s+include-hidden-files: true/);assert.ok(!w.includes('path: .\n'));}});
