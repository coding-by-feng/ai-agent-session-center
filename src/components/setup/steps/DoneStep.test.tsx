// DoneStep (Dec 23 2026): the wizard's last screen points a new install at the skill suites. The wizard runs before
// AASC's server, so it cannot start an install session itself: the LIVE page's Getting started card does.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import DoneStep from './DoneStep'
import type { SetupConfig } from '@/types/electron'

const config: SetupConfig = {
  port: 3333,
  enabledClis: ['claude'],
  hookDensity: 'medium',
  debug: false,
  sessionHistoryHours: 24,
}

describe('DoneStep', () => {
  it('says where to add skills for your work next, in one line', () => {
    render(<DoneStep config={config} setConfig={vi.fn()} onNext={vi.fn()} />)
    expect(screen.getByText('Next: add skills for your work from Getting started on the LIVE page.')).toBeInTheDocument()
  })
})
