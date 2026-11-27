import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/store/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["testbench"],
  dbCredentials: {
    url: process.env.PCR_TESTBENCH_DATABASE_URL ?? "",
  },
  strict: true,
  verbose: true,
});
