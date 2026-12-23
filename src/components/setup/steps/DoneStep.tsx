import { useState } from 'react'
import type { StepProps } from '../SetupWizard'
import { IS_LITE } from '@/lib/edition'
import { skillsStepOffered } from '@/lib/skillSuites'
import styles from '@/styles/modules/SetupWizard.module.css'

// Dec 23 2026: the wizard runs before AASC's server, so it cannot start an install session itself; it points at the
// Getting started card, whose first step (Skills) can. Full only, like that step.
const SKILLS = skillsStepOffered(IS_LITE)

export default function DoneStep({ config }: StepProps) {
  const [launching, setLaunching] = useState(false)

  const handleLaunch = async () => {
    if (!window.electronAPI) return
    setLaunching(true)
    try {
      await window.electronAPI.completeSetup()
    } catch {
      setLaunching(false)
    }
  }

  const handleOpenBrowser = () => {
    if (window.electronAPI) {
      window.electronAPI.openInBrowser()
    }
  }

  const cliLabels = config.enabledClis.join(', ')

  return (
    <div className={styles.stepContainer}>
      <div className={styles.successIcon}>{'\u2713'}</div>
      <h2 className={styles.successHeading}>Setup Complete!</h2>

      <div className={styles.summaryTable}>
        <div className={styles.summaryRow}>
          <span className={styles.summaryLabel}>Port</span>
          <span className={styles.summaryValue}>{config.port}</span>
        </div>
        <div className={styles.summaryRow}>
          <span className={styles.summaryLabel}>CLIs</span>
          <span className={styles.summaryValue}>{cliLabels}</span>
        </div>
        <div className={styles.summaryRow}>
          <span className={styles.summaryLabel}>Hook Density</span>
          <span className={styles.summaryValue}>{config.hookDensity}</span>
        </div>
      </div>

      <button
        className={styles.launchBtn}
        onClick={handleLaunch}
        disabled={launching || !window.electronAPI}
      >
        {launching ? 'Launching...' : 'Launch Dashboard'}
      </button>

      <div>
        <button className={styles.browserLink} onClick={handleOpenBrowser}>
          Open in browser instead
        </button>
      </div>

      {SKILLS && (
        <p className={styles.nextHint}>Next: add skills for your work from Getting started on the LIVE page.</p>
      )}
    </div>
  )
}
