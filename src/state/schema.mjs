import { AGENT_IDS } from "../agents/index.mjs";
import { TurnweaveError } from "../util.mjs";

export const STATE_VERSION = 5;

/**
 * The lane a project has before anyone has thought about lanes.
 *
 * Every project starts with one line of work and most will never have a second,
 * so this one is created without being asked for and, while it is the only one,
 * never mentioned. Migration folds an existing project into it.
 */
export const DEFAULT_LANE = "main";

/** The fields that belong to a line of work rather than to the project. */
const LANE_FIELDS = ["activeAgent", "agents", "pendingHandoff", "pendingInjection", "knownBy", "git"];

/**
 * A lane name becomes a directory name (`.turnweave/lanes/<name>/…`), so it has to be
 * one path segment and nothing that climbs out of it. Anything with a slash, a
 * backslash, or a leading dot is refused — `..` and `.` and `../secrets` all fail
 * because the first character must be a letter or digit. This is enforced wherever
 * a name reaches the filesystem, and the lane commands validate on creation, so a
 * hand-set or migrated name can never traverse the tree.
 */
const LANE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isValidLaneName(name) {
  return typeof name === "string" && name.length <= 64 && LANE_NAME_RE.test(name) && !Object.hasOwn(Object.prototype, name);
}

export function assertLaneName(name) {
  if (!isValidLaneName(name)) {
    throw new Error(`Invalid lane name ${JSON.stringify(name)}: use letters, digits, dot, dash or underscore, starting with a letter or digit.`);
  }
  return name;
}

/** One agent slot. Same shape for every agent, whatever the vendor calls things. */
export function emptyAgent() {
  return {
    // native reference only: session id or thread id, whatever resumes it
    id: null,
    transcriptPath: null,
    // opaque sync watermark, defined by that agent's adapter — never compared
    // across agents, never interpreted here (ISO instant for Claude and Codex,
    // a compound {rows, ts} for Grok)
    mark: null,
    idle: false,
  };
}

/**
 * A lane owns everything that describes work in progress. What stays at project
 * level is what is true whichever line you are working on: the saved launch
 * flags, the launcher process record, and which lane is active.
 *
 * `title` is a user override and nothing else. When it is null the label is read
 * from the agents' own session titles, because every agent already names its
 * sessions and does it better than a scheme invented here would.
 */
export function emptyLane() {
  return {
    title: null,
    activeAgent: null,
    agents: Object.fromEntries(AGENT_IDS.map((agentId) => [agentId, emptyAgent()])),
    pendingHandoff: null,
    pendingInjection: null,
    knownBy: {},
    git: { sha: null, recordedAt: null },
  };
}

export function defaultState(projectDir) {
  return withActiveLaneView({
    version: STATE_VERSION,
    project: projectDir,
    // Which line of work is active. Everything a line owns lives under it.
    activeLane: DEFAULT_LANE,
    lanes: { [DEFAULT_LANE]: emptyLane() },
    // recordLauncher keeps the process and its pinned lane at project level.
    launcher: null,
    updatedAt: null,
  });
}

// Both hook events and launch-time discovery must respect explicit unlinks.
// Older state stores a single ID. Newer state remembers all rejected IDs.
export function sessionWasUnlinked(slot, id) {
  return Boolean(id && (slot?.rejectedSessions?.includes(id) || slot?.unlinked === id));
}

/** The agent's slot, created on first use so a new agent needs no migration. */
export function agentSlot(s, agentId) {
  if (!s.agents[agentId]) s.agents[agentId] = emptyAgent();
  const slot = s.agents[agentId];
  return {
    get id() {
      return slot.id ?? null;
    },
    get transcriptPath() {
      return slot.transcriptPath ?? null;
    },
    get mark() {
      return slot.mark ?? null;
    },
    get idle() {
      return slot.idle === true;
    },
    get hookSeen() {
      return slot.hookSeen ?? null;
    },
    set(values) {
      Object.assign(slot, values);
      // A deliberate link (launcher, handoff, adopt, import all set an id through
      // here) retires that ONE session's tombstone: the user chose to link this id,
      // so even re-adopting the exact id that was unlinked must work and its hooks
      // must stop being treated as stale. Other rejected ids stay rejected.
      if (values.id) {
        if (Array.isArray(slot.rejectedSessions)) {
          slot.rejectedSessions = slot.rejectedSessions.filter((sid) => sid !== values.id);
          if (!slot.rejectedSessions.length) delete slot.rejectedSessions;
        }
        // A slot written by the briefly-shipped scalar version carries a legacy
        // `unlinked` tombstone the gate still honours. Re-adopting that exact id
        // must clear it too, or the gate would keep rejecting the session the user
        // just chose to link. A DIFFERENT id leaves the scalar intact so its own
        // tombstone stands until the next unlink migrates it into the set.
        if (slot.unlinked === values.id) delete slot.unlinked;
      }
      return slot;
    },
  };
}

/**
 * v1 stored each agent under vendor-specific names and gave the delta watermark
 * a time-flavoured name, which stopped being true once Grok arrived: its chat
 * rows carry no timestamps, so its watermark is a row count. v2 is uniform and
 * the watermark is opaque.
 */
function migrateV1ToV2(s) {
  const next = {
    ...s,
    version: 2,
    agents: Object.fromEntries(AGENT_IDS.map((agentId) => [agentId, emptyAgent()])),
  };
  const legacy = { claude: ["sessionId", "transcriptPath"], codex: ["threadId", "rolloutPath"] };
  for (const [agentId, [idKey, pathKey]] of Object.entries(legacy)) {
    const old = s.agents?.[agentId];
    if (!old) continue;
    next.agents[agentId] = {
      id: old[idKey] ?? null,
      transcriptPath: old[pathKey] ?? null,
      mark: old.lastSyncAt ?? null,
      idle: old.idle === true,
    };
  }
  if (s.pendingInjection) {
    const { sessionId, threadId, ...rest } = s.pendingInjection;
    // sessionId was allowed to be null on purpose (seed the next new session),
    // so keep null distinct from absent.
    next.pendingInjection = { ...rest, id: sessionId !== undefined ? sessionId : (threadId ?? null) };
  }
  return next;
}

/**
 * v2 stored each agent's mark as a position in the OTHER agent's stream, which
 * only works for exactly two agents. v3 stores it as a position in the agent's
 * OWN stream, so any number of agents can hand off in any direction. For the old
 * pair that is precisely a swap.
 */
function migrateV2ToV3(s) {
  const next = { ...s, version: 3, agents: { ...s.agents } };
  const claude = s.agents?.claude;
  const codex = s.agents?.codex;
  if (claude && codex) {
    next.agents.claude = { ...claude, mark: codex.mark ?? null };
    next.agents.codex = { ...codex, mark: claude.mark ?? null };
  }
  return next;
}

/**
 * v3 knew how far each agent's own stream had been shared, but not with whom,
 * which is exactly what a third agent needs. v4 adds the matrix, and starts it
 * EMPTY on purpose: seeding it from the v3 marks would claim agents had seen
 * material that was never sent to them, freezing the transitive loss in place.
 * The cost is one full resync on the next handoff, paid once.
 */
function migrateV3ToV4(s) {
  return { ...s, version: 4, knownBy: {} };
}

/**
 * Fold a single-line project into its first lane.
 *
 * Everything that described work in progress moves down one level and nothing is
 * dropped: the same objects are carried across by reference, so a project that
 * has been running for weeks keeps every link, watermark and pending marker
 * exactly as it was. What stays at the root is what was never about one line of
 * work — the launcher record and the project path.
 *
 * This is one-way. A project migrated here cannot be read by an older turnweave,
 * which is what the version bump exists to announce: a launcher still running
 * from before the upgrade says it must be restarted rather than quietly reading
 * fields that have moved.
 */
function migrateV4ToV5(s) {
  const lane = emptyLane();
  for (const field of LANE_FIELDS) {
    if (s[field] !== undefined) lane[field] = s[field];
  }
  const next = {
    version: 5,
    project: s.project,
    activeLane: DEFAULT_LANE,
    lanes: { [DEFAULT_LANE]: lane },
    launcher: s.launcher ?? null,
    updatedAt: s.updatedAt ?? null,
  };
  return next;
}

const MIGRATIONS = { 1: migrateV1ToV2, 2: migrateV2ToV3, 3: migrateV3ToV4, 4: migrateV4ToV5 };

/** Upgrade the in-memory value. Persistence and backups belong to the caller. */
export function upgradeState(state) {
  if (state.version > STATE_VERSION) {
    throw new TurnweaveError(`Turnweave state is version ${state.version}, newer than this turnweave understands (${STATE_VERSION}). Update turnweave.`);
  }
  while (state.version < STATE_VERSION) {
    const migrate = MIGRATIONS[state.version];
    if (!migrate) throw new TurnweaveError(`Turnweave state version ${state.version} cannot be upgraded by this turnweave.`);
    state = migrate(state);
  }
  return state;
}

/**
 * The active lane's fields, presented where they have always been.
 *
 * Callers ask for `s.agents` or `s.pendingInjection` in sixty-odd places, and
 * every one of them means "for the work I am doing now". Rewriting them all in
 * the same change that moves the data is how a migration goes wrong: the shape
 * shifts, one reader is missed, and it silently reads a field that no longer
 * holds anything.
 *
 * So the fields stay exactly where callers expect and point at the active lane.
 * They are live: assigning `s.pendingHandoff = null` clears it in the lane, and
 * mutating `s.agents` mutates the lane's own object, because it IS the lane's
 * own object. Code that needs a lane it is not standing in asks for one by name
 * instead, which is the only case that has to be written deliberately.
 */
export function withActiveLaneView(s) {
  if (!isValidLaneName(s?.activeLane) || !laneOf(s)) {
    throw new TurnweaveError("The active lane is missing or invalid. Check the project state before continuing.", {
      code: "TURNWEAVE_LANE_UNAVAILABLE",
    });
  }
  const lane = () => s.lanes[s.activeLane];
  for (const field of LANE_FIELDS) {
    Object.defineProperty(s, field, {
      configurable: true,
      enumerable: false, // it is the lane's, and must not be written back at the root
      get: () => lane()[field],
      set: (value) => {
        lane()[field] = value;
      },
    });
  }
  return s;
}

/** The lane a caller is standing in, or another one by name. */
export function laneOf(s, name = null) {
  const key = name ?? s?.activeLane ?? DEFAULT_LANE;
  return Object.hasOwn(s?.lanes ?? {}, key) ? s.lanes[key] : null;
}

/** Every lane in the project, as [name, lane] pairs. */
export function lanes(s) {
  return Object.entries(s?.lanes ?? {});
}
