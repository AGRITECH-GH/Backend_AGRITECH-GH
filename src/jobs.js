import { recordInventorySnapshots } from "./services/inventorySnapshots.js";
import { announceRefunds } from "./services/refunds.js";
import { releaseUnpaidOrders } from "./services/unpaidOrders.js";

const JOB_INTERVAL_MS = 60 * 60 * 1000;

const JOBS = {
  releaseUnpaidOrders,
  recordInventorySnapshots,
  // Retries refund emails that didn't get through
  announceRefunds: () => announceRefunds(),
};

/** Runs every job once. Each is safe to repeat. Returns whether all of them succeeded. */
export const runJobs = async () => {
  let allSucceeded = true;
  for (const [name, job] of Object.entries(JOBS)) {
    try {
      await job();
    } catch (error) {
      allSucceeded = false;
      console.error(`Job ${name} failed:`, error);
    }
  }
  return allSucceeded;
};

/** Runs the jobs now and then hourly, for as long as the server is up. */
export const startJobs = () => {
  runJobs();
  setInterval(runJobs, JOB_INTERVAL_MS).unref();
};
