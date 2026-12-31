// Distribution metadata for the third-party KaraFun full-mode lyric face.
// OldSans Black is NOT bundled with this project and never enters builds,
// installers, release archives or fixtures: the renderer fetches it at runtime
// from the publisher's CDN and verifies every download against the pinned hash
// below, so a swapped file cannot silently change the lyric layout. The pinned
// woff cut is the one the lyric calibration was made against.
export const OLD_SANS_BLACK_URL = 'https://fonts.cdnfonts.com/s/21733/OldSansBlack.woff';
export const OLD_SANS_BLACK_SHA256 = 'd851f8ee81660cdbbf877655f6d902e7c1189b71062d2ceb9632e7ac66d45a4c';
export const OLD_SANS_BLACK_CACHE_NAME = 'old-sans-black.woff';
