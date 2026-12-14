import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface AstFileInput {
  nodeId: string;
  crateIdent: string;
  path: string;
}

export interface AstImportEntry {
  localName: string;
  path: string[];
}

export interface AstCallSite {
  line: number;
  kind: 'call' | 'method' | 'type_ref';
  callee: string;
  receiverType?: string;
  methodName?: string;
  path: string[];
  code: string;
}

export interface AstFunction {
  name: string;
  ownerType?: string;
  qualName: string;
  inType: string;
  outType: string;
  startLine: number;
  endLine: number;
  calls: AstCallSite[];
}

export interface AstFileReport {
  nodeId: string;
  crateIdent: string;
  path: string;
  submodules: string[];
  imports: AstImportEntry[];
  executionOrder: string[];
  functions: AstFunction[];
}

interface AstBatchOutput {
  files: AstFileReport[];
}

function findExtractorRoot(): string {
  // Works whether cwd is repo root or packages/analyzer
  const fromRoot = resolve(process.cwd(), 'packages/rust-ast-extractor');
  if (existsSync(resolve(fromRoot, 'Cargo.toml'))) return fromRoot;
  const fromPkg = resolve(process.cwd(), '../rust-ast-extractor');
  if (existsSync(resolve(fromPkg, 'Cargo.toml'))) return fromPkg;
  throw new Error('Could not locate packages/rust-ast-extractor/Cargo.toml');
}

export function ensureAstExtractorBinary(): string {
  const extractorRoot = findExtractorRoot();
  const binPath = resolve(extractorRoot, 'target/release/rust-ast-extractor');
  if (!existsSync(binPath)) {
    execFileSync('cargo', ['build', '--release', '--offline', '--manifest-path', resolve(extractorRoot, 'Cargo.toml')], {
      cwd: extractorRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  }
  return binPath;
}

export function runRustAstExtractor(files: AstFileInput[]): AstFileReport[] {
  if (files.length === 0) return [];
  const binPath = ensureAstExtractorBinary();
  const payload = JSON.stringify({ files });
  const raw = execFileSync(binPath, [], {
    cwd: dirname(binPath),
    encoding: 'utf8',
    input: payload,
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed = JSON.parse(raw) as AstBatchOutput;
  return parsed.files;
}
