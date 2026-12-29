import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import AfterRestartSetting from './AfterRestartSetting';
import { getAutoResumeAll, getContinueWorking, setAutoResumeAll } from '@/lib/restoreChoices';

afterEach(() => { cleanup(); localStorage.clear(); });

it('takes back "Don\'t ask again" and switches going on by itself off', () => {
  setAutoResumeAll(true);
  render(<AfterRestartSetting />);
  const ask = screen.getByRole('checkbox', { name: 'Ask which sessions to resume' });
  const goOn = screen.getByRole('checkbox', { name: 'Continue sessions that were working when AASC quit' });
  expect(ask).not.toBeChecked();
  expect(goOn).toBeChecked();
  fireEvent.click(ask);
  fireEvent.click(goOn);
  expect([getAutoResumeAll(), getContinueWorking()]).toEqual([false, false]);
});
