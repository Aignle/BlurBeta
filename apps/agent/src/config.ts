import 'dotenv/config';
import { inspectAudioCommandReadiness } from './audio-command.js';

function req(name: string): string {
  const v = process.env[name];
  if (!v || v.length === 0) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function nonNegativeInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.length === 0) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

const audioCmd = process.env.AGENT_AUDIO_CMD ?? 'ffplay -nodisp -autoexit -loglevel quiet';
const audioCommandReadiness = inspectAudioCommandReadiness(audioCmd);

export const agentConfig = {
  host: process.env.AGENT_HOST ?? '0.0.0.0',
  port: Number(process.env.AGENT_PORT ?? 4311),
  sharedSecret: req('AGENT_SHARED_SECRET'),
  audioDir: req('WALKON_AUDIO_DIR'),
  audioCmd,
  audioCommandReadiness,
  playCooldownSeconds: nonNegativeInt('AGENT_PLAY_COOLDOWN_SECONDS', 0),
  engineEventCallbackUrl: process.env.ENGINE_EVENT_CALLBACK_URL ?? '',
  engineEventSecret: process.env.AGENT_EVENT_SECRET ?? process.env.AGENT_SHARED_SECRET ?? '',
  engineEventEnabled: !!process.env.ENGINE_EVENT_CALLBACK_URL,
  version: '0.1.0',
} as const;
