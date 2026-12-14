// A hook can be disabled or fail. Never direct a model to resume older work
// when the current handoff is missing. The hook alone carries the payload.
export const HOOK_KICKOFF = "Continue from the new Turnweave handoff in this turn. If the hook supplied no new handoff, stop and tell the user to check turnweave status.";
