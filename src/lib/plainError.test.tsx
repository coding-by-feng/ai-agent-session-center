import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import EmptyState from '@/components/ui/EmptyState';
import { plainError } from './requestJson';

it('the browser’s own words for "no answer" never reach a person', () => {
  render(<EmptyState tone="error" title="Could not load sessions" hint="Failed to fetch" />);
  expect(screen.getByRole('alert').textContent).toBe('Could not load sessionsAASC isn’t answering. Try again in a moment.');
  expect(plainError('TypeError: Load failed', 'x')).toBe('x');
  expect(plainError('Prompts could not be read (HTTP 500)')).toBe('Prompts could not be read (HTTP 500)');
});
