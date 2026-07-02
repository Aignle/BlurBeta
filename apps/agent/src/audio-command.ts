import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export interface AudioCommandReadiness {
  command: string;
  binary: string;
  available: boolean;
  resolvedPath: string | null;
  message: string;
}

export function inspectAudioCommandReadiness(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): AudioCommandReadiness {
  const trimmed = command.trim();
  const binary = extractCommandBinary(trimmed);
  if (!binary) {
    return {
      command,
      binary: '',
      available: false,
      resolvedPath: null,
      message: 'audio command is empty',
    };
  }

  const resolvedPath = resolveExecutable(binary, env);
  if (resolvedPath) {
    return {
      command,
      binary,
      available: true,
      resolvedPath,
      message: `audio command binary resolved at ${resolvedPath}`,
    };
  }

  return {
    command,
    binary,
    available: false,
    resolvedPath: null,
    message: `audio command binary not found in PATH: ${binary}`,
  };
}

function extractCommandBinary(command: string): string {
  if (!command) return '';
  if (command.startsWith('"')) {
    const closingQuote = command.indexOf('"', 1);
    return closingQuote > 1 ? command.slice(1, closingQuote) : command.slice(1);
  }
  return command.split(/\s+/, 1)[0] ?? '';
}

function resolveExecutable(binary: string, env: NodeJS.ProcessEnv): string | null {
  const candidates = buildExecutableCandidates(binary, env);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function buildExecutableCandidates(binary: string, env: NodeJS.ProcessEnv): string[] {
  const pathEntries = (env.Path ?? env.PATH ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const extensions = isWindows()
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .map((extension) => extension.toLowerCase())
        .filter(Boolean)
    : [''];

  if (isAbsolute(binary) || /[\\/]/.test(binary)) {
    return expandWithExtensions(binary, extensions);
  }

  const results: string[] = [];
  for (const entry of pathEntries) {
    for (const candidate of expandWithExtensions(join(entry, binary), extensions)) {
      results.push(candidate);
    }
  }
  return results;
}

function expandWithExtensions(pathValue: string, extensions: string[]): string[] {
  if (!isWindows() || /\.[a-z0-9]+$/i.test(pathValue)) {
    return [pathValue];
  }
  return [pathValue, ...extensions.map((extension) => `${pathValue}${extension}`)];
}

function isWindows(): boolean {
  return process.platform === 'win32';
}
