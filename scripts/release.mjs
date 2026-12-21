// Public artifacts only. Never builds products or reads private repositories.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const repository = 'ThryveBaseline/ace-mcp-releases';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function releaseUrl(release) {
  return `https://github.com/${repository}/releases/download/${release.tag}/${release.asset}`;
}
export function selectRelease(manifest, tag) {
  if (manifest.repository !== repository || !Array.isArray(manifest.releases)) throw Error('Wrong repository or manifest');
  if (new Set(manifest.releases.map(r => r.tag)).size !== manifest.releases.length) throw Error('Duplicate release tag');
  const r = manifest.releases.find(r => r.tag === tag);
  if (!r || !/^[a-z][a-z0-9-]*-v\d+\.\d+\.\d+$/.test(r.tag)) throw Error('Unknown or unsafe tag');
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]+\.(mcpb|zip|tar\.gz)$/.test(r.asset) || r.asset.includes('..')) throw Error('Unsafe asset filename');
  if (!/^[a-f0-9]{64}$/.test(r.sha256) || !Number.isSafeInteger(r.bytes) || r.bytes < 1 || r.bytes > 100_000_000) throw Error('Invalid artifact pin');
  const source = new URL(r.sourceUrl);
  if (source.origin !== 'https://acefoundry.io' || !source.pathname.startsWith('/ace-systems/downloads/releases/') || source.search || source.hash || source.username || source.password) throw Error('Source must be an approved immutable public site path');
  if (!r.title || !r.notes) throw Error('Missing public release description');
  if (r.server) {
    const s = r.server, p = s.packages;
    if (s.name !== `io.github.ThryveBaseline/${r.tag.replace(/-v\d+\.\d+\.\d+$/, '')}` || s.version !== r.tag.split('-v').at(-1)) throw Error('Registry identity mismatch');
    if (s.repository?.url !== `https://github.com/${repository}` || s.repository.source !== 'github') throw Error('Registry repository mismatch');
    if (p?.length !== 1 || p[0].registryType !== 'mcpb' || p[0].identifier !== releaseUrl(r) || p[0].fileSha256 !== r.sha256 || p[0].transport?.type !== 'stdio') throw Error('Registry package mismatch');
  }
  return r;
}
export function verifyBytes(r, bytes) {
  if (bytes.length !== r.bytes || digest(bytes) !== r.sha256) throw Error('Artifact byte count or SHA256 mismatch');
}
export async function fetchBytes(url, maxBytes, fetcher = fetch) {
  // Anonymous requests only; explicitly inspect redirects and never follow a non-HTTPS URL.
  const allowed = new Set(['acefoundry.io', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
  for (let redirect = 0; redirect < 5; redirect++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !allowed.has(u.hostname) || u.username || u.password) throw Error('Untrusted download origin');
    const res = await fetcher(u, {redirect: 'manual', signal: AbortSignal.timeout(30000)});
    if ([301,302,303,307,308].includes(res.status)) {
      await res.body?.cancel();
      const target = res.headers.get('location');
      if (!target) throw Error('Redirect without Location');
      url = new URL(target, u).href;
      continue;
    }
    if (res.status !== 200) { await res.body?.cancel(); throw Error(`Download HTTP ${res.status}`); }
    const chunks=[]; let length=0;
    for await (const chunk of res.body) {
      length += chunk.length;
      if (length > maxBytes) throw Error('Download exceeds expected size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error('Too many redirects');
}
export async function verifyRegistry(r, fetcher=fetch) {
  if (!r.server) return {registry:'not_applicable'};
  const url = `https://registry.modelcontextprotocol.io/v0.1/servers/${encodeURIComponent(r.server.name)}/versions/${encodeURIComponent(r.server.version)}`;
  const res = await fetcher(url, {redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!res.ok) throw Error(`Registry HTTP ${res.status}`);
  const value = await res.json(); const server = value.server;
  if (server?.name !== r.server.name || server.version !== r.server.version || JSON.stringify(server.packages) !== JSON.stringify(r.server.packages)) {
    // Property order is not significant in JSON; compare each security-relevant field explicitly.
    const p=server?.packages;
    if (server?.name !== r.server.name || server.version !== r.server.version || p?.length !== 1 || p[0].registryType !== 'mcpb' || p[0].identifier !== releaseUrl(r) || p[0].fileSha256 !== r.sha256 || p[0].transport?.type !== 'stdio') throw Error('Registry readback mismatch');
  }
  return {registry:'matched',url};
}
export async function monitorRelease(r, {fetcher=fetch, outputDir='.evidence', publication='not_checked', timeoutMs=45000}={}) {
  if (!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>45000) throw Error('Invalid monitor deadline');
  const deadline=AbortSignal.timeout(timeoutMs);
  const boundedFetch=(url,options={})=>fetcher(url,{...options,
    signal:AbortSignal.any([deadline,...(options.signal?[options.signal]:[])])});
  const record={tag:r.tag,sha256:r.sha256,bytes:r.bytes,observedAt:new Date().toISOString(),
    publication,download:'pending',registry:r.server?'pending':'not_applicable',failures:[]};
  if (publication==='missing' || publication==='unavailable') {
    record.failures.push({stage:'publication',error:publication==='missing'?'EXPECTED_RELEASE_ABSENT':'RELEASE_INVENTORY_UNAVAILABLE'});
  }
  try {
    const bytes=await fetchBytes(releaseUrl(r),r.bytes,boundedFetch);
    record.observed_bytes=bytes.length; record.observed_sha256=digest(bytes);
    verifyBytes(r,bytes); record.download='matched';
  } catch(error) {
    record.download='failed'; record.failures.push({stage:'download',error:String(error?.message||'Download failed').slice(0,300)});
  }
  // Read-only registry evidence is independent of the download outcome.
  try { Object.assign(record,await verifyRegistry(r,boundedFetch)); }
  catch(error) {
    record.registry='failed'; record.failures.push({stage:'registry',error:String(error?.message||'Registry failed').slice(0,300)});
  }
  record.matched=record.failures.length===0;
  await mkdir(outputDir,{recursive:true});
  const file=resolve(outputDir,`${r.tag}-monitor-${Date.now()}.json`);
  await writeFile(file,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
  return {record,file};
}
export async function publishRelease(r, {run, read=readFile, fetcher=fetch}={}) {
  run ??= (program,args)=>execFileSync(program,args,{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe']}).trim();
  if (run('git',['status','--porcelain'])) throw Error('Publication requires a clean reviewed commit');
  const head=run('git',['rev-parse','HEAD']);
  if (run('git',['rev-parse',`${r.tag}^{commit}`]) !== head) throw Error('Release tag must bind the current reviewed commit');
  const remoteTags=run('git',['ls-remote','--tags','origin',`refs/tags/${r.tag}`,`refs/tags/${r.tag}^{}`]).split('\n').filter(Boolean);
  const remoteCommit=remoteTags.find(x=>x.endsWith('^{}')) || remoteTags[0];
  if (!remoteCommit || remoteCommit.split(/\s/)[0]!==head) throw Error('Pushed release tag does not bind the reviewed commit');
  const dir=resolve('.staging',r.tag);
  verifyBytes(r,await read(resolve(dir,r.asset)));
  const sidecar=r.sha256+'  '+r.asset+'\n';
  if (await read(resolve(dir,r.asset+'.sha256'),'utf8') !== sidecar) throw Error('Sidecar differs');
  if (await read(resolve(dir,'notes.md'),'utf8') !== r.notes+'\n') throw Error('Public notes differ');
  const pages=JSON.parse(run('gh',['api','--paginate','--slurp',`repos/${repository}/releases?per_page=100`]));
  const found=pages.flat().find(x=>x.tag_name===r.tag);
  let url, state;
  if (found) {
    if (found.draft || found.assets?.length!==2 || !found.assets.some(a=>a.name===r.asset&&a.size===r.bytes) || !found.assets.some(a=>a.name===r.asset+'.sha256')) throw Error('Existing release is incomplete or differs; reconcile without overwrite');
    url=`https://github.com/${repository}/releases/tag/${r.tag}`; state='existing_verified';
  } else {
    // gh creates a draft, uploads both assets, then publishes. A failure is retained, not replayed.
    url=run('gh',['release','create',r.tag,resolve(dir,r.asset),resolve(dir,r.asset+'.sha256'),'--repo',repository,'--verify-tag','--prerelease','--latest=false','--title',r.title,'--notes-file',resolve(dir,'notes.md')]);
    state='published';
  }
  verifyBytes(r,await fetchBytes(releaseUrl(r),r.bytes,fetcher));
  const publishedSidecar=await fetchBytes(releaseUrl(r)+'.sha256',Buffer.byteLength(sidecar),fetcher);
  if(publishedSidecar.toString()!==sidecar) throw Error('Published checksum sidecar differs');
  return {release:url,commit:head,publication:state,download:'matched'};
}
async function main() {
  const [mode,tag]=process.argv.slice(2);
  if (!['stage','verify','registry','monitor','publish'].includes(mode)) throw Error('Use stage|verify|registry|monitor|publish TAG');
  const r = selectRelease(JSON.parse(await readFile('releases.json','utf8')),tag);
  if (mode==='monitor') {
    const {record}=await monitorRelease(r);
    console.log(JSON.stringify(record));
    if (!record.matched) process.exitCode=1;
    return;
  }
  const record={tag,sha256:r.sha256,bytes:r.bytes,observedAt:new Date().toISOString()};
  if (mode==='publish') {
    Object.assign(record,await publishRelease(r));
  }
  if (mode==='stage' || mode==='verify') {
    const bytes=await fetchBytes(mode==='stage'?r.sourceUrl:releaseUrl(r),r.bytes);
    verifyBytes(r,bytes);
    record.download='matched';
    if (mode==='stage') {
      const dir=resolve('.staging',tag); await mkdir(dir,{recursive:true});
      for (const [name,data] of [[r.asset,bytes],[r.asset+'.sha256',r.sha256+'  '+r.asset+'\n'],['notes.md',r.notes+'\n']]) {
        await writeFile(resolve(dir,name),data,{flag:'wx'});
      }
    }
  }
  if (mode==='registry') {
    if (!r.server) throw Error('Release has no registry record');
    await writeFile('server.json',JSON.stringify(r.server,null,2)+'\n',{flag:'wx'});
  }
  const file=resolve('.evidence',`${tag}-${mode}-${Date.now()}.json`);
  await mkdir(dirname(file),{recursive:true});await writeFile(file,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(record));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(e=>{console.error(e.message);process.exitCode=1;});
