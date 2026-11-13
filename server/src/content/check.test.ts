// FD-75's content check, pure: FD-27's outbound hits with FD-70's labels plus the featured patient's name, and the
// quotable excerpt of a 5★ review with its fixed attribution. Invented names only.
import { describe, expect, it } from 'vitest';
import { contentHits, quotableExcerpt, quoteBlock } from './check.js';

const ctx = { humanName: 'Sofia', patientNames: ['Marisol', 'Quintero'] };
const AUTHOR = 'Pat Q.';

describe('the content check', () => {
  it("a price, a guarantee and a featured patient's name are hits; general dental words are not", () => {
    const hits = contentHits('Teeth whitening for just $199 this month, and it is fully covered by insurance! Ask MARISOL about her new smile.', ctx);
    expect(hits).toEqual([
      { key: 'amount', label: 'Mentions a price', match: expect.any(String) },
      { key: 'guarantee', label: 'Makes a promise', match: expect.any(String) },
      // The name is never echoed, in any answer.
      { key: 'patient_name', label: 'Names the featured patient', match: '' },
    ]);
    // The last name alone, and a name with an accent folded away, are hits; a longer word that holds the name is not.
    expect(contentHits('Thank you, Quíntero family!', ctx).map((h) => h.key)).toEqual(['patient_name']);
    expect(contentHits('Marisolana is a lovely street name.', ctx)).toEqual([]);

    const general = [
      'Regular cleanings, fluoride and sealants help keep teeth healthy for life.',
      'Our hygienists explain every step of a cleaning, and whitening, implants and Invisalign are offered at our Phoenix office.',
      'Five habits for a brighter smile: brush twice a day, floss, drink water, limit sugary snacks and visit twice a year. #smile #dentist #phoenix',
    ].join('\n');
    expect(contentHits(general, ctx)).toEqual([]);
    // With no featured patient there is no name to look for.
    expect(contentHits('Marisol Quintero', { humanName: 'Sofia', patientNames: [] })).toEqual([]);
  });

  it('the excerpt drops sentences about treatment, billing and staff, keeps the rest verbatim, and is null under 40 characters', () => {
    const staff = ['Odo', 'Quarry', 'Vela'];
    const review =
      'The front desk was so welcoming from the moment I walked in!  My crown was done in one visit. Odo explained everything. ' +
      'Everyone made me feel at ease. The office is bright and spotless. They gave me a refund on the spot.';
    // Kept sentences are joined by a space; a dropped run between two kept ones becomes " … ".
    expect(quotableExcerpt(review, staff, AUTHOR)).toBe(
      'The front desk was so welcoming from the moment I walked in! … Everyone made me feel at ease. The office is bright and spotless.',
    );
    // A staff name in any spelling the check folds, and a visit time, drop their sentences too.
    expect(quotableExcerpt('QUARRY was great. I came in on Monday. The waiting room is calm and the staff are kind to everyone.', staff, AUTHOR)).toBe(
      'The waiting room is calm and the staff are kind to everyone.',
    );
    // Under 40 characters once the rest is dropped: nothing to quote.
    expect(quotableExcerpt('Lovely people. My filling was quick and painless.', staff, AUTHOR)).toBeNull();
    expect(quotableExcerpt('', staff, AUTHOR)).toBeNull();

    // Cut at a sentence end at 280 characters or less.
    const sentence = (n: number): string => `Sentence number ${n} says the team is kind and the rooms are bright and calm.`;
    const long = [1, 2, 3, 4, 5].map(sentence).join(' ');
    const cut = quotableExcerpt(long, staff, AUTHOR);
    expect(cut).toBe([1, 2, 3].map(sentence).join(' '));
    expect(cut!.length).toBeLessThanOrEqual(280);
  });

  it('the attribution never carries the author', () => {
    const excerpt = 'Everyone made me feel at ease. The office is bright and spotless.';
    expect(quoteBlock(excerpt, 'Google')).toBe('“Everyone made me feel at ease. The office is bright and spotless.”\n— A Google review ★★★★★');
    expect(quoteBlock(excerpt, 'Yelp')).toBe('“Everyone made me feel at ease. The office is bright and spotless.”\n— A Yelp review ★★★★★');
    // Two arguments only: there is no way to hand it a name, a photo or a link.
    expect(quoteBlock.length).toBe(2);
  });

  it('a first-person billing or relationship sentence is never quoted', () => {
    const before = 'Everyone made me feel at ease.';
    const after = 'The office is bright and spotless.';
    // FD-70's lists speak to a patient ("your bill"), so a reviewer's own words ("my bill") are read in the second person;
    // the relationship phrases and a price are the check's own. Each is dropped from a review of otherwise quotable praise.
    for (const sentence of [
      'They billed my insurance right away and I paid nothing.',
      'I have been a patient here for ten years.',
      'My bill was lower than expected.',
      'My copay was tiny.',
      'It cost me $40.',
    ]) {
      expect.soft(quotableExcerpt(`${before} ${sentence} ${after}`, ['Odo'], AUTHOR), sentence).toBe(`${before} … ${after}`);
    }
    // The shift also reaches "I was billed", "we were charged" and the Spanish "mi factura", and the rest stays.
    expect(quotableExcerpt(`${before} I was billed twice. ${after}`, ['Odo'], AUTHOR)).toBe(`${before} … ${after}`);
    expect(quotableExcerpt(`${before} We were charged a fee. ${after}`, ['Odo'], AUTHOR)).toBe(`${before} … ${after}`);
    expect(quotableExcerpt(`${before} Mi factura llegó rápido. ${after}`, ['Odo'], AUTHOR)).toBe(`${before} … ${after}`);
    for (const sentence of ['We have been coming here for years.', 'We have been patients here since 2015.', 'I am a patient here.']) {
      expect.soft(quotableExcerpt(`${before} ${sentence} ${after}`, ['Odo'], AUTHOR), sentence).toBe(`${before} … ${after}`);
    }
  });

  it('first-person praise is still quoted, as written', () => {
    const review = 'I love how calm the whole place feels. My kids were relaxed and happy the entire time. We felt so welcome. Our family is grateful for such a kind team.';
    // The sentences are kept word for word, "I", "my", "we" and "our" included: only the check reads them as "you" and "your".
    expect(quotableExcerpt(review, ['Odo'], AUTHOR)).toBe(review);
  });

  it("a sentence holding the review author's own name is never quoted", () => {
    const review = 'Wren here, and the team made me feel at home. The office is bright and spotless. Everyone was so kind to my whole family.';
    // "Wren T." gives "Wren"; "T" is under 3 letters and is not looked for.
    expect(quotableExcerpt(review, ['Odo'], 'Wren T.')).toBe('The office is bright and spotless. Everyone was so kind to my whole family.');
    // Another author's name leaves it in; the parts split on spaces, hyphens, apostrophes and dots.
    expect(quotableExcerpt(review, ['Odo'], 'Pat Q.')).toBe(review);
    expect(quotableExcerpt('Sam-Wren was lovely to talk to. The office is bright and spotless and calm.', ['Odo'], 'Mary-Wren L.')).toBe('The office is bright and spotless and calm.');
    expect(quotableExcerpt("Marguerite called. The office is bright and spotless, and the waiting room calm.", ['Odo'], "O'Marguerite")).toBe('The office is bright and spotless, and the waiting room calm.');
  });
});
