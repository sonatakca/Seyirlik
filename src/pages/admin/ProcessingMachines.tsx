import { useEffect, useId, useState } from "react";
import { Server } from "lucide-react";
import { useLanguage } from "../../i18n/LanguageContext";
import {
  listPoolMachines,
  setPoolMachineWorking,
  type PoolMachine,
} from "../../lib/processingApi";
import { notify } from "../../lib/notifications/notificationStore";
import { describeErrorForUser } from "../../lib/userFacingError";
import { formatTemplate } from "./libraryMaintenanceModel";
import { adapterLabel, machineActivity } from "./processingDevice";

/** Machines describe themselves every 15 s; reading faster shows nothing new. */
const MACHINES_REFRESH_MS = 10_000;

const ACTIVITY_DOT = {
  freed: "bg-white/30",
  offline: "bg-white/15",
  busy: "bg-[var(--accent)]",
  idle: "bg-emerald-400",
} as const;

function MachineRow({
  machine,
  pending,
  onChange,
}: {
  machine: PoolMachine;
  pending: boolean;
  onChange: (working: boolean) => void;
}) {
  const { t } = useLanguage();
  const labelId = useId();
  const descriptionId = useId();
  const on = machine.enabled;
  const activity = machineActivity(machine);
  const adapter = machine.encoder?.split(":")[0];

  return (
    <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
      <span
        aria-hidden="true"
        className={`h-2 w-2 shrink-0 rounded-full ${ACTIVITY_DOT[activity]}`}
      />
      <div className="min-w-0 flex-1">
        <p id={labelId} className="truncate text-sm font-bold text-white/90">
          {machine.name}
        </p>
        <p
          id={descriptionId}
          className="truncate text-xs font-medium text-white/45"
        >
          {[
            t(`processing.machines.activity.${activity}` as never),
            adapter ? adapterLabel(adapter) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      <span className="hidden text-xs font-semibold text-white/50 sm:inline">
        {t(on ? "processing.machines.working" : "processing.machines.freed")}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        aria-busy={pending}
        disabled={pending}
        title={formatTemplate(t("processing.machines.switch"), {
          name: machine.name,
        })}
        onClick={() => onChange(!on)}
        className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:cursor-wait disabled:opacity-60 ${
          on ? "bg-[var(--accent)]" : "bg-white/15"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-5 w-5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)] transition-transform duration-150 ease-out ${
            on ? "translate-x-[1.125rem]" : "translate-x-0.5"
          }`}
        />
      </button>
    </li>
  );
}

/**
 * The pool's machines, each with a switch: working, or freed.
 *
 * Freed is for when a person needs the machine back — a laptop wanted for
 * something else, a machine too loud to leave running. It takes no new work,
 * and the encodes it was running pause where they stand (suspended, so nothing
 * already encoded is lost) until it is switched back on. Nothing here is
 * destructive, so neither direction asks for confirmation.
 */
export function ProcessingMachines({
  card,
  label,
}: {
  card: string;
  label: string;
}) {
  const { t } = useLanguage();
  const [machines, setMachines] = useState<PoolMachine[] | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  /** Bumped after a switch, so the list is read again at once. */
  const [reads, setReads] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const read = () => {
      listPoolMachines({ signal: controller.signal }).then(
        (result) => setMachines(result.machines),
        // The section keeps what it last showed; the next read retries.
        () => undefined,
      );
    };
    read();
    const timer = setInterval(read, MACHINES_REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [reads]);

  const change = async (machine: PoolMachine, working: boolean) => {
    setPending((current) => new Set(current).add(machine.name));
    // Shown at once; the reply, or the next read, confirms or corrects it.
    setMachines(
      (current) =>
        current?.map((entry) =>
          entry.name === machine.name ? { ...entry, enabled: working } : entry,
        ) ?? current,
    );
    try {
      await setPoolMachineWorking(machine.name, working);
    } catch (error) {
      notify({
        tone: "error",
        title: formatTemplate(t("processing.machines.failed"), {
          name: machine.name,
        }),
        description: describeErrorForUser(error, t),
      });
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(machine.name);
        return next;
      });
      setReads((count) => count + 1);
    }
  };

  // A server with no pool has nothing to switch.
  if (!machines || machines.length === 0) return null;

  return (
    <section
      className={`${card} flex flex-col gap-4`}
      aria-labelledby="processing-machines-title"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <Server
            size={18}
            className="text-[var(--accent)]"
            aria-hidden="true"
          />
          <h2 id="processing-machines-title" className={label}>
            {t("processing.machines.title")}
          </h2>
        </div>
        <p className="text-xs font-medium leading-5 text-white/40">
          {t("processing.machines.description")}
        </p>
      </div>
      <ul className="divide-y divide-white/[0.06]">
        {machines.map((machine) => (
          <MachineRow
            key={machine.name}
            machine={machine}
            pending={pending.has(machine.name)}
            onChange={(working) => void change(machine, working)}
          />
        ))}
      </ul>
    </section>
  );
}
