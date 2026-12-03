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

**Three corrections to the premise, all worth her knowing before her ads team
spends time on it.** They are in [§8](#8-the-zoho-question-answered),
[§3](#3-there-is-no-appointment-in-our-database) and
[§6](#6-identity-matching-and-the-part-that-quietly-breaks).

> **Verification pass, 3 December 2026.** Every claim in this document was
> re-checked against Meta's and Zoho's live documentation; the full list of URLs
> is in [Sources verified 3 December 2026](#sources-verified-3-december-2026).
> The structure held, but three things changed and one of them is load-bearing:
>
> - **The Zoho article she sent is the wrong article** — it describes a
>   Pixel-based chain that cannot see a Click-to-WhatsApp lead. But LeadChain
>   has a *second* chain that genuinely does what she asked, so the "connect
>   with Zoho" option works and must be argued against on its merits rather
>   than dismissed. [§8.1](#81-the-article-she-sent-is-the-wrong-one-and-the-right-one-exists)
> - **There is a hard seven-day limit on how *old* an event may be when we send
>   it**, and a single stale event fails the entire request. This was missed
>   entirely. It rules out any historical backfill and constrains the retry
>   design. [§6](#6-identity-matching-and-the-part-that-quietly-breaks)
> - **The seven-day *attribution* worry in the earlier draft was overstated.** A
>   sixty-day bridal purchase can attribute on `ctwa_clid`; Meta publishes no
>   window for it. [§6](#6-identity-matching-and-the-part-that-quietly-breaks)
>
> The CRM-path eligibility thresholds, the endpoint, the permissions, the
> dataset-on-the-WABA question and the hashing rules all verified exactly as
> written.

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

**Re-verified 3 December 2026, and every figure in that table holds.** All four
of the CRM-path eligibility thresholds are Meta's own words, not a summary of
them: *"Generate at least 200 leads per month"*, *"Can upload data regularly at
least once per day"*, *"The lead stage you want to optimize for occurs within 28
days after you generate the leads"*, and *"The lead stage you want to optimize
for has a conversion rate between 1% and 40%"* — alongside *"ensure you have the
15-17 digit Meta Lead ID stored in your CRM"*
([Meta, Conversions API for CRM](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration)).
Nothing in the premise of this document needed correcting on that front.

The endpoint is confirmed too, and it is worth writing out in full because the
API version is part of it:

```
POST https://graph.facebook.com/v27.0/{DATASET_ID}/events
```

`action_source` is `business_messaging` with no exceptions; `messaging_channel`
is one of `whatsapp`, `messenger` or `instagram`; `ctwa_clid` travels **inside
the `user_data` object**, not at the top level of the event. Meta also confirms
the dataset ownership question the way [§5](#5-what-the-ads-team-has-to-supply)
assumed it would — *"Datasets are owned by the client, and can be accessed by
Meta Business Solutions Partners with necessary permissions"* — and that for
WhatsApp the dataset is created **on the WABA**, not on the ad account
([Meta, Conversions API for Business Messaging](https://developers.facebook.com/documentation/ads-commerce/conversions-api/business-messaging)).
A system-user token is *one* of the accepted token types rather than the only
one: Meta lists an Embedded Signup token, a Business Integration System User
token, a System User token and a plain user access token. For our purposes the
system-user token remains the right choice, because it is the only one that does
not expire with a person's session — but [§5](#5-what-the-ads-team-has-to-supply)
should be read as "we are choosing this", not "Meta insists on it".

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

**Verified against Meta's parameter reference, and one addition matters.**
Meta's own table marks `em`, `ph`, `fn`, `ln`, `db`, `ge`, `ct`, `st`, `zp` and
`country` as SHA-256, `external_id` as "hashing recommended", and explicitly
marks **`ctwa_clid` as "Do not hash"** — along with `client_ip_address`,
`client_user_agent`, `fbc`, `fbp`, `lead_id`, `page_id` and
`page_scoped_user_id`. Hashing the click id is an easy and silent mistake for
anyone who writes the normaliser as "hash everything in `user_data`", so the
hash utility in [§9](#9-rough-build-size) item **A** must take an allow-list of
fields to hash rather than hashing the object it is handed. The normalisation
rules are confirmed verbatim as this document already described them — phone:
*"Remove symbols, letters, and any leading zeros. Phone numbers must include a
country code"*; email: *"Trim any leading and trailing spaces. Convert all
characters to lowercase"*
([Meta, customer information parameters](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/customer-information-parameters)).
For India that means the hashed input is `91` followed by the ten digits, and
`country` is the hash of the lowercase ISO code `in` — Meta advises sending
`country` even when every customer is in one country, which costs us nothing
since every customer is.

The addition: on the **hashed-information fallback path** (no click id), it is
reported that Meta requires `page_id` **and** the WhatsApp Business Account id
alongside at least one customer parameter, and rejects an event that omits
`page_id`. We could not find this stated on Meta's own pages — it appears in
practitioner write-ups rather than the documentation — so treat it as
**unverified**. The safe course is to populate both ids on every event
regardless of path, which is free: both are static per tenant and we already
hold the WABA id.

Finally, `event_id` is worth sending even though Meta marks it optional. It is
the deduplication key, and Meta's deduplication only applies to events arriving
within 48 hours of the first one bearing that id — which is a second reason the
sender must not dawdle, and a reason the ledger stores the `event_id` we
generated rather than regenerating it on retry.

**Correction, 3 December 2026: the paragraph that used to sit here conflated two
entirely different seven-day limits, and the distinction is the single most
useful thing in this document.** The original text read the seven days as a
click-to-conversion attribution window and concluded that a sixty-day bridal
purchase could never attribute. That is half wrong, and the half that is wrong
was the discouraging half. There are two separate clocks:

| Clock | What it limits | Meta's position |
|---|---|---|
| **Attribution window** | how long after the *ad click* a conversion can still be credited to the ad | Documented as seven days **only for the hashed-customer-information fallback path**. For `ctwa_clid`, Meta documents **no window at all** |
| **Send latency** | how long after the *conversion itself* we may still report it | A hard seven days, documented, enforced, and it rejects the whole batch |

The send-latency limit is the one nobody warned us about and it is absolute:
*"The `event_time` can be up to 7 days before you send an event to Facebook. If
any `event_time` in `data` is greater than 7 days in the past, we return an
error for the entire request and process no events"*
([Meta, server event parameters](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/server-event)).

Read those two rows together and the picture improves. A purchase sixty days
after the click is **fine**, provided we report the purchase within seven days
of the purchase. What is *not* fine is a backfill: we cannot open this feature
by sending Meta the last six months of sales, because every one of those events
is older than seven days and Meta will refuse the request outright. Nor can a
retry queue be allowed to sit on a failed event for a week and a half — it will
come back and poison every batch it is bundled into, because *one* stale
`event_time` fails *all* the events sent with it. That single sentence changes
the sender's design: events go out promptly and individually or in small
same-age batches, a dead-lettered event past seven days is dead for good and
must be marked as such rather than retried forever, and the ledger in
[§9](#9-rough-build-size) item **B** needs an explicit `expiredAt` state. It
also means there is no "catch up later" recovery if the integration is down for
a fortnight, which is an operational commitment, not just a coding one.

On the attribution clock, the honest position is narrower than before.
Meta's business-messaging page states of the hashed-information path that *"It
attributes an event to an ad interaction from the past seven days. A conversion
you report after that is still accepted, but is not attributed"*, and adds that
*"It is available in a subset of countries"* — **and Meta does not publish that
country list, so whether India is in it is unverified.** That matters more than
it looks: if India is outside the subset, the hashed-phone fallback in the
mapping table of [§4](#4-which-of-our-events-map-to-which-meta-events) attributes
nothing at all, and `ctwa_clid` is not merely the preferred identifier but the
only one that works. Our architecture is fortunately already built that way.

For `ctwa_clid` itself, **Meta still publishes no expiry and no lookback
window** — we looked again and it is genuinely absent rather than merely hard to
find. Third-party practitioners consistently assert that the binding constraint
is then the ad account's own attribution setting, which defaults to seven-day
click and one-day view; that is a plausible reading and it is *not* Meta
documentation, so it is recorded here as a claim to check rather than a fact.
The question for her ads team is therefore sharper than "what is the window":
it is **what attribution setting is configured on the ad account**, which is
something they can read off Ads Manager themselves this afternoon without
waiting for a Meta rep.

The practical consequence for the choice of optimisation event is unchanged,
but now for a better reason. `QualifiedLead` on the visit will work. `Purchase`
will work too, so long as we send it promptly — the risk to it was never the
sixty-day gap, it is whether purchase volume clears the thinness problem in
[§10](#10-what-this-will-not-do).

**On value-based lookalikes**, which is the specific thing she asked for: Meta
weights a seed audience by the `value` parameter on the event, so it leans
toward people resembling high-revenue buyers rather than any buyer. The
requirement is that the revenue sits in the **standard** `value` field with a
three-letter `currency` — revenue in a custom parameter is ignored for audience
building. `Sale.totalAmount` and `Quote.grandTotal` are both
`Decimal(14,2)`, so this is straightforward, but it means `Purchase` without a
value is a wasted event.

**One reframing of her premise, and a rumour knocked down.** Her message asks
for Meta to "send more lookalike audience", which is how this worked for most of
the last decade: you build a seed, Meta builds a lookalike from it, you target
the lookalike. Meta's current live documentation describes something looser.
Under **Advantage+ audience**, a lookalike is no longer a boundary Meta is
obliged to respect — it is an *audience suggestion*, a hint. Meta's own help
pages describe the system as prioritising people matching the suggested profile
*"before searching more widely"* across age, gender, interests, demographics,
behaviour, custom audiences and lookalike audiences
([Meta, Advantage+ audience](https://www.facebook.com/business/ads/meta-advantage-plus/audience)).

That is good news for this project rather than bad, and the reason is worth her
hearing plainly: when the audience object is only a hint, the **conversion
signal is what actually steers delivery**. Which is precisely what this build
sends. The work does not become less valuable because lookalikes became
advisory; it becomes the main lever instead of a secondary one.

We should also record what we did *not* find, because her ads team may well have
read it. A cluster of marketing blogs asserts that Meta "fully deprecated"
lookalike audiences and removed them from Ads Manager in February 2026. **We
could not verify that and Meta's own live pages contradict it** — Meta still
publishes "About How Lookalike Audiences Work", still documents lookalikes in
the Marketing API, and in 2026 shipped a *change* to them (location is now taken
from the ad set rather than set on the audience) which is not something one does
to a removed feature. Treat the deprecation claim as **third-party and
unsupported**. The seed-size floor those same articles quote — 100 people
minimum, 1,000 to 5,000 recommended — is likewise **not** something we could
confirm on a Meta page, so it is a planning assumption, not a requirement we can
hold Meta to. It is a useful planning assumption nonetheless: whichever event is
chosen, it needs to accumulate into the low thousands before anyone judges the
result.

## 7 · The privacy obligations, and they are real

This is not a formality and it is not something to resolve after the build.

**The DPDP Act 2023 applies, and hashing does not exempt it.** Consent must be
free, informed, specific and unambiguous, and tied to a stated purpose —
and **consent for one purpose does not extend to another**. A walk-in register
signature that means *"we may contact you about your enquiry"* does **not**
cover *"we may send your phone number to Meta so it can find people like you"*.
A SHA-256 of a phone number is a pseudonym Meta matches back to a person; it
reduces exposure, it does not make the data non-personal.

**And there is now a date on it, which there was not when this document was
first written.** The DPDP Act 2023 sat without operative rules for two years;
the **Digital Personal Data Protection Rules 2025 were notified in November
2025**, and they phase the obligations in rather than switching them on. The
substantive duties — notice, consent, security safeguards, breach intimation,
children's data, and fulfilling data-principal rights — **bite eighteen months
later, around 13 May 2027**, with the Consent Manager framework arriving at the
twelve-month mark in November 2026
([DPDP Rules 2025, practical guide](https://www.scrut.io/post/dpdp-rules),
[DPDP Rules 2025 timeline](https://www.consently.in/blog/dpdp-rules-2025-implementation-timeline-india)).
Secondary sources differ by a day on the notification date (13 or 14 November
2025) and we did not resolve it against the Gazette; the month is not in doubt
and the eighteen-month structure is consistent across every source we read.
One caveat worth flagging rather than relying on: MeitY was reported in January
2026 to have proposed shortening the eighteen months to twelve, which would pull
the deadline into late 2026 — **no amendment appears to have been finalised**,
so this is a watch item, not a plan.

What that date does is remove the excuse, not create the obligation. The
Rules describe the standard the notices must meet in terms that are fatal to the
way most walk-in registers are worded — *"a standalone, plain-language notice
that lists the personal data collected and the specific purpose for processing
it"*, with the explicit observation that *"generic privacy policies and
pre-ticked boxes no longer meet the standard"*. A tick-box at the bottom of an
enquiry slip will not carry this. Penalties under the Act run to ₹250 crore, and
the Data Protection Board is already operational and already accepting
complaints, so the practical exposure does not wait for May 2027 either.

**On who bears the obligation, Meta has written itself out of it, and this
should be said to her directly.** Under Meta's Business Tools Terms the
advertiser — Nibhana, not CaratSense and not Meta — is responsible for having a
lawful basis and, where the law requires it, for obtaining verifiable consent
*before* data is sent, and that responsibility extends to any third party
handling the data on their behalf
([Meta Business Tools Terms](https://conductatlas.com/platform/meta/meta-business-tools-terms/)).
The structure is the ordinary one: **Nibhana is the data fiduciary, Meta is a
processor acting on Nibhana's instructions, and we are a processor too.** Under
the DPDP Rules a processor is bound by its contract with the fiduciary and *"the
Data Fiduciary remains responsible"*. So if a customer complains, the complaint
lands on Nibhana. We can build the consent flag, the skip logic and the ledger
that make compliance *demonstrable* — we cannot supply the lawful basis, and we
should not be asked to warrant it.

One further point specific to server-side sending, because it catches people
out: a Conversions API call happens on our server and is **not** governed by
anything the customer's browser or phone does. There is no cookie banner in this
path and no opt-out toggle that stops it by accident. If the consent gate is not
in our code, there is nothing else anywhere in the chain that will hold the data
back. That is why [§9](#9-rough-build-size) item **E** is not optional
polish.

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

> **Revised 3 December 2026 after reading the article she sent, plus the rest of
> LeadChain's documentation. One claim previously implied here was wrong and is
> corrected in [§8.1](#81-the-article-she-sent-is-the-wrong-one-and-the-right-one-exists)
> below: LeadChain *does* handle Click-to-WhatsApp conversions. The
> recommendation does not change, but the reason for it does, and an earlier
> draft of this section would have let her ads team dismiss Zoho on a false
> premise. The honest comparison is in [§8.1](#81-the-article-she-sent-is-the-wrong-one-and-the-right-one-exists).**

1. **It is not a Zoho CRM feature.** It is **Zoho LeadChain**, a separate Zoho
   product that maps CRM fields onto Meta's Conversions API, configured against
   a connected ad account and dataset with event name, event time and event
   source as the three mandatory mappings. Anyone evaluating Zoho on the basis
   that "the CRM does this" should know it is a second product and a second
   subscription. **Confirmed, in Zoho's own first sentence:** *"Zoho LeadChain
   lets you connect Zoho CRM and Facebook Conversions API and synchronize the
   marketing data automatically."* It is installed from the Zoho CRM
   Marketplace as a module, and it is separately priced — a free tier of 50 lead
   data syncs a month, and a Standard tier *"from $5 per month for 500 lead data
   syncs per month"*, scaling to 300,000. At Nibhana's roughly 2,400 leads a
   month the licence cost is trivial; the licence cost is not the problem with
   this route.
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

### 8.1 · The article she sent is the wrong one, and the right one exists

This is the part to read if nothing else in this section is read.

**The URL she sent describes a feature that cannot serve her use case.** The
page is LeadChain's *Facebook Conversions API* chain, and what it connects is a
Facebook ad account and a **Meta Pixel** — which the article itself glosses as
*"a data set added to your website that tracks the actions people take"*. It
synchronises from *"the Leads, Contacts, or Deals module"*, and its three
mandatory mappings are *"Event Name"*, *"Event Time"* and *"Event Source"*,
the last described as *"the channel where the event occurred, such as by phone
call, email, or in-store visit"*. Read the whole page and there is **no mention
of WhatsApp, Click-to-WhatsApp, `ctwa_clid`, business messaging, or a WABA
dataset anywhere in it**. It is the website-and-offline-conversions variant.
Pointed at Nibhana's Click-to-WhatsApp leads it would have nothing to match on.

**But LeadChain has a second, different chain that does exactly what she
wants, and this is the correction to the earlier draft.** LeadChain's chain
catalogue lists *"WhatsApp Leads"* and *"WhatsApp Conversions"* as two separate
integrations, and the WhatsApp Conversions article is unambiguous about the
mechanism: *"When a conversion event takes place, such as a lead being marked as
closed won, the information is sent back to Meta"*, and *"Zoho CRM pushes the
conversion data back to Meta via LeadChain."* It asks for a Business Manager
account, a *"connected Whatsapp business account"* and a **dataset** — with an
*"+ Add Dataset"* button to create one — and it names **CTWA click ID** as one
of the three fields to map by hand. On the inbound side, the WhatsApp Leads
chain captures *"Name, Phone Number, and CTWA Click ID"* against an existing
WABA, which the setup connects rather than migrates.

So, stated plainly: **the "connect with Zoho" option does not collapse. It
works.** Anyone who told her ads team otherwise — including an earlier reading
of this document — was wrong, and the reason for the error is instructive: the
article she was given is genuinely the wrong one for her business, and judging
LeadChain by it understates what LeadChain does.

The case against the Zoho route is therefore not capability and not price. It
is these four things, and they are narrower and more defensible:

| | The Zoho route's actual limitation |
|---|---|
| **Event vocabulary** | The WhatsApp Conversions chain offers a choice of **two** event names, `Lead` or `Purchase`. Meta's own endpoint accepts fourteen. The event this document recommends — `QualifiedLead` on a logged visit — **is not on Zoho's list.** Her specific question was how to tell Meta about a booked appointment; the Zoho route cannot express "they turned up" as anything other than a generic `Lead` |
| **Trigger** | The push fires on the CRM's **Closed Won** stage. Our stage vocabulary is `inquiry \| quotation \| order_placed` and the signal we want comes from `CheckIn`, `Quote` and `Sale` rather than a stage transition at all. Mapping our model onto Zoho's trigger means inventing stages whose only purpose is to fire Zoho |
| **The record system** | It pushes *from Zoho CRM*. That means the lead, the click id and the outcome must all live in Zoho — a second CRM, synchronised with ours, with `ctwa_clid` surviving the join intact. Every sync boundary is a place the click id can be dropped, and a dropped click id is an event that matches nothing |
| **Value-based signal** | Nothing in the documentation indicates the `value` and `currency` parameters can be mapped, which [§6](#6-identity-matching-and-the-part-that-quietly-breaks) establishes is the requirement for weighting an audience by revenue. **Unverified** rather than refuted — but it is the thing she asked for, and it is not visible in the product |

Which leaves the recommendation where it was, on firmer ground. We already hold
the click id, the visit, the quote and the sale **in one database with the links
between them already recorded**. Calling Meta's endpoint directly costs us the
build in [§9](#9-rough-build-size) and buys the full fourteen-event vocabulary,
the `value` parameter, and our own choice of trigger. Routing via Zoho costs a
second CRM, a federation problem, and a two-word event vocabulary. The right
summary for her ads team is not *"Zoho can't do this"* — it can — but **"Zoho
would do a cruder version of this, and only if we first moved the customer
record into Zoho."**

## 9 · Rough build size

Assuming her ads team supplies the dataset, the token and the campaign change.

| | Work | Size |
|---|---|---|
| **A** | Hash/normalise utility for phone, email, external id, with tests. The silent-failure surface, so it gets tested first | 1–2 days |
| **B** | `MetaConversionEvent` ledger model + migration — what was sent, when, which `event_id`, what Meta answered. Without it, a redeploy re-sends a month of sales. Needs an `expiredAt` terminal state: per [§6](#6-identity-matching-and-the-part-that-quietly-breaks) an event older than seven days can never be sent and must stop being retried rather than poisoning later batches | 1–1.5 days |
| **C** | Sender service over the existing `MetaGraphClient.postForIntegration`, with retry and dead-lettering on the pattern the Meta lead-fetch jobs already use. Batches must be composed so that no request mixes a stale event in with fresh ones | 3–4 days |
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
- **It cannot start from history, and this is new to this document.** There is
  no way to seed the feature with the last six months of visits and sales:
  Meta rejects any event whose `event_time` is more than seven days old, and
  rejects the whole request if one event in it is
  ([§6](#6-identity-matching-and-the-part-that-quietly-breaks)). The signal
  begins accumulating on the day we switch the sender on and not one day
  earlier, which pushes the first honest read of "did it work" out by the
  learning period *plus* the time it takes to bank enough events. Budget the
  expectation accordingly.
- **An outage is permanent data loss, not deferred data.** Same cause. If the
  sender is broken for a fortnight, those conversions can never be reported.
  That raises the value of item **F**'s visibility screen from convenience to
  necessity.

## 11 · Open questions for her ads team

Each of these blocks something. They are in the order we need them.

1. **Which objective do the live campaigns use — Click-to-WhatsApp, or Instant
   Forms, or both?** Decides the endpoint, the identifier and the permission
   set. Everything below depends on this answer.
2. **Which single outcome should Meta optimise for** — visit, quote or purchase?
   Only one can be the optimisation event, and [§10](#10-what-this-will-not-do)
   explains why purchase may be too thin.
3. **What attribution setting is configured on the ad account?** Revised — this
   used to ask what Meta says the `ctwa_clid` window is, and the answer is that
   Meta publishes no window for it at all. The question that actually has an
   answer is this one, and her ads team can read it off Ads Manager without
   asking anybody: the account default is seven-day click and one-day view, and
   practitioners hold that this is what governs. **Also worth asking their Meta
   rep: is India inside the "subset of countries" where the hashed-customer-
   information path attributes at all?** Meta states the restriction and does
   not publish the list ([§6](#6-identity-matching-and-the-part-that-quietly-breaks)).
   If India is outside it, `ctwa_clid` is our only usable identifier — which
   our architecture already assumes, but it would make consent for hashed phone
   numbers largely pointless to collect for this purpose.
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
10. **Is anyone at Nibhana already paying for Zoho?** Added 3 December. If a Zoho
    CRM licence and the customer record already live there, the calculus in
    [§8.1](#81-the-article-she-sent-is-the-wrong-one-and-the-right-one-exists)
    shifts and LeadChain's WhatsApp Conversions chain becomes a cheap fortnight-
    one stopgap while we build the real thing — accepting its two-event
    vocabulary. If Zoho is not already in use, this is the expensive route and
    there is no reason to start.
11. **Is a generic `Lead` event acceptable to them, or do they specifically need
    `QualifiedLead`?** Added 3 December. This is the dividing line between what
    Zoho can express and what only a direct integration can
    ([§8.1](#81-the-article-she-sent-is-the-wrong-one-and-the-right-one-exists)).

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
