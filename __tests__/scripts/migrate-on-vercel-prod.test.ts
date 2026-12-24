import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  decideVercelProductionMigration,
  main,
  runDrizzleKitMigrate,
  type SpawnMigrate,
} from "../../scripts/migrate-on-vercel-prod";

function runMigrateScript(
  env: NodeJS.Dict<string>
): ReturnType<typeof spawnSync> {
  const script = path.join(
    process.cwd(),
    "scripts",
    "migrate-on-vercel-prod.ts"
  );
  const tsx = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
  delete childEnv.DATABASE_URL;
  delete childEnv.DATABASE_URL_UNPOOLED;
  if (!("VERCEL_ENV" in env)) {
    delete childEnv.VERCEL_ENV;
  }
  if (!("SKIP_DB_MIGRATE" in env)) {
    delete childEnv.SKIP_DB_MIGRATE;
  }

  return spawnSync(tsx, [script], {
    encoding: "utf8",
    env: childEnv,
  });
}

describe("decideVercelProductionMigration", () => {
  it("skips when VERCEL_ENV is unset", () => {
    expect(decideVercelProductionMigration({})).toEqual({
      run: false,
      reason: expect.stringContaining("VERCEL_ENV is unset"),
    });
  });

  it("skips when VERCEL_ENV is preview", () => {
    expect(
      decideVercelProductionMigration({ VERCEL_ENV: "preview" })
    ).toEqual({
      run: false,
      reason: expect.stringContaining("VERCEL_ENV is 'preview'"),
    });
  });

  it("skips when VERCEL_ENV is development", () => {
    expect(
      decideVercelProductionMigration({ VERCEL_ENV: "development" })
    ).toEqual({
      run: false,
      reason: expect.stringContaining("VERCEL_ENV is 'development'"),
    });
  });

  it("skips when SKIP_DB_MIGRATE=1 even on production", () => {
    expect(
      decideVercelProductionMigration({
        VERCEL_ENV: "production",
        SKIP_DB_MIGRATE: "1",
      })
    ).toEqual({
      run: false,
      reason: expect.stringContaining("SKIP_DB_MIGRATE"),
    });
  });

  it("skips when SKIP_DB_MIGRATE=true even on production", () => {
    expect(
      decideVercelProductionMigration({
        VERCEL_ENV: "production",
        SKIP_DB_MIGRATE: "true",
      })
    ).toEqual({
      run: false,
      reason: expect.stringContaining("SKIP_DB_MIGRATE"),
    });
  });

  it("runs migrate when VERCEL_ENV is production", () => {
    expect(
      decideVercelProductionMigration({ VERCEL_ENV: "production" })
    ).toEqual({ run: true });
  });
});

describe("main", () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(console, "log").mockImplementation(() => {});
    error = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    error.mockRestore();
  });

  it("exits 0 without spawning migrate when VERCEL_ENV is unset", () => {
    const spawn = jest.fn() as unknown as SpawnMigrate;
    expect(main({}, spawn)).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("exits 0 without spawning migrate on preview deploys", () => {
    const spawn = jest.fn() as unknown as SpawnMigrate;
    expect(main({ VERCEL_ENV: "preview" }, spawn)).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("exits 0 without spawning migrate when SKIP_DB_MIGRATE=1", () => {
    const spawn = jest.fn() as unknown as SpawnMigrate;
    expect(
      main({ VERCEL_ENV: "production", SKIP_DB_MIGRATE: "1" }, spawn)
    ).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("runs drizzle-kit migrate with inherited stdio on production", () => {
    const spawn = jest.fn().mockReturnValue({
      status: 0,
      error: undefined,
      signal: null,
    }) as unknown as SpawnMigrate;

    expect(main({ VERCEL_ENV: "production" }, spawn)).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(
      expect.stringMatching(/drizzle-kit$/),
      ["migrate"],
      expect.objectContaining({ stdio: "inherit" })
    );
  });

  it("propagates a non-zero drizzle-kit exit code", () => {
    const spawn = jest.fn().mockReturnValue({
      status: 7,
      error: undefined,
      signal: null,
    }) as unknown as SpawnMigrate;

    expect(main({ VERCEL_ENV: "production" }, spawn)).toBe(7);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("exit code 7")
    );
  });
});

describe("runDrizzleKitMigrate", () => {
  let error: jest.SpyInstance;

  beforeEach(() => {
    error = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    error.mockRestore();
  });

  it("returns 1 when drizzle-kit cannot be started", () => {
    const spawn = jest.fn().mockReturnValue({
      status: null,
      error: new Error("ENOENT"),
      signal: null,
    }) as unknown as SpawnMigrate;

    expect(runDrizzleKitMigrate(spawn)).toBe(1);
  });
});

describe("migrate-on-vercel-prod CLI", () => {
  it("skips and exits 0 without DATABASE_URL when VERCEL_ENV is unset", () => {
    const result = runMigrateScript({});
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("VERCEL_ENV is unset");
  });

  it("skips and exits 0 on preview deploys", () => {
    const result = runMigrateScript({ VERCEL_ENV: "preview" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("VERCEL_ENV is 'preview'");
  });

  it("skips and exits 0 when SKIP_DB_MIGRATE=1 on production", () => {
    const result = runMigrateScript({
      VERCEL_ENV: "production",
      SKIP_DB_MIGRATE: "1",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("SKIP_DB_MIGRATE");
  });

  it("propagates a non-zero exit when production migrate cannot run", () => {
    const result = runMigrateScript({ VERCEL_ENV: "production" });
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(
      /DATABASE_URL_UNPOOLED or DATABASE_URL|drizzle-kit migrate failed/
    );
  });
});

