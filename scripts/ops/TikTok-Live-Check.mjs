import {
  formatEventTimestamp,
  resolveBaseUrl,
} from './TikTok-Live-Check.lib.mjs';

const baseUrl = resolveBaseUrl({ argv: process.argv.slice(2), env: process.env });

async function main() {
  const readiness = await getJson('/api/operator/readiness');
  const liveStatus = await getJson('/api/operator/live-tiktok/status');
  const recentIntake = await getJson('/api/intake/recent?limit=10');

  console.log('TikTok Live Check');
  console.log(`Engine: ${readiness.engine?.status ?? 'unknown'}`);
  console.log(`TikTok mode: ${readiness.tiktok?.mode ?? 'unknown'}`);
  console.log(`Live connected: ${formatBool(liveStatus.liveTikTokConnected)}`);
  console.log(`Observe-only: ${formatBool(liveStatus.liveTikTokObserveOnly)}`);
  console.log(`Can trigger curse: ${formatBool(liveStatus.liveTikTokCanTriggerCurse)}`);
  console.log(
    `Blocked reason: ${liveStatus.liveTikTokBlockedReason ?? 'none'}`
  );
  console.log(
    `Last live event: ${liveStatus.lastLiveTikTokEventAt ?? 'none observed yet'}`
  );
  console.log(
    `Duplicate suppressed: ${liveStatus.liveTikTokDuplicateSuppressedCount ?? 0}`
  );
  console.log('Event counters:');
  for (const [key, value] of Object.entries(liveStatus.liveTikTokEventCounters ?? {})) {
    console.log(`  - ${key}: ${value}`);
  }

  console.log('');
  console.log(`Manual rehearsal ready: ${formatBool(readiness.manualRehearsalReady)}`);
  console.log(`Live TikTok ready: ${formatBool(readiness.liveTikTokReady)}`);
  console.log(`Serial audience safe: ${formatBool(readiness.serialAudienceSafe)}`);

  if (Array.isArray(readiness.warnings) && readiness.warnings.length > 0) {
    console.log('');
    console.log('Warnings:');
    for (const warning of readiness.warnings) {
      console.log(`  - ${warning}`);
    }
  }

  if (Array.isArray(readiness.blockingIssues) && readiness.blockingIssues.length > 0) {
    console.log('');
    console.log('Blocking issues:');
    for (const issue of readiness.blockingIssues) {
      console.log(`  - ${issue}`);
    }
  }

  console.log('');
  console.log('Recent intake events:');
  for (const row of recentIntake.slice(0, 10)) {
    console.log(
      `  - ${row.event} | module=${row.module} | ts=${formatEventTimestamp(row.ts)}`
    );
  }

  console.log('');
  console.log(`Status command: ${baseUrl}/api/operator/live-tiktok/status`);
  console.log(`Arm command: ${baseUrl}/api/operator/live-tiktok/arm`);
  console.log(`Disarm command: ${baseUrl}/api/operator/live-tiktok/disarm`);
  console.log(`Panic reset: ${baseUrl}/api/system/panic-reset`);
}

async function getJson(path) {
  const response = await fetch(`${baseUrl}${path}`);
  if (!response.ok) {
    throw new Error(`${path} returned HTTP ${response.status}`);
  }
  return response.json();
}

function formatBool(value) {
  return value ? 'yes' : 'no';
}

main().catch((error) => {
  console.error(`TikTok live check failed: ${error.message}`);
  process.exitCode = 1;
});
