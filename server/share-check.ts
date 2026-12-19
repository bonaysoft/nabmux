import { z } from 'zod'
import { privateTrackerFetch } from './network'
import { count, expires, largestVideo, name, type ShareDetails, summarize, videoName } from './share-details'
import { mobileListing } from './share-mobile'
import { pikpakListing } from './share-pikpak'
import { tianyiListing } from './share-tianyi'
import { xunleiListing } from './share-xunlei'
import type { TelegramResult } from './telegram'

export type Share = Extract<TelegramResult, { delivery: 'cloudshare' }>
const token = z.string().trim().min(1)
const id = z.union([token, z.number().positive()])
const ok = z.literal(0)
const entries = (field: string) => z.array(z.looseObject({ [field]: id })).nonempty()
const quark = z.object({ status: z.literal(200), code: ok })
const expiry = z
  .number()
  .refine((value) => value === 0 || value > Date.now())
  .optional()
const active = z.union([z.literal(0), z.literal(1)]).optional()

async function request(
  url: string,
  signal: AbortSignal,
  referer: string,
  body?: string,
  headers: Record<string, string> = {},
) {
  const response = await privateTrackerFetch(new URL(url).origin, url, {
    method: body ? 'POST' : 'GET',
    signal,
    body,
    credentials: 'omit',
    headers: {
      accept: 'application/json',
      referer,
      origin: new URL(referer).origin,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
  })
  if (response.status !== 200) {
    await response.body?.cancel()
    return null
  }
  return response.json()
}

async function listing(share: Share, signal: AbortSignal): Promise<ShareDetails | false> {
  const code = share.id.split(':')[1]
  const pwd = share.passcode ?? ''
  switch (share.provider) {
    case 'mobile':
      return mobileListing(code, pwd, signal)
    case 'tianyi':
      return tianyiListing(code, pwd, signal)
    case 'pikpak':
      return pikpakListing(code, pwd, signal)
    case 'xunlei': {
      const files = await xunleiListing(code, pwd, signal)
      const result = z
        .looseObject({
          share_status: z.literal('OK'),
          share_id: z.literal(code).optional(),
          error_code: ok.optional(),
          error: z.literal('').optional(),
          files: entries('id'),
        })
        .parse(files)
      if (count(result.expiration_left_seconds) === 0 || count(result.file_num) === 0) return false
      return summarize(
        result.files.map((f) => ({
          name: f.name,
          folder: f.kind === 'drive#folder' ? true : f.kind === 'drive#file' ? false : undefined,
          size: f.size,
        })),
        result.next_page_token ? undefined : result.file_num,
        {
          shareName: name(result.title),
          expiresAt: expires(result.expiration_at),
        },
      )
    }
    case 'guangya': {
      const get = async (action: string, body: object) => {
        const data = await request(
          'https://api.guangyapan.com/userres/v1/get_share_' + action,
          signal,
          'https://www.guangyapan.com/',
          JSON.stringify(body),
        )
        return z.object({ code: ok.optional(), msg: z.literal('success'), data: z.unknown() }).parse(data).data
      }
      const summary = z
        .looseObject({
          shareId: z.literal(code),
          shareStatus: z.literal(1),
          needCode: z.boolean().optional(),
          leftTime: z.number().refine((n) => n === -1 || n > 0),
        })
        .parse(await get('summary', { shareId: code }))
      if (summary.needCode && !pwd) return false
      const { accessToken } = z
        .object({ accessToken: token })
        .parse(await get('access_token', { shareId: code, code: pwd }))
      const files = await get('page_files_list', { accessToken, pageSize: 1, orderBy: 0, sortType: 0 })
      const root = z
        .looseObject({
          list: z
            .array(
              z.looseObject({
                fileId: id,
                auditStatus: z
                  .number()
                  .refine((n) => n !== 3)
                  .optional(),
              }),
            )
            .nonempty(),
        })
        .parse(files)
      return summarize(
        root.list.map((f) => ({
          name: f.fileName,
          folder: f.resType === 2 ? true : f.resType === 1 ? false : undefined,
          size: f.fileSize,
        })),
        root.total,
        {
          shareName: name(summary.title),
          size: count(summary.totalFileSize) || undefined,
          files: count(summary.totalFileNum) || undefined,
        },
      )
    }
    case 'uc':
    case 'quark': {
      const uc = share.provider === 'uc'
      const base = (uc ? 'https://pc-api.uc.cn' : 'https://drive-pc.quark.cn') + '/1/clouddrive/share/sharepage/'
      const ref = uc ? 'https://drive.uc.cn/' : 'https://pan.quark.cn/'
      const pr = uc ? 'UCBrowser' : 'ucpro'
      const result = await request(
        base + 'token?pr=' + pr + '&fr=pc',
        signal,
        ref,
        JSON.stringify({ pwd_id: code, passcode: pwd, support_visit_limit_private_share: true }),
      )
      const { data } = quark.extend({ data: z.looseObject({ stoken: token, expired_at: expiry }) }).parse(result)
      const params = new URLSearchParams({
        pwd_id: code,
        stoken: data.stoken,
        ver: '2',
        pr,
        pdir_fid: '0',
        _size: '50',
        _fetch_share: '1',
      })
      const detail = await request(base + 'detail?' + params, signal, ref)
      const listingPage = quark
        .extend({
          metadata: z.looseObject({}).optional(),
          data: z.object({
            list: entries('fid'),
            is_expire: z.literal(false).optional(),
            share: z
              .looseObject({ status: z.literal(1), expired_at: expiry, partial_violation: z.literal(false).optional() })
              .optional(),
          }),
        })
        .parse(detail)
      const info = listingPage.data.share
      const expiration = info?.expired_at ?? data.expired_at
      const folder = listingPage.data.list.find((f) => (f.dir as unknown) === true)
      let inner: string | undefined
      // [spec: telegram/quality]
      if (folder && !listingPage.data.list.some((f) => (f.dir as unknown) !== true && videoName(f.file_name))) {
        params.set('pdir_fid', String(folder.fid))
        params.delete('_fetch_share')
        inner = await request(base + 'detail?' + params, signal, ref)
          .then((page) =>
            largestVideo(
              quark
                .extend({ data: z.object({ list: entries('fid') }) })
                .parse(page)
                .data.list.map((f) => ({ name: f.file_name, folder: (f.dir as unknown) === true, size: f.size })),
            ),
          )
          .catch(() => undefined)
      }
      return summarize(
        listingPage.data.list.map((f) => ({
          name: f.file_name,
          folder: typeof f.dir === 'boolean' ? f.dir : undefined,
          size: f.size,
        })),
        listingPage.metadata?._total ?? info?.file_num,
        {
          shareName: name(info?.title) ?? name(data.title),
          fileName: inner,
          size: count(info?.size) || undefined,
          files: count(info?.file_only_num) || undefined,
          expiresAt: info?.expired_type === 0 || expiration === 4102416000000 ? undefined : expires(expiration),
        },
      )
    }
    case 'aliyundrive': {
      const base = 'https://api.aliyundrive.com'
      const ref = 'https://www.alipan.com/'
      const result = await request(
        base + '/v2/share_link/get_share_token',
        signal,
        ref,
        JSON.stringify({ share_id: code, share_pwd: pwd }),
      )
      const { share_token } = z.object({ share_token: token, code: z.undefined().optional() }).parse(result)
      const files = await request(
        base + '/adrive/v2/file/list_by_share',
        signal,
        ref,
        JSON.stringify({ share_id: code, parent_file_id: 'root', limit: 1 }),
        { 'x-share-token': share_token },
      )
      const root = z.looseObject({ items: entries('file_id'), code: z.undefined().optional() }).parse(files)
      return summarize(
        root.items.map((f) => ({
          name: f.name,
          folder: f.type === 'folder' ? true : f.type === 'file' ? false : undefined,
          size: f.size,
        })),
        root.next_marker === '' ? root.items.length : undefined,
      )
    }
    case '115': {
      if (!pwd) return false
      const params = new URLSearchParams({ share_code: code, receive_code: pwd, limit: '1', offset: '0', cid: '' })
      const files = await request(
        'https://115cdn.com/webapi/share/snap?' + params,
        signal,
        'https://115cdn.com/s/' + code,
        undefined,
        { 'x-requested-with': 'XMLHttpRequest' },
      )
      const root = z
        .object({
          state: z.literal(true),
          errno: ok.optional(),
          data: z.looseObject({
            share_state: active,
            shareinfo: z.looseObject({ share_state: active, forbid_reason: z.literal('').optional() }).optional(),
            list: z.array(z.union([z.looseObject({ fid: id }), z.looseObject({ cid: id })])).nonempty(),
          }),
        })
        .parse(files).data
      const info = root.shareinfo
      return summarize(
        root.list.map((f) => ({ name: f.n, size: f.s, folder: !f.fid })),
        root.count,
        {
          shareName: name(info?.share_title),
          size: count(info?.file_size) || undefined,
          expiresAt: expires(info?.expire_time),
        },
      )
    }
    case 'baidu': {
      if (!code.startsWith('1')) return false
      const short = code.slice(1)
      const base = 'https://pan.baidu.com/share/'
      const headers: Record<string, string> = {}
      if (pwd) {
        const verified = await request(
          base + 'verify?surl=' + short,
          signal,
          share.url,
          new URLSearchParams({ pwd, vcode: '', vcode_str: '' }).toString(),
          { 'content-type': 'application/x-www-form-urlencoded' },
        )
        const { randsk } = z.object({ errno: ok, randsk: token.regex(/^[\w%+./=-]+$/) }).parse(verified)
        headers.cookie = 'BDCLND=' + randsk
      }
      const files = await request(
        base + 'list?web=1&page=1&num=1&root=1&clienttype=0&shorturl=' + short,
        signal,
        share.url,
        undefined,
        headers,
      )
      const root = z.looseObject({ errno: ok, list: entries('fs_id') }).parse(files)
      return summarize(
        root.list.map((f) => ({
          name: f.server_filename,
          folder: count(f.isdir) === 1 ? true : count(f.isdir) === 0 ? false : undefined,
          size: f.size,
        })),
        root.cur_total,
        { shareName: name(root.title) },
      )
    }
    case '123pan': {
      const params = new URLSearchParams({
        shareKey: code,
        SharePwd: pwd,
        ParentFileId: '0',
        Page: '1',
        limit: '1',
        next: '0',
        orderBy: 'file_id',
        orderDirection: 'desc',
      })
      const files = await request('https://www.123865.com/api/share/get?' + params, signal, share.url)
      const root = z
        .object({
          code: ok,
          data: z.looseObject({
            Expired: z.literal(false),
            IsPaidPreview: z.literal(false).optional(),
            InfoList: entries('FileId'),
          }),
        })
        .parse(files).data
      const complete =
        (root.Next === '' && count(root.Len) === root.InfoList.length) || root.Next === -1 || root.Next === '-1'
      const first = root.InfoList[0]
      return summarize(
        root.InfoList.map((f) => ({
          name: f.FileName,
          folder: f.Type === 1 ? true : f.Type === 0 ? false : undefined,
          size: f.Size,
        })),
        complete ? root.InfoList.length : undefined,
        {
          size: complete && root.InfoList.length === 1 && first.Type === 1 ? count(first.Size) || undefined : undefined,
        },
      )
    }
    default:
      return false
  }
}

export async function confirmed(
  share: Share,
  timeout = 6000,
): Promise<false | (ShareDetails & { verifiedAt: string })> {
  try {
    const details = await listing(share, AbortSignal.timeout(timeout))
    const now = Date.now()
    if (!details || (details.expiresAt && Date.parse(details.expiresAt) <= now)) return false
    return { ...details, verifiedAt: new Date(now).toISOString() }
  } catch {
    return false
  }
}
