// Remote Host cards and process control, split by responsibility:
//
//   cards.js      reading, validating and projecting the Host cards
//   process.js    pid liveness, termination, detached replay, restart waits
//   sync-plan.js  the plugin-manifest diff and the remote plugin install
//   shell.js      quoting, PATH prefixes and $HOME resolution
//
// This module is the stable import surface for callers (service.js,
// guest-hosts.js and the tests); the implementations live in the files above.
//
// The card carries the Host's authenticated page URL; it stays on the server
// side until `attach` builds a forwarded URL for one specific Host.

export { CARD_FILE, forwardedUrl, parseHostCards, publicHost, readHostCard, readRemoteHostCards } from './cards.js';
export {
  detachedCommandLine, filterLivePids, pinnedArgv, respawnRemoteProcess,
  terminateRemoteProcess, waitForReplacementCard,
} from './process.js';
export { interpreterBinDirectory } from './shell.js';
export { dependencyHash, installRemotePlugin, planDiscoveredSync, readRemoteProfileDependencies } from './sync-plan.js';
