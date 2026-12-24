import { defineConfig } from "drizzle-kit";
import { config } from "dotenv";

config({ path: '.env.local' });

// Prefer Neon's direct (unpooled) URL for migrations. Pooled connections can
// break DDL and advisory locks that drizzle-kit migrate relies on.
const databaseUrl =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error(
    'missing DATABASE_URL_UNPOOLED or DATABASE_URL: set DATABASE_URL_UNPOOLED (preferred for migrations) or DATABASE_URL'
  );
}

export default defineConfig({
  schema: "./schema.ts",
  out: "./migrations",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl,
  },
});
