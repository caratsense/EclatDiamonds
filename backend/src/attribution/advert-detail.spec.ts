import type { AdCard } from '../integrations/meta-referral';
import { DEFAULT_WINDOW_DAYS, MAX_WINDOW_DAYS } from './ad-enquiry-counts';
import {
  creativeMediaFrom,
  pickCreative,
  pinnedWindow,
  signedUrlExpiry,
  summarisePlatforms,
  type CreativeCandidate,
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
  /** One sampled thread: the projected card, plus Meta's referral verbatim. */
  const candidate = (
    over: Partial<AdCard>,
    raw: Record<string, unknown> | null = null,
  ): CreativeCandidate => ({
    card: {
      adId: '120256795604450226',
      headline: null,
      body: null,
      sourceUrl: null,
      platform: null,
      thumbnailUrl: null,
      ...over,
    },
    raw,
  });

  /** The shape with no media at all, so each test asserts only its own point. */
  const noMedia = {
    mediaType: null,
    videoUrl: null,
    videoExpiresAt: null,
    thumbnailExpiresAt: null,
  };

  it('prefers the newest card that still carries a thumbnail', () => {
    // Recognising the advert is the question. The cards arrive newest first and
    // the thumbnail is a Meta CDN URL that expires, so the freshest one is the
    // one most likely to still load.
    const chosen = pickCreative([
      candidate({ headline: 'Nothing but a headline' }),
      candidate({ headline: 'Diwali edit', thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/new.jpg' }),
      candidate({ headline: 'Diwali edit', thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/older.jpg' }),
    ]);

    expect(chosen).toEqual({
      headline: 'Diwali edit',
      body: null,
      sourceUrl: null,
      thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/new.jpg',
      platform: null,
      ...noMedia,
    });
  });

  it('prefers a card that can be PLAYED over one that can only be looked at', () => {
    /*
     * The client's question is "which video brought the messages", and a poster
     * frame answers it only approximately. The video rides on `video_url`,
     * which nothing in the repo read until now — Meta's own webhook reference
     * documents it as "Only included if ad is a video ad", and `AdReferral.raw`
     * had been storing the whole referral object all along.
     */
    const chosen = pickCreative([
      candidate({ thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/still.jpg' }),
      candidate(
        { headline: 'Diwali edit', thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/poster.jpg' },
        {
          media_type: 'video',
          video_url: 'https://video.xx.fbcdn.net/v/t42/reel.mp4',
          thumbnail_url: 'https://scontent.fbom1-1.fna.fbcdn.net/poster.jpg',
        },
      ),
    ]);

    expect(chosen?.videoUrl).toBe('https://video.xx.fbcdn.net/v/t42/reel.mp4');
    expect(chosen?.mediaType).toBe('video');
    // The poster frame comes from the SAME message, so the player's still and
    // its video are the same creative.
    expect(chosen?.thumbnailUrl).toBe('https://scontent.fbom1-1.fna.fbcdn.net/poster.jpg');
  });

  it('refuses a poster frame from a host that is not Meta, and does not date it', () => {
    /*
     * The poster goes through the same host gate as the video.
     *
     * A referral is attacker-shaped in principle, and the thumbnail is rendered
     * as an `<img src>` and a `<video poster>` — so a foreign host collects an
     * IP, a user-agent and a timing from every manager who opens the panel. The
     * second assertion is the one worth keeping: `signedUrlExpiry` reads an
     * `oe=` parameter off any URL it is handed, so an unvalidated poster would
     * have the panel printing a confident expiry date for a stranger's link
     * under copy that calls it "Meta's picture of this advert".
     */
    const chosen = pickCreative([
      candidate(
        { headline: 'Solitaires', thumbnailUrl: 'https://evil.example/poster.jpg' },
        { thumbnail_url: 'https://evil.example/poster.jpg?oe=6935A1B0' },
      ),
    ]);

    expect(chosen?.thumbnailUrl).toBeNull();
    expect(chosen?.thumbnailExpiresAt).toBeNull();
    // The rest of the card survives: a foreign picture is not a reason to lose
    // the headline that tells two creatives apart.
    expect(chosen?.headline).toBe('Solitaires');
  });

  it('falls back to a headline when the advert was text-only', () => {
    // Meta sends no thumbnail for a text-only advert. The headline is then the
    // whole answer, and it is still enough to tell two creatives apart.
    expect(
      pickCreative([candidate({ headline: 'Book a bridal appointment' })])?.headline,
    ).toBe('Book a bridal appointment');
  });

  it('never stitches one card’s thumbnail onto another card’s headline', () => {
    /*
     * A merged card would show something no customer was ever shown — and on
     * the day one ad id somehow carried two creatives, the merge would be the
     * only evidence of it and would hide it.
     */
    const chosen = pickCreative([
      candidate({ headline: 'Headline with no picture' }),
      candidate({ body: 'Body with a picture', thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/pic.jpg' }),
    ]);

    expect(chosen).toEqual({
      headline: null,
      body: 'Body with a picture',
      sourceUrl: null,
      thumbnailUrl: 'https://scontent.fbom1-1.fna.fbcdn.net/pic.jpg',
      platform: null,
      ...noMedia,
    });
  });

  it('never takes the video off one message and the headline off another', () => {
    // The same rule as the thumbnail, and it matters more: a video played under
    // somebody else's headline is a confident, wrong answer to the only
    // question this panel exists for.
    const chosen = pickCreative([
      candidate({ headline: 'Headline with no video' }),
      candidate(
        { body: 'The video advert' },
        { media_type: 'video', video_url: 'https://video.xx.fbcdn.net/v/t42/reel.mp4' },
      ),
    ]);

    expect(chosen?.headline).toBeNull();
    expect(chosen?.body).toBe('The video advert');
    expect(chosen?.videoUrl).toBe('https://video.xx.fbcdn.net/v/t42/reel.mp4');
  });

  it('takes the link alone when that is all the referral carried', () => {
    expect(pickCreative([candidate({ sourceUrl: 'https://fb.me/abc' })])?.sourceUrl).toBe(
      'https://fb.me/abc',
    );
  });

  it('says nothing rather than inventing a card', () => {
    // Every thread of this advert pre-dates the referral fields, or carried an
    // empty one. A blank card is the honest answer; the row is still named by
    // its ad id and its counts are untouched.
    expect(pickCreative([])).toBeNull();
    expect(pickCreative([{ card: null, raw: null }])).toBeNull();
    expect(pickCreative([candidate({ headline: '   ' })])).toBeNull();
  });
});

/**
 * THE VIDEO, AND THE ROUTES TO IT THAT DO NOT WORK.
 *
 * Measured against the live ad account on 3 Dec 2026: of 2,417 creatives
 * carrying a `video_id`, ZERO are readable through the Graph video node — every
 * one is Page-owned and answers `(#10) Application does not have permission for
 * this action` — the ad-preview iframe needs the VIEWER logged into Facebook,
 * Instagram's embed sends `X-Frame-Options: DENY`, and oEmbed is behind App
 * Review. The referral on the customer's own first message is the only route,
 * and it needs no token at all.
 *
 * So these tests guard the one thing standing between the client and a dead
 * play button: what we will and will not accept as a playable video.
 */
describe('the video Meta sent with the referral', () => {
  it('reads the video and the media type Meta documented', () => {
    expect(
      creativeMediaFrom({
        media_type: 'video',
        video_url: 'https://video.xx.fbcdn.net/v/t42/reel.mp4',
        thumbnail_url: 'https://scontent.fbom1-1.fna.fbcdn.net/poster.jpg',
      }),
    ).toEqual({
      mediaType: 'video',
      videoUrl: 'https://video.xx.fbcdn.net/v/t42/reel.mp4',
    });
  });

  it('keeps "Meta said video and sent none" apart from an image advert', () => {
    // Two different sentences on the screen, and only one of them is worth
    // telling the ads team about. Folding both into "no video" is how a real
    // gap in Meta's payload becomes invisible.
    expect(creativeMediaFrom({ media_type: 'video' })).toEqual({
      mediaType: 'video',
      videoUrl: null,
    });
    expect(
      creativeMediaFrom({ media_type: 'image', image_url: 'https://x.example/a.jpg' }),
    ).toEqual({ mediaType: 'image', videoUrl: null });
  });

  it('says Meta did not say, rather than guessing image, when the key is absent', () => {
    expect(creativeMediaFrom({})).toEqual({ mediaType: null, videoUrl: null });
    expect(creativeMediaFrom(null)).toEqual({ mediaType: null, videoUrl: null });
    expect(creativeMediaFrom({ media_type: 'carousel' }).mediaType).toBeNull();
    expect(creativeMediaFrom({ media_type: 'VIDEO' }).mediaType).toBe('video');
  });

  it('refuses anything that is not an https URL', () => {
    /*
     * This value is handed to a browser as a media source. Meta's CDN serves
     * https and nothing else, and a referral is in principle attacker-shaped
     * data, so everything else is dropped and the card falls back to its poster
     * frame — the same reasoning that keeps a non-numeric ad id out of a Graph
     * path.
     */
    for (const video_url of [
      'javascript:alert(1)',
      'http://video.xx.fbcdn.net/v/t42/reel.mp4',
      'data:video/mp4;base64,AAAA',
      'not a url',
      '   ',
      42,
      null,
    ]) {
      expect(creativeMediaFrom({ media_type: 'video', video_url }).videoUrl).toBeNull();
    }
  });

  it('refuses an https URL that is not on one of Meta’s own media hosts', () => {
    /*
     * The scheme check alone was not enough. The panel presents this URL as
     * "Meta's own copy of the advert", so a referral whose `video_url` pointed
     * at a third party would make every manager who opened that panel fetch
     * from it — IP, user agent and the timing of the view — and
     * `signedUrlExpiry` would read an `oe=` off the stranger's host just as
     * happily and date their link for them.
     *
     * Only writable by somebody who can write `Message.payload`, so the
     * webhook signature check is the real gate; this is the cheap second one.
     */
    for (const video_url of [
      'https://evil.example/reel.mp4',
      // The suffix match must not be fooled by a host that merely ENDS in the
      // domain's characters: a leading dot is required on the suffix.
      'https://notfbcdn.net/v/t42/reel.mp4',
      'https://evil-facebook.com/v/t42/reel.mp4',
      // Meta's host in the userinfo or the path, not the host itself.
      'https://video.xx.fbcdn.net@evil.example/reel.mp4',
      'https://evil.example/video.xx.fbcdn.net/reel.mp4',
    ]) {
      expect(creativeMediaFrom({ media_type: 'video', video_url }).videoUrl).toBeNull();
    }
  });

  it('accepts the regional shards Meta actually serves video from', () => {
    // The subdomain changes per asset and per region, so only the registered
    // domain can be pinned — anything stricter would reject working videos.
    for (const video_url of [
      'https://video.xx.fbcdn.net/v/t42/reel.mp4',
      'https://video-bom1-1.xx.fbcdn.net/v/t42/reel.mp4',
      'https://scontent-del1-2.xx.fbcdn.net/v/t42/reel.mp4',
      'https://lookaside.fbsbx.com/ig_messaging_cdn/reel.mp4',
      'https://FBCDN.NET/v/t42/reel.mp4',
    ]) {
      expect(creativeMediaFrom({ media_type: 'video', video_url }).videoUrl).toBe(video_url);
    }
  });
});

describe('when a Meta CDN link stops working', () => {
  // Every asset measured on the live account on 3 Dec expired on 7 Dec: four
  // days, against a window the client can set to thirty or 365. A dead link is
  // the normal case for an old thread, not an anomaly.
  const now = new Date('2026-12-03T12:00:00.000Z');
  const oe = (at: string) => Math.floor(new Date(at).getTime() / 1000).toString(16);

  it('reads the expiry out of the signature the URL carries', () => {
    const url = `https://video.xx.fbcdn.net/v/t42/reel.mp4?oh=abc&oe=${oe(
      '2026-12-07T19:04:00.000Z',
    )}`;
    expect(signedUrlExpiry(url, now)).toBe('2026-12-07T19:04:00.000Z');
  });

  it('reads one that has already passed, so the screen can say so', () => {
    const url = `https://scontent.fbom1-1.fna.fbcdn.net/poster.jpg?oe=${oe('2026-11-20T08:00:00.000Z')}`;
    expect(signedUrlExpiry(url, now)).toBe('2026-11-20T08:00:00.000Z');
  });

  it('admits it cannot tell rather than calling an unsigned link expired', () => {
    /*
     * NULL IS NOT EXPIRED. A URL whose signature we cannot read may well play,
     * and refusing to offer it would be inventing a failure — the browser's own
     * error event is the backstop. `oe` is only a convention, so a value that
     * lands decades away means something else entirely.
     */
    expect(signedUrlExpiry(null, now)).toBeNull();
    expect(signedUrlExpiry('https://video.xx.fbcdn.net/v/t42/reel.mp4', now)).toBeNull();
    expect(signedUrlExpiry('https://x.example/a.jpg?oe=', now)).toBeNull();
    expect(signedUrlExpiry('https://x.example/a.jpg?oe=zzzz', now)).toBeNull();
    expect(signedUrlExpiry('not a url?oe=6935A1B0', now)).toBeNull();
    // 1974, and a date beyond the year 4000: a parameter that is not an expiry.
    expect(
      signedUrlExpiry(`https://x.example/a.jpg?oe=${oe('1974-01-01T00:00:00.000Z')}`, now),
    ).toBeNull();
    expect(signedUrlExpiry('https://x.example/a.jpg?oe=fffffffff', now)).toBeNull();
  });
});
