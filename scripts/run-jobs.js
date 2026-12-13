// Runs the background jobs once. For hosts that sleep or run per request,
// where the server's own hourly timer can't be relied on: `npm run jobs`.
import "dotenv/config";
import prisma from "../src/config/prisma.js";
import { runJobs } from "../src/jobs.js";

const succeeded = await runJobs();
await prisma.$disconnect();
process.exitCode = succeeded ? 0 : 1;
