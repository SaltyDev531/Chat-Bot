import 'dotenv/config';

import { alertsConfigured, sendAlert } from '../src/alerts.ts';

if (!alertsConfigured()) {
    console.error('Set DISCORD_BOT_TOKEN and DISCORD_ALERT_USER_IDS in .env first.');
    process.exit(1);
}

if (await sendAlert('Test alert: health alerts are working.')) {
    console.log('Sent. Check your Discord direct messages.');
} else {
    process.exitCode = 1;
}
