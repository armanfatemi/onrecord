/** A record of one tool call. */
export type Receipt = {
  /** Stable within a run. */
  id: string;
  tool: string;
  /** The arguments of the call. May be a JSON string. */
  input?: unknown;
  output?: unknown;
  error?: string;
};

/** A statement that an action happened, tied to a tool name. */
export type Claim = {
  /** Which tool the agent says it used. */
  tool: string;
  /** Human-readable, e.g. "Refund issued". */
  description?: string;
  /**
   * The arguments the agent says it used. A call supports the claim only if its
   * input contains all of them.
   */
  input?: Record<string, unknown>;
  /** Optional explicit link to a receipt. */
  receiptId?: string;
};

export type ToolEffect = 'read' | 'write' | 'unknown';

/** A path that names no field, like "." or "", leaves the outcome undetermined. */
export type SuccessRule =
  | { kind: 'pathEquals'; path: string; value: unknown }
  | { kind: 'pathExists'; path: string }
  | { kind: 'pathAbsent'; path: string };

/** Per-tool configuration. Rules for the same tool are merged; a later field wins. */
export type ToolRule = {
  tool: string;
  /** Default 'unknown', which is treated as 'write'. */
  effect?: ToolEffect;
  /** Default heuristics are used if absent. */
  success?: SuccessRule;
  /**
   * Paths of the arguments that identify an action, e.g. `['order']`. Calls to
   * this tool that agree on all of them are the same action in `recoveredCalls`
   * and `repeatedCalls`. By default the complete inputs must be the same. A list
   * that is empty or has an empty path is ignored.
   */
  identity?: string[];
};

export type Outcome = 'success' | 'failure' | 'undetermined';

export type Evaluation = {
  outcome: Outcome;
  /** One plain-language sentence explaining the outcome. */
  reason: string;
};

export type ClaimStatus = 'verified' | 'unverified' | 'failed';

/**
 * 'none': no call. 'called': a call was made. 'accepted': the tool said it
 * succeeded. 'confirmed': a probe found the effect; only `confirm` gives this.
 */
export type EvidenceLevel = 'none' | 'called' | 'accepted' | 'confirmed';

export type ClaimResult = {
  claim: Claim;
  status: ClaimStatus;
  evidence: EvidenceLevel;
  /** The call the claim was checked against. */
  receiptId?: string;
  /** Plain language, shown to the user. */
  reason: string;
};

export type VerifyOptions = {
  /**
   * Do not fail the verdict for a failed call that is in `recoveredCalls`.
   * A call that failed with a timeout may still have had its effect, and then
   * its retry did the action a second time.
   */
  allowRecoveredCalls?: boolean;
  /**
   * Fail the verdict when a call's success could not be determined:
   * unverified claims, `unverifiedRequired`, and `undeterminedCalls`.
   */
  failOnUnverified?: boolean;
  /** Fail the verdict when `unclaimedEffects` is non-empty. */
  failOnUnclaimedEffects?: boolean;
  /** Fail the verdict when `repeatedCalls` is non-empty. */
  failOnRepeatedCalls?: boolean;
  /**
   * Top-level argument names the receipts may leave out. A claimed argument
   * with such a name that is absent from a call makes the claim unverified, not failed.
   */
  unrecordedArguments?: string[];
  /**
   * Ids of receipts known to hold every argument, although
   * `unrecordedArguments` is set. A claimed argument they lack fails the claim.
   * Another receipt counts as repeating one of them when the only difference is
   * an argument it may have left out.
   */
  completeReceipts?: string[];
};

export type VerifyInput = {
  claims: Claim[];
  /** In the order the calls were made. */
  receipts: Receipt[];
  rules?: ToolRule[];
  requiredTools?: string[];
  options?: VerifyOptions;
};

export type Verdict = {
  ok: boolean;
  claims: ClaimResult[];
  /** Calls to write tools that failed. */
  failedCalls: Receipt[];
  /**
   * The `failedCalls` that a later successful call to the same tool with the
   * same input made good. Calls whose record may lack an argument are not
   * included, nor are calls with a number too large to be exact among the
   * arguments compared, nor calls whose probe answered 'absent'. With a rule's
   * `identity`, only the arguments it lists are compared, and both calls must
   * have them all.
   */
  recoveredCalls: Receipt[];
  /** Calls to write tools whose success could not be determined. */
  undeterminedCalls: Receipt[];
  /** Successful calls to write tools that no claim accounts for. */
  unclaimedEffects: Receipt[];
  /**
   * Calls to write tools with the same input as an earlier call that did not
   * fail. Calls without a recorded input are not included. Numbers too large to be
   * exact count as the same when they look equal. With a rule's
   * `identity`, calls that agree on the arguments it lists are included too.
   */
  repeatedCalls: Receipt[];
  /** Required tools that were never called, or whose every call failed. */
  missingRequired: string[];
  /** Required tools that were called, but with no call known to have succeeded. */
  unverifiedRequired: string[];
};
