export const TUI_FLAVORS = Object.freeze({ DSH: 'dsh-tui', PI: 'pi-tui', GENERIC: 'generic-tui' });
const ADAPTERS = [
  { flavor: TUI_FLAVORS.DSH, packageName: '@deepseek-harness-tui/dsh-tui', defaultVersion: '0.18.0' },
  { flavor: TUI_FLAVORS.PI, packageName: '@xmoon76/dsh-pi-tui', defaultVersion: '0.5.5' },
];
const GENERIC_ADAPTER = Object.freeze({ flavor: TUI_FLAVORS.GENERIC, packageName: null });
const declarationName = (value) => typeof value === 'string' ? value : value?.name ?? value?.package ?? value?.spec;
const hasTuiName = (spec) => typeof spec === 'string' && (() => { const index = spec.lastIndexOf('@'); return /tui/i.test(index > 0 ? spec.slice(0, index) : spec); })();
export function tuiPackageName(spec) {
  if (typeof spec !== 'string') return null;
  return ADAPTERS.find((adapter) => spec === adapter.packageName || spec.startsWith(`${adapter.packageName}@`))?.packageName ?? null;
}
export function readTuiDeclaration(manifest) {
  const declared = manifest?.dsh?.profile?.bundles;
  const values = Array.isArray(declared) ? declared : declared && typeof declared === 'object' ? Object.keys(declared) : [];
  const flavors = new Set();
  let generic = false;
  for (const value of values) {
    const spec = declarationName(value), adapter = ADAPTERS.find((item) => item.packageName === tuiPackageName(spec));
    if (adapter) flavors.add(adapter.flavor);
    else if (hasTuiName(spec)) generic = true;
  }
  return { tui: flavors.size > 0 || generic, tuiFlavor: flavors.size === 1 ? [...flavors][0] : flavors.size === 0 && generic ? TUI_FLAVORS.GENERIC : null, tuiConflict: flavors.size > 1 };
}
export function tuiAdapter(flavor) {
  return flavor === TUI_FLAVORS.GENERIC ? GENERIC_ADAPTER : ADAPTERS.find((item) => item.flavor === flavor);
}
export function tuiEnvironment(flavor, { home, cwd }) {
  if (flavor === TUI_FLAVORS.PI || flavor === TUI_FLAVORS.GENERIC) return { DSH_HOME: home };
  if (flavor !== TUI_FLAVORS.DSH) throw new RangeError('Unknown TUI flavor.');
  return { DSH_HOME: home, DSH_TUI_BACKEND: 'dsh', DSH_TUI_WORKSPACE_TARGET: cwd, DSH_TUI_DISABLE_TERMINAL_IMAGES: '1', DSH_TUI_DISABLE_EXTENDED_KEYS: '1' };
}
