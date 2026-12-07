// Decisions about how the AI engine runs. None of them change the models or their inputs.
const THREADS_OFF_KEY = "remuvo_threads_off";

export type Device = { isolated: boolean; phone: boolean; cores: number; failed: boolean; override: number | null };

/** CPU threads for the engine. 1 is the previous behaviour and always works. */
export function chooseThreads({ isolated, phone, cores, failed, override }: Device) {
  // Without cross-origin isolation there is no shared memory, so no threads.
  if (!isolated) return 1;
  if (override !== null) return Math.min(8, Math.max(1, Math.floor(override) || 1));
  // Phones stay on one thread until more has been tried on real ones.
  if (phone || failed) return 1;
  // Half the logical cores, about one per physical core, capped to limit memory.
  return Math.min(4, Math.max(1, Math.floor(cores / 2)));
}

function param(name: string) {
  return new URLSearchParams(location.search).get(name);
}

export function engineThreads(phone: boolean) {
  let failed = false;
  try { failed = localStorage.getItem(THREADS_OFF_KEY) === "1"; } catch {}
  const override = param("threads");
  return chooseThreads({
    isolated: self.crossOriginIsolated === true,
    phone,
    cores: navigator.hardwareConcurrency || 1,
    failed,
    override: override === null ? null : Number(override)
  });
}

/** After an engine failure with several threads, this device goes back to one. */
export function turnThreadsOff() {
  try { localStorage.setItem(THREADS_OFF_KEY, "1"); } catch {}
}

/** Trial switch for phones: ?keepModel=1 keeps the model loaded between photos. */
export const keepModelRequested = () => param("keepModel") === "1";
