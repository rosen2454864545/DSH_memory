/**
 * 星图 / 注入里共用的主题定义。
 * 6 条线索：颜色、显示名、星图簇位置（420×700 的画布）。
 */
export const THEME_NAMES = {
  A: '人格·情感·记忆',
  B: '语音·唱歌',
  C: '网络·服务器',
  D: '手机·App',
  E: 'DSH 插件',
  F: '文件·软件',
}

export const THEME_LABELS = {
  A: '人格·情感\n记忆',
  B: '语音\n唱歌',
  C: '网络\n服务器',
  D: '手机\nApp',
  E: 'DSH 插件',
  F: '文件\n软件',
}

export const THEME_COLORS = {
  A: '#f472b6',
  B: '#a78bfa',
  C: '#38bdf8',
  D: '#fb923c',
  E: '#34d399',
  F: '#fbbf24',
}

/** 给模型挑主题时用的简短说明。 */
export const THEME_PROMPT = [
  'A 人格·情感·记忆（人设、情感、陪伴、记忆系统）',
  'B 语音·唱歌（TTS、朗读、音色、唱歌）',
  'C 网络·服务器（代理、sing-box、服务器、网络）',
  'D 手机·App（手机操作、App、安装、下载）',
  'E DSH 插件（插件开发、设置页、界面/外观）',
  'F 文件·软件（文件整理、软件、源码审查、其它）',
].join('\n')
