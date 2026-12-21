import { origins } from './hosts'
import { type Catalogue, clean, endpoint, field, json, page, rows, song } from './request'

export const openMusic: Catalogue[] = [
  {
    id: 'audius',
    homepage: 'https://audius.co/',
    name: 'Audius',
    ...origins.audius,
    async search(q) {
      const data = await json(endpoint(this.host, '/v1/tracks/search', { query: q, limit: '30' }))
      return rows(data, 'data').map((t) =>
        song(
          t.id,
          t.title,
          field(t, 'user.name'),
          undefined,
          t.duration,
          t.is_downloadable === true && t.is_download_gated === false && !t.download_conditions
            ? endpoint(this.host, `/v1/tracks/${encodeURIComponent(clean(t.id))}/download`)
            : undefined,
        ),
      )
    },
  },
  {
    id: 'jamendo',
    homepage: 'https://www.jamendo.com/',
    name: 'Jamendo',
    ...origins.jamendo,
    credentials: ['clientId'],
    async search(q, { clientId }) {
      const data = await json(
        endpoint(this.host, '/v3.0/tracks/', {
          search: q,
          client_id: clientId,
          format: 'json',
          limit: '30',
          audiodlformat: 'mp32',
        }),
      )
      return rows(data, 'results').map((t) =>
        song(
          t.id,
          t.name,
          t.artist_name,
          t.album_name,
          t.duration,
          t.audiodownload_allowed === true ? clean(t.audiodownload) : undefined,
        ),
      )
    },
  },
  {
    id: 'ccmixter',
    homepage: 'https://ccmixter.org/',
    name: 'ccMixter',
    ...origins.ccmixter,
    fileHeaders: () => ({ Referer: 'https://ccmixter.org/' }),
    async search(q) {
      const results = rows(
        await json(endpoint(this.host, '/api/query', { f: 'json', t: 'search_uploads', search: q, limit: '20' })),
      )
      if (!results.length) return []
      const ids = results.map((t) => clean(t.upload_id))
      const info = rows(
        await json(endpoint(this.host, '/api/query', { f: 'json', dataview: 'info', ids: ids.join(',') })),
      )
      const index = new Map(info.map((t) => [clean(t.upload_id), t]))
      return ids.flatMap((id) => {
        const t = index.get(id)
        if (!t) return []
        const f = rows(t.files).find(
          (f) => field(f, 'file_format_info.media-type') === 'audio' && f.file_is_remote === 0,
        )
        const duration = clean(field(f, 'file_format_info.ps'))
          .split(':')
          .reduce((a, b) => a * 60 + Number(b), 0)
        return [
          song(
            id,
            t.upload_name,
            t.user_real_name,
            undefined,
            duration,
            t.license_url ? clean(f?.download_url) : undefined,
          ),
        ]
      })
    },
  },
  {
    id: 'fma',
    homepage: 'https://freemusicarchive.org/',
    name: 'Free Music Archive',
    ...origins.fma,
    signIn: 'https://freemusicarchive.org/login',
    fileHeaders: ({ cookie }) => ({ cookie }),
    credentials: ['cookie'],
    optional: true,
    async search(q, { cookie }) {
      const html = await page(
        endpoint(this.host, '/search/', { quicksearch: q, pageSize: '20', page: '1' }),
        cookie ? { cookie } : {},
      )
      if (cookie && !html.includes('/logout')) throw new Error('Sign-in required')
      if (!html.includes('data-track-info') && !html.includes('No results')) throw new Error('Invalid archive page')
      return Array.from(html.matchAll(/data-track-info='([^']+)'/g), (m) => {
        const t = JSON.parse(m[1].replaceAll('&#039;', "'").replaceAll('&quot;', '"'))
        return song(t.id, t.title, t.artistName, undefined, undefined, cookie ? clean(t.downloadUrl) : undefined)
      })
    },
  },
  {
    id: 'wikimediacommons',
    homepage: 'https://commons.wikimedia.org/',
    name: 'Wikimedia Commons',
    ...origins.wikimediacommons,
    async search(q) {
      const data = await json(
        endpoint(this.host, '/w/api.php', {
          action: 'query',
          format: 'json',
          formatversion: '2',
          generator: 'search',
          gsrsearch: `intitle:${q} filetype:audio`,
          gsrnamespace: '6',
          gsrlimit: '5',
          prop: 'imageinfo',
          iiprop: 'url|mime|size|extmetadata',
          iiextmetadatafilter: 'Artist|LicenseShortName',
        }),
      )
      if (field(data, 'batchcomplete') && !field(data, 'query')) return []
      return rows(data, 'query.pages')
        .sort((a, b) => Number(a.index) - Number(b.index))
        .map((t) => {
          const info = field(t, 'imageinfo.0')
          return song(
            t.pageid,
            clean(t.title).replace(/^File:/, ''),
            field(info, 'extmetadata.Artist.value'),
            undefined,
            field(info, 'duration'),
            field(info, 'extmetadata.LicenseShortName.value') && clean(field(info, 'mime')).startsWith('audio/')
              ? clean(field(info, 'url'))
              : undefined,
          )
        })
    },
  },
  {
    id: 'opengameart',
    homepage: 'https://opengameart.org/',
    name: 'OpenGameArt',
    ...origins.opengameart,
    async search(q) {
      const html = await page(endpoint(this.host, '/art-search-advanced', { keys: q, 'field_art_type_tid[0]': '12' }))
      if (!html.includes('art-preview-title') && !html.includes('view-empty')) throw new Error('Invalid music page')
      const hits = Array.from(html.matchAll(/class="art-preview-title"><a href="(\/content\/[^"]+)">([^<]+)<\/a>/g))
      return Promise.all(
        hits.slice(0, 5).map(async ([, path, title]) => {
          const detail = await page(endpoint(this.host, path))
          const files = detail.split('field-name-field-art-files ')[1]?.split('class="field field-name-')[0]
          const file = files?.match(
            /href="(https:\/\/opengameart\.org\/sites\/default\/files\/[^"/]+\.(?:mp3|ogg|flac|wav))"/i,
          )?.[1]
          const author = detail
            .split('field-name-author-submitter')[1]
            ?.split('field-name-post-date')[0]
            .match(/<a [^>]*>([^<]+)</)?.[1]
          return song(path.slice(9), title, author, undefined, undefined, file)
        }),
      )
    },
  },
  {
    id: 'soundcloud',
    homepage: 'https://soundcloud.com/',
    name: 'SoundCloud',
    ...origins.soundcloud,
    fileHeaders: ({ token }) => ({ Authorization: `OAuth ${token}` }),
    credentials: ['token'],
    async search(q, { token }) {
      const data = await json(endpoint(this.host, '/tracks', { q, limit: '30' }), { Authorization: `OAuth ${token}` })
      return rows(data).map((t) =>
        song(
          t.id,
          t.title,
          field(t, 'user.username'),
          undefined,
          Number(t.duration) / 1000,
          t.downloadable === true && t.access === 'playable'
            ? endpoint(this.host, `/tracks/${encodeURIComponent(clean(t.id))}/download`)
            : undefined,
        ),
      )
    },
  },
]
