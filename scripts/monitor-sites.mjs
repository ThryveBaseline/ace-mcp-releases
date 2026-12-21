// Anonymous static GETs only. No private source, customer inputs, accounts or mutation.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const contracts = {
  'ace-foundry': {
    origin: 'https://acefoundry.io', kind: 'netlify-provenance', marker: '/release-provenance.json',
    paths: ['/release-provenance.json', '/', '/ace-systems/', '/apps/solicitation-change-trail-for-jira/documentation/'],
  },
  'statement-to-sheets': {
    origin: 'https://statementsheets.app', kind: 'statement-release', marker: '/release.json',
    paths: ['/release.json', '/', '/app/', '/app/app.mjs', '/app/export.mjs', '/app/parse.mjs', '/app/reconcile.mjs'],
  },
  'standbyclaim': {
    origin: 'https://standbyclaim.com', kind: 'static-bytes', paths: ['/standbyclaim.zip'],
  },
  'mcs150': {
    origin: 'https://mcs150duedate.com', kind: 'static-bytes', paths: ['/lookup.js', '/mcs150-rule.mjs'],
  },
  'halfmilehail': {
    origin: 'https://halfmilehail.com', kind: 'static-bytes', paths: ['/tracker.js', '/img/accuracy.svg'],
  },
};
const commitPattern = /^[a-f0-9]{40}$/;
const archivePath = /^\/ace-systems\/downloads\/releases\/([a-f0-9]{64})\/[a-z0-9.-]+\.(zip|mcpb)$/;

export function validateSites(config) {
  const siteCount=Object.keys(contracts).length;
  if (config.schema !== 1 || !Array.isArray(config.sites) || config.sites.length !== siteCount ||
      new Set(config.sites.map(site => site.id)).size !== siteCount) throw Error('Expected exactly the approved sites');
  for (const site of config.sites) {
    const contract = contracts[site.id];
    if (!contract || site.origin !== contract.origin || site.kind !== contract.kind) throw Error('Unapproved site origin or contract');
    if (site.kind === 'static-bytes') {
      if ('identity' in site) throw Error('Static continuity cannot claim deployment identity');
    } else if (!commitPattern.test(site.identity?.commit)) throw Error('Missing reviewed source commit');
    if (site.kind === 'netlify-provenance' && (site.identity.schema !== 1 || site.identity.clean !== true ||
        !commitPattern.test(site.identity.tree) || !/^[a-f0-9]{24}$/.test(site.identity.deploy_id))) throw Error('Invalid deployment identity pin');
    if (site.kind === 'statement-release' && (site.identity.product !== 'statement-to-sheets' ||
        !/^\d+\.\d+\.\d+$/.test(site.identity.version))) throw Error('Invalid product identity pin');
    if (!Array.isArray(site.checks) || site.checks.length > 10 ||
        new Set(site.checks.map(check => check.path)).size !== site.checks.length ||
        contract.paths.some(path => !site.checks.some(check => check.path === path))) throw Error('Missing or duplicate required static check');
    let archives = 0;
    for (const check of site.checks) {
      const archive = typeof check.path === 'string' && check.path.match(archivePath);
      if (!contract.paths.includes(check.path) && !(site.id === 'ace-foundry' && archive)) throw Error('Unapproved static path');
      if (!Number.isSafeInteger(check.bytes) || check.bytes < 1 || check.bytes > 2_000_000 ||
          !/^[a-f0-9]{64}$/.test(check.sha256)) throw Error('Invalid reviewed byte pin');
      if (archive) {
        if (archive[1] !== check.sha256) throw Error('Immutable archive path does not bind its digest');
        archives++;
      }
    }
    if (site.id === 'ace-foundry' && archives !== 2) throw Error('Both approved archive checks are required');
  }
  return config;
}

function markerIdentity(site, bytes) {
  const value = JSON.parse(bytes.toString('utf8'));
  return site.kind === 'netlify-provenance'
    ? { schema: value.schema, commit: value.source?.commit, tree: value.source?.tree,
      clean: value.source?.clean, deploy_id: value.source?.deploy_id }
    : { product: value.product, version: value.version, commit: value.commit };
}

async function checkResponse(site, check, fetcher) {
  const url = new URL(check.path, site.origin);
  url.searchParams.set('ace_check', 'internal-public-monitor');
  const observation = { path: check.path, expected_bytes: check.bytes, expected_sha256: check.sha256,
    status: null, bytes: null, sha256: null, complete: false, failures: [] };
  const started = performance.now();
  try {
    const response = await fetcher(url, { method: 'GET', redirect: 'manual', credentials: 'omit',
      signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'ACE-Public-Monitor/1.0 (read-only; internal QA)' } });
    observation.status = response.status;
    if (response.status !== 200) {
      await response.body?.cancel();
      observation.failures.push('HTTP_' + response.status);
    } else {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > check.bytes + 1024) throw Error('BODY_LIMIT');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      observation.bytes = body.length;
      observation.sha256 = sha256(body);
      observation.complete = true;
      if (body.length !== check.bytes) observation.failures.push('BYTE_COUNT');
      if (observation.sha256 !== check.sha256) observation.failures.push('SHA256');
      if (check.path === contracts[site.id].marker) {
        try {
          observation.identity = markerIdentity(site, body);
          if (Object.entries(site.identity).some(([key, value]) => observation.identity[key] !== value)) {
            observation.failures.push('MARKER_IDENTITY');
          }
        } catch { observation.failures.push('MARKER_JSON'); }
      }
    }
  } catch (error) {
    observation.failures.push(error?.message === 'BODY_LIMIT' ? 'BODY_LIMIT' :
      ['TimeoutError', 'AbortError'].includes(error?.name) ? 'REQUEST_TIMEOUT' : 'REQUEST_ERROR');
  }
  observation.elapsed_ms = Math.round(performance.now() - started);
  observation.matched = observation.failures.length === 0;
  return observation;
}

export async function monitorSites(config, fetcher = fetch) {
  validateSites(config);
  // Approved sites in parallel, each with bounded sequential requests. A failed marker
  // never prevents the remaining checks from recording independent observations.
  const sites = await Promise.all(config.sites.map(async site => {
    const checks = [];
    for (const check of site.checks) checks.push(await checkResponse(site, check, fetcher));
    return { id: site.id, origin: site.origin, expected_identity: site.identity ?? null,
      scope: site.kind === 'static-bytes' ? 'static-byte-continuity-only' : 'release-identity-and-static-bytes', checks,
      matched: checks.every(check => check.matched) };
  }));
  return { schema: 1, observed_at: new Date().toISOString(), scope: 'pinned anonymous static GETs',
    matched: sites.every(site => site.matched), sites };
}

export async function recordMonitor(configBytes, { fetcher = fetch, outputDir = '.evidence' } = {}) {
  let report;
  try { report = await monitorSites(JSON.parse(configBytes.toString('utf8')), fetcher); }
  catch { report = { schema: 1, observed_at: new Date().toISOString(), matched: false, error: 'INVALID_MONITOR_CONFIGURATION' }; }
  report.pins_sha256 = sha256(configBytes);
  await mkdir(outputDir, { recursive: true });
  const file = resolve(outputDir, `site-monitor-${Date.now()}.json`);
  await writeFile(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return { report, file };
}

async function main() {
  const { report, file } = await recordMonitor(await readFile('site-monitors.json'));
  console.log(JSON.stringify({ matched: report.matched, report: file,
    sites: report.sites?.map(site => ({ id: site.id, matched: site.matched, checks: site.checks.length })) }));
  if (!report.matched) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
