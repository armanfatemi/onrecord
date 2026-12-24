import { sentence, show } from './evaluate.js';
import type { Evaluation, Receipt, Verdict, VerifyInput } from './types.js';
import { evaluateCalls, judge, normalizeToolName, type Evaluated } from './verify.js';

export type ProbeResult = {
  /**
   * 'confirmed': the effect is there, as the call asked.
   * 'absent': looked, and it is not there or differs.
   * 'unknown': still pending, or could not tell.
   */
  result: 'confirmed' | 'absent' | 'unknown';
  /** Shown to the user, e.g. "the refund is pending". */
  reason?: string;
};

/**
 * Looks up the effect of one call in the system it was meant to change. The
 * signal is aborted when the probe runs out of time.
 */
export type Probe = (receipt: Receipt, signal: AbortSignal) => ProbeResult | Promise<ProbeResult>;

export type ConfirmOptions = {
  /** Time each probe gets, in milliseconds. Default 10000. */
  timeoutMs?: number;
  /** How many probes run at once. Default 5. */
  concurrency?: number;
};

const MAX_TIMEOUT = 2 ** 31 - 1; // Longer timers fire at once.
const MAX_REASON = 200;

/** What a probe threw, as text. Never throws. */
function thrown(error: unknown): string {
  try {
    return `the probe failed: ${error instanceof Error ? error.message : String(error)}`;
  } catch {
    return 'the probe failed';
  }
}

/** Runs one probe. Anything but a valid answer in time is 'unknown'. Never rejects. */
async function run(probe: Probe, receipt: Receipt, timeoutMs: number): Promise<ProbeResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ProbeResult>((resolve) => {
    timer = setTimeout(() => {
      // Resolve first, so a probe that rejects on abort is still reported as a timeout.
      resolve({ result: 'unknown', reason: `no answer within ${timeoutMs} ms` });
      controller.abort();
    }, timeoutMs);
  });
  try {
    const answer = (async () => probe(receipt, controller.signal))();
    // The race also handles a rejection that comes after the timeout.
    const { result, reason } = (await Promise.race([answer, timeout])) ?? {};
    if (result !== 'confirmed' && result !== 'absent' && result !== 'unknown') {
      return { result: 'unknown', reason: 'the probe returned no valid result' };
    }
    return typeof reason === 'string' ? { result, reason } : { result };
  } catch (error) {
    return { result: 'unknown', reason: thrown(error) };
  } finally {
    clearTimeout(timer);
  }
}

const OUTCOMES = {
  confirmed: { outcome: 'success', text: 'was confirmed' },
  absent: { outcome: 'failure', text: 'was called, but its effect was not found' },
  unknown: { outcome: 'undetermined', text: 'was called, but could not be confirmed' },
} as const;

function toEvaluation(tool: string, { result, reason = '' }: ProbeResult): Evaluation {
  const { outcome, text } = OUTCOMES[result];
  const why = show(reason, MAX_REASON);
  return { outcome, reason: sentence(`${tool} ${text}${why === '' ? '' : `: ${why}`}`) };
}

/**
 * Like `verify`, but asks the caller's probes, keyed by tool name, whether
 * calls that did not fail had their effect. The probe's answer replaces the
 * tool's own. Calls to tools without a probe are judged as in `verify`.
 *
 * Makes no network calls itself. Rejects only on invalid options.
 */
export async function confirm(
  input: VerifyInput,
  probes: Record<string, Probe>,
  options: ConfirmOptions = {},
): Promise<Verdict> {
  const { timeoutMs = 10_000, concurrency = 5 } = options;
  if (!(timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT)) {
    throw new RangeError(`timeoutMs must be above 0 and at most ${MAX_TIMEOUT}`);
  }
  if (!(concurrency >= 1)) throw new RangeError('concurrency must be at least 1');

  const byTool = new Map(Object.entries(probes).map(([tool, probe]) => [normalizeToolName(tool), probe]));
  const calls = evaluateCalls(input);
  const toProbe = calls.filter((call) => call.evaluation.outcome !== 'failure' && byTool.has(call.key));
  // By receipt, so one that is listed twice is probed once.
  const queue = [...new Map(toProbe.map((call) => [call.receipt, call])).values()];
  const answers = new Map<Receipt, Pick<Evaluated, 'evaluation' | 'confirmed'>>();

  let next = 0;
  const worker = async (): Promise<void> => {
    for (let call = queue[next++]; call; call = queue[next++]) {
      const { receipt, key } = call;
      const answer = await run(byTool.get(key) as Probe, receipt, timeoutMs);
      answers.set(receipt, {
        evaluation: toEvaluation(receipt.tool, answer),
        confirmed: answer.result === 'confirmed',
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));

  return judge(
    input,
    calls.map((call) => ({ ...call, ...answers.get(call.receipt) })),
  );
}
