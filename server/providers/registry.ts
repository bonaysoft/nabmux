import type { Locale } from '../../shared/locale'
import { catalogues } from './catalogues'
import { fivesingMusicPlatform, searchFivesing } from './fivesing'
import { kuwoMusicPlatform } from './kuwo'
import { lxMusicCatalogues } from './lx'
import { searchKuwo } from './kuwo/search'
import { miguMusicPlatform, searchMigu } from './migu'
import { neteaseMusicPlatform, search } from './netease'
import type { MusicPlatform, SearchTrack } from './ports'
import { qianqianMusicPlatform, searchQianqian } from './qianqian'
import { qqMusicPlatform } from './qqmusic'
import { searchQQ } from './qqmusic/search'

function connected(
  platform: MusicPlatform,
  name: string | Record<Locale, string>,
  homepage: string,
  search: (account: unknown, q: string) => Promise<SearchTrack[]>,
  qualities = ['standard', 'exhigh', 'lossless', 'hires'],
) {
  return {
    id: platform.id,
    type: 'music' as const,
    platform,
    name,
    homepage,
    search,
    qualities,
    fields: [],
    importable: !!platform.browser,
    required: false,
    probe: '晴天',
  }
}
export const musicCatalogues = [
  connected(neteaseMusicPlatform, { en: 'NetEase Cloud Music', zh: '网易云音乐' }, 'https://music.163.com/', search),
  connected(qqMusicPlatform, { en: 'QQ Music', zh: 'QQ 音乐' }, 'https://y.qq.com/', searchQQ),
  connected(kuwoMusicPlatform, { en: 'Kuwo Music', zh: '酷我音乐' }, 'https://www.kuwo.cn/', searchKuwo, ['standard']),
  connected(miguMusicPlatform, { en: 'Migu Music', zh: '咪咕音乐' }, 'https://music.migu.cn/', searchMigu, [
    'standard',
  ]),
  connected(qianqianMusicPlatform, { en: 'Qianqian Music', zh: '千千音乐' }, 'https://music.91q.com/', searchQianqian, [
    'standard',
  ]),
  connected(fivesingMusicPlatform, '5sing', 'https://5sing.kugou.com/', searchFivesing, ['standard']),
  ...catalogues,
  ...lxMusicCatalogues,
]
