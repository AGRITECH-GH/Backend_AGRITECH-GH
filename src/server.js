import 'dotenv/config'
import app from './app.js'
import { startJobs } from './jobs.js'

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`server running on port ${PORT}`);
  // Vercel pauses the server between requests, so there a daily schedule runs the jobs
  if (!process.env.VERCEL) startJobs();
});
