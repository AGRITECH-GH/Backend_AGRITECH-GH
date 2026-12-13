import { execSync } from "child_process";
import { config } from "dotenv";
import path from "path";

export async function setup() {
  config({ path: path.resolve(process.cwd(), ".env.test") });
  const dbName = new URL(process.env.DATABASE_URL || "postgresql://x/none").pathname.slice(1);
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `Refusing to migrate/test database "${dbName}". Set a DATABASE_URL ending in "_test" in .env.test.`,
    );
  }
  execSync("npx prisma migrate deploy", {
    env: process.env,
    stdio: "inherit",
  });
}
