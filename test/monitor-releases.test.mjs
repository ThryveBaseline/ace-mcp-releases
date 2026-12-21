import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, monitorRelease } from '../scripts/release.mjs';
import { monitorReleases } from '../scripts/monitor-releases.mjs';

const approved=JSON.parse(readFileSync(new URL('../releases.json',import.meta.url)));
async function fixture(t) {
  const outputDir=await mkdtemp(join(tmpdir(),'ace-product-monitor-'));
  t.after(()=>rm(outputDir,{recursive:true,force:true}));
  const manifest=structuredClone(approved), bodies=new Map(), requests=[];
  for (const r of manifest.releases) {
    const bytes=Buffer.from('Synthetic product '+r.tag);
    r.bytes=bytes.length; r.sha256=digest(bytes);
    if(r.server)r.server.packages[0].fileSha256=r.sha256;
    bodies.set(r.asset,bytes);
  }
  const published=manifest.releases.map(r=>({tag_name:r.tag,draft:false}));
  const fetcher=async url=>{
    requests.push(String(url));
    const u=new URL(url);
    if(u.hostname==='registry.modelcontextprotocol.io')return Response.json({server:manifest.releases[0].server});
    return new Response(bodies.get(u.pathname.split('/').at(-1)));
  };
  return {manifest,published,fetcher,outputDir,requests,bodies};
}

test('first archive HTTP failure retains its receipt and still verifies the second product',async t=>{
  const f=await fixture(t);
  const result=await monitorReleases(f.manifest,{...f,fetcher:(url)=>String(url).endsWith(f.manifest.releases[0].asset)
    ?new Response('unavailable',{status:503}):f.fetcher(url)});
  assert.equal(result.report.matched,false);
  assert.equal(result.report.releases.length,2);
  assert.equal(result.report.releases[0].download,'failed');
  assert.equal(result.report.releases[0].registry,'matched');
  assert.equal(result.report.releases[1].matched,true);
  assert.ok(f.requests.some(url=>url.endsWith(f.manifest.releases[1].asset)));
  const failed=JSON.parse(await readFile(join(f.outputDir,result.report.releases[0].receipt),'utf8'));
  assert.equal(failed.matched,false);
  assert.deepEqual(failed.failures,[{stage:'download',error:'Download HTTP 503'}]);
  assert.equal((await readdir(f.outputDir)).length,3);
});

test('first Registry failure cannot suppress Receipt Lens or lose structured failure evidence',async t=>{
  const f=await fixture(t);
  const result=await monitorReleases(f.manifest,{...f,fetcher:url=>String(url).includes('registry.modelcontextprotocol.io')
    ?new Response('unavailable',{status:503}):f.fetcher(url)});
  assert.equal(result.report.matched,false);
  assert.equal(result.report.releases[0].download,'matched');
  assert.equal(result.report.releases[0].registry,'failed');
  assert.equal(result.report.releases[1].matched,true);
  const failed=JSON.parse(await readFile(join(f.outputDir,result.report.releases[0].receipt),'utf8'));
  assert.deepEqual(failed.failures,[{stage:'registry',error:'Registry HTTP 503'}]);
});

test('same-length artifact corruption retains observed digest and produces failed product result',async t=>{
  const f=await fixture(t), first=f.manifest.releases[0];
  const wrong=Buffer.from(f.bodies.get(first.asset));wrong[0]^=1;f.bodies.set(first.asset,wrong);
  const {record,file}=await monitorRelease(first,f);
  assert.equal(record.matched,false);assert.equal(record.observed_sha256,digest(wrong));
  assert.equal(record.sha256,first.sha256);assert.equal(record.observed_bytes,first.bytes);
  assert.equal(JSON.parse(await readFile(file,'utf8')).download,'failed');
});

test('missing or draft release is a failed receipt while both public products are observed',async t=>{
  for(const draft of [false,true]){
    const f=await fixture(t);
    const published=draft?[{...f.published[0],draft:true},f.published[1]]:[f.published[1]];
    const result=await monitorReleases(f.manifest,{...f,published});
    assert.equal(result.report.matched,false);
    assert.equal(result.report.releases[0].publication,'missing');
    assert.equal(result.report.releases[0].download,'matched');
    assert.equal(result.report.releases[1].matched,true);
    assert.equal(result.report.releases[0].failures[0].error,'EXPECTED_RELEASE_ABSENT');
  }
});

test('GitHub inventory outage remains failed but does not suppress anonymous product checks',async t=>{
  for(const published of [null,[null],[{tag_name:'incomplete'}]]) {
    const f=await fixture(t);
    const result=await monitorReleases(f.manifest,{...f,published});
    assert.equal(result.report.matched,false);assert.equal(result.report.inventory,'unavailable');
    assert.ok(result.report.releases.every(r=>r.download==='matched'&&r.matched===false));
    assert.ok(result.report.releases.every(r=>r.failures[0].error==='RELEASE_INVENTORY_UNAVAILABLE'));
    assert.equal((await readdir(f.outputDir)).length,3);
  }
});

test('an unexpected first product error still allows the second and fails the aggregate',async t=>{
  const f=await fixture(t);
  const result=await monitorReleases(f.manifest,{...f,monitor:async(r,options)=>{
    if(r.tag===f.manifest.releases[0].tag)throw Error('synthetic receipt-write failure');
    return monitorRelease(r,options);
  }});
  assert.equal(result.report.matched,false);
  assert.match(result.report.releases[0].error,/receipt-write failure/);
  assert.equal(result.report.releases[1].matched,true);
});

test('healthy products yield two complete receipts and a successful aggregate',async t=>{
  const f=await fixture(t);const result=await monitorReleases(f.manifest,f);
  assert.equal(result.report.matched,true);
  assert.equal(result.report.releases.length,2);
  assert.ok(result.report.releases.every(r=>r.matched));
  assert.equal(result.report.releases[1].registry,'not_applicable');
  const retained=JSON.parse(await readFile(result.file,'utf8'));
  assert.equal(retained.matched,true);assert.equal((await readdir(f.outputDir)).length,3);
});

test('one total product deadline aborts stalled reads and retains failure evidence',async t=>{
  const f=await fixture(t);
  const keepAlive=setInterval(()=>{},1000);
  t.after(()=>clearInterval(keepAlive));
  const fetcher=async(url,options)=>new Promise((resolve,reject)=>{
    if(options.signal.aborted)reject(options.signal.reason);
    else options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
  });
  const {record,file}=await monitorRelease(f.manifest.releases[0],{outputDir:f.outputDir,fetcher,timeoutMs:20});
  assert.equal(record.matched,false);assert.equal(record.download,'failed');assert.equal(record.registry,'failed');
  assert.deepEqual(record.failures.map(failure=>failure.stage),['download','registry']);
  assert.equal(JSON.parse(await readFile(file,'utf8')).matched,false);
});
