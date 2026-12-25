/**
 * SkillSuitesDialog — "Skill suites" (Dec 8 2026): starter sets of agent skills by topic (lib/skillSuites.ts), opened
 * from RESOURCES ▸ Skill suites… and the Getting started guide's Skills step. Dec 23 2026: suites by industry
 * (lib/skillSuitesCatalog.ts), with a chip per industry and a search; lazy-loaded by the guide, so the catalog never
 * weighs on the LIVE page.
 *
 * A card per suite: title, blurb, how many skills and for which agents, **Preview** (every skill, what it does and
 * its source) and **Add** (one per agent the suite is for). Add asks first, in the card: it starts a session of
 * that agent in the home folder, in its normal permission mode, and queues one prompt asking it to install the
 * skills one at a time, saying what it will run before each (`installPrompt`). AASC itself downloads nothing.
 *
 * Dec 25 2026: a card says how many of its skills Claude and Codex already have (`useInstalledSkills`), Add offers
 * only the missing ones, Preview ticks the rest, and a finished suite has no Add. Until that is known, or if it
 * can't be read, the card is as it was.
 */
import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { CliCommand } from '@/components/layout/cliLaunchers';
import { useInstalledSkills } from '@/hooks/useInstalledSkills';
import { openSessionPanel } from '@/lib/liveSession';
import { launchInProjectGroup } from '@/lib/projectLaunch';
import { appendPromptToQueue } from '@/lib/queueAppend';
import SearchInput from '@/components/ui/SearchInput';
import {
  filterSuites,
  industriesWithSuites,
  installCommand,
  installPrompt,
  missingSkills,
  SKILL_SUITES_MODAL,
  type IndustryId,
  type InstalledSkills,
  type SkillSuite,
} from '@/lib/skillSuites';
import { SKILL_SUITES } from '@/lib/skillSuitesCatalog';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/SkillSuites.module.css';

const agentName = (agent: CliCommand): string => launcherForKind(agent)?.label ?? agent;

type Asking = { agent: CliCommand; busy: boolean; error: string | null } | null;

const countOf = (n: number): string => `${n} ${n === 1 ? 'skill' : 'skills'}`;

/** "Claude has 6 · ✓ Codex has all 12": the agents that have any of the suite; null when none has. */
function InstalledLine({ suite, installed }: { suite: SkillSuite; installed: InstalledSkills }) {
  const total = suite.skills.length;
  const have = suite.agents
    .map((agent) => ({ agent, n: total - missingSkills(suite, installed[agent]).length }))
    .filter((h) => h.n > 0);
  if (have.length === 0) return null;
  if (have.length === suite.agents.length && have.every((h) => h.n === total)) {
    return <span className={styles.installed}>✓ {have.length > 1 ? 'Installed for both' : 'Installed'}</span>;
  }
  return (
    <span className={styles.meta}>
      {have.map((h) => (h.n === total ? `✓ ${agentName(h.agent)} has all ${total}` : `${agentName(h.agent)} has ${h.n}`)).join(' · ')}
    </span>
  );
}

function SuiteCard({ suite, installed }: { suite: SkillSuite; installed: InstalledSkills | null }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<Asking>(null);
  const total = suite.skills.length;
  const previewId = `suite-${suite.id}-skills`;
  const missing = (agent: CliCommand) => (installed ? missingSkills(suite, installed[agent]) : suite.skills);
  const toAdd = suite.agents.filter((agent) => missing(agent).length > 0);
  const several = suite.agents.length > 1;
  const addLabel = (agent: CliCommand): string => {
    if (!installed) return several ? `Add with ${agentName(agent)}` : 'Add';
    return several ? `Add ${missing(agent).length} to ${agentName(agent)}` : `Add ${missing(agent).length}`;
  };
  const askingCount = asking ? missing(asking.agent).length : 0;

  async function start(agent: CliCommand): Promise<void> {
    const skills = missing(agent);
    setAsking({ agent, busy: true, error: null });
    const result = await launchInProjectGroup({ launchPath: '~', sessions: [] }, installCommand(agent));
    if (!result.ok || !result.terminalId) {
      setAsking({ agent, busy: false, error: result.ok ? 'The session did not start.' : result.error || 'The session did not start.' });
      return;
    }
    appendPromptToQueue(result.terminalId, installPrompt(suite, agent, skills));
    useFirstRunGuideStore.getState().markDone('skills');
    useUiStore.getState().closeModal();
    openSessionPanel(result.terminalId);
  }

  return (
    <li className={styles.card}>
      <div className={styles.cardHead}>
        <h3 className={styles.title}>{suite.title}</h3>
        <span className={styles.meta}>
          {installed && several ? countOf(total) : `${countOf(total)} · ${suite.agents.map(agentName).join(', ')}`}
        </span>
        {installed && <InstalledLine suite={suite} installed={installed} />}
      </div>
      <p className={styles.blurb}>{suite.blurb}</p>
      {open && (
        <ul className={styles.skills} id={previewId} aria-label={`${suite.title} skills`}>
          {suite.skills.map((skill) => {
            const owners = installed ? suite.agents.filter((agent) => installed[agent].has(skill.name)) : [];
            return (
              <li key={skill.name} className={styles.skill}>
                <span className={styles.skillName}>{skill.name}</span>
                {owners.length > 0 && <span className={styles.installed}>✓ {owners.map(agentName).join(', ')}</span>}
                <span className={styles.skillWhat}>{skill.what}</span>
                <a className={styles.source} href={skill.source} target="_blank" rel="noopener noreferrer">{skill.source}</a>
              </li>
            );
          })}
        </ul>
      )}
      {asking && (asking.busy || askingCount > 0) ? (
        <div className={styles.ask} role="group" aria-label={`Add ${suite.title}`}>
          <p className={styles.askText}>
            Start a {agentName(asking.agent)} session in your home folder to install {countOf(askingCount)}?
            {askingCount < total && ` You already have the other ${total - askingCount}.`} You see each step and approve it.
          </p>
          {asking.error && <p className={styles.error} role="alert">{asking.error}</p>}
          <div className={styles.actions}>
            <Button size="sm" variant="primary" disabled={asking.busy} onClick={() => void start(asking.agent)}>
              {asking.busy ? 'Starting…' : 'Start'}
            </Button>
            <Button size="sm" variant="quiet" disabled={asking.busy} onClick={() => setAsking(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          {toAdd.map((agent, i) => (
            <Button
              key={agent}
              size="sm"
              variant={i === 0 ? 'primary' : 'default'}
              onClick={() => setAsking({ agent, busy: false, error: null })}
            >
              {addLabel(agent)}
            </Button>
          ))}
          <Button size="sm" variant="quiet" aria-expanded={open} aria-controls={open ? previewId : undefined} onClick={() => setOpen(!open)}>
            {open ? 'Hide skills' : 'Preview'}
          </Button>
        </div>
      )}
    </li>
  );
}

/** The suites as a list of cards. */
export function SkillSuitesList({ suites, installed = null }: { suites: readonly SkillSuite[]; installed?: InstalledSkills | null }) {
  if (suites.length === 0) return <p className={styles.empty}>No suites yet.</p>;
  return (
    <ul className={styles.cards}>
      {suites.map((suite) => <SuiteCard key={suite.id} suite={suite} installed={installed} />)}
    </ul>
  );
}

/** A chip per industry that has a suite, after All; none when there is only one. */
function IndustryChips({ suites, value, onChange }: {
  suites: readonly SkillSuite[];
  value: IndustryId | 'all';
  onChange: (next: IndustryId | 'all') => void;
}) {
  const industries = industriesWithSuites(suites);
  if (industries.length < 2) return null;
  const options: ReadonlyArray<{ id: IndustryId | 'all'; label: string }> = [{ id: 'all', label: 'All' }, ...industries];
  return (
    <div className={styles.chips} role="group" aria-label="Industry">
      {options.map((o) => (
        <button key={o.id} type="button" className={styles.chip} aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function SkillSuitesDialog({ suites = SKILL_SUITES }: { suites?: readonly SkillSuite[] }) {
  const [industry, setIndustry] = useState<IndustryId | 'all'>('all');
  const [query, setQuery] = useState('');
  const installed = useInstalledSkills(); // here, not in the list: a search with no match unmounts the list
  const shown = filterSuites(suites, industry, query);
  return (
    <Modal modalId={SKILL_SUITES_MODAL} title="Skill suites" panelClassName={styles.dialog}>
      <p className={styles.intro}>Starter sets of skills for your agents, by the work you do.</p>
      {suites.length > 0 && (
        <div className={styles.filters}>
          <IndustryChips suites={suites} value={industry} onChange={setIndustry} />
          <SearchInput
            variant="field"
            value={query}
            onChange={setQuery}
            debounceMs={0}
            placeholder="Search suites…"
            ariaLabel="Search suites"
            className={styles.search}
          />
        </div>
      )}
      {suites.length > 0 && shown.length === 0
        ? <p className={styles.empty}>No suite matches.</p>
        : <SkillSuitesList suites={shown} installed={installed} />}
    </Modal>
  );
}
