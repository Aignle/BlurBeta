const host = process.env.ENGINE_HOST ?? '127.0.0.1';
const port = process.env.ENGINE_PORT ?? '4310';
const baseUrl = process.env.ENGINE_BASE_URL ?? `http://${host}:${port}`;

async function main() {
  const readiness = await getJson(`${baseUrl}/api/operator/readiness`);
  console.log('Operator readiness');
  console.log(`- manualRehearsalReady: ${readiness.manualRehearsalReady}`);
  console.log(`- liveTikTokReady: ${readiness.liveTikTokReady}`);
  console.log(`- serialAudienceSafe: ${readiness.serialAudienceSafe}`);

  if (!readiness.manualRehearsalReady) {
    console.error('\nManual rehearsal is not safe to run yet.');
    for (const issue of readiness.blockingIssues ?? []) {
      console.error(`- ${issue}`);
    }
    process.exitCode = 1;
    return;
  }

  const rehearsal = await postJson(`${baseUrl}/api/rehearsal/galaxy`, {
    resetFirst: true,
    clearCurseCooldowns: true,
  });

  if (!rehearsal.ok) {
    console.error('Rehearsal request failed:', rehearsal.message ?? 'unknown error');
    process.exitCode = 1;
    return;
  }

  const summary = rehearsal.rehearsal;
  console.log('\nGalaxy rehearsal summary');
  console.log(`- passed: ${summary.passed}`);
  console.log(`- correlationId: ${summary.correlationId}`);
  console.log(`- curse requested: ${summary.events.requested.length}`);
  console.log(`- curse applied: ${summary.events.applied.length}`);
  console.log(`- effects requested: ${summary.events.effectsRequested.length}`);
  console.log(`- effects completed: ${summary.events.effectsCompleted.length}`);
  console.log(`- effects failed: ${summary.events.effectsFailed.length}`);
  console.log(`- playback events: ${summary.events.playback.length}`);

  console.log('\nConnector health snapshot');
  for (const health of summary.connectorHealth ?? []) {
    console.log(`- ${health.connectorId}: ${health.status}`);
  }

  console.log(`\nDebug URL: ${baseUrl}/api/debug/correlation/${summary.correlationId}`);
  console.log(`Panic reset command: ${readiness.panicReset?.command ?? `Invoke-RestMethod -Method Post -Uri "${baseUrl}/api/system/panic-reset" -Headers @{Accept='application/json'}`}`);

  if (!summary.passed || (summary.events.effectsFailed?.length ?? 0) > 0) {
    console.error('\nRehearsal completed with failures or skipped effects. Inspect the correlation debug URL before enabling live TikTok.');
    process.exitCode = 1;
  }
}

async function getJson(url) {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
    },
  });
  if (!response.ok) {
    throw new Error(`GET ${url} failed with ${response.status}`);
  }
  return response.json();
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`POST ${url} failed with ${response.status}: ${text}`);
  }
  return response.json();
}

main().catch((error) => {
  console.error('rehearsal:galaxy failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
