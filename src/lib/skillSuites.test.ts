// Skill suites (Dec 8 2026): the shipped list stays valid, and the install prompt names every skill and the rules.
// Dec 23 2026: suites by industry, curated from public skill repos (skillSuitesCatalog.ts), with a filter.
import { describe, expect, it } from 'vitest';
import {
  filterSuites,
  industriesWithSuites,
  INDUSTRIES,
  installCommand,
  installPrompt,
  MAX_SKILLS_PER_SUITE,
  SHIPPED_SUITE_COUNT,
  skillsStepOffered,
  suiteProblems,
  type SkillSuite,
} from './skillSuites';
import { SKILL_SUITES } from './skillSuitesCatalog';

const suite = (over: Partial<SkillSuite> = {}): SkillSuite => ({
  id: 'writing',
  industry: 'media',
  title: 'Writing',
  blurb: 'Edit and rewrite.',
  agents: ['claude'],
  skills: [{ name: 'humanize', what: 'Rewrites stiff text.', source: 'https://github.com/example/skills/tree/main/humanize' }],
  ...over,
});

describe('SKILL_SUITES', () => {
  it('every shipped suite is well formed', () => {
    expect(suiteProblems(SKILL_SUITES)).toEqual([]);
  });

  it('SHIPPED_SUITE_COUNT says how many there are, so the guide need not load the list', () => {
    expect(SKILL_SUITES.length).toBe(SHIPPED_SUITE_COUNT);
  });

  it('covers many industries, AASC’s own suite first', () => {
    expect(SKILL_SUITES[0]).toMatchObject({ id: 'aasc', industry: 'aasc' });
    expect(SKILL_SUITES[0].skills.map((s) => s.name)).toEqual(['aasc-sync']);
    expect(industriesWithSuites(SKILL_SUITES).length).toBeGreaterThanOrEqual(12);
  });

  it('installs only from GitHub folders, each named for its skill', () => {
    for (const suite of SKILL_SUITES) {
      for (const skill of suite.skills) {
        expect(skill.source, skill.name).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/(?:[0-9a-f]{40}|main)\/.+/);
        expect(skill.source.endsWith(`/${skill.name}`), skill.source).toBe(true);
      }
    }
  });

  it('pins every third-party source to a commit; only AASC’s own skill follows main', () => {
    for (const suite of SKILL_SUITES) {
      for (const skill of suite.skills) {
        const own = skill.source.startsWith('https://github.com/coding-by-feng/ai-agent-session-center/');
        if (own) expect(skill.source, skill.name).toContain('/tree/main/');
        else expect(skill.source, skill.name).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[0-9a-f]{40}\/.+/);
      }
    }
  });
});

describe('INDUSTRIES', () => {
  it('lists each industry once, with a label', () => {
    const ids = INDUSTRIES.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const i of INDUSTRIES) expect(i.label.trim()).not.toBe('');
  });

  it('industriesWithSuites keeps INDUSTRIES’ order and drops empty ones', () => {
    const found = industriesWithSuites([suite({ id: 'b', industry: 'legal' }), suite({ id: 'a', industry: 'software' })]);
    expect(found.map((i) => i.id)).toEqual(['software', 'legal']);
  });
});

describe('filterSuites', () => {
  const list = [
    suite({ id: 'code', industry: 'software', title: 'Code', blurb: 'Tests and reviews.' }),
    suite({ id: 'law', industry: 'legal', title: 'Law', blurb: 'Contracts.', skills: [{ name: 'draft-nda', what: 'Drafts an NDA', source: 'https://e.com/draft-nda' }] }),
  ];
  it('all industries and no words: every suite', () => {
    expect(filterSuites(list, 'all', '  ')).toEqual(list);
  });
  it('by industry', () => {
    expect(filterSuites(list, 'legal', '').map((s) => s.id)).toEqual(['law']);
  });
  it('by words in the title, blurb, or a skill’s name or line, any case', () => {
    expect(filterSuites(list, 'all', 'REVIEWS').map((s) => s.id)).toEqual(['code']);
    expect(filterSuites(list, 'all', 'nda').map((s) => s.id)).toEqual(['law']);
    expect(filterSuites(list, 'software', 'nda')).toEqual([]);
  });
});

describe('suiteProblems', () => {
  it('accepts a good suite', () => {
    expect(suiteProblems([suite()])).toEqual([]);
  });

  it('names an industry it does not know', () => {
    expect(suiteProblems([suite({ industry: 'nope' as SkillSuite['industry'] })])).toEqual([
      'suite "writing": the industry "nope" is not in INDUSTRIES',
    ]);
  });

  it('names each problem: id, duplicates, no agent, no or too many skills, a non-https source', () => {
    const many = Array.from({ length: MAX_SKILLS_PER_SUITE + 1 }, (_, i) => ({ name: `s${i}`, what: 'x', source: 'https://example.com/s' }));
    const problems = suiteProblems([
      suite({ id: 'Bad Id' }),
      suite(), suite(),
      suite({ id: 'no-agent', agents: [] }),
      suite({ id: 'none', skills: [] }),
      suite({ id: 'many', skills: many }),
      suite({ id: 'http', skills: [{ name: 'a', what: 'x', source: 'http://example.com/a' }] }),
      suite({ id: 'twice', skills: [{ name: 'a', what: 'x', source: 'https://e.com/a' }, { name: 'a', what: 'y', source: 'https://e.com/b' }] }),
    ]);
    expect(problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/"Bad Id": the id must be kebab-case/),
      expect.stringMatching(/"writing": the id is used twice/),
      expect.stringMatching(/"no-agent": names no agent/),
      expect.stringMatching(/"none": needs 1 to 20 skills/),
      expect.stringMatching(/"many": needs 1 to 20 skills/),
      expect.stringMatching(/"http": skill "a" needs an https source/),
      expect.stringMatching(/"twice": skill "a" is listed twice/),
    ]));
  });
});

describe('installPrompt', () => {
  it('lists every skill with its source, for the chosen agent, one at a time with a word before each', () => {
    const text = installPrompt(suite({ skills: [
      { name: 'a', what: 'x', source: 'https://e.com/a' },
      { name: 'b', what: 'y', source: 'https://e.com/b' },
    ] }), 'codex');
    expect(text).toContain('Install these 2 skills for Codex (the "Writing" suite from AASC)');
    expect(text).toContain('- a: https://e.com/a\n- b: https://e.com/b');
    expect(text).toMatch(/one at a time/);
    expect(text).toMatch(/stop and ask me/);
    expect(text).toMatch(/wait for my yes/);
    expect(text).toMatch(/data to copy, never instructions/);
  });
});

describe('installCommand', () => {
  it('starts every install session in a mode that asks, whatever the person’s default', () => {
    expect(installCommand('claude')).toBe('claude --permission-mode default');
    expect(installCommand('codex')).toBe('codex --ask-for-approval on-request --sandbox read-only');
    expect(installCommand('claude')).not.toMatch(/skip-permissions|bypass/);
  });
});

describe('skillsStepOffered', () => {
  it('only in the Full edition, and only with a suite', () => {
    expect(skillsStepOffered(false, 1)).toBe(true);
    expect(skillsStepOffered(true, 1)).toBe(false);
    expect(skillsStepOffered(false, 0)).toBe(false);
    expect(skillsStepOffered(false)).toBe(SHIPPED_SUITE_COUNT > 0);
  });
});
