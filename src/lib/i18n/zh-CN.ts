/**
 * zh-CN.ts — Simplified Chinese. Loaded lazily: only a device that picks it (or whose system
 * language is Chinese) downloads this chunk. Keys come from en.ts; a missing one reads in English.
 */
import type { Messages } from './en';
import { officeZhCN } from './office.zh-CN';
import { userCenterZhCN } from './userCenter.zh-CN';

const zhCN = {
  ...userCenterZhCN,
  ...officeZhCN,
  'nav.live': '实时',
  'nav.agenda': '日程',
  'nav.history': '历史',
  'nav.prompts': '提示词',
  'nav.queue': '队列',
  'nav.review': '回顾',
  'nav.resources': '资源',
  'nav.openTasks.one': '{count} 个未完成任务',
  'nav.openTasks': '{count} 个未完成任务',

  'header.exportWorkspace': '导出工作区',
  'header.exportWorkspaceMenu': '导出工作区',
  'header.saveJson': '保存为 JSON 文件',
  'header.saveConfig': '保存到 AASC 配置',
  'header.importWorkspace': '导入工作区',
  'header.importWorkspaceMenu': '导入工作区',
  'header.loadJson': '从 JSON 文件加载',
  'header.loadConfig': '从 AASC 配置加载',
  'header.shortcuts': '键盘快捷键',
  'header.shortcutsHint': '键盘快捷键 (?)',
  'header.quit': '退出',
  'header.quitApp': '退出应用',
  'center.sharing': '远程设备只能看到已共享的会话。多台设备可以在同一个共享会话中输入。',
  'center.active.one': '最后在 {count} 个会话中输入',
  'center.active': '最后在 {count} 个会话中输入',
  'center.joined': '{time}加入',
  'center.thisDevice': '本设备',
  'center.now': '刚刚',
  'center.minutes': '{count} 分钟前',
  'center.hours': '{count} 小时前',
  'header.settings': '设置',
  'header.settingsAccount': '设置与账户',
  'titlebar.saveQuit': '保存并退出',

  'ui.close': '关闭',

  'settings.title': '设置',
  'settings.saved': '已保存',
  'settings.search.placeholder': '搜索设置',
  'settings.search.none': '没有匹配的设置',
  'settings.search.count': '找到 {count} 项',
  'settings.tab.appearance': '外观',
  'settings.tab.sound': '声音',
  'settings.tab.hooks': '钩子',
  'settings.tab.central': '中控',
  'settings.tab.translation': '翻译',
  'settings.tab.shortcuts': '快捷键',
  'settings.tab.advanced': '高级',
  'settings.tab.account': '账户',
  'settings.language': '语言',
  'settings.language.system': '跟随系统（{name}）',
  'settings.language.hint': '菜单、按钮和设置。智能体回复、提示词和终端保持原文。',

  'popup.startsFresh': '会打开一个新的 {agent} 会话，不带当前对话。',

  'startMode.approvesItself': '自行批准操作，需要完全控制权限',

  'phone.tab.sessions': '会话',
  'phone.tab.inbox': '收件箱',
  'phone.tab.queue': '队列',
  'phone.tab.more': '更多',
  'phone.tab.waiting': '{count} 个等你处理',
  'phone.settings.settings': '设置',
  'phone.settings.appearance': '外观',
  'phone.settings.accounts': '账户',
  'phone.settings.notifications': '通知',
  'phone.settings.translation': '翻译',
  'phone.settings.advanced': '高级',
  'phone.settings.selected': '已选',
} satisfies Messages;

export default zhCN;
