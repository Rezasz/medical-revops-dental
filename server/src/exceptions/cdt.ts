// Short labels for the CDT procedure codes the mocks use (FD-55): "D2740 crown". Pure; a card, an item title and a
// preview share them. A code not listed reads as itself, so a new code never breaks a title.

const WORDS: Record<string, string> = {
  D0120: 'exam',
  D0140: 'limited exam',
  D0150: 'comprehensive exam',
  D0210: 'full-mouth x-rays',
  D0274: 'bitewing x-rays',
  D0330: 'panoramic x-ray',
  D1110: 'cleaning',
  D1120: "child's cleaning",
  D1206: 'fluoride',
  D1351: 'sealant',
  D2391: 'filling',
  D2393: 'filling',
  D2740: 'crown',
  D2950: 'buildup',
  D3310: 'root canal',
  D3330: 'root canal',
  D4341: 'deep cleaning',
  D4910: 'perio maintenance',
  D5110: 'denture',
  D5213: 'partial denture',
  D6010: 'implant',
  D6058: 'implant crown',
  D6240: 'bridge',
  D6750: 'bridge crown',
  D7140: 'extraction',
  D9310: 'consult',
  D9944: 'night guard',
  D9972: 'whitening',
};

export function cdtLabel(code: string): string {
  return Object.hasOwn(WORDS, code) ? `${code} ${WORDS[code]}` : code;
}
