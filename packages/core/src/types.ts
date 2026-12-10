/** A record of one tool call. */
export type Receipt = {
  /** Stable within a run. */
  id: string;
  tool: string;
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
  /** Optional explicit link to a receipt. */
  receiptId?: string;
};

export type ToolEffect = 'read' | 'write' | 'unknown';

export type SuccessRule =
  | { kind: 'pathEquals'; path: string; value: unknown }
  | { kind: 'pathExists'; path: string }
  | { kind: 'pathAbsent'; path: string };

/** Per-tool configuration. */
export type ToolRule = {
  tool: string;
  /** Default 'unknown', which is treated as 'write'. */
  effect?: ToolEffect;
  /** Default heuristics are used if absent. */
  success?: SuccessRule;
};

export type Outcome = 'success' | 'failure' | 'undetermined';

export type Evaluation = {
  outcome: Outcome;
  /** One plain-language sentence explaining the outcome. */
  reason: string;
};

export type ClaimStatus = 'verified' | 'unverified' | 'failed';

/** 'confirmed' is reserved for probe support and is not produced yet. */
export type EvidenceLevel = 'none' | 'called' | 'accepted';

export type ClaimResult = {
  claim: Claim;
  status: ClaimStatus;
  evidence: EvidenceLevel;
  receiptId?: string;
  /** Plain language, shown to the user. */
  reason: string;
};

export type VerifyOptions = {
  /**
   * Fail the verdict when a call's success could not be determined:
   * unverified claims, `unverifiedRequired`, and `undeterminedCalls`.
   */
  failOnUnverified?: boolean;
  /** Fail the verdict when `unclaimedEffects` is non-empty. */
  failOnUnclaimedEffects?: boolean;
};

export type VerifyInput = {
  claims: Claim[];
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
  /** Calls to write tools whose success could not be determined. */
  undeterminedCalls: Receipt[];
  /** Successful calls to write tools that no claim accounts for. */
  unclaimedEffects: Receipt[];
  /** Required tools that were never called, or whose every call failed. */
  missingRequired: string[];
  /** Required tools that were called, but with no call known to have succeeded. */
  unverifiedRequired: string[];
};
