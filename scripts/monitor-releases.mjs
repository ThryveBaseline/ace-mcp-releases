import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, monitorRelease, selectRelease } from './release.mjs';

export async function monitorReleases(manifest, {published=null, fetcher=fetch, outputDir='.evidence', monitor=monitorRelease}={}) {
  if (!Array.isArray(manifest.releases) || !manifest.releases.length) throw Error('Missing release list');
  const inventoryAvailable=Array.isArray(published)&&published.every(p=>p&&typeof p.tag_name==='string'&&typeof p.draft==='boolean');
  const report={schema:1,observedAt:new Date().toISOString(),
    manifest_sha256:digest(Buffer.from(JSON.stringify(manifest))),
    inventory:inventoryAvailable?'available':'unavailable',releases:[]};
  for (const [index, entry] of manifest.releases.entries()) {
    try {
      const r=selectRelease(manifest,entry.tag);
      const publication=!inventoryAvailable?'unavailable':
        published.some(p=>!p.draft&&p.tag_name===r.tag)?'listed':'missing';
      const {record,file}=await monitor(r,{fetcher,outputDir,publication});
      report.releases.push({tag:r.tag,matched:record.matched,publication,
        download:record.download,registry:record.registry,failures:record.failures,receipt:basename(file)});
    } catch(error) {
      // A malformed entry or failed receipt write must not suppress another product.
      report.releases.push({index,matched:false,error:String(error?.message||'Product monitor failed').slice(0,300)});
    }
  }
  report.matched=report.inventory==='available'&&report.releases.every(r=>r.matched);
  await mkdir(outputDir,{recursive:true});
  const file=resolve(outputDir,`releases-monitor-${Date.now()}.json`);
  await writeFile(file,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  return {report,file};
}

async function main() {
  const manifest=JSON.parse(await readFile('releases.json','utf8'));
  // Existing GitHub authentication is used only for the release-list API. All artifact
  // and Registry fetches remain anonymous. API failure does not suppress public checks.
  let published=null;
  try {
    const pages=JSON.parse(execFileSync('gh',['api','--paginate','--slurp',
      'repos/ThryveBaseline/ace-mcp-releases/releases?per_page=100'],
    {encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}));
    if (Array.isArray(pages)&&pages.every(Array.isArray)) published=pages.flat();
  } catch { console.error('Release inventory unavailable; checking all public artifacts and retaining failure evidence'); }
  const {report,file}=await monitorReleases(manifest,{published});
  console.log(JSON.stringify({matched:report.matched,report:file,releases:report.releases}));
  if (!report.matched) process.exitCode=1;
}
if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
