// FD-75's content check, pure: FD-27's outbound hits with FD-70's labels plus the featured patient's name, and the
// quotable excerpt of a 5★ review with its fixed attribution. Invented names only.
import { describe, expect, it } from 'vitest';
import { contentHits, quotableExcerpt, quoteBlock } from './check.js';

const ctx = { humanName: 'Sofia', patientNames: ['Marisol', 'Quintero'] };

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
    expect(quotableExcerpt(review, staff)).toBe(
      'The front desk was so welcoming from the moment I walked in! … Everyone made me feel at ease. The office is bright and spotless.',
    );
    // A staff name in any spelling the check folds, and a visit time, drop their sentences too.
    expect(quotableExcerpt('QUARRY was great. I came in on Monday. The waiting room is calm and the staff are kind to everyone.', staff)).toBe(
      'The waiting room is calm and the staff are kind to everyone.',
    );
    // Under 40 characters once the rest is dropped: nothing to quote.
    expect(quotableExcerpt('Lovely people. My filling was quick and painless.', staff)).toBeNull();
    expect(quotableExcerpt('', staff)).toBeNull();

    // Cut at a sentence end at 280 characters or less.
    const sentence = (n: number): string => `Sentence number ${n} says the team is kind and the rooms are bright and calm.`;
    const long = [1, 2, 3, 4, 5].map(sentence).join(' ');
    const cut = quotableExcerpt(long, staff);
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
});
