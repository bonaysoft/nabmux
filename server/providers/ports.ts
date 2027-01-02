import type { SignedIn } from '../cookies'

export type MusicDownloadQuality = 'standard' | 'exhigh' | 'lossless' | 'hires'
export type MusicAvailabilityReason =
  | 'membership_required'
  | 'purchase_required'
  | 'trial_only'
  | 'region_restricted'
  | 'removed_or_unlicensed'
  | 'authentication_required'
  | 'risk_control'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'provider_error'
  | 'malformed_response'

export interface SearchTrack {
  qualities?: MusicDownloadQuality[]
  verified?: ResolvedMusicResource
  id: string
  title: string
  artists: string[]
  album?: string
  durationMs?: number
  coverUrl?: string | null
  release?: {
    title: string
    artists: string[]
    releaseDate: string | null
    discNumber: number | null
    trackNumber: number | null
    coverUrl: string | null
  } | null
}

export type MusicAvailabilityProviderDetails = Record<string, string | number | boolean | null>

export interface ConnectedMusicAccount {
  externalAccountId: string
  displayName: string
  avatarUrl: string | null
}

export interface MusicPlatformSession {
  account(): Promise<ConnectedMusicAccount | null>
  resolve(input: {
    trackId: string
    quality: MusicDownloadQuality
    durationMs?: number | null
    title?: string
    artists?: string[]
    album?: string
    verified?: ResolvedMusicResource
  }): Promise<ResolvedMusicResource>
}

export type BrowserSignIn = { signIn: string; fromCookies(read: SignedIn): unknown | null }
export interface MusicPlatform {
  id: string
  browser?: BrowserSignIn
  directMediaHost?: string
  open(account: unknown | null): MusicPlatformSession
}

export interface MusicTrackAvailabilityResult {
  status: 'unavailable' | 'unknown'
  reason: MusicAvailabilityReason
  providerCode: string | null
  providerDetails: MusicAvailabilityProviderDetails
}

export interface ResolvedMusicResource {
  url: string
  headers: Record<string, string>
  quality: MusicDownloadQuality
  extension: string
  contentType: string | null
  contentLength: number | null
}

export class MusicResourceUnavailableError extends Error {
  constructor(
    message: string,
    public readonly availability: MusicTrackAvailabilityResult = {
      status: 'unavailable',
      reason: 'provider_unavailable',
      providerCode: null,
      providerDetails: {},
    },
  ) {
    super(message)
    this.name = 'MusicResourceUnavailableError'
  }
}
