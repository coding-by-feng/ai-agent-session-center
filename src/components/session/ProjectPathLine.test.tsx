// Dec 3 2026: the project line under the session title shows its full path on hover/focus, and in place on a click.
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import ProjectPathLine from './ProjectPathLine';

const PATH = '/Users/someone/Documents/claude/exmouth';

afterEach(cleanup);

const button = () => screen.getByRole('button', { name: /^Project folder/ });

describe('ProjectPathLine', () => {
  it('shows the folder name until clicked', () => {
    render(<ProjectPathLine name="exmouth" path={PATH} />);
    expect(button()).toHaveTextContent(/^exmouth$/);
    expect(button()).toHaveAttribute('aria-expanded', 'false');
    expect(button()).toHaveAccessibleName('Project folder exmouth: show the full path');
  });

  it('shows the full path in a tooltip on focus', async () => {
    render(<ProjectPathLine name="exmouth" path={PATH} />);
    act(() => button().focus());
    const tip = await screen.findByRole('tooltip', {}, { timeout: 3000 });
    expect(tip).toHaveTextContent(PATH);
    expect(tip).toHaveTextContent('Click to show the full path here');
  });

  it('a click shows the full path in place, and a second click the name again', () => {
    render(<ProjectPathLine name="exmouth" path={PATH} />);
    fireEvent.click(button());
    expect(button()).toHaveTextContent(PATH);
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    expect(button()).toHaveAccessibleName(`Project folder ${PATH}: show the folder name only`);
    fireEvent.click(button());
    expect(button()).toHaveTextContent(/^exmouth$/);
    expect(button()).toHaveAttribute('aria-expanded', 'false');
  });

  it('once shown, the tooltip offers the name instead of repeating the path', async () => {
    render(<ProjectPathLine name="exmouth" path={PATH} />);
    fireEvent.click(button());
    act(() => button().focus());
    const tip = await screen.findByRole('tooltip', {}, { timeout: 3000 });
    expect(tip).toHaveTextContent('Show the folder name only');
    expect(tip).not.toHaveTextContent(PATH);
  });

  it('the path may wrap after each separator and nowhere inside a folder name', () => {
    render(<ProjectPathLine name="exmouth" path={PATH} />);
    fireEvent.click(button());
    // "/", "Users/", "someone/", "Documents/", "claude/", "exmouth": a break after each of the first five.
    expect(button().querySelectorAll('wbr')).toHaveLength(5);
  });

  it('a Windows path wraps after its backslashes', () => {
    render(<ProjectPathLine name="app" path={'C:\\Users\\someone\\app'} />);
    fireEvent.click(button());
    expect(button()).toHaveTextContent('C:\\Users\\someone\\app');
    expect(button().querySelectorAll('wbr')).toHaveLength(3);
  });
});
