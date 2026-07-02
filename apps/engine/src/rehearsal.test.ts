import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry, EffectRouter, EventBus, emitEngineEvent, getLogger, type ModuleContext, type OutputConnector } from '@sie/core';
import {
  BetterSqliteClient,
  SqliteRuntimeStateStore,
  SqliteSettingsStore,
  applyMigrations,
  getCoreMigrations,
} from '@sie/db';
import type { CurseModuleConfig, CurseService } from '@sie/module-curse';
import { CurseService as CurseServiceImpl } from '@sie/module-curse';
import { type EffectDispatchCommand, type EffectExecutionResult, type EffectIntent, isIntakeViewerEventType, type IntakeViewerEvent } from '@sie/shared';
import { buildServer } from './server.js';
import { TikTokInputConnector, type TikTokLiveAdapter, type TikTokLiveAdapterConfig, type TikTokRawLiveEvent } from './connectors/tiktok/index.js';
import { EngineConnectorRegistry } from './connectors/registry.js';
import { ManagedConnector } from './connectors/base.js';
import { runPanicReset } from './runtime/recovery.js';

class FakeOutputConnector
  extends ManagedConnector
  implements OutputConnector<EffectDispatchCommand, EffectExecutionResult>
{
  readonly kind = 'output' as const;
  readonly calls: EffectDispatchCommand[] = [];

  constructor(
    id: string,
    private readonly details: Record<string, unknown>,
    private readonly failures: Partial<
      Record<EffectIntent['kind'], { status: 'failed' | 'timed_out'; message: string }>
    > = {},
    onHealthChange?: (health: ReturnType<ManagedConnector['getHealth']>) => void
  ) {
    super(id, 'output', onHealthChange);
  }

  async start(): Promise<void> {
    this.setHealth('healthy', `${this.id} ready`, {
      stubbed: false,
      dryRun: false,
      liveReady: true,
      ...this.details,
    });
  }

  async stop(): Promise<void> {
    this.setHealth('stopped', `${this.id} stopped`, {
      stubbed: false,
      dryRun: false,
      liveReady: false,
      ...this.details,
    });
  }

  async execute(command: EffectDispatchCommand): Promise<EffectExecutionResult> {
    this.calls.push(command);
    const failure = this.failures[command.intent.kind];
    if (failure) {
      return {
        effectId: command.effectId,
        status: failure.status,
        connectorId: this.id,
        startedAt: command.requestedAt,
        completedAt: new Date().toISOString(),
        durationMs: 0,
        message: failure.message,
      };
    }
    return {
      effectId: command.effectId,
      status: 'completed',
      connectorId: this.id,
      startedAt: command.requestedAt,
      completedAt: new Date().toISOString(),
      durationMs: 0,
    };
  }
}

describe('rehearsal and safety hardening flow', () => {
  const fixtures: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    vi.useRealTimers();
    while (fixtures.length > 0) {
      await fixtures.pop()!.close();
    }
  });

  it('manual Galaxy gift triggers curse module and configured effects through the full chain', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: false,
        audioEnabled: true,
        audioFile: 'galaxy.mp3',
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload: {
        correlationId: 'corr-e2e-galaxy-1',
        viewer: {
          platformUserId: 'manual-e2e-1',
          displayName: 'E2E Viewer',
          username: 'e2eviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
          value: 1000,
        },
      },
    });

    expect(response.statusCode).toBe(200);
    const correlationId = response.json().result.correlationId as string;
    expect(fixture.overlay.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);
    expect(fixture.obs.calls.map((call) => call.intent.kind)).toEqual([
      'obs.sourceFilter.setEnabled',
    ]);
    expect(fixture.agent.calls.map((call) => call.intent.kind)).toEqual([
      'audio.play',
    ]);
    expect(fixture.serial.calls).toHaveLength(0);

    const correlation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${correlationId}`,
    });
    expect(correlation.statusCode).toBe(200);
    const events = correlation
      .json()
      .events.map((event: { event: string }) => event.event);
    expectOrderedSubsequence(events, [
      'intake.viewer.gift',
      'curse.requested',
      'curse.applied',
      'effect.requested',
      'effect.completed',
    ]);
  });

  it('failed OBS effects remain visible in the correlation chain without crashing the curse module', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: false,
        audioEnabled: false,
      },
      failures: {
        'obs.sourceFilter.setEnabled': { status: 'failed', message: 'OBS unavailable' },
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload: {
        correlationId: 'corr-e2e-fail-obs',
        viewer: {
          platformUserId: 'manual-fail-obs',
          displayName: 'OBS Failure Viewer',
          username: 'obsfailureviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
        },
      },
    });

    const correlationId = response.json().result.correlationId as string;
    const correlation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${correlationId}`,
    });
    const failedEvents = correlation
      .json()
      .events.filter((event: { event: string }) => event.event === 'effect.failed');
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0].envelope?.payload?.connectorId).toBe('obs');
    expect(fixture.curseService.getState().activeCurses).toHaveLength(1);
  });

  it('failed serial effects remain visible in the correlation chain without crashing the curse module', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: true,
        serialCommand: 'spray',
        serialDurationMs: 250,
        audioEnabled: false,
      },
      failures: {
        'serial.command': { status: 'failed', message: 'Serial hardware unavailable' },
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload: {
        correlationId: 'corr-e2e-fail-serial',
        viewer: {
          platformUserId: 'manual-fail-serial',
          displayName: 'Serial Failure Viewer',
          username: 'serialfailureviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
        },
      },
    });

    const correlationId = response.json().result.correlationId as string;
    const correlation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${correlationId}`,
    });
    const failedEvents = correlation
      .json()
      .events.filter((event: { event: string }) => event.event === 'effect.failed');
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0].envelope?.payload?.connectorId).toBe('serial');
    expect(fixture.curseService.getState().activeCurses).toHaveLength(1);
  });

  it('natural curse expiration emits cleanup effects and preserves the correlation chain', async () => {
    const fixture = await createIntegrationFixture({
      durationMs: 100,
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: true,
        serialCommand: 'spray',
        serialDurationMs: 250,
        audioEnabled: false,
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload: {
        correlationId: 'corr-expire-rehearsal',
        viewer: {
          platformUserId: 'manual-expire-1',
          displayName: 'Expire Viewer',
          username: 'expireviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
        },
      },
    });

    const correlationId = response.json().result.correlationId as string;
    await wait(175);

    const correlation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${correlationId}`,
    });
    const events = correlation.json().events;
    expect(events.some((event: { event: string }) => event.event === 'curse.expired')).toBe(true);
    expect(events.some((event: { event: string; envelope?: any }) =>
      event.event === 'effect.requested' && event.envelope?.payload?.effectKind === 'overlay.clear'
    )).toBe(true);
    expect(events.some((event: { event: string; envelope?: any }) =>
      event.event === 'effect.requested' && event.envelope?.payload?.effectKind === 'obs.sourceFilter.setEnabled'
    )).toBe(true);
    expect(events.some((event: { event: string; envelope?: any }) =>
      event.event === 'effect.requested' && event.envelope?.payload?.effectKind === 'serial.reset'
    )).toBe(true);
  });

  it('panic reset clears curse state and returns a clear JSON summary', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: true,
        serialCommand: 'spray',
        serialDurationMs: 250,
        audioEnabled: true,
        audioFile: 'galaxy.mp3',
      },
    });
    fixtures.push(fixture);

    await fixture.app.inject({
      method: 'POST',
      url: '/api/test/intake/gift',
      payload: {
        correlationId: 'corr-panic-before-reset',
        viewer: {
          platformUserId: 'manual-panic-1',
          displayName: 'Panic Viewer',
          username: 'panicviewer',
        },
        gift: {
          name: 'Galaxy',
          count: 1,
        },
      },
    });

    const reset = await fixture.app.inject({
      method: 'POST',
      url: '/api/system/panic-reset',
      headers: {
        accept: 'application/json',
      },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().expiredActiveCurses).toBe(1);
    expect(reset.json().resetResults.map((item: { kind: string }) => item.kind)).toEqual([
      'overlay.clear',
      'obs.reset',
      'audio.stop',
      'serial.reset',
    ]);
    expect(reset.json().failures).toEqual([]);
    expect(fixture.curseService.getState().activeCurses).toHaveLength(0);

    const resetCorrelation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${reset.json().correlationId as string}`,
    });
    expect(resetCorrelation.statusCode).toBe(200);
    expect(
      resetCorrelation
        .json()
        .events.some((event: { event: string }) => event.event === 'operator.action')
    ).toBe(true);
  });

  it('/api/rehearsal/galaxy returns a useful structured summary', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: false,
        audioEnabled: true,
        audioFile: 'galaxy.mp3',
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/rehearsal/galaxy',
      payload: {
        correlationId: 'corr-rehearsal-galaxy',
        waitMs: 10,
        resetFirst: true,
        clearCurseCooldowns: true,
      },
    });

    expect(response.statusCode).toBe(200);
    const json = response.json();
    expect(json.ok).toBe(true);
    expect(json.rehearsal.intake.emitted).toBe(true);
    expect(json.rehearsal.events.requested).toHaveLength(1);
    expect(json.rehearsal.events.applied).toHaveLength(1);
    expect(json.rehearsal.events.effectsRequested.length).toBeGreaterThanOrEqual(1);
    expect(json.rehearsal.activeCurseState.activeCurses).toHaveLength(1);
    expect(json.rehearsal.connectorHealth.length).toBeGreaterThanOrEqual(5);
  });

  it('/api/operator/readiness summarizes controlled-test readiness and keeps live TikTok unsafe', async () => {
    const fixture = await createIntegrationFixture({
      outputs: {
        overlayEnabled: true,
        obsEnabled: true,
        obsSourceName: 'Gameplay',
        obsFilterName: 'Galaxy Clarity',
        serialEnabled: false,
        audioEnabled: true,
        audioFile: 'galaxy.mp3',
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'GET',
      url: '/api/operator/readiness',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().tiktok.mode).toBe('manual');
    expect(response.json().manualRehearsalReady).toBe(true);
    expect(response.json().liveTikTokReady).toBe(false);
    expect(response.json().serialAudienceSafe).toBe(false);
    expect(response.json().curse.manualTesting.safe).toBe(true);
    expect(response.json().curse.liveTikTokUse.safe).toBe(false);
    expect(response.json().blockingIssues.some((issue: string) =>
      issue.includes('real TikTok live adapter is not implemented')
      || issue.includes('TikTok live transport adapter is not installed in this build')
    )).toBe(true);
  });

  it('armed live TikTok events reach the curse module only through normalized intake events', async () => {
    const adapter = new FakeTikTokLiveAdapter('fixture-live-user');
    const fixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      markManualRehearsalPassed: true,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'fixture-live-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
    });
    fixtures.push(fixture);

    const armed = await fixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });
    expect(armed.statusCode).toBe(200);
    expect(armed.json().status.liveTikTokCanTriggerCurse).toBe(true);

    adapter.emitEvent({
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-galaxy-1',
      viewer: {
        platformUserId: 'tt-live-500',
        displayName: 'Live Galaxy Viewer',
        username: 'livegalaxyviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
        value: 1000,
      },
    });
    await wait(50);

    expect(fixture.overlay.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);
    const intakeRow = fixture.db
      .prepare<[], { data_json: string | null }>(
        "SELECT data_json FROM event_logs WHERE event = 'intake.viewer.gift' ORDER BY id DESC LIMIT 1"
      )
      .get();
    const correlationId = JSON.parse(intakeRow?.data_json ?? '{}').correlationId as string;
    const correlation = await fixture.app.inject({
      method: 'GET',
      url: `/api/debug/correlation/${correlationId}`,
    });
    const events = correlation.json().events.map((event: { event: string }) => event.event);
    expectOrderedSubsequence(events, [
      'intake.viewer.gift',
      'curse.requested',
      'curse.applied',
      'effect.requested',
      'effect.completed',
    ]);
  });

  it('observe-only live TikTok normalizes and logs intake without triggering curse effects', async () => {
    const adapter = new FakeTikTokLiveAdapter('observe-only-user');
    const fixture = await createIntegrationFixture({
      allowLiveTikTokInput: false,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'observe-only-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: false,
      },
    });
    fixtures.push(fixture);

    adapter.emitEvent({
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-observe-1',
      viewer: {
        platformUserId: 'tt-live-observe',
        displayName: 'Observe Only Viewer',
        username: 'observeonlyviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
        value: 1000,
      },
    });
    await wait(50);

    expect(fixture.overlay.calls).toHaveLength(0);
    const readiness = await fixture.app.inject({
      method: 'GET',
      url: '/api/operator/readiness',
    });
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json().liveTikTokConnected).toBe(true);
    expect(readiness.json().liveTikTokObserveOnly).toBe(true);
    expect(readiness.json().liveTikTokCanTriggerCurse).toBe(false);

    const intake = await fixture.app.inject({
      method: 'GET',
      url: '/api/intake/recent?limit=20',
    });
    expect(intake.statusCode).toBe(200);
    expect(
      intake.json().some((row: { event: string }) => row.event === 'intake.viewer.gift')
    ).toBe(true);
    const ignored = fixture.db
      .prepare<[], { data_json: string | null }>(
        "SELECT data_json FROM event_logs WHERE event = 'intake.ignored' ORDER BY id DESC LIMIT 1"
      )
      .get();
    expect(JSON.parse(ignored?.data_json ?? '{}').payload.reason).toBe(
      'live_tiktok_config_disabled'
    );
  });

  it('live TikTok arm fails when the rehearsal marker is missing', async () => {
    const adapter = new FakeTikTokLiveAdapter('arm-missing-rehearsal-user');
    const fixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'arm-missing-rehearsal-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
    });
    fixtures.push(fixture);

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().status.liveTikTokArmBlockers).toContain(
      'manual rehearsal has not passed yet'
    );
  });

  it('live TikTok arm fails when the live connector is disconnected', async () => {
    const adapter = new FakeTikTokLiveAdapter('arm-disconnected-user');
    const fixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      markManualRehearsalPassed: true,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'arm-disconnected-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
    });
    fixtures.push(fixture);
    await fixture.tiktok.stop();

    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().status.liveTikTokArmBlockers).toContain(
      'TikTok live transport is not connected'
    );
  });

  it('live TikTok arm fails when panic reset is unavailable or live serial is uncertified', async () => {
    const adapter = new FakeTikTokLiveAdapter('arm-blocked-user');
    const panicFixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      markManualRehearsalPassed: true,
      panicResetAvailable: false,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'arm-blocked-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
    });
    fixtures.push(panicFixture);

    const panicBlocked = await panicFixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });
    expect(panicBlocked.statusCode).toBe(409);
    expect(panicBlocked.json().status.liveTikTokArmBlockers).toContain(
      'panic reset is not available'
    );

    const serialAdapter = new FakeTikTokLiveAdapter('arm-serial-user');
    const serialFixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      markManualRehearsalPassed: true,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: true,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'arm-serial-user',
        createLiveAdapter: () => serialAdapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
      serialAudienceCertified: false,
    });
    fixtures.push(serialFixture);

    const serialBlocked = await serialFixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });
    expect(serialBlocked.statusCode).toBe(409);
    expect(serialBlocked.json().status.liveTikTokArmBlockers).toContain(
      'serial live hardware is not audience-certified'
    );
  });

  it('arming enables live TikTok curse triggering and disarming stops future live effects', async () => {
    const adapter = new FakeTikTokLiveAdapter('arm-success-user');
    const fixture = await createIntegrationFixture({
      allowLiveTikTokInput: true,
      markManualRehearsalPassed: true,
      outputs: {
        overlayEnabled: true,
        obsEnabled: false,
        serialEnabled: false,
        audioEnabled: false,
      },
      tiktok: {
        mode: 'live',
        username: 'arm-success-user',
        createLiveAdapter: () => adapter,
      },
      readiness: {
        realTiktokIntakeSafe: true,
        curseLiveTikTokUseSafe: true,
      },
    });
    fixtures.push(fixture);

    const armed = await fixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/arm',
    });
    expect(armed.statusCode).toBe(200);
    expect(armed.json().status.liveTikTokCanTriggerCurse).toBe(true);

    adapter.emitEvent({
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-armed-1',
      viewer: {
        platformUserId: 'tt-live-arm-1',
        displayName: 'Armed Live Viewer',
        username: 'armedliveviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
        value: 1000,
      },
    });
    await wait(50);
    expect(fixture.overlay.calls.map((call) => call.intent.kind)).toEqual([
      'overlay.curse.show',
    ]);

    const status = await fixture.app.inject({
      method: 'GET',
      url: '/api/operator/live-tiktok/status',
    });
    expect(status.statusCode).toBe(200);
    expect(status.json().liveTikTokCanTriggerCurse).toBe(true);

    await fixture.app.inject({
      method: 'POST',
      url: '/api/curse/clear',
      payload: {
        correlationId: 'corr-live-clear-before-disarm',
      },
    });
    fixture.overlay.calls.length = 0;

    const disarmed = await fixture.app.inject({
      method: 'POST',
      url: '/api/operator/live-tiktok/disarm',
    });
    expect(disarmed.statusCode).toBe(200);
    expect(disarmed.json().status.liveTikTokCanTriggerCurse).toBe(false);
    expect(disarmed.json().status.liveTikTokObserveOnly).toBe(true);

    adapter.emitEvent({
      type: 'gift',
      rawEventType: 'gift',
      upstreamEventId: 'live-disarmed-1',
      viewer: {
        platformUserId: 'tt-live-arm-2',
        displayName: 'Disarmed Live Viewer',
        username: 'disarmedliveviewer',
      },
      gift: {
        name: 'Galaxy',
        count: 1,
        value: 1000,
      },
    });
    await wait(50);

    expect(fixture.overlay.calls).toHaveLength(0);
    const ignored = fixture.db
      .prepare<[], { data_json: string | null }>(
        "SELECT data_json FROM event_logs WHERE event = 'intake.ignored' ORDER BY id DESC LIMIT 1"
      )
      .get();
    expect(JSON.parse(ignored?.data_json ?? '{}').payload.reason).toBe(
      'live_tiktok_disarmed'
    );
  });
});

async function createIntegrationFixture(opts?: {
  outputs?: Partial<CurseModuleConfig['outputs']>;
  failures?: Partial<
    Record<EffectIntent['kind'], { status: 'failed' | 'timed_out'; message: string }>
  >;
  durationMs?: number;
  allowLiveTikTokInput?: boolean;
  markManualRehearsalPassed?: boolean;
  panicResetAvailable?: boolean;
  serialAudienceCertified?: boolean;
  readiness?: Partial<{
    walkonAudioTestingSafe: boolean;
    realObsUseSafe: boolean;
    realOverlayUseSafe: boolean;
    realSerialUseSafe: boolean;
    manualIntakeTestingSafe: boolean;
    fixtureTiktokIntakeSafe: boolean;
    realTiktokIntakeSafe: boolean;
    curseManualTestingSafe: boolean;
    curseFixtureTestingSafe: boolean;
    curseLiveTikTokUseSafe: boolean;
  }>;
  tiktok?: Partial<{
    mode: 'manual' | 'live';
    username: string;
    createLiveAdapter: (config: TikTokLiveAdapterConfig) => TikTokLiveAdapter;
  }>;
}): Promise<{
  app: Awaited<ReturnType<typeof buildServer>>;
  db: BetterSqliteClient;
  runtime: SqliteRuntimeStateStore;
  tiktok: TikTokInputConnector;
  curseService: CurseService;
  overlay: FakeOutputConnector;
  obs: FakeOutputConnector;
  serial: FakeOutputConnector;
  agent: FakeOutputConnector;
  close: () => Promise<void>;
}> {
  const db = new BetterSqliteClient(':memory:');
  applyMigrations(db, getCoreMigrations(), getLogger());
  const runtime = new SqliteRuntimeStateStore(db);
  const events = new EventBus();
  const settings = new SqliteSettingsStore(db);
  const logger = getLogger();

  const emitEvent = async (event: Parameters<typeof emitEngineEvent>[1]) => {
    emitEngineEvent(db, event);
    if (isIntakeViewerEventType(event.type)) {
      await events.emit(event.type, event as IntakeViewerEvent);
    }
  };

  const connectors = new EngineConnectorRegistry({
    logger,
    runtime,
    emitEvent,
  });
  const overlay = new FakeOutputConnector(
    'overlay-tcp',
    {
      listenerRunning: true,
      connectedClients: 1,
    },
    opts?.failures,
    connectors.handleHealthChange
  );
  const obs = new FakeOutputConnector(
    'obs',
    {
      supportedEffectKinds: ['obs.sourceFilter.setEnabled', 'obs.reset'],
    },
    opts?.failures,
    connectors.handleHealthChange
  );
  const serial = new FakeOutputConnector(
    'serial',
    {
      port: 'COM3',
      baudRate: 115200,
      protocolVersion: 1,
      portOpen: true,
      handshakeStatus: 'ready',
      resetAvailable: true,
      queueDepth: 0,
      pendingCommandCount: 0,
      deviceId: 'test-device',
      audienceCertified: opts?.serialAudienceCertified ?? false,
    },
    opts?.failures,
    connectors.handleHealthChange
  );
  const agent = new FakeOutputConnector(
    'agent-audio',
    {
      supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
    },
    opts?.failures,
    connectors.handleHealthChange
  );
  connectors.register(obs, 'obs');
  connectors.register(overlay, 'overlay');
  connectors.register(serial, 'arduino');
  connectors.register(agent, 'agent');

  const tiktok = new TikTokInputConnector(
    {
      enabled: true,
      mode: opts?.tiktok?.mode ?? 'manual',
      username: opts?.tiktok?.username ?? '',
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 250,
      liveConnectTimeoutMs: 500,
      eventIdTtlMs: 600_000,
      rawEventLogging: false,
    },
    connectors.handleHealthChange,
    {
      logger,
      runtime,
      emitEvent,
      ...(opts?.tiktok?.createLiveAdapter
        ? { createLiveAdapter: opts.tiktok.createLiveAdapter }
        : {}),
    }
  );
  connectors.register(tiktok);
  await connectors.startAll();

  const effects = new EffectRouter({
    connectors: connectors.getOutputConnectors(),
    emitEvent,
    runtime,
    logger,
  });

  const ctx: ModuleContext = {
    logger,
    db,
    discord: {
      async postWebhook(): Promise<void> {},
    },
    settings,
    commands: new CommandRegistry(logger),
    events,
    effects,
    runtime,
    currentSessionId: () => 9,
  };
  if (opts?.markManualRehearsalPassed) {
    settings.set('engine', 'last_manual_rehearsal', {
      performedAt: new Date().toISOString(),
      correlationId: 'fixture-manual-rehearsal',
      passed: true,
      sourceMode: 'manual-route',
      effectFailureCount: 0,
      resetFailureCount: 0,
    });
  }
  const curseService = new CurseServiceImpl(ctx, {
    enabled: true,
    globalCooldownMs: 0,
    viewerCooldownMs: 0,
    typeCooldownMs: 0,
    galaxyDurationMs: opts?.durationMs ?? 30000,
    likesPerClarityPoint: 500,
    followScoreDelta: 1,
    messageKeyword: '',
    allowLiveTikTokInput: opts?.allowLiveTikTokInput ?? false,
    outputs: {
      overlayEnabled: true,
      obsEnabled: false,
      obsSourceName: '',
      obsFilterName: '',
      serialEnabled: false,
      serialCommand: 'spray',
      serialDurationMs: 250,
      audioEnabled: false,
      audioFile: '',
      ...(opts?.outputs ?? {}),
    },
  });
  events.on('intake.viewer.gift', async (event) => {
    await curseService.onGift(event);
  });
  events.on('intake.viewer.like', async (event) => {
    await curseService.onLike(event);
  });
  events.on('intake.viewer.follow', async (event) => {
    await curseService.onFollow(event);
  });
  events.on('intake.viewer.message', async (event) => {
    await curseService.onMessage(event);
  });

  const app = await buildServer({
    ctx,
    session: {
      current: () => null,
      start: () => ({ id: 1 }),
      end: () => null,
    } as any,
    logger,
    agentEventSecret: 'test-secret',
    agentStatus: async () => ({
      playing: false,
      currentFile: null,
      queueLength: 0,
      cooldownRemainingSeconds: 0,
      version: '0.1.0-test',
      protocolVersion: 1,
      callbackEventSchemaVersion: 1,
      supportedPlaybackAckStates: ['started', 'queued', 'rejected'],
    }),
    connectorHealth: () => connectors.getHealth(),
    runtimeStore: runtime,
    tiktok,
    curseState: () => curseService.getState(),
    panicReset: () =>
      runPanicReset({
        runtime,
        effects,
        emitEvent,
        logger,
        clearActiveCurses: async (meta) =>
          curseService.clearActiveCurses(meta, {
            emitCleanupEffects: false,
            reason: 'panic_reset',
          }),
      }),
    preflight: async () => buildControlledPreflight(opts?.readiness),
    panicResetAvailable: () => opts?.panicResetAvailable ?? true,
  });

  return {
    app,
    db,
    runtime,
    tiktok,
    curseService,
    overlay,
    obs,
    serial,
    agent,
    close: async () => {
      curseService.shutdown();
      await tiktok.stop();
      await app.close();
      await connectors.stopAll();
      db.close();
    },
  };
}

async function buildControlledPreflight(opts?: Partial<{
  walkonAudioTestingSafe: boolean;
  realObsUseSafe: boolean;
  realOverlayUseSafe: boolean;
  realSerialUseSafe: boolean;
  manualIntakeTestingSafe: boolean;
  fixtureTiktokIntakeSafe: boolean;
  realTiktokIntakeSafe: boolean;
  curseManualTestingSafe: boolean;
  curseFixtureTestingSafe: boolean;
  curseLiveTikTokUseSafe: boolean;
}>) {
  return {
    ranAt: new Date().toISOString(),
    checks: [
      {
        id: 'engine.status',
        status: 'pass' as const,
        message: 'engine running in non-live mode',
      },
      {
        id: 'curse.config',
        status: 'pass' as const,
        message: 'curse module configuration is valid',
      },
    ],
    capabilities: [
      capability(
        'walkonAudioTesting',
        opts?.walkonAudioTestingSafe ?? true,
        'walk-on audio testing is ready',
        ['agent-audio is not ready']
      ),
      capability(
        'realObsUse',
        opts?.realObsUseSafe ?? true,
        'real OBS use is ready',
        ['OBS is not ready']
      ),
      capability(
        'realOverlayUse',
        opts?.realOverlayUseSafe ?? true,
        'real overlay TCP use is ready',
        ['overlay is not ready']
      ),
      capability(
        'realSerialUse',
        opts?.realSerialUseSafe ?? true,
        'real serial hardware use is ready',
        ['serial is not ready']
      ),
      capability(
        'manualIntakeTesting',
        opts?.manualIntakeTestingSafe ?? true,
        'manual intake testing is ready',
        ['manual intake testing is not ready']
      ),
      capability(
        'fixtureTiktokIntake',
        opts?.fixtureTiktokIntakeSafe ?? true,
        'TikTok fixture replay is ready',
        ['TikTok fixture replay is not ready']
      ),
      capability(
        'realTiktokIntake',
        opts?.realTiktokIntakeSafe ?? false,
        'real TikTok LIVE intake is ready',
        ['TikTok live transport adapter is not installed in this build']
      ),
      capability(
        'curseManualTesting',
        opts?.curseManualTestingSafe ?? true,
        'curse manual testing is ready',
        ['curse manual testing is not ready']
      ),
      capability(
        'curseFixtureTesting',
        opts?.curseFixtureTestingSafe ?? true,
        'curse fixture testing is ready',
        ['curse fixture testing is not ready']
      ),
      capability(
        'curseLiveTikTokUse',
        opts?.curseLiveTikTokUseSafe ?? false,
        'curse live TikTok use is ready',
        ['real TikTok live adapter is not implemented']
      ),
      capability('dryRunConnectorTesting', true, 'dry-run connector testing is safe'),
    ],
    summary: {
      pass: 8,
      warn: 0,
      fail: 2,
    },
  };
}

function capability(
  id:
    | 'walkonAudioTesting'
    | 'dryRunConnectorTesting'
    | 'realObsUse'
    | 'realOverlayUse'
    | 'realSerialUse'
    | 'realTiktokIntake'
    | 'fixtureTiktokIntake'
    | 'manualIntakeTesting'
    | 'curseManualTesting'
    | 'curseFixtureTesting'
    | 'curseLiveTikTokUse',
  safe: boolean,
  message: string,
  blockers?: string[]
) {
  return {
    id,
    status: safe ? ('pass' as const) : ('fail' as const),
    safe,
    message,
    ...(blockers?.length ? { blockers } : {}),
  };
}

function expectOrderedSubsequence(actual: string[], expected: string[]): void {
  let cursor = 0;
  for (const item of actual) {
    if (item === expected[cursor]) {
      cursor += 1;
      if (cursor === expected.length) {
        return;
      }
    }
  }
  expect(actual).toEqual(expect.arrayContaining(expected));
  throw new Error(`Expected sequence ${expected.join(' -> ')} within ${actual.join(', ')}`);
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

class FakeTikTokLiveAdapter implements TikTokLiveAdapter {
  private readonly eventHandlers = new Set<(event: TikTokRawLiveEvent) => void | Promise<void>>();
  private readonly errorHandlers = new Set<(error: Error) => void>();
  private readonly disconnectHandlers = new Set<(error?: Error) => void>();
  private connected = false;

  constructor(private readonly username: string) {}

  async connect(): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  getStatus() {
    return {
      username: this.username,
      connected: this.connected,
      roomId: this.connected ? 'room-live-fixture' : null,
      transport: 'websocket' as const,
      lastConnectedAt: this.connected ? new Date().toISOString() : null,
      lastErrorMessage: null,
    };
  }

  onEvent(handler: (event: TikTokRawLiveEvent) => void | Promise<void>): void {
    this.eventHandlers.add(handler);
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandlers.add(handler);
  }

  onDisconnect(handler: (error?: Error) => void): void {
    this.disconnectHandlers.add(handler);
  }

  emitEvent(event: TikTokRawLiveEvent): void {
    for (const handler of this.eventHandlers) {
      void handler(event);
    }
  }
}
