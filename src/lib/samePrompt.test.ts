import { describe, it, expect } from 'vitest';
import { namesPhoto, samePrompt } from './samePrompt';

const PHOTO = '/tmp/claude-queue-images/queue-img-1798068338552-vkccoc.jpg';

describe('samePrompt', () => {
  it('sees through what a CLI changes: photos, a wrapped paste, moved line breaks', () => {
    expect(samePrompt('fix the login', 'fix the login')).toBe(true);
    expect(samePrompt('fix the login', `fix the login\n${PHOTO}`)).toBe(true);
    expect(samePrompt('fix the login', `[Image #1] fix the login\n/private${PHOTO}`)).toBe(true);
    expect(samePrompt('one\ntwo  three', '<pasted_content id="6cfb">\none two\nthree\n</pasted_content>')).toBe(true);
  });

  it('is not fooled by another prompt, part of one, or nothing at all', () => {
    expect(samePrompt('fix the login', 'fix the logout')).toBe(false);
    expect(samePrompt('fix the login', 'fix the login and the signup')).toBe(false);
    expect(samePrompt('', '')).toBe(false);
    expect(samePrompt('', PHOTO)).toBe(false);
  });

  it('tells a prompt with a photo from one without', () => {
    expect(namesPhoto(`look\n${PHOTO}`)).toBe(true);
    expect(namesPhoto('[Image #2]')).toBe(true);
    expect(namesPhoto('look at /tmp/other.jpg')).toBe(false);
    // The patterns are global: asking twice must not skip.
    expect(namesPhoto(`look\n${PHOTO}`)).toBe(true);
  });
});
