/**
 * Plain-language text for the QoreGuard contract's custom errors, for the
 * places where one reaches the page (relay answers, refused executions).
 */
export const CONTRACT_ERRORS: Record<string, string> = {
  PayeeNotAllowed: "The payee is not on the owner's signed payee list.",
  DailyCapExceeded: "The payment would go over this payee's daily cap.",
  AgentDailyCapExceeded: "The payment would go over the agent's daily limit across all payees.",
  BudgetExceeded: "The payment would go over the policy's total budget.",
  PolicyExpired: "The payee policy has ended. Sign a new one.",
  NoPolicy: "This agent has no payee policy yet.",
  IntentExpired: "The agent's payment intent passed its deadline.",
  IntentAlreadyUsed: "This payment was already made once.",
  StaleIntent: "The payment was signed for an older policy version.",
  DeadlineTooFar: "The payment's deadline is too far in the future.",
  RefAlreadyPaid: "This invoice ref has already been paid.",
  PayeeIsAgent: "A payee cannot be the agent itself.",
  PayeeIsOwner: "A payee cannot be your own account.",
  PayeeIsGuard: "A payee cannot be the QoreGuard contract.",
  DuplicatePayee: "A payee is listed twice.",
  TooManyPayees: "A policy can list at most 16 payees.",
  ZeroDailyCap: "Every payee needs a daily cap above 0.",
  ValidUntilInPast: "The policy's end date is in the past.",
  ProofExpired: "The signed policy was not delivered in time (30 minutes). Sign it again.",
  ProofAlreadyUsed: "This signed policy was already used.",
  NativeTxAlreadyUsed: "This signed transaction has already been used for a policy.",
  WrongMemo: "The signed memo does not match this policy. Sign it again.",
  InvalidPqcSignature: "The ML-DSA-87 signature did not verify.",
  PqcKeyNotRegistered: "The account has no ML-DSA-87 key registered on QoreChain.",
  CallerNotOwner: "Only the owner's account can make this call.",
  TransferFailed: "The payee could not receive the payment.",
};

/** The friendly text for an error code or a message that names one; undefined when none matches. */
export function contractErrorText(codeOrMessage?: string): string | undefined {
  if (!codeOrMessage) return undefined;
  if (CONTRACT_ERRORS[codeOrMessage]) return CONTRACT_ERRORS[codeOrMessage];
  const hit = Object.keys(CONTRACT_ERRORS).find((k) => new RegExp(`\\b${k}\\b`).test(codeOrMessage));
  return hit ? CONTRACT_ERRORS[hit] : undefined;
}
