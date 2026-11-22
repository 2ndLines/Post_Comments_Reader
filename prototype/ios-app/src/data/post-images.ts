import type { PostImage } from '../types/contracts';

type ImageMotif = 'bars' | 'wave' | 'grid' | 'device';

function renderMotifSvg(motif: ImageMotif): string {
  switch (motif) {
    case 'bars':
      return [
        '<rect x="72" y="88" width="110" height="184" rx="18" fill="white" fill-opacity="0.22"/>',
        '<rect x="206" y="136" width="110" height="136" rx="18" fill="white" fill-opacity="0.34"/>',
        '<rect x="340" y="64" width="110" height="208" rx="18" fill="white" fill-opacity="0.46"/>',
        '<rect x="474" y="168" width="94" height="104" rx="18" fill="white" fill-opacity="0.28"/>'
      ].join('');
    case 'wave':
      return [
        '<path d="M48 220 C140 110 220 270 320 164 C410 70 500 220 592 128" fill="none" stroke="white" stroke-width="14" stroke-linecap="round" stroke-opacity="0.52"/>',
        '<path d="M48 262 C156 172 248 302 344 210 C432 128 514 252 592 184" fill="none" stroke="white" stroke-width="8" stroke-linecap="round" stroke-opacity="0.30"/>',
        '<circle cx="320" cy="164" r="14" fill="white" fill-opacity="0.82"/>'
      ].join('');
    case 'grid':
      return [
        '<rect x="64" y="56" width="244" height="114" rx="20" fill="white" fill-opacity="0.28"/>',
        '<rect x="332" y="56" width="244" height="114" rx="20" fill="white" fill-opacity="0.18"/>',
        '<rect x="64" y="190" width="164" height="114" rx="20" fill="white" fill-opacity="0.20"/>',
        '<rect x="252" y="190" width="324" height="114" rx="20" fill="white" fill-opacity="0.38"/>'
      ].join('');
    case 'device':
      return [
        '<rect x="196" y="42" width="248" height="276" rx="34" fill="white" fill-opacity="0.22" stroke="white" stroke-opacity="0.48" stroke-width="4"/>',
        '<rect x="224" y="88" width="192" height="58" rx="16" fill="white" fill-opacity="0.38"/>',
        '<rect x="224" y="164" width="128" height="22" rx="11" fill="white" fill-opacity="0.32"/>',
        '<rect x="224" y="202" width="164" height="22" rx="11" fill="white" fill-opacity="0.24"/>',
        '<circle cx="320" cy="268" r="22" fill="white" fill-opacity="0.64"/>'
      ].join('');
  }
}

export function makePostImage(
  imageId: string,
  alt: string,
  from: string,
  to: string,
  motif: ImageMotif
): PostImage {
  const safeId = imageId.replace(/[^a-zA-Z0-9_-]/g, '');
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">',
    '<defs>',
    `<linearGradient id="g-${safeId}" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="${from}"/>`,
    `<stop offset="100%" stop-color="${to}"/>`,
    '</linearGradient>',
    '</defs>',
    `<rect width="640" height="360" rx="24" fill="url(#g-${safeId})"/>`,
    '<circle cx="520" cy="68" r="96" fill="white" fill-opacity="0.10"/>',
    '<circle cx="110" cy="304" r="112" fill="black" fill-opacity="0.10"/>',
    renderMotifSvg(motif),
    '</svg>'
  ].join('');
  return {
    imageId,
    alt,
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  };
}
