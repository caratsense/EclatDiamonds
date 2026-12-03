# Telling Meta which leads were any good

> Answer to Ayushi's question of 3 December, relayed through Shreyansh:
> *"is there a way we can send information to meta about quality leads. Like if
> any one books an appointment with us meta is informed so similar audience us
> sent to us. Apparently zoho has this feature and if we can connect with zoho
> or implement the same on crm directly it can help meta to send more lookalike
> audience."*
>
> **This is a feasibility answer, not a build. No code was written.** What
> follows is what Meta actually offers, what we already hold, what her ads team
> has to supply before a single event can be sent, and what it would cost.

## The short answer

**Yes — and we are closer to it than to most integrations of this size,
because the one hard part is already done.**

Meta's mechanism is the **Conversions API**. You POST events to a *dataset*,
each event naming an outcome (`QualifiedLead`, `Purchase`) and carrying an
identifier Meta can match back to the ad click that started it. Meta then
optimises delivery and builds lookalike audiences from the people who reached
that outcome, rather than from everyone who tapped the ad.

The hard part in every one of these projects is **holding the click identifier
long enough to report the outcome against it**. We already do. Meta attaches a
`ctwa_clid` to the first message of a Click-to-WhatsApp conversation; we read it
([`meta-referral.ts:139`](../../backend/src/integrations/meta-referral.ts)),
store it on `Conversation.sourceClickId`, carry it onto the lead as
`Lead.originKey = click:<ctwa_clid>`, and keep it on `AttributionTouch.clickId`
with `evidence = 'measured'` — which is exactly the row a later sale is already
credited against through `AttributionTouch.saleId`.

So the chain from *ad click* to *this customer bought* is unbroken in our
database today. Nothing reads it outwards yet. That is the build.

**Two corrections to the premise, both worth her knowing before her ads team
spends time on it.** They are in [§8](#8-the-zoho-question-answered) and
[§3](#3-there-is-no-appointment-in-our-database).

---

## 1 · Which of Meta's two products applies to us

This matters more than anything else in this document, because the two paths
have different endpoints, different permissions and different eligibility
rules, and most of what is written about this online describes the one that
**does not** apply to Nibhana.

| | **Conversions API for CRM** | **Conversions API for Business Messaging** |
|---|---|---|
| Applies to | Facebook/Instagram **Lead Ads (Instant Forms)** | **Click-to-WhatsApp**, Messenger, Instagram Direct |
| Matches on | the 15–17 digit `lead_id` from the `leadgen_id` webhook field | `ctwa_clid` from the message referral |
| `action_source` | `crm` | `business_messaging` + `messaging_channel: whatsapp` |
| Token needs | Marketing API access | `whatsapp_business_management` + `whatsapp_business_manage_events` |
| Eligibility | ≥200 leads/month, daily uploads, stage within 28 days, 1–40% conversion rate | a dataset on the WABA |

**Nibhana's ads are Click-to-WhatsApp.** That is the whole premise of the Ad
Analytics screen: a CTWA referral carries the ad id and nothing else, which is
why `sourceAdSetId` and `sourceCampaignId` are permanently null and why
[`DECISIONS.md`](../DECISIONS.md) records `ad_id` being added as a routing match
field rather than inferring an ad set.

So **the right path for us is Conversions API for Business Messaging**, and the
supported event vocabulary is Meta's list of fourteen: `Purchase`,
`LeadSubmitted`, `InitiateCheckout`, `AddToCart`, `ViewContent`, `OrderCreated`,
`OrderShipped`, `OrderDelivered`, `OrderCanceled`, `OrderReturned`,
`CartAbandoned`, `QualifiedLead`, `RatingProvided`, `ReviewProvided`.

If her ads team *also* runs Instant Forms — `META_LEAD_FORM_ID` is configured,
and `MetaLeadAdapter` files Instant Form submissions as leads — then the CRM
path applies to those leads in parallel, keyed on `leadgenId`, which we already
store. That is a second, smaller piece of work on the same foundation, not a
different project. **Her ads team must tell us which objective the live
campaigns use.** The answer changes the endpoint.

## 2 · What we already hold, and what we do not

| Needed | Status |
|---|---|
| The click id, per conversation | **Have it.** `Conversation.sourceClickId`, from the referral |
| The click id, surviving onto the lead | **Have it.** `Lead.originKey`, `AttributionTouch.clickId` |
| Deduplication discipline for ad interactions | **Have it.** `adTouchDedupeKey` in `conversations.service.ts` |
| Click → sale link under a stated model | **Have it.** `AttributionTouch.saleId` + `creditModel` |
| An authenticated outbound Graph call, per tenant, with the token encrypted at rest | **Have it.** `MetaGraphClient.postForIntegration`, token via `IntegrationsRegistryService.credentialFor` |
| A **dataset id** | **Missing.** Nothing in the repo or in `caratsense-meta/meta-integration.env` holds one. It does not exist yet |
| `whatsapp_business_manage_events` on the token | **Missing.** See [§5](#5-what-the-ads-team-has-to-supply) |
| A record of what we sent Meta | **Missing.** This is the piece that makes the build non-trivial |
| Recorded consent to send a customer's identifiers to Meta | **Missing.** See [§7](#7-the-privacy-obligations-and-they-are-real) |

The outbound door is already built and already guarded —
`postForIntegration` re-applies every check the read path applies: the path
shape, the tenant-and-provider check on the integration, the token from the
registry, an explicit API version, a ten-second abort, a bounded provider
error. A Conversions API sender is a caller of that method, not a new
HTTP client.

## 3 · There is no "appointment" in our database

Her example is *"if any one books an appointment with us"*. Said plainly:
**we do not record a booked appointment.** It is worth being exact about what
we do record, because the difference decides what Meta learns.

- `CheckIn` is a visit that **happened** — somebody stood at the counter and a
  salesperson logged them in, with `timeIn`, a purpose, an outcome and
  (optionally) the enquiry it belongs to. It is the strongest, most honest
  "this was a real person" signal we own.
- `CheckIn.followUpDate` is a **callback the store owes**, not a commitment the
  customer made. The schema comment is explicit that the remark is what was
  *said* and the follow-up date is what will be *done*.
- The WhatsApp bot draft has a `Book a visit` button
  ([`WHATSAPP-BOT-SCRIPT-DRAFT.md:251`](../WHATSAPP-BOT-SCRIPT-DRAFT.md)). It is
  a draft, unapproved, and tapping it stores no dated appointment.

So her ads team has a choice to make, and it is a real choice:

- **Optimise on "they turned up"** — `CheckIn`. We have it, every row was typed
  by a human who saw the person, and it is the signal her register is already
  built around. Delay from click to visit is days to weeks.
- **Optimise on "they said they would come"** — does not exist. Building it
  means a dated appointment record and a bot flow that writes one, which is its
  own piece of work and would arrive with far thinner volume.

Recommendation: **start with the visit.** It is measured rather than promised,
and "sent us people who actually walked in" is the outcome she has been asking
reports about since the walk-in review in November.

## 4 · Which of our events map to which Meta events

| Our record | Meta event | Identifier | Value | Why |
|---|---|---|---|---|
| `CheckIn` created (visit logged at the counter) | `QualifiedLead` | `ctwa_clid` via `leadId` → `Lead.originKey`; else hashed phone | none | A human confirmed a real person in a real showroom. The honest definition of a quality lead |
| `Quote` created (`grandTotal` > 0) | `InitiateCheckout` | same | `grandTotal`, `INR` | She asked for a price on specific pieces. Priced intent, not a purchase |
| `Sale` created | `Purchase` | same | `totalAmount`, `INR` | The outcome. This is also what feeds **value-based** lookalikes |
| `NpsResponse` with a `score` | `RatingProvided` | `partyId` → hashed phone | none | Optional, low value for optimisation. Defer |

**Two things we must not send, and the reasons are the same reason.**

`LeadQualification` — the bot's 0–100 intent score — must **not** be sent. It is
our model's opinion, not an outcome. Feeding it to Meta trains Meta to find more
people our scorer happens to like, and then our scorer's drift becomes Meta's
targeting with nobody able to see it happen. The same rule that keeps the
Conversations screen from inventing a tag applies here: an inferred number must
never be reported as a measured outcome.

`LeadSubmitted` on a CTWA click must **not** be sent either. Meta already
counted that click — it is the thing it optimises on by default, and it is the
exact behaviour her ads team is complaining about. Sending it back teaches
nothing and risks the click being counted twice.

Note the stage vocabulary is thinner than the mapping suggests: `LeadStage` is
only `inquiry | quotation | order_placed`. A "qualified" stage does not exist,
which is another reason the signal has to come from `CheckIn`, `Quote` and
`Sale` rather than from a stage transition.

## 5 · What the ads team has to supply

Nothing in this section is ours to create. All five are the client's, and work
cannot start without the first three.

1. **A dataset id, on the WhatsApp Business Account.** Meta creates it (or
   returns the existing one) via the WABA's dataset endpoint; Meta's docs state
   the dataset is **owned by the business, not by the software vendor** — so it
   must be created under Nibhana's business portfolio, and we are granted access
   to it. We hold no dataset id today.
2. **A system-user token carrying `whatsapp_business_management` **and**
   `whatsapp_business_manage_events`.** The second is new to us. The token in
   production today carries `ads_read · business_management · leads_retrieval ·
   whatsapp_business_management · whatsapp_business_messaging`
   ([`META-APP-REVIEW-CHECKLIST.md`](../handovers/META-APP-REVIEW-CHECKLIST.md)),
   so this is a token regeneration with one more scope — and on this portfolio
   **token changes require a second admin's approval**, which has already been
   the bottleneck once
   ([`ECLAT-GO-LIVE-CHECKLIST.md`](../handovers/ECLAT-GO-LIVE-CHECKLIST.md)).
   Budget a change window with two admins available.
3. **Dataset access granted to the app** that holds that token.
4. **The campaigns switched to optimise for the event we send.** This is the
   step people skip, and skipping it makes the whole build pointless: sending
   events changes delivery only if the campaign's optimisation goal is the event.
   Her ads team owns this in Ads Manager; we cannot do it, and we would not want
   the permission that allowed us to — `ads_management` is deliberately not on
   our token because it is account-wide with no per-campaign scoping.
5. **Meta's data processing terms accepted** on the business portfolio. Her
   company's to accept, not ours. See [§7](#7-the-privacy-obligations-and-they-are-real).

Two things that are *already* in place and do not need re-doing: the business
portfolio is **verified** (approved 11 September), and the app is **published**
(confirmed 30 September) — so App Review here is about access *levels*, not
about going live.

## 6 · Identity matching, and the part that quietly breaks

Meta matches an event to an ad interaction in descending order of strength:

1. **`ctwa_clid`** — Meta's own per-click identifier. Strongest, and the only
   one that does not involve sending a customer's details anywhere. We have it
   for every lead that arrived from an ad.
2. **Hashed customer information** — `ph`, `em`, and optionally `fn`/`ln`/`ct`/
   `st`/`zp`/`country`, each **normalised and then SHA-256'd**. Meta states its
   systems are designed not to accept unhashed contact information.
3. **`external_id`** — our own customer id, hashed. Improves match rate without
   disclosing anything new, since Meta cannot reverse it to a person.

**Normalisation is where this goes wrong, every time.** Email: trim, lowercase.
Phone: strip symbols, letters and leading zeros, and **include the country
code** — `9876543210` and `919876543210` are different hashes and one of them
matches nothing. Our phone numbers are stored in several shapes across `Party`
and `CheckIn`, so the normaliser needs its own tests before anything is sent;
a wrong hash fails silently, which is the worst failure mode available.

Do **not** hash `fbp`, `fbc`, IP or user agent — Meta takes those raw, and we
hold none of them anyway.

**The attribution window is the real risk, and it is an open question.** Meta's
business-messaging documentation states that for WhatsApp, hashed customer
information attributes an event to an ad interaction **in the past seven
days**. Jewellery does not work on seven days. A bridal purchase sixty days
after the first click is normal here. `ctwa_clid` is the identifier that should
carry the long tail, but **we have not been able to confirm the ctwa_clid
window from Meta's own documentation**, and her ads team should get that answer
from their Meta rep before anyone promises that purchases will attribute. If
the window is short, the honest position is that `QualifiedLead` on the visit
will work and `Purchase` largely will not — which would make the visit the
optimisation event by necessity as well as by choice.

**On value-based lookalikes**, which is the specific thing she asked for: Meta
weights a seed audience by the `value` parameter on the event, so it leans
toward people resembling high-revenue buyers rather than any buyer. The
requirement is that the revenue sits in the **standard** `value` field with a
three-letter `currency` — revenue in a custom parameter is ignored for audience
building. `Sale.totalAmount` and `Quote.grandTotal` are both
`Decimal(14,2)`, so this is straightforward, but it means `Purchase` without a
value is a wasted event.

## 7 · The privacy obligations, and they are real

This is not a formality and it is not something to resolve after the build.

**The DPDP Act 2023 applies, and hashing does not exempt it.** Consent must be
free, informed, specific and unambiguous, and tied to a stated purpose —
and **consent for one purpose does not extend to another**. A walk-in register
signature that means *"we may contact you about your enquiry"* does **not**
cover *"we may send your phone number to Meta so it can find people like you"*.
A SHA-256 of a phone number is a pseudonym Meta matches back to a person; it
reduces exposure, it does not make the data non-personal.

Concretely, before the first event is sent:

- **A new notice line at every capture point** — the walk-in register, the
  WhatsApp bot, the website lead form, the Instant Form — naming ad targeting
  via Meta as a purpose. Four surfaces, three of which Ayushi controls the copy
  of and one of which is Meta's own form.
- **A per-customer consent flag we can read at send time**, and a sender that
  skips anyone without it. Not a global toggle: DPDP consent is per data
  principal.
- **Meta's data processing terms accepted** on the business portfolio. Meta
  becomes a processor for data we upload; the terms have to be on record, and
  they are Nibhana's to accept.
- **A ledger of what was sent.** DPDP gives a right to withdraw consent and a
  right to erasure. We must be able to stop sending for one person, and to say
  what was already sent about them. We cannot delete them from Meta's trained
  models, and that should be said to her plainly rather than implied away.
- **Send the minimum.** `ctwa_clid` plus hashed phone plus hashed
  `external_id` is enough. Do **not** send date of birth — the register holds
  birthdays, the match-quality gain is marginal, and it pulls age into scope
  where DPDP's rules on children's data begin to matter. Do **not** put free
  text — notes, NPS comments, remarks — into `custom_data`. Nothing in the
  Conversions API needs it, and it is a different disclosure entirely.

The honest summary for her: **the technical work is the smaller half.** The
consent notices and the per-customer flag are what make this lawful, and they
need her sign-off on copy at four capture points.

## 8 · The Zoho question, answered

She is **substantially right** — Zoho can do this. Three corrections, and the
third is the one that matters commercially.

1. **It is not a Zoho CRM feature.** It is **Zoho LeadChain**, a separate Zoho
   product that maps CRM fields onto Meta's Conversions API, configured against
   a connected ad account and dataset with event name, event time and event
   source as the three mandatory mappings. Anyone evaluating Zoho on the basis
   that "the CRM does this" should know it is a second product and a second
   subscription.
2. **It is not a Zoho capability underneath.** It is **Meta's** API. Zoho is a
   configuration surface over the same `/{dataset_id}/events` endpoint any
   system holding the lead can call. Nothing about it is exclusive, and nothing
   about it is unavailable to us.
3. **So "connect with Zoho" is the expensive way round.** It would mean her
   customer records living in a second CRM, kept in sync with ours, with the
   `ctwa_clid` carried across the join intact — and then Zoho calling the same
   Meta endpoint we would call. We already hold the click id, the visit, the
   quote and the sale in one database with the link between them already
   recorded. Calling Meta directly is **strictly less work** than federating to
   Zoho and having Zoho do it, and it is less to go wrong: every sync boundary
   is somewhere the click id can be dropped, and a dropped click id is an event
   that matches nothing.

Her sentence *"or implement the same on crm directly"* is the right instinct.
That is the recommendation.

## 9 · Rough build size

Assuming her ads team supplies the dataset, the token and the campaign change.

| | Work | Size |
|---|---|---|
| **A** | Hash/normalise utility for phone, email, external id, with tests. The silent-failure surface, so it gets tested first | 1–2 days |
| **B** | `MetaConversionEvent` ledger model + migration — what was sent, when, which `event_id`, what Meta answered. Without it, a redeploy re-sends a month of sales | 1 day |
| **C** | Sender service over the existing `MetaGraphClient.postForIntegration`, with retry and dead-lettering on the pattern the Meta lead-fetch jobs already use | 3–4 days |
| **D** | Event mappers: `CheckIn` → `QualifiedLead`, `Sale` → `Purchase`, `Quote` → `InitiateCheckout`. Each resolving the click id through `Lead.originKey` / `AttributionTouch` and falling back to hashed phone | 3 days |
| **E** | Consent flag on `Party`, the capture-point notice copy, and a sender that skips anyone without it | 2–3 days |
| **F** | A head-office settings screen: which events are on, what was sent, what Meta rejected. Nobody should have to read logs to answer "is this working" | 2–3 days |
| **G** | Dataset id as a new `credentialKinds` entry on the `meta_ads` provider, plus docs | 1 day |

**Roughly two to three weeks of one engineer**, excluding whatever the token
approval window and the consent-copy sign-off take in calendar time.

There is a three-day version — fire `Purchase` at Meta on sale creation, no
ledger, no consent gate, no visibility. **It should be refused.** It
double-counts on every redeploy, it sends customer identifiers with no recorded
lawful basis, and when her ads team asks why the numbers do not agree with Ads
Manager there is nothing to read.

## 10 · What this will not do

Worth setting against the expectation in her message, which is that Meta starts
sending better audiences once informed.

- **It is not a switch.** Meta learns across delivery cycles. Weeks, not days,
  and only once volume accumulates.
- **Volume gates it.** Meta's own CRM-path eligibility asks for ≥200 leads a
  month and an optimisation event converting between **1% and 40%**. At roughly
  2,400 leads a month, leads are not the problem — but if purchases are a small
  fraction of one percent of clicks, `Purchase` is too thin to optimise on and
  the visit is the only viable event. Her ads team can compute that ratio from
  Ads Manager today, and should, before we build anything.
- **It does not improve what we measure.** Ad Analytics counts arrivals and
  "wrote again" from our own threads and will read exactly the same afterwards.
  This changes what *Meta* optimises toward, nothing on our screens.

## 11 · Open questions for her ads team

Each of these blocks something. They are in the order we need them.

1. **Which objective do the live campaigns use — Click-to-WhatsApp, or Instant
   Forms, or both?** Decides the endpoint, the identifier and the permission
   set. Everything below depends on this answer.
2. **Which single outcome should Meta optimise for** — visit, quote or purchase?
   Only one can be the optimisation event, and [§10](#10-what-this-will-not-do)
   explains why purchase may be too thin.
3. **What does Meta tell them about the `ctwa_clid` attribution window?** If it
   is seven days like hashed PII, purchases mostly will not attribute and
   nobody should be promised they will.
4. **Will they create the dataset on the WABA and grant us access, or do they
   want us to create it against their portfolio?** Either works; the dataset
   must be owned by their business.
5. **Who are the two portfolio admins available for the token change,** and when?
6. **Who commits to switching the campaign optimisation goal** once events are
   flowing, and when? Without this the build delivers nothing visible.
7. **Has the business accepted Meta's data processing terms,** and who signs off
   the new consent notice wording at the four capture points?
8. **Who is the grievance / erasure contact,** and what is the agreed answer
   when a customer withdraws consent for data already sent to Meta?
9. **Instagram Direct and Messenger** — same dataset, different permissions
   (`instagram_manage_events`, `page_events`). In scope now, or later?

---

## Sources

- [Meta — Conversions API for Business Messaging: Onboarding Guide](https://developers.facebook.com/documentation/ads-commerce/conversions-api/business-messaging) — endpoint, `action_source`, `messaging_channel`, `ctwa_clid`, the fourteen event names, the WhatsApp permissions, business-owned datasets, seven-day hashed-PII window, "Meta does not assist with deduplicating events"
- [Meta — Conversions API for CRM integration](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration.md) — Instant Forms eligibility: ≥200 leads/month, daily uploads, 28-day stage window, 1–40% conversion rate, 15–17 digit lead id
- [Meta — WhatsApp permissions](https://developers.facebook.com/documentation/business-messaging/whatsapp/permissions/) — `whatsapp_business_manage_events`
- [Zoho — Connecting Zoho CRM and Facebook Conversions API](https://help.zoho.com/portal/en/kb/zoho-lead-chain/creating-chains/facebook/articles/connecting-zoho-crm-and-facebook-conversions-api) — confirms this is **Zoho LeadChain**, a separate product; Leads/Contacts/Deals modules; event name, event time and event source as the mandatory mappings
- [Hashing the wrong fields: which `user_data` fields get SHA-256](https://wrongwithdata.com/blog/meta-capi-hashing-user-data/) — which fields hash, which do not, email and phone normalisation
- [Facebook Value-Based Audiences guide](https://adsuploader.com/blog/facebook-value-based-audiences) and [Meta Ads value-based lookalikes](https://keepersdigital.com/en-us/resources/paid-social/meta-ads-value-based-lookalikes/) — `value` + `currency` must be the standard parameters; revenue in a custom parameter is ignored for audience building
- [Why Meta's algorithm chases chatters, not buyers, for CTWA ads](https://www.customerlabs.com/blog/why-meta-algorithm-chases-chatters-not-buyers-for-ctwa-ads/) — the problem her ads team is describing, named
- [The DPDP Act for marketing teams in India](https://rahuldsarker.co/insights/dpdp-act-marketing-teams-india) and [DPDP Act 2023: digital marketing compliance](https://www.brainguru.in/blog/2026/10/dpdp-act-2023-digital-marketing-compliance-india-2026/) — consent free/informed/specific/unambiguous, purpose limitation, hashed uploads still personal data, Meta as processor, data processing terms on record
- Our own code, read for this note: `backend/src/integrations/meta-referral.ts`,
  `backend/src/integrations/meta-graph.client.ts`,
  `backend/src/crm/conversations.service.ts`,
  `backend/src/integration/framework/provider-registry.ts`,
  `backend/prisma/schema.prisma` (`Conversation`, `Lead`, `AttributionTouch`,
  `CheckIn`, `Quote`, `Sale`, `LeadQualification`, `NpsResponse`),
  `docs/handovers/META-APP-REVIEW-CHECKLIST.md`,
  `docs/handovers/ECLAT-GO-LIVE-CHECKLIST.md`, `docs/DECISIONS.md`
