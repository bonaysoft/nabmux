import type { Locale } from './locale'

export const driveNames: Record<Locale, Record<string, string>> = {
  en: {
    quark: 'Quark',
    '115': '115',
    aliyundrive: 'Aliyun Drive',
    baidu: 'Baidu Netdisk',
    '123pan': '123Pan',
    tianyi: 'Tianyi Cloud',
    mobile: 'China Mobile Cloud',
    uc: 'UC Drive',
    xunlei: 'Xunlei',
    pikpak: 'PikPak',
    guangya: 'Guangya',
  },
  zh: {
    quark: '夸克网盘',
    '115': '115 网盘',
    aliyundrive: '阿里云盘',
    baidu: '百度网盘',
    '123pan': '123 云盘',
    tianyi: '天翼云盘',
    mobile: '移动云盘',
    uc: 'UC 网盘',
    xunlei: '迅雷网盘',
    pikpak: 'PikPak',
    guangya: '光鸭云盘',
  },
}
