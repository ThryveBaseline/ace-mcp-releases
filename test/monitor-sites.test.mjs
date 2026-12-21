import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorSites, recordMonitor, validateSites } from '../scripts/monitor-sites.mjs';

const approved = JSON.parse(readFileSync(new URL('../site-monitors.json', import.meta.url)));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture() {
  const config = structuredClone(approved), bodies = new Map(), requests = [];
  for (const site of config.sites) {
    for (const check of site.checks) {
      let body = Buffer.from('Synthetic public response: ' + check.path);
      if (check.path === '/release-provenance.json') {
        const { schema, ...source } = site.identity;
        body = Buffer.from(JSON.stringify({ schema, source }));
      }
      if (check.path === '/release.json') body = Buffer.from(JSON.stringify(site.identity));
      check.bytes = body.length; check.sha256 = digest(body);
      if (check.path.includes('/downloads/releases/')) {
        check.path = check.path.replace(/\/releases\/[a-f0-9]{64}\//, '/releases/' + check.sha256 + '/');
      }
      bodies.set(site.origin + check.path, body);
    }
  }
  const fetcher = async (url, options) => {
    requests.push({ url: String(url), options });
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(url.searchParams.get('ace_check'), 'internal-public-monitor');
    return new Response(bodies.get(url.origin + url.pathname));
  };
  return { config, bodies, requests, fetcher };
}
const checkFor = (report, path) => report.sites.flatMap(site => site.checks).find(check => check.path === path);

test('reviewed production config has both source contracts and pinned artifacts', () => {
  validateSites(approved);
  const releases = JSON.parse(readFileSync(new URL('../releases.json', import.meta.url)));
  for (const release of releases.releases) {
    assert.ok(approved.sites[0].checks.some(check => check.sha256 === release.sha256 && check.bytes === release.bytes));
  }
});

test('all 18 anonymous static GETs must match committed identities and exact bytes', async () => {
  const f = fixture(); const report = await monitorSites(f.config, f.fetcher);
  assert.equal(report.matched, true); assert.equal(f.requests.length, 18);
  assert.ok(report.sites.every(site => site.checks.every(check => check.complete && check.status === 200)));
});

test('same-length script drift fails without suppressing other observations', async () => {
  const f = fixture(), url = 'https://statementsheets.app/app/export.mjs';
  const body = Buffer.from(f.bodies.get(url)); body[0] ^= 1; f.bodies.set(url, body);
  const report = await monitorSites(f.config, f.fetcher);
  assert.equal(report.matched, false); assert.equal(f.requests.length, 18);
  assert.deepEqual(checkFor(report, '/app/export.mjs').failures, ['SHA256']);
});

test('new or stale source markers never silently approve themselves', async () => {
  for (const path of ['/release-provenance.json', '/release.json']) {
    const f = fixture(), origin = path === '/release.json' ? 'https://statementsheets.app' : 'https://acefoundry.io';
    const body = JSON.parse(f.bodies.get(origin + path));
    if (body.source) body.source.deploy_id = '0'.repeat(24); else body.commit = '0'.repeat(40);
    f.bodies.set(origin + path, Buffer.from(JSON.stringify(body)));
    const report = await monitorSites(f.config, f.fetcher);
    assert.equal(report.matched, false);
    assert.ok(checkFor(report, path).failures.includes('MARKER_IDENTITY'));
    assert.ok(checkFor(report, path).failures.includes('SHA256'));
    assert.equal(f.requests.length, 18);
  }
});

test('missing marker and unavailable asset record HTTP failures', async () => {
  for (const [path, status] of [['/release.json', 404], ['/app/parse.mjs', 503]]) {
    const f = fixture();
    const report = await monitorSites(f.config, (url, options) => url.pathname === path
      ? new Response('not available', { status }) : f.fetcher(url, options));
    assert.equal(report.matched, false);
    assert.deepEqual(checkFor(report, path).failures, ['HTTP_' + status]);
    assert.equal(report.sites.flatMap(site => site.checks).length, 18);
  }
});

test('redirects are failures and their destination is never fetched', async () => {
  const f = fixture(); let redirects = 0;
  const report = await monitorSites(f.config, (url, options) => {
    if (url.pathname === '/release.json') { redirects++; return new Response(null, { status: 302, headers: { location: 'https://unapproved.example/private' } }); }
    return f.fetcher(url, options);
  });
  assert.equal(redirects, 1); assert.equal(report.matched, false);
  assert.deepEqual(checkFor(report, '/release.json').failures, ['HTTP_302']);
  assert.ok(f.requests.every(request => !request.url.includes('unapproved')));
});

test('timeout and oversized responses remain failed observations', async () => {
  for (const mode of ['timeout', 'oversized']) {
    const f = fixture();
    const report = await monitorSites(f.config, (url, options) => {
      if (url.pathname !== '/app/reconcile.mjs') return f.fetcher(url, options);
      if (mode === 'timeout') throw new DOMException('synthetic timeout', 'TimeoutError');
      return new Response('x'.repeat(4096));
    });
    assert.deepEqual(checkFor(report, '/app/reconcile.mjs').failures, [mode === 'timeout' ? 'REQUEST_TIMEOUT' : 'BODY_LIMIT']);
    assert.equal(checkFor(report, '/app/reconcile.mjs').complete, false);
  }
});

test('a 200 HTML error page cannot substitute for a release marker', async () => {
  const f = fixture(); f.bodies.set('https://statementsheets.app/release.json', Buffer.from('<html>error</html>'));
  const report = await monitorSites(f.config, f.fetcher);
  assert.ok(checkFor(report, '/release.json').failures.includes('MARKER_JSON'));
  assert.equal(report.matched, false);
});

test('rejects credential origins, API paths, removed checks and unbound immutable hashes before network', async () => {
  for (const mutate of [config => config.sites[0].origin = 'https://user:secret@acefoundry.io',
    config => config.sites[1].checks[2].path = '/api/licence',
    config => config.sites[1].checks.pop(), config => config.sites[0].checks.at(-1).sha256 = '0'.repeat(64),
    config => config.sites[0].checks[1].path = '/%2e%2e/private']) {
    const f = fixture(); mutate(f.config);
    await assert.rejects(() => monitorSites(f.config, f.fetcher));
    assert.equal(f.requests.length, 0);
  }
});

test('failed checks preserve raw report and reviewed pin digest on disk', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ace-site-monitor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = fixture(), configBytes = Buffer.from(JSON.stringify(f.config));
  const result = await recordMonitor(configBytes, { outputDir: directory, fetcher: async () => new Response(null, { status: 503 }) });
  const report = JSON.parse(await readFile(result.file, 'utf8'));
  assert.equal(report.matched, false); assert.equal(report.pins_sha256, digest(configBytes));
  assert.equal(report.sites.flatMap(site => site.checks).length, 18);
  assert.ok(report.sites.every(site => site.checks.every(check => check.status === 503)));
});

test('invalid config retains a failure report without network access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ace-site-monitor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = await recordMonitor(Buffer.from('not JSON'), { outputDir: directory, fetcher: () => { throw Error('network must not run'); } });
  const report = JSON.parse(await readFile(result.file, 'utf8'));
  assert.equal(report.error, 'INVALID_MONITOR_CONFIGURATION'); assert.equal(report.matched, false);
});

test('daily workflow retains reports and runs release monitoring even after a site failure', () => {
  const workflow = readFileSync(new URL('../.github/workflows/verify.yml', import.meta.url), 'utf8');
  assert.match(workflow, /name: Monitor pinned public sites\s+if: always\(\)/);
  assert.match(workflow, /name: Monitor published entries\s+if: always\(\)/);
  assert.match(workflow, /name: Preserve monitor receipts\s+if: always\(\)/);
  assert.match(workflow, /runs-on: ubuntu-24\.04/); assert.match(workflow, /timeout-minutes: 5/);
});

test('new surfaces report static continuity without asserting a source or deployment identity', async () => {
  const f=fixture();const report=await monitorSites(f.config,f.fetcher);
  for(const id of ['standbyclaim','mcs150','halfmilehail']) {
    const site=report.sites.find(site=>site.id===id);
    assert.equal(site.scope,'static-byte-continuity-only');
    assert.equal(site.expected_identity,null);
    assert.ok(site.checks.every(check=>check.matched));
  }
  assert.equal(report.sites[0].scope,'release-identity-and-static-bytes');
  f.config.sites.find(site=>site.id==='standbyclaim').identity={commit:'a'.repeat(40)};
  await assert.rejects(()=>monitorSites(f.config,f.fetcher),/cannot claim deployment identity/);
});

test('StandbyClaim drift and missing MCS script fail while remaining sites are observed',async()=>{
  const f=fixture(),key='https://standbyclaim.com/standbyclaim.zip';
  const changed=Buffer.from(f.bodies.get(key));changed[0]^=1;f.bodies.set(key,changed);
  const report=await monitorSites(f.config,(url,options)=>url.origin==='https://mcs150duedate.com'&&url.pathname==='/lookup.js'
    ?new Response('missing',{status:404}):f.fetcher(url,options));
  assert.equal(report.matched,false);
  assert.deepEqual(checkFor(report,'/standbyclaim.zip').failures,['SHA256']);
  assert.deepEqual(checkFor(report,'/lookup.js').failures,['HTTP_404']);
  assert.equal(report.sites.flatMap(site=>site.checks).length,18);
  assert.equal(report.sites.find(site=>site.id==='halfmilehail').matched,true);
  assert.ok(report.sites.slice(0,2).every(site=>site.matched));
});

test('new surface contracts refuse homepage, function and closed-product targets',async()=>{
  for(const mutate of [config=>config.sites[2].checks[0].path='/',
    config=>config.sites[3].checks[0].path='/.netlify/functions/lookup',
    config=>config.sites[4].origin='https://redactproof.com',
    config=>config.sites[4].origin='https://whofiledbankruptcy.com']) {
    const f=fixture();mutate(f.config);
    await assert.rejects(()=>monitorSites(f.config,f.fetcher));
    assert.equal(f.requests.length,0);
  }
});
