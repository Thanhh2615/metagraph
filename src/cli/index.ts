import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MetaGraphError } from '../core/protocol/errors.js';
import { loadOverrideFile, loadRegistryDirectory, writeJsonAtomic } from '../registry/manifest-loader.js';
import type { OperationSpec, OverrideDocument } from '../registry/types.js';
import { validateRegistryBundle } from '../registry/validator.js';
import { harvestFromBundleDir } from './bundle-harvester.js';
import { formatDiffReport, formatUsage, formatValidationReport } from './format.js';
import { harvestFromHar } from './har-harvester.js';
import { diffManifests } from './manifest-diff.js';

/** Output channels used by `runCli` for testable stdout/stderr handling. */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

interface ParsedFlags {
  readonly help?: boolean;
  readonly har?: string;
  readonly bundle?: string;
  readonly base?: string;
  readonly out?: string;
  readonly candidate?: string;
  readonly json?: boolean;
}

const DEFAULT_IO: CliIo = {
  stdout: (text: string) => { process.stdout.write(text); },
  stderr: (text: string) => { process.stderr.write(text); },
};

function writeLine(writer: (text: string) => void, text: string): void {
  writer(`${text}\n`);
}

function formatError(error: unknown): string {
  if (error instanceof MetaGraphError && error.details !== undefined) {
    return `${error.message} (${error.details})`;
  }
  return error instanceof Error ? error.message : String(error);
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function rejectDisallowedFlags(
  flags: ParsedFlags,
  disallowed: readonly (keyof ParsedFlags)[],
  command: string,
  io: CliIo,
): boolean {
  for (const name of disallowed) {
    if (flags[name] !== undefined) {
      writeLine(io.stderr, `Flag --${name} is not valid for '${command}'`);
      return true;
    }
  }
  return false;
}

async function loadBaseOperations(
  baseFlag: string | undefined,
): Promise<Readonly<Record<string, OperationSpec>> | undefined> {
  const baseDir = nonEmpty(baseFlag);
  if (baseDir === undefined) return undefined;
  return (await loadRegistryDirectory(baseDir)).operations;
}

async function runHarvestCommand(
  flags: ParsedFlags,
  positionals: readonly string[],
  io: CliIo,
): Promise<number> {
  if (rejectDisallowedFlags(flags, ['candidate', 'json'], 'harvest', io)) return 1;
  if (positionals.length > 1) {
    writeLine(io.stderr, `Unexpected argument '${positionals[1]}' for harvest`);
    return 1;
  }
  if ((flags.har !== undefined) === (flags.bundle !== undefined)) {
    writeLine(io.stderr, 'harvest requires exactly one of --har <file> or --bundle <dir>');
    return 1;
  }
  if (flags.base !== undefined && nonEmpty(flags.base) === undefined) {
    writeLine(io.stderr, 'Flag --base requires a non-empty directory path');
    return 1;
  }
  const harFile = nonEmpty(flags.har);
  const bundleDir = nonEmpty(flags.bundle);
  if (flags.har !== undefined && harFile === undefined) {
    writeLine(io.stderr, 'Flag --har requires a non-empty file path');
    return 1;
  }
  if (flags.bundle !== undefined && bundleDir === undefined) {
    writeLine(io.stderr, 'Flag --bundle requires a non-empty directory path');
    return 1;
  }
  const outFile = nonEmpty(flags.out);
  if (outFile === undefined) {
    writeLine(io.stderr, 'harvest requires --out <file>');
    return 1;
  }
  const baseOperations = await loadBaseOperations(flags.base);
  let doc: OverrideDocument;
  if (harFile !== undefined) {
    doc = harvestFromHar(JSON.parse(await readFile(harFile, 'utf8')), {
      ...(baseOperations !== undefined ? { baseOperations } : {}),
    });
  } else if (bundleDir !== undefined) {
    doc = await harvestFromBundleDir(bundleDir, baseOperations);
  } else {
    writeLine(io.stderr, 'harvest requires --har <file> or --bundle <dir>');
    return 1;
  }
  await writeJsonAtomic(outFile, doc);
  writeLine(io.stdout, `Harvested ${Object.keys(doc.operations).length} operation(s) to ${outFile}`);
  return 0;
}

async function runDiffCommand(
  flags: ParsedFlags,
  positionals: readonly string[],
  io: CliIo,
): Promise<number> {
  if (rejectDisallowedFlags(flags, ['har', 'bundle', 'out'], 'diff', io)) return 1;
  if (positionals.length > 1) {
    writeLine(io.stderr, `Unexpected argument '${positionals[1]}' for diff`);
    return 1;
  }
  if (flags.base !== undefined && nonEmpty(flags.base) === undefined) {
    writeLine(io.stderr, 'Flag --base requires a non-empty directory path');
    return 1;
  }
  const baseDir = nonEmpty(flags.base);
  const candidateFile = nonEmpty(flags.candidate);
  if (baseDir === undefined || candidateFile === undefined) {
    writeLine(io.stderr, 'diff requires --base <registryDir> and --candidate <file>');
    return 1;
  }

  const base = await loadRegistryDirectory(baseDir);
  const candidate = await loadOverrideFile(candidateFile);
  if (candidate === null) {
    writeLine(io.stderr, `Candidate override file not found: ${candidateFile}`);
    return 1;
  }

  const report = diffManifests(base.operations, candidate, base.presets);
  writeLine(io.stdout, formatDiffReport(report, flags.json === true));
  return 0;
}

async function runValidateCommand(
  flags: ParsedFlags,
  positionals: readonly string[],
  io: CliIo,
): Promise<number> {
  if (rejectDisallowedFlags(flags, ['har', 'bundle', 'base', 'out', 'candidate', 'json'], 'validate', io)) {
    return 1;
  }
  const dirPath = nonEmpty(positionals[1]);
  if (dirPath === undefined || positionals.length > 2) {
    writeLine(io.stderr, 'validate requires exactly one <registryDir> argument');
    return 1;
  }

  const bundle = await loadRegistryDirectory(dirPath);
  const issues = validateRegistryBundle(bundle);
  const report = formatValidationReport(dirPath, Object.keys(bundle.operations).length, issues);
  const hasErrors = issues.some((issue) => issue.severity === 'error');
  writeLine(hasErrors ? io.stderr : io.stdout, report);
  return hasErrors ? 1 : 0;
}

async function dispatchCommand(
  command: string,
  flags: ParsedFlags,
  positionals: readonly string[],
  io: CliIo,
): Promise<number> {
  if (command === 'harvest') return runHarvestCommand(flags, positionals, io);
  if (command === 'diff') return runDiffCommand(flags, positionals, io);
  if (command === 'validate') return runValidateCommand(flags, positionals, io);
  writeLine(io.stderr, `Unknown command '${command}'. Run with --help for usage.`);
  return 1;
}

function parseCliArgs(argv: readonly string[]): { readonly values: ParsedFlags; readonly positionals: string[] } {
  const parsed = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      har: { type: 'string' },
      bundle: { type: 'string' },
      base: { type: 'string' },
      out: { type: 'string' },
      candidate: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  return { values: parsed.values, positionals: parsed.positionals };
}

/** Executes the `metagraph` CLI command pipeline and returns a numeric process exit code. */
export async function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  let values: ParsedFlags;
  let positionals: string[];
  try {
    ({ values, positionals } = parseCliArgs(argv));
  } catch (error: unknown) {
    writeLine(io.stderr, formatError(error));
    return 1;
  }

  const command = positionals[0];
  if (values.help === true || command === 'help') {
    writeLine(io.stdout, formatUsage());
    return 0;
  }
  if (command === undefined) {
    writeLine(io.stderr, formatUsage());
    return 1;
  }
  try {
    return await dispatchCommand(command, values, positionals, io);
  } catch (error: unknown) {
    writeLine(io.stderr, formatError(error));
    return 1;
  }
}

function normalizeExecutionPath(targetPath: string): string {
  let resolved: string;
  try {
    resolved = realpathSync(targetPath);
  } catch {
    resolved = resolve(targetPath);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isExecutedDirectly(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined || entryArg.length === 0) return false;
  return normalizeExecutionPath(entryArg) === normalizeExecutionPath(fileURLToPath(import.meta.url));
}

if (isExecutedDirectly()) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      writeLine(DEFAULT_IO.stderr, formatError(error));
      process.exitCode = 1;
    },
  );
}
