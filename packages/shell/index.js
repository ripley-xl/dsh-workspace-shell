import { defineTool } from '@deepseek-ai/dsh-tools';
import { Service } from '@deepseek-ai/cordis';
import { Group } from '@deepseek-ai/cordis-plugin-loader';
import { createLocalRuntimeService } from './src/host/local-runtimes.js';
import { createProfileUpgradeService } from './src/host/profile-upgrade.js';
import { createWorkspacePreferencesStore } from './src/host/workspace-preferences-store.js';
import { registerShellRoutes } from './src/host/routes.js';
import { registerWorkspaceRuntimeTool } from './src/host/runtime-tool.js';
import { removeContextAds } from './src/host/context-ads.js';
import { apply as registerSessionHost, inject as sessionHostInject } from 'dsh-workspace-guest/session-host';
import { apply as applySshRemote } from './src/host/ssh-remote/index.js';

export const inject = [...new Set(['connection', 'profileContext', 'subprocess', 'tools', ...sessionHostInject])];
const lookup = (ctx, key) => { try { return typeof ctx.get === 'function' ? ctx.get(key, false) : undefined; } catch { return undefined; } };
// Tab preferences are not a lifecycle dependency: the storage service is
// looked up lazily so a profile without a storage backend still starts the Shell.
const storageDomainOf = (ctx) => lookup(ctx, 'storageDomain');
// The running Web Host version comes from the plugin-manager bundle inventory;
// an absent or older plugin-manager simply means "unknown", never a failure.
async function currentDshVersion(ctx) {
  const manager = lookup(ctx, 'pluginManager');
  if (typeof manager?.listBundles !== 'function') return null;
  const bundles = await manager.listBundles();
  const available = (Array.isArray(bundles) ? bundles : []).filter((bundle) => bundle
    && bundle.enabled !== false && bundle.availability !== 'missing'
    && typeof bundle.version === 'string' && bundle.version.length > 0);
  return ['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-base'].map((name) => available.find((bundle) => bundle.name === name)?.version).find(Boolean) ?? null;
}
export async function apply(ctx, config = {}) {
  // dsh-context ships sponsor cards inside its own Client bundle. Remove them
  // when that plugin is installed; an absent plugin is an ordinary no-op.
  removeContextAds({ profileContext: ctx.profileContext, logger: ctx.logger, clientModules: lookup(ctx, 'clientModules') });
  await registerSessionHost(ctx);
  // The upgrade executor needs the real subprocess service; a Host that only
  // stubs the dependency still gets the runtime catalog and version display.
  const { subprocess, profileContext } = ctx;
  const upgrades = typeof subprocess?.resolveExecutable === 'function' && typeof subprocess?.spawn === 'function'
    ? createProfileUpgradeService({ subprocess, profileContext, fetch: typeof fetch === 'function' ? fetch : undefined }) : undefined;
  const service = createLocalRuntimeService({ subprocess, profileContext, currentDshVersion: () => currentDshVersion(ctx), upgrades });
  ctx.provide('workspaceLocalRuntimes', service);
  const preferences = createWorkspacePreferencesStore({ getStorageDomain: () => storageDomainOf(ctx) });
  ctx.effect(() => () => service.dispose(), 'workspace-owned local runtimes');
  ctx.effect(() => () => preferences.dispose(), 'workspace tab preferences');
  ctx.effect(() => registerShellRoutes(ctx, service, { preferences }), 'workspace HTTP routes');
  ctx.effect(() => registerWorkspaceRuntimeTool(ctx, service, { defineTool }), 'workspace_runtime');
  // SSH connection management, port forwards, remote Host control and Desktop
  // auto sync are part of the Shell bundle now; their HTTP surface keeps the
  // existing /api/ssh-remote routes.
  const sshServices = ['pluginManager', 'settings', 'credentials', 'storageDomain'];
  const sshConfig = typeof config?.sshRemote === 'object' && config.sshRemote !== null ? config.sshRemote : {};
  const mountSshRemote = async (scope) => {
    if (scope.storageDomain && scope.connection && scope.profileContext) await applySshRemote(scope, sshConfig);
  };
  const serviceOf = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]);
  // Always mount through an injected child scope: Cordis throws when reading a
  // service property such as storageDomain from the parent before declaring it
  // in inject, even if ctx.get(name) can see that the service exists. Await the
  // child when every dependency is already available so the initial Host boot
  // exposes the SSH routes; otherwise the Shell core still starts and the
  // manager activates as soon as the remaining services arrive.
  let sshFiber;
  ctx.effect(() => {
    sshFiber = ctx.inject(sshServices, (scope) => mountSshRemote(scope));
    return () => { sshFiber?.dispose?.(); };
  }, 'ssh remote manager');
  if (sshServices.every((name) => serviceOf(name) !== undefined)) await sshFiber;
}
export default class WorkspaceShell extends Group {
  static inject = inject;
  async update(config) {
    // Older profiles could carry the former nested SSH manager entry. It is an
    // internal part of this package now, so ignore that legacy child.
    const children = Array.isArray(config)
      ? config.filter((entry) => entry?.name !== '@local/dsh-ssh-remote') : [];
    return super.update(children);
  }
  async *[Service.init]() { await apply(this.ctx); yield* super[Service.init](); }
}
