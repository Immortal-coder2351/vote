import 'dotenv/config';
import app from './app';
import { startElectionScheduler } from './lib/election-scheduler';
import { startNotificationWorker } from './lib/notification-worker';
import { startBackupWorker } from './lib/backup-worker';
import { registerMonitoringJobs } from './jobs/monitoring';
import { startMonitoringJobs } from './lib/monitoring-jobs';
import { logger } from './lib/logger';

const PORT = parseInt(process.env['PORT'] ?? '4000', 10);

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`[server] Online Voting System API listening on port ${PORT}`);

  // Start the election lifecycle scheduler (activates/ends elections on time)
  startElectionScheduler().catch((err) => {
    logger.error({ err }, 'Failed to start election scheduler');
  });

  // Start the notification worker (processes email and SMS notification jobs)
  startNotificationWorker();

  // Register monitoring jobs
  registerMonitoringJobs().catch((err) => {
    logger.error({ err }, 'Failed to register monitoring jobs');
  });

  // Start the database backup worker (runs pg_dump every 24 hours)
  startBackupWorker().catch((err) => {
    logger.error({ err }, 'Failed to start backup worker');
  });
});
