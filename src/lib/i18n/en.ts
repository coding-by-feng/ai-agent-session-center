/**
 * en.ts — the English UI strings, and the source of truth for every message key.
 *
 * A component asks for `t('nav.live')`; a key that is not here fails `tsc`. Every other
 * language is a lazy chunk that may lack a key (it then reads in English) but may not add one
 * (`i18n.test.ts` checks both directions and that each `{placeholder}` survives translation).
 *
 * Only the app's own words live here. Agent replies, prompts, session titles, terminal text,
 * file names, CLI flags and brand names are shown as they are.
 */
import { popupEn } from './popup.en';
import { officeEn } from './office.en';
import { userCenterEn } from './userCenter.en';

export const en = {
  ...userCenterEn,
  ...officeEn,
  // Top tabs (NavBar)
  'nav.live': 'LIVE',
  'nav.agenda': 'AGENDA',
  'nav.history': 'HISTORY',
  'nav.prompts': 'PROMPTS',
  'nav.queue': 'QUEUE',
  'nav.resources': 'RESOURCES',
  'nav.openTasks.one': '{count} open task',
  'nav.openTasks': '{count} open tasks',

  // Header icon cluster and the macOS title bar
  'header.exportWorkspace': 'Export workspace',
  'header.exportWorkspaceMenu': 'EXPORT WORKSPACE',
  'header.saveJson': 'Save as JSON file',
  'header.saveConfig': 'Save to AASC config',
  'header.importWorkspace': 'Import workspace',
  'header.importWorkspaceMenu': 'IMPORT WORKSPACE',
  'header.loadJson': 'Load from JSON file',
  'header.loadConfig': 'Load from AASC config',
  'header.importReplaceTitle': 'Replace the open sessions?',
  'header.importReplaceBody': 'Sessions open now: {open}. Importing closes them and stops their agents, then opens the saved ones ({saved}).',
  'header.importReplaceCancel': 'Cancel',
  'header.importReplaceConfirm': 'Close them and import',
  'header.importRefused': 'Not imported: sessions are still open here ({open}). Close them first, then import.',
  'header.importEmpty': 'That workspace has no sessions in it.',
  'header.shortcuts': 'Keyboard shortcuts',
  'header.shortcutsHint': 'Keyboard shortcuts (?)',
  'header.quit': 'Quit',
  'header.quitApp': 'Quit application',
  'center.sharing': 'Remote devices see only shared sessions. More than one device can type in a shared session.',
  'center.active.one': 'Last active in {count} session',
  'center.active': 'Last active in {count} sessions',
  'center.joined': 'Joined {time}',
  'center.thisDevice': 'this device',
  'center.now': 'just now',
  'center.minutes': '{count}m ago',
  'center.hours': '{count}h ago',
  'header.settings': 'Settings',
  'header.settingsAccount': 'Settings and account',
  'titlebar.saveQuit': 'Save & Quit',

  // Shared UI kit
  'ui.close': 'Close',

  // Settings (desktop panel)
  'settings.title': 'Settings',
  'settings.saved': 'SAVED',
  'settings.search.placeholder': 'Search settings',
  'settings.search.none': 'No settings match',
  'settings.search.count': '{count} found',
  'settings.tab.appearance': 'APPEARANCE',
  'settings.tab.sound': 'SOUND',
  'settings.tab.hooks': 'HOOKS',
  'settings.tab.central': 'CENTRAL',
  'settings.tab.translation': 'TRANSLATION',
  'settings.tab.shortcuts': 'SHORTCUTS',
  'settings.tab.advanced': 'ADVANCED',
  'settings.tab.account': 'ACCOUNT',
  'settings.language': 'Language',
  'settings.language.system': 'Follow system ({name})',
  'settings.language.hint': 'Menus, buttons and settings. Agent replies, prompts and terminals stay as written.',

  // AI popups
  ...popupEn,

  // Starting a session
  'startMode.approvesItself': 'Approves by itself. Needs Full control',

  // Phone app frame and More → Settings
  'phone.tab.sessions': 'Sessions',
  'phone.tab.inbox': 'Inbox',
  'phone.tab.queue': 'Queue',
  'phone.tab.more': 'More',
  'phone.tab.waiting': '{count} waiting for you',
  'phone.settings.settings': 'Settings',
  'phone.settings.appearance': 'Appearance',
  'phone.settings.accounts': 'Accounts',
  'phone.settings.notifications': 'Notifications',
  'phone.settings.translation': 'Translation',
  'phone.settings.advanced': 'Advanced',
  'phone.settings.selected': 'Selected',
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Partial<Record<MessageKey, string>>;
