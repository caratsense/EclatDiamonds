import type { AdCard } from '../integrations/meta-referral';
import { DEFAULT_WINDOW_DAYS, MAX_WINDOW_DAYS } from './ad-enquiry-counts';
import {
  pickCreative,
  pinnedWindow,
  summarisePlatforms,
  type PlatformTally,
} from './advert-detail';

/**
 * Which video brought the messages.
 *
 * The campaign ranking answers "which campaign"; a campaign runs two or three
 * creatives and the client cannot tell them apart, because the only name Meta
 * is asked for is the AD SET's and two creatives share it. This module answers
 * it from our own data instead — the referral on the customer's first message
 * carries the advert's headline and Meta's thumbnail of the creative.
 *
 * Every assertion here is about a way the panel could mislead while still
 * rendering: a window narrower than the row above it, an unknown surface shown
 * as if Meta had named it, or a creative card stitched together out of two
 * different messages.
 */
describe('the window the panel counts over', () => {
  const now = new Date('2026-12-03T09:00:00.000Z');

  it('uses the window the ranking already answered with, to the instant', () => {
    // The ranking's window is rolling and its answer is cached for five
    // minutes, so recomputing `now - 30d` when the panel opens counts over a
    // narrower window — and a panel showing 39 under a row saying 40 reads as
    // a counting bug rather than as the clock having moved.
    const since = '2026-11-03T09:00:00.000Z';
    expect(pinnedWindow(since, 30, now)).toEqual({
      windowDays: 30,
      since: new Date(since),
    });
  });

  it('falls back to the rolling window when nothing was pinned', () => {
    expect(pinnedWindow(undefined, 7, now)).toEqual({
      windowDays: 7,
      since: new Date('2026-11-26T09:00:00.000Z'),
    });
    expect(pinnedWindow(undefined, undefined, now).windowDays).toBe(DEFAULT_WINDOW_DAYS);
  });

  it('refuses an instant in the future or beyond the longest window', () => {
    // `since` comes off the wire. It cannot widen anything the caller may see
    // — role and branch are decided elsewhere — but an unbounded one is a
    // table scan somebody could type, and a future one would answer a report
    // over no time at all and show it as a quiet advert.
    const rolling = pinnedWindow(undefined, 30, now);
    expect(pinnedWindow('2027-01-01T00:00:00.000Z', 30, now)).toEqual(rolling);
    expect(pinnedWindow('2019-01-01T00:00:00.000Z', 30, now)).toEqual(rolling);
    expect(pinnedWindow('not a date', 30, now)).toEqual(rolling);
    expect(pinnedWindow('', 30, now)).toEqual(rolling);
  });

  it('accepts an instant exactly on the longest window it will answer for', () => {
    const floor = new Date(now.getTime() - MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    expect(pinnedWindow(floor.toISOString(), 365, now).since).toEqual(floor);
  });

  it('keeps the number of days the screen is showing, not one derived from the instant', () => {
    // The chip says "30d" and the help note says "Last 30 days". Both are
    // written from `windowDays`, so a pinned instant minutes off the boundary
    // must not turn it into 29.
    const pinned = pinnedWindow('2026-11-03T08:58:12.000Z', 30, now);
    expect(pinned.windowDays).toBe(30);
  });
});

describe('where the people came from', () => {
  const row = (over: Partial<PlatformTally>): PlatformTally => ({
    platform: null,
    enquiries: 0,
    replied: 0,
    ...over,
  });

  it('ranks the busiest surface first', () => {
    const split = summarisePlatforms([
      row({ platform: 'facebook', enquiries: 4, replied: 1 }),
      row({ platform: 'instagram', enquiries: 31, replied: 12 }),
    ]);

    expect(split.map((p) => p.platform)).toEqual(['instagram', 'facebook']);
    expect(split[0]).toEqual({ platform: 'instagram', enquiries: 31, replied: 12 });
  });

  it('puts the threads of unknown origin last however many there are', () => {
    /*
     * Meta does not send `publisher_platform` on a referral — the surface is
     * read from the `source_url` host — so an unreadable source genuinely is of
     * unknown origin. It is the absence of a surface, not a surface, and at the
     * top of a list of places it would read as one Meta had named.
     */
    const split = summarisePlatforms([
      row({ platform: null, enquiries: 120, replied: 30 }),
      row({ platform: 'instagram', enquiries: 3, replied: 1 }),
    ]);

    expect(split.map((p) => p.platform)).toEqual(['instagram', null]);
  });

  it('treats a blank surface as unknown rather than as its own row', () => {
    const split = summarisePlatforms([
      row({ platform: '   ', enquiries: 2, replied: 1 }),
      row({ platform: null, enquiries: 3, replied: 0 }),
    ]);

    expect(split).toEqual([{ platform: null, enquiries: 5, replied: 1 }]);
  });

  it('orders two surfaces on identical counts the same way every time', () => {
    const rows = [
      row({ platform: 'instagram', enquiries: 5 }),
      row({ platform: 'facebook', enquiries: 5 }),
    ];
    expect(summarisePlatforms(rows).map((p) => p.platform)).toEqual(['facebook', 'instagram']);
    expect(summarisePlatforms([...rows].reverse()).map((p) => p.platform)).toEqual([
      'facebook',
      'instagram',
    ]);
  });

  it('answers nothing for an advert nobody arrived from', () => {
    expect(summarisePlatforms([])).toEqual([]);
  });
});

/*
 * There is no `advertTotals` block here any more, and that is the fix rather
 * than a gap in the tests.
 *
 * The advert's ARRIVED, "wrote again" and no-branch count were folded out of
 * the platform rows by `advertTotals` and sent with the panel. They disagreed
 * with the ranking row the panel opens from: the ranking's window is rolling
 * and the browser holds its answer for five minutes, so a thread landing in
 * between was counted by the panel and not by the row — "13 of 41" rendered
 * directly under a row reading "12 of 40", beneath a comment claiming the panel
 * could not disagree with it. `pinnedWindow` pins the lower bound only and
 * cannot prevent that.
 *
 * Those figures now have one source, the row itself, and the function is
 * deleted rather than left unused — a second way to compute them is how they
 * drift apart again. `advert-detail.service.spec.ts` asserts the payload no
 * longer carries them.
 */

describe('which creative this advert was', () => {
  const card = (over: Partial<AdCard>): AdCard => ({
    adId: '120256795604450226',
    headline: null,
    body: null,
    sourceUrl: null,
    platform: null,
    thumbnailUrl: null,
    ...over,
  });

  it('prefers the newest card that still carries a thumbnail', () => {
    // Recognising the video is the question. The cards arrive newest first and
    // the thumbnail is a Meta CDN URL that expires, so the freshest one is the
    // one most likely to still load.
    const chosen = pickCreative([
      card({ headline: 'Nothing but a headline' }),
      card({ headline: 'Diwali edit', thumbnailUrl: 'https://scontent.example/new.jpg' }),
      card({ headline: 'Diwali edit', thumbnailUrl: 'https://scontent.example/older.jpg' }),
    ]);

    expect(chosen).toEqual({
      headline: 'Diwali edit',
      body: null,
      sourceUrl: null,
      thumbnailUrl: 'https://scontent.example/new.jpg',
      platform: null,
    });
  });

  it('falls back to a headline when the advert was text-only', () => {
    // Meta sends no thumbnail for a text-only advert. The headline is then the
    // whole answer, and it is still enough to tell two creatives apart.
    expect(
      pickCreative([card({ headline: 'Book a bridal appointment' })])?.headline,
    ).toBe('Book a bridal appointment');
  });

  it('never stitches one card\'s thumbnail onto another card\'s headline', () => {
    /*
     * A merged card would show something no customer was ever shown — and on
     * the day one ad id somehow carried two creatives, the merge would be the
     * only evidence of it and would hide it.
     */
    const chosen = pickCreative([
      card({ headline: 'Headline with no picture' }),
      card({ body: 'Body with a picture', thumbnailUrl: 'https://scontent.example/pic.jpg' }),
    ]);

    expect(chosen).toEqual({
      headline: null,
      body: 'Body with a picture',
      sourceUrl: null,
      thumbnailUrl: 'https://scontent.example/pic.jpg',
      platform: null,
    });
  });

  it('takes the link alone when that is all the referral carried', () => {
    expect(pickCreative([card({ sourceUrl: 'https://fb.me/abc' })])?.sourceUrl).toBe(
      'https://fb.me/abc',
    );
  });

  it('says nothing rather than inventing a card', () => {
    // Every thread of this advert pre-dates the referral fields, or carried an
    // empty one. A blank card is the honest answer; the row is still named by
    // its ad id and its counts are untouched.
    expect(pickCreative([])).toBeNull();
    expect(pickCreative([null, null])).toBeNull();
    expect(pickCreative([card({ headline: '   ' })])).toBeNull();
  });
});
