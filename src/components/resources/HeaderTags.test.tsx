// A skill's tags in its detail header (Dec 2 2026): add, remove, suggestions, the cap, nothing for other types.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import HeaderTags from './HeaderTags';
import { useSkillNotesStore } from '@/stores/skillNotesStore';
import { MAX_TAGS } from '@/lib/skillNotes';

const skill = { agent: 'claude', type: 'skill', name: 'update-feature-docs', origin: 'user' } as const;
const addTag = vi.fn();
const removeTag = vi.fn();

beforeEach(() => {
  addTag.mockClear();
  removeTag.mockClear();
  useSkillNotesStore.setState({
    ready: true, addTag, removeTag,
    notes: {
      'claude:update-feature-docs': { fav: false, tags: ['docs'], abbr: null },
      'claude:other': { fav: false, tags: ['aasc', 'docs'], abbr: null },
    },
  } as never);
});

describe('HeaderTags', () => {
  it('shows the skill’s tags, and ✕ removes one', () => {
    render(<HeaderTags resource={skill as never} />);
    expect(screen.getByText('#docs')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag docs' }));
    expect(removeTag).toHaveBeenCalledWith('claude:update-feature-docs', 'docs');
  });

  it('＋ Tag opens a field that adds on Enter and suggests tags used elsewhere', () => {
    const { container } = render(<HeaderTags resource={skill as never} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ Tag' }));
    const input = screen.getByRole('combobox', { name: 'Add a tag' });
    expect(document.activeElement).toBe(input);
    expect([...container.querySelectorAll('datalist option')].map((o) => o.getAttribute('value'))).toEqual(['aasc']);
    fireEvent.change(input, { target: { value: 'release' } });
    fireEvent.submit(input.closest('form')!);
    expect(addTag).toHaveBeenCalledWith('claude:update-feature-docs', 'release');
  });

  it('Escape closes the field without adding', () => {
    render(<HeaderTags resource={skill as never} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ Tag' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Add a tag' }), { key: 'Escape' });
    expect(screen.queryByRole('combobox', { name: 'Add a tag' })).toBeNull();
    expect(addTag).not.toHaveBeenCalled();
  });

  it(`offers ＋ Tag on a skill with no tags, and turns it off at ${MAX_TAGS}`, () => {
    useSkillNotesStore.setState({ notes: {} } as never);
    const { rerender } = render(<HeaderTags resource={skill as never} />);
    expect(screen.getByRole('button', { name: '＋ Tag' })).toHaveProperty('disabled', false);
    const full = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
    useSkillNotesStore.setState({ notes: { 'claude:update-feature-docs': { fav: false, tags: full, abbr: null } } } as never);
    rerender(<HeaderTags resource={skill as never} />);
    expect(screen.getByRole('button', { name: '＋ Tag' })).toHaveProperty('disabled', true);
  });

  it('draws nothing for a resource that cannot carry notes', () => {
    const { container } = render(<HeaderTags resource={{ ...skill, type: 'rule' } as never} />);
    expect(container.innerHTML).toBe('');
  });
});
