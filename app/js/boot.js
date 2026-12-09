// Starts the app. Before anything reads its settings: the desktop app's files on disk (native-fs.js), and the settings
// brought back from their copy on disk if the web view's storage was wiped (settings-file.js). Then the app itself.
import { setupApp } from './native-fs.js';
import { mirrorSettings, restoreSettings } from './settings-file.js';

await setupApp();
const restored = await restoreSettings();
if (restored) globalThis.heySettingsRestored = restored; // main.js says so
mirrorSettings();
await import('./main.js');
