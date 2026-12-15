// The `@deepseek-ai/dsh-client-ui-slots` package root became an empty Host entry
// in DSH 0.3: the registry is a browser module that registers itself through the
// Client module loader. Run that shipped bundle behind a minimal loader table so
// Node unit tests exercise the same SlotCore the Web Client runs, instead of a
// hand-written stand-in.
const registrations = [];
globalThis.window = { __ModuleLoader__: { load(registration) { registrations.push(registration); } } };
await import('@deepseek-ai/dsh-client-ui-slots/client');
const registration = registrations.find((item) => item.id === '@deepseek-ai/dsh-client-ui-slots');
if (!registration) throw new Error('the Client slots bundle did not register itself');
const slots = registration.factory((specifier) => {
  throw new Error('unexpected Client module dependency: ' + specifier);
});
if (typeof slots.SlotCore !== 'function') throw new Error('the Client slots bundle exposes no SlotCore');
export const { SlotCore } = slots;
