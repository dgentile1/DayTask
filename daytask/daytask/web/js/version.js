// Web app version, shown in Settings > About, so you can tell which copy a device is running.
// Staging and live count separately, and the address decides which one shows (as in config.js), so this
// file is the same on both branches. (The desktop shell has its own: <Version> in desktop/DayTask.Desktop.csproj.)
import { DAYTASK_CONFIG } from '../config.js';

export const STAGING_VERSION = '1.51.0'; // goes up with each push to staging
export const LIVE_VERSION = '1.40.0';    // goes up once per release to main, however many staging versions are in it

export const versionFor = (config) => (config.staging ? STAGING_VERSION : LIVE_VERSION);
export const WEB_VERSION = versionFor(DAYTASK_CONFIG);
