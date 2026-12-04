// "Scan Library Files" on the Plex server, started from the TV: the server looks through
// the library folders for new, changed and removed files. One scan at a time; a second
// caller joins the running one, so every screen that asked reloads when it ends.
import { session } from './session.js';
import { toast } from './ui/toast.js';
import { error, log } from './util/log.js';

const POLL_MS = 2000;
const SETTLE_MS = 6000;      // a scan with nothing to do may never report "refreshing"
const GIVE_UP_MS = 600000;

let running = null;

const wait = ms => new Promise(r => setTimeout(r, ms));

// sections: the sections to scan, or null for every movie and show library.
// Resolves true when the server has finished, false when the scan failed.
export function scanLibraries(sections) {
  if (running) { toast('A library scan is already running…', 3000); return running; }
  running = run(sections).then(ok => { running = null; return ok; });
  return running;
}

async function run(sections) {
  const server = session.server;
  const label = sections && sections.length === 1 ? sections[0].title : 'all libraries';
  toast('Scanning ' + label + '…', 0);
  try {
    if (!sections) sections = await server.sections();
    const keys = sections.map(s => String(s.key));
    const before = {};
    (await server.sectionStates()).forEach(s => { before[s.key] = s.scannedAt; });
    await Promise.all(keys.map(k => server.scanSection(k)));
    const started = Date.now();
    for (;;) {
      await wait(POLL_MS);
      const age = Date.now() - started;
      const mine = (await server.sectionStates()).filter(s => keys.indexOf(String(s.key)) !== -1);
      const done = mine.every(s => !s.refreshing && (s.scannedAt !== before[s.key] || age > SETTLE_MS));
      if (done || age > GIVE_UP_MS) {
        log('library scan of ' + label + (done ? ' finished' : ' still running') + ' after ' + age + 'ms');
        break;
      }
    }
    server.invalidate();
    toast('Scan of ' + label + ' complete');
    return true;
  } catch (e) {
    error('library scan failed', e);
    toast('Library scan failed: ' + (e && e.message || e), 6000);
    return false;
  }
}
