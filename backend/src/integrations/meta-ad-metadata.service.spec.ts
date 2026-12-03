import { MetaAdMetadataService } from './meta-ad-metadata.service';

/**
 * WHAT WE ASK META FOR, AND WHAT WE DO WITH SILENCE.
 *
 * This service is the only place in the product that turns a 17-digit ad id
 * into words a manager can read, so two things about it are contractual rather
 * than incidental:
 *
 *  1. The `fields` string. Every name on the ad-analytics screen comes out of
 *     ONE request per advert, cached for six hours, and the advert's own name
 *     was the field missing from it — without it three creatives of one ad set
 *     all render as "Lead Campaign Kala Ghoda" and the drill-down built to tell
 *     them apart cannot. Asking for it on a second request instead would
 *     double the Graph traffic against an ad account that is already rate
 *     limited at the account level (measured: code 80004 stayed on for seven
 *     minutes), so "same request" is the assertion, not a detail.
 *  2. Silence is never an error. A deleted ad, a revoked token or a Graph
 *     outage must leave the rows named by their ids, not fail the screen.
 */

/** Captures the Graph calls instead of making them. */
function fakeGraph(response: unknown, fail = false) {
  const calls: { path: string; query: Record<string, string> }[] = [];
  return {
    calls,
    getForIntegration: async (
      _organisationId: string,
      _integrationId: string,
      path: string,
      query: Record<string, string>,
    ) => {
      calls.push({ path, query });
      if (fail) throw new Error('(#10) Application does not have permission for this action');
      return response;
    },
  };
}

/** A tenant with a live Meta Ads connection. */
const prisma = {
  integration: { findFirst: async () => ({ id: 'int_meta_ads' }) },
};

function service(graph: unknown, db: unknown = prisma): MetaAdMetadataService {
  return new MetaAdMetadataService(db as never, graph as never);
}

const AD_ID = '120255701166490226';

describe('what MetaAdMetadataService asks the Graph for', () => {
  it('asks for the advert’s own name on the same request as the ad set and campaign', async () => {
    const graph = fakeGraph({
      id: AD_ID,
      name: 'ECLAT DEMO AD',
      adset: { id: '120255701166500226', name: 'New Engagement ad set' },
      campaign: { id: '120255701166510226', name: 'EClAT Demo Ad' },
    });

    const meta = await service(graph).resolve('org_eclat', AD_ID);

    expect(graph.calls).toHaveLength(1);
    expect(graph.calls[0].path).toBe(AD_ID);
    // The exact string, because the whole point is that `name` rides along on
    // the request that was already being made.
    expect(graph.calls[0].query.fields).toBe('id,name,adset{id,name},campaign{id,name}');
    expect(meta).toEqual({
      adName: 'ECLAT DEMO AD',
      adSetId: '120255701166500226',
      adSetName: 'New Engagement ad set',
      campaignId: '120255701166510226',
      campaignName: 'EClAT Demo Ad',
    });
  });

  it('leaves the advert unnamed rather than borrowing the ad set’s name', async () => {
    /*
     * Meta omits `name` for an ad nobody named. Falling back to the ad-set name
     * HERE would be invisible to every caller and would undo the reason the
     * field was added — the screen's own fallback chain is adName, then ad set,
     * then the bare id, and it can only do that if a missing name arrives null.
     */
    const graph = fakeGraph({
      id: AD_ID,
      adset: { id: 'as_1', name: 'Lead Campaign Kala Ghoda' },
    });

    const meta = await service(graph).resolve('org_eclat', AD_ID);

    expect(meta?.adName).toBeNull();
    expect(meta?.adSetName).toBe('Lead Campaign Kala Ghoda');
  });

  it('answers from the cache the second time, without a second request', async () => {
    const graph = fakeGraph({ id: AD_ID, name: 'ECLAT DEMO AD' });
    const subject = service(graph);

    await subject.resolve('org_eclat', AD_ID);
    const again = await subject.resolve('org_eclat', AD_ID);

    expect(graph.calls).toHaveLength(1);
    expect(again?.adName).toBe('ECLAT DEMO AD');
  });

  it('says nothing, and throws nothing, when the Graph refuses', async () => {
    // A failing lookup means the name-matching rules do not fire, which means
    // the thread waits in the head-office queue. That is the correct outcome;
    // a thrown error here would turn an ad-naming problem into a broken screen.
    const graph = fakeGraph(null, true);
    await expect(service(graph).resolve('org_eclat', AD_ID)).resolves.toBeNull();
  });

  it('never puts a non-numeric ad id into a Graph path', async () => {
    const graph = fakeGraph({ id: AD_ID });
    await expect(service(graph).resolve('org_eclat', '../me/accounts')).resolves.toBeNull();
    expect(graph.calls).toEqual([]);
  });
});
