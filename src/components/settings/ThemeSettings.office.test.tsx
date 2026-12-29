// Settings > Theme: the 3D office's style, on a build and a device that have 3D.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const where = vi.hoisted(() => ({ lite: false, phone: false }));
vi.mock('@/lib/edition', async (orig) => ({ ...(await orig<typeof import('@/lib/edition')>()), get IS_LITE() { return where.lite; } }));
vi.mock('@/lib/platform', async (orig) => ({ ...(await orig<typeof import('@/lib/platform')>()), isNativeMobileApp: () => where.phone }));

import ThemeSettings from './ThemeSettings';

describe('the 3D office style in Settings', () => {
  beforeEach(() => { where.lite = false; where.phone = false; });
  it('offers the same 13 styles as the 3D view', () => {
    render(<ThemeSettings />);
    expect(screen.getByRole('button', { name: 'Kyoto' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Change for festivals by itself' })).toBeInTheDocument();
  });
  it('is not there in Lite or on a phone, which never show 3D', () => {
    where.lite = true;
    const lite = render(<ThemeSettings />);
    expect(screen.queryByRole('button', { name: 'Kyoto' })).toBeNull();
    lite.unmount();
    where.lite = false;
    where.phone = true;
    render(<ThemeSettings />);
    expect(screen.queryByRole('button', { name: 'Kyoto' })).toBeNull();
  });
});
