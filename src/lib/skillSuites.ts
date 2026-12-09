/**
 * skillSuites.ts — starter sets of agent skills by topic (Dec 8 2026), offered in RESOURCES ▸ "Skill suites…" and as
 * the Getting started guide's Skills step. AASC ships the list; it is empty until the suites are chosen.
 *
 * AASC never downloads a skill itself. **Add** starts a short agent session in the home folder and queues one prompt
 * asking it to install the suite's skills, explaining each step before running it, in the CLI's normal permission
 * mode: the person sees every command and approves it (`installPrompt`).
 *
 * To add a suite: append to SKILL_SUITES. `skillSuites.test.ts` checks every entry (`suiteProblems`): an id in
 * kebab-case, at most MAX_SKILLS_PER_SUITE skills, each with a name, a one-line `what`, and an https source.
 */
import type { CliCommand } from '@/components/layout/cliLaunchers';

export const MAX_SKILLS_PER_SUITE = 20;

export interface SuiteSkill {
  /** The skill's name as its agent lists it. */
  name: string;
  /** One line: what it helps with. */
  what: string;
  /** Where it is installed from: an https URL (a GitHub repo or folder, a skills registry page). */
  source: string;
}

export interface SkillSuite {
  /** kebab-case, unique. */
  id: string;
  title: string;
  /** One line under the title. */
  blurb: string;
  /** The agents these skills are for, in the order offered. */
  agents: readonly CliCommand[];
  skills: readonly SuiteSkill[];
}

/** The suites AASC offers. Empty until they are chosen; the guide step and the panel's cards appear with the first. */
export const SKILL_SUITES: readonly SkillSuite[] = [];

/** Does the Getting started guide show its Skills step? Full edition only, and only with a suite to offer. */
export function skillsStepOffered(lite: boolean, suites: readonly SkillSuite[] = SKILL_SUITES): boolean {
  return !lite && suites.length > 0;
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isHttps = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/** What is wrong with these suites, one line each; empty when they are fine. */
export function suiteProblems(suites: readonly SkillSuite[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const suite of suites) {
    const at = `suite "${suite.id}"`;
    if (!ID.test(suite.id)) problems.push(`${at}: the id must be kebab-case`);
    if (ids.has(suite.id)) problems.push(`${at}: the id is used twice`);
    ids.add(suite.id);
    if (!suite.title.trim() || !suite.blurb.trim()) problems.push(`${at}: needs a title and a blurb`);
    if (suite.agents.length === 0) problems.push(`${at}: names no agent`);
    if (suite.skills.length === 0 || suite.skills.length > MAX_SKILLS_PER_SUITE) {
      problems.push(`${at}: needs 1 to ${MAX_SKILLS_PER_SUITE} skills`);
    }
    const names = new Set<string>();
    for (const skill of suite.skills) {
      if (!skill.name.trim() || !skill.what.trim()) problems.push(`${at}: skill "${skill.name}" needs a name and a line`);
      if (names.has(skill.name)) problems.push(`${at}: skill "${skill.name}" is listed twice`);
      names.add(skill.name);
      if (!isHttps(skill.source)) problems.push(`${at}: skill "${skill.name}" needs an https source`);
    }
  }
  return problems;
}

const AGENT_NAMES: Record<CliCommand, string> = { claude: 'Claude Code', codex: 'Codex' };

/** The one prompt an install session is given: the list, and how to go about it. */
export function installPrompt(suite: SkillSuite, agent: CliCommand): string {
  const lines = suite.skills.map((s) => `- ${s.name}: ${s.source}`);
  return [
    `Install these ${suite.skills.length} skills for ${AGENT_NAMES[agent]} (the "${suite.title}" suite from AASC), for my user, not a project:`,
    ...lines,
    'Do them one at a time. Before each, tell me in one line where it will go and what command you will run, then run it.',
    'If a source does not look like a skill, or needs anything beyond copying the skill in, stop and ask me.',
    'Finish with a short table: skill, installed or not, and why.',
  ].join('\n');
}
