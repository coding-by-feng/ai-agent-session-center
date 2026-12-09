// Skill suites (Dec 8 2026): the shipped list stays valid, and the install prompt names every skill and the rules.
import { describe, expect, it } from 'vitest';
import { installPrompt, MAX_SKILLS_PER_SUITE, SKILL_SUITES, skillsStepOffered, suiteProblems, type SkillSuite } from './skillSuites';

const suite = (over: Partial<SkillSuite> = {}): SkillSuite => ({
  id: 'writing',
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
});

describe('suiteProblems', () => {
  it('accepts a good suite', () => {
    expect(suiteProblems([suite()])).toEqual([]);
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
  });
});

describe('skillsStepOffered', () => {
  it('only in the Full edition, and only with a suite', () => {
    expect(skillsStepOffered(false, [suite()])).toBe(true);
    expect(skillsStepOffered(true, [suite()])).toBe(false);
    expect(skillsStepOffered(false, [])).toBe(false);
  });
});
