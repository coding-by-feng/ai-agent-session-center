/**
 * SkillSuitesDialog — "Skill suites" (Dec 8 2026): starter sets of agent skills by topic (lib/skillSuites.ts), opened
 * from RESOURCES ▸ Skill suites… and the Getting started guide's Skills step.
 *
 * A card per suite: title, blurb, how many skills and for which agents, **Preview** (every skill, what it does and
 * its source) and **Add** (one per agent the suite is for). Add asks first, in the card: it starts a session of
 * that agent in the home folder, in its normal permission mode, and queues one prompt asking it to install the
 * skills one at a time, saying what it will run before each (`installPrompt`). AASC itself downloads nothing.
 */
import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { CliCommand } from '@/components/layout/cliLaunchers';
import { openSessionPanel } from '@/lib/liveSession';
import { launchInProjectGroup } from '@/lib/projectLaunch';
import { appendPromptToQueue } from '@/lib/queueAppend';
import { installPrompt, SKILL_SUITES, type SkillSuite } from '@/lib/skillSuites';
import { useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { useUiStore } from '@/stores/uiStore';
import styles from '@/styles/modules/SkillSuites.module.css';

export const SKILL_SUITES_MODAL = 'skill-suites';

const agentName = (agent: CliCommand): string => launcherForKind(agent)?.label ?? agent;

type Asking = { agent: CliCommand; busy: boolean; error: string | null } | null;

function SuiteCard({ suite }: { suite: SkillSuite }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<Asking>(null);
  const count = `${suite.skills.length} ${suite.skills.length === 1 ? 'skill' : 'skills'}`;
  const previewId = `suite-${suite.id}-skills`;

  async function start(agent: CliCommand): Promise<void> {
    setAsking({ agent, busy: true, error: null });
    const result = await launchInProjectGroup({ launchPath: '~', sessions: [] }, agent);
    if (!result.ok || !result.terminalId) {
      setAsking({ agent, busy: false, error: result.ok ? 'The session did not start.' : result.error || 'The session did not start.' });
      return;
    }
    appendPromptToQueue(result.terminalId, installPrompt(suite, agent));
    useFirstRunGuideStore.getState().markDone('skills');
    useUiStore.getState().closeModal();
    openSessionPanel(result.terminalId);
  }

  return (
    <li className={styles.card}>
      <div className={styles.cardHead}>
        <h3 className={styles.title}>{suite.title}</h3>
        <span className={styles.meta}>{count} · {suite.agents.map(agentName).join(', ')}</span>
      </div>
      <p className={styles.blurb}>{suite.blurb}</p>
      {open && (
        <ul className={styles.skills} id={previewId} aria-label={`${suite.title} skills`}>
          {suite.skills.map((skill) => (
            <li key={skill.name} className={styles.skill}>
              <span className={styles.skillName}>{skill.name}</span>
              <span className={styles.skillWhat}>{skill.what}</span>
              <a className={styles.source} href={skill.source} target="_blank" rel="noopener noreferrer">{skill.source}</a>
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <div className={styles.ask} role="group" aria-label={`Add ${suite.title}`}>
          <p className={styles.askText}>
            Start a {agentName(asking.agent)} session in your home folder to install {count}? You see each step and approve it.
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
          {suite.agents.map((agent, i) => (
            <Button
              key={agent}
              size="sm"
              variant={i === 0 ? 'primary' : 'default'}
              onClick={() => setAsking({ agent, busy: false, error: null })}
            >
              {suite.agents.length > 1 ? `Add with ${agentName(agent)}` : 'Add'}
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

/** The suites as a list of cards; `suites` for tests. */
export function SkillSuitesList({ suites = SKILL_SUITES }: { suites?: readonly SkillSuite[] }) {
  if (suites.length === 0) return <p className={styles.empty}>No suites yet.</p>;
  return (
    <ul className={styles.cards}>
      {suites.map((suite) => <SuiteCard key={suite.id} suite={suite} />)}
    </ul>
  );
}

export default function SkillSuitesDialog({ suites = SKILL_SUITES }: { suites?: readonly SkillSuite[] }) {
  return (
    <Modal modalId={SKILL_SUITES_MODAL} title="Skill suites" panelClassName={styles.dialog}>
      <p className={styles.intro}>Starter sets of skills for your agents, by what you work on.</p>
      <SkillSuitesList suites={suites} />
    </Modal>
  );
}
