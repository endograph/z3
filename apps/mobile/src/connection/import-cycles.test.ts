import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  attachEnvironmentCaches,
  clearEnvironmentCaches,
  registerEnvironmentCache,
} from "../lib/environmentCacheHooks";
import type * as MobileDatabase from "../persistence/mobile-database";

const SRC_ROOT = NodePath.resolve(import.meta.dirname, "..");
const CONNECTION_DIR = import.meta.dirname;
const EXTENSIONS = [".ts", ".tsx", ".ios.ts", ".ios.tsx", "/index.ts", "/index.tsx"];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function isTypeOnlyNamedClause(clause: string): boolean {
  const braceMatch = /\{([\s\S]*)\}/.exec(clause);
  if (!braceMatch) return false;
  // If there is a default or namespace binding outside `{ ... }`, it is a runtime import.
  const outside = clause
    .replace(/\{[\s\S]*\}/, "")
    .replace(/,/g, "")
    .trim();
  if (outside.length > 0) return false;
  const specifiers = (braceMatch[1] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return specifiers.length > 0 && specifiers.every((part) => /^type\s+/.test(part));
}

function extractRelativeRuntimeImports(filePath: string): string[] {
  const source = stripComments(NodeFS.readFileSync(filePath, "utf8"));
  const results: string[] = [];
  const statementRe =
    /(?:^|\n)\s*(import|export)\s+([\s\S]*?)(?:;|\n(?=\s*(?:import|export)\b)|$)/g;
  for (const match of source.matchAll(statementRe)) {
    const body = match[2] ?? "";
    if (/^type\b/.test(body.trim())) continue;
    const fromMatch = /^([\s\S]*?)\bfrom\s*["'](\.[^"']+)["']/.exec(body);
    if (fromMatch) {
      const clause = fromMatch[1] ?? "";
      const specifier = fromMatch[2] ?? "";
      if (!isTypeOnlyNamedClause(clause)) {
        results.push(specifier);
      }
      continue;
    }
    const sideEffectMatch = /^["'](\.[^"']+)["']/.exec(body.trim());
    if (sideEffectMatch?.[1]) {
      results.push(sideEffectMatch[1]);
    }
  }
  return results;
}

function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  const base = NodePath.resolve(NodePath.dirname(fromFile), specifier);
  if (NodeFS.existsSync(base) && NodeFS.statSync(base).isFile()) return base;
  for (const ext of EXTENSIONS) {
    const candidate = `${base}${ext}`;
    if (NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function listConnectionModules(): string[] {
  return NodeFS.readdirSync(CONNECTION_DIR)
    .filter((name) => /\.(?:ts|tsx)$/.test(name) && !/\.test\.(?:ts|tsx)$/.test(name))
    .map((name) => NodePath.join(CONNECTION_DIR, name))
    .toSorted();
}

describe("connection layer import graph", () => {
  it("never imports state/threadStatusSummary or introduces a runtime cycle in connection/", () => {
    const entryFiles = listConnectionModules();
    const visited = new Set<string>();
    const activeStack: string[] = [];
    const activeSet = new Set<string>();
    const cycles: string[] = [];
    const forbiddenImports: string[] = [];

    const forbiddenTarget = NodePath.join(SRC_ROOT, "state", "threadStatusSummary.ts");

    function visit(filePath: string): void {
      if (activeSet.has(filePath)) {
        const start = activeStack.indexOf(filePath);
        const cyclePath = [...activeStack.slice(start), filePath]
          .map((file) => NodePath.relative(SRC_ROOT, file))
          .join(" -> ");
        cycles.push(cyclePath);
        return;
      }
      if (visited.has(filePath)) return;
      visited.add(filePath);
      activeSet.add(filePath);
      activeStack.push(filePath);

      for (const specifier of extractRelativeRuntimeImports(filePath)) {
        const resolved = resolveRelativeModule(filePath, specifier);
        if (!resolved || !resolved.startsWith(SRC_ROOT)) continue;
        if (resolved === forbiddenTarget) {
          forbiddenImports.push(
            `${NodePath.relative(SRC_ROOT, filePath)} -> ${NodePath.relative(SRC_ROOT, resolved)}`,
          );
        }
        visit(resolved);
      }

      activeStack.pop();
      activeSet.delete(filePath);
    }

    for (const file of entryFiles) {
      visit(file);
    }

    expect(forbiddenImports).toEqual([]);
    expect(cycles).toEqual([]);
  });
});

describe("environmentCacheHooks", () => {
  it("attaches registered caches immediately and on later registration, and forwards clear", () => {
    const db1 = { id: "db-1" } as unknown as MobileDatabase.MobileDatabase["Service"];
    const db2 = { id: "db-2" } as unknown as MobileDatabase.MobileDatabase["Service"];
    const attachA = vi.fn();
    const clearA = vi.fn();
    const attachB = vi.fn();
    const clearB = vi.fn();

    const unregisterA = registerEnvironmentCache({ attach: attachA, clear: clearA });
    attachEnvironmentCaches(db1);
    expect(attachA).toHaveBeenCalledWith(db1);

    // Late registrant attaches immediately to the already-open database.
    const unregisterB = registerEnvironmentCache({ attach: attachB, clear: clearB });
    expect(attachB).toHaveBeenCalledWith(db1);

    const envId = EnvironmentId.make("env-1");
    clearEnvironmentCaches(envId);
    expect(clearA).toHaveBeenCalledWith(envId);
    expect(clearB).toHaveBeenCalledWith(envId);

    unregisterA();
    unregisterB();
    attachEnvironmentCaches(db2);
    expect(attachA).toHaveBeenCalledTimes(1);
    expect(attachB).toHaveBeenCalledTimes(1);
  });
});
