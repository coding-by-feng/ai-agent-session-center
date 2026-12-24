import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ResourceSummary } from '@/types/resources';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/lib/phoneSuggestions', () => ({ fetchPhoneSkillNotes: read, resetPhoneSkillNotesCache: vi.fn() }));
import PhoneSkillNotes from './PhoneSkillNotes';

const skill = { id: 'x', name: 'tdd', agent: 'claude', kind: 'skill' } as unknown as ResourceSummary;
const fetchMock = vi.fn();
const sent = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body as string) as { set: unknown; seen: unknown };
const answer = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  read.mockResolvedValue({ 'claude:tdd': { fav: true, tags: ['test'], abbr: 'td' } });
});

it('sends only what changed, with what it saw', async () => {
  const user = userEvent.setup();
  render(<PhoneSkillNotes resource={skill} />);
  await user.type(await screen.findByRole('textbox', { name: 'Tags' }), ' daily');
  answer(200, { applied: true });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved on your Mac.')).toBeInTheDocument();
  expect(sent()).toEqual({ agent: 'claude', name: 'tdd', set: { tags: ['test', 'daily'] }, seen: { tags: ['test'], abbr: 'td' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('says why the Mac refused', async () => {
  const user = userEvent.setup();
  render(<PhoneSkillNotes resource={skill} />);
  await user.click(await screen.findByRole('checkbox', { name: 'Favourite' }));
  answer(409, { error: 'changed' });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This note is different on your Mac. Change it there.');
});
