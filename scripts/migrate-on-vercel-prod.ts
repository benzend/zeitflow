import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type MigrateDecision =
  | { run: false; reason: string }
  | { run: true };

export type SpawnMigrate = (
  command: string,
  args: readonly string[],
  options: { stdio: "inherit"; env: NodeJS.ProcessEnv }
) => Pick<SpawnSyncReturns<Buffer>, "status" | "error" | "signal">;

function isTruthyFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

/**
 * Decide whether this process should apply Drizzle migrations.
 * Auto-migrate is production-Vercel only so preview deploys and local/CI
 * builds never touch a database.
 */
export function decideVercelProductionMigration(
  env: NodeJS.Dict<string> = process.env
): MigrateDecision {
  if (isTruthyFlag(env.SKIP_DB_MIGRATE)) {
    return {
      run: false,
      reason:
        "SKIP_DB_MIGRATE is set; skipping automatic Drizzle migrations.",
    };
  }

  if (env.VERCEL_ENV !== "production") {
    const current = env.VERCEL_ENV ? `'${env.VERCEL_ENV}'` : "unset";
    return {
      run: false,
      reason: `Skipping automatic Drizzle migrations (VERCEL_ENV is ${current}; production-only).`,
    };
  }

  return { run: true };
}

export function resolveDrizzleKitBin(cwd: string = process.cwd()): string {
  const localBin = path.join(cwd, "node_modules", ".bin", "drizzle-kit");
  if (existsSync(localBin)) {
    return localBin;
  }
  return "drizzle-kit";
}

export function runDrizzleKitMigrate(
  spawn: SpawnMigrate = spawnSync,
  env: NodeJS.ProcessEnv = process.env
): number {
  const bin = resolveDrizzleKitBin();
  const result = spawn(bin, ["migrate"], {
    stdio: "inherit",
    env,
  });

  if (result.error) {
    console.error(
      `Failed to start drizzle-kit migrate: ${result.error.message}`
    );
    return 1;
  }

  if (result.status === null) {
    const signal = result.signal ? ` (${result.signal})` : "";
    console.error(`drizzle-kit migrate terminated by signal${signal}.`);
    return 1;
  }

  return result.status;
}

export function main(
  env: NodeJS.ProcessEnv = process.env,
  spawn: SpawnMigrate = spawnSync
): number {
  const decision = decideVercelProductionMigration(env);
  if (!decision.run) {
    console.log(decision.reason);
    return 0;
  }

  console.log(
    "VERCEL_ENV=production: applying pending Drizzle migrations before next build."
  );
  const exitCode = runDrizzleKitMigrate(spawn, env);
  if (exitCode !== 0) {
    console.error(
      `drizzle-kit migrate failed with exit code ${exitCode}; aborting the Vercel production build.`
    );
  }
  return exitCode;
}

function isDirectExecution(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return /migrate-on-vercel-prod\.(ts|js|mjs)$/.test(invoked);
}

if (isDirectExecution()) {
  process.exit(main());
}
