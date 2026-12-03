import type { ModuleId, ModuleState } from '../../../../shared/modules'
import type { MessageKey } from '../../../../shared/i18n'
import type { RailItem } from '../../lib/rail'

/**
 * The questions a first run asks before the app is handed over.
 *
 * Twenty modules ship in this app and fifteen of them used to arrive off, with
 * nothing anywhere that asked. A new install was a terminal and an empty
 * Operations rail, and the only route to the rest was Settings › Modules — a
 * page you have to already know exists. That is the whole reason this file is
 * here: not to explain the modules, but to ask.
 *
 * Why questions rather than better defaults. Half of these turn on work against
 * machines the user does not own: running a package manager on every host, or
 * executing a command across the estate. A default cannot ask, and `an upgrade
 * is not consent` is the rule the module registry is already built around
 * (see backfillModules). A tick box the user saw and left ticked IS consent;
 * a default they never saw is not. So the modules that only read local history
 * or an already-open connection default on, and everything that reaches out
 * lives here.
 *
 * ===========================================================================
 * ONE SCREEN, THREE ROLES
 * ===========================================================================
 *
 * It was a six-screen wizard: a persona, the four questions one at a time and a
 * review of preferences. People asked for the opposite: a first run that asks
 * one thing. So the first run is three roles (Software engineer, Network
 * engineer, Default), each a preset over these questions plus which rail
 * destinations show, and everything else stays in Settings. The questions
 * below remain the only way a role reaches a module that matters, which keeps
 * their protections: see ROLES.
 */
export interface SetupQuestion {
  id: string
  /** Asked in the second person, answerable without knowing the product. */
  questionKey: MessageKey
  /** What answering yes turns on, in the user's terms rather than module ids. */
  detailKey: MessageKey
  /** The honest cost, shown whether or not it flatters the answer. */
  costKey: MessageKey
  modules: ModuleId[]
  /**
   * The answer this question's screen opens on.
   *
   * Only ever `true` for answers whose modules read and never write. Somebody who
   * presses Enter through every screen without reading gets a fuller app than
   * they had before and nothing that touches a server they have not already
   * opened.
   */
  preselected: boolean
}

export const SETUP_QUESTIONS: SetupQuestion[] = [
  {
    id: 'containers',
    questionKey: 'onboarding.questions.containers.question',
    detailKey: 'onboarding.questions.containers.detail',
    costKey: 'onboarding.questions.containers.cost',
    modules: ['docker', 'kubernetes'],
    preselected: true
  },
  {
    id: 'fleet',
    questionKey: 'onboarding.questions.fleet.question',
    detailKey: 'onboarding.questions.fleet.detail',
    costKey: 'onboarding.questions.fleet.cost',
    modules: ['inventory', 'drift', 'changeLog', 'posture'],
    preselected: false
  },
  {
    id: 'operate',
    questionKey: 'onboarding.questions.operate.question',
    detailKey: 'onboarding.questions.operate.detail',
    costKey: 'onboarding.questions.operate.cost',
    modules: ['broadcast', 'patch', 'jobs'],
    preselected: false
  },
  {
    id: 'cicd',
    questionKey: 'onboarding.questions.cicd.question',
    detailKey: 'onboarding.questions.cicd.detail',
    // Two costs, because there are two and hiding either would flatter the
    // answer: the traffic leaves the machine, and the token is long-lived.
    costKey: 'onboarding.questions.cicd.cost',
    // `cicd` only. `cicdTrigger` is a module this card deliberately cannot
    // reach, for the reason `keyRevoke` cannot: "do you use CI" is a question
    // about what you have, and starting builds on infrastructure PMF Ops does
    // not administer is a decision about what you do. One tick should not
    // answer both.
    modules: ['cicd'],
    preselected: false
  }
]

/**
 * Fold the answers into the module state.
 *
 * A false answer turns its modules OFF rather than leaving them alone: the
 * card shows what each answer controls, so somebody who answers no to containers
 * has said something about Docker, and honouring only the yeses would make the
 * card a one-way switch that quietly disagrees with what it displayed.
 *
 * Modules not named by any question are untouched. That is deliberate and it
 * is the safe direction — `rules` (the only unattended execution path),
 * `keyRevoke` and `access` are reachable from Settings and from nowhere else,
 * which is the protection they were given on purpose.
 */
export function applySetupAnswers(base: ModuleState, answers: Record<string, boolean>): ModuleState {
  const next: ModuleState = { ...base }
  for (const q of SETUP_QUESTIONS) {
    const on = answers[q.id] === true
    for (const id of q.modules) next[id] = on
  }
  return next
}

/** What the card starts with, before the user touches anything. */
export function defaultSetupAnswers(): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const q of SETUP_QUESTIONS) out[q.id] = q.preselected
  return out
}

// ---------------------------------------------------------------------------
// ROLES: the first run's only question
// ---------------------------------------------------------------------------
//
// A role is a PRESET, not an identity: nothing is stored under its name and no
// code branches on it. It sets three things and nothing else:
//
//   answers   the setup questions above, which is how a role turns modules on
//             or off. So `rules`, `keyRevoke`, `access` and `cicdTrigger` stay
//             unreachable from the first run by construction.
//   modules   a few extra switches, and only ones that are safe to flip: any
//             module may be turned OFF, and only a `read` module the first run
//             may already reach, or Sync (`addy`), may be turned ON.
//             tests/setupQuestions.test.ts pins this.
//   hidden    the fixed rail destinations it leaves off the rail.
//
// DEFAULT is what pressing Enter without reading commits, so it keeps the
// guarantee the old card had: a fuller app, nothing that writes to a server and
// nothing that reads every host on a schedule. "Everything" is about the rail:
// every destination shows; the Operations tools that change servers still wait
// for somebody to switch them on.

export type RoleId = 'software' | 'network' | 'default'

export interface Role {
  id: RoleId
  labelKey: MessageKey
  detailKey: MessageKey
  answers: Record<string, boolean>
  modules: Partial<Record<ModuleId, boolean>>
  hidden: RailItem[]
}

export const ROLES: Role[] = [
  {
    id: 'software',
    labelKey: 'onboarding.roles.software.label',
    detailKey: 'onboarding.roles.software.detail',
    answers: { containers: true, fleet: false, operate: false, cicd: false },
    modules: { kubernetes: false, addy: true },
    hidden: ['monitor', 'operations']
  },
  {
    id: 'network',
    labelKey: 'onboarding.roles.network.label',
    detailKey: 'onboarding.roles.network.detail',
    // Operations is one of the destinations this role asked for, and choosing
    // the role is the deliberate act that turns its tools on.
    answers: { containers: false, fleet: true, operate: true, cicd: false },
    modules: { addy: false },
    hidden: ['http']
  },
  {
    id: 'default',
    labelKey: 'onboarding.roles.default.label',
    detailKey: 'onboarding.roles.default.detail',
    answers: defaultSetupAnswers(),
    modules: { addy: true },
    hidden: []
  }
]

export const DEFAULT_ROLE: RoleId = 'default'

/** The modules a role leaves on, from the modules there were before. */
export function applyRole(base: ModuleState, role: Role): ModuleState {
  const next = applySetupAnswers(base, role.answers)
  for (const [id, on] of Object.entries(role.modules)) next[id as ModuleId] = on === true
  return next
}
