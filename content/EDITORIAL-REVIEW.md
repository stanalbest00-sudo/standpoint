# Editorial review — waiting for Stan

Checked 25 November 2026. Nothing on this list is shown on the public site.

## Needs a decision

| Item | What's needed |
|---|---|
| Second Facebook link | The YouTube channel header lists two Facebook share links. `1EUCKCXk91` → "Standpoint Seychelles" page (1,751 followers) is on the site. `1HDj6gvoqC` → profile `61587250535655` shows no public name. Is it an official Standpoint account? |
| Poster handle `@standpointseychelles` | Episode posters show this handle next to TikTok/Instagram icons, but TikTok has no such account; the YouTube channel links TikTok `@standpoint.sey` (on the site). Is there an Instagram account to add? |
| WhatsApp Channel | The YouTube channel also links a WhatsApp Channel (`whatsapp.com/channel/0029VbBrvUn9Bb5uvk4qnt1E`). Add it as a "Follow on WhatsApp" button? |
| Owner email | Not yet supplied; the site uses WhatsApp as the public contact. |
| Mass Sport Extravaganza poster and recap | Not supplied. The site lists only the advertised activities. Send the poster and recap to feature them. |
| Founding meeting photos / launch photographs | None supplied. Real event photos would strengthen Our Work. |

## Episodes imported as `review` (in `src/data/episodes.json`)

All are verified videos on the official YouTube channel. To publish one, confirm the detail
below, set `"status": "published"` and run `scripts/fetch_thumbnails.py` and `scripts/check.py`.

| Video | Title | What's missing |
|---|---|---|
| `9ZxMu2lTdtA` (5 Oct) | Sesel i pou lekel? Devlopman ek loportinite – Part 2 | Labelled **EP 26**, as is the 19 Oct release. Confirm numbering. |
| `U3J6BG-6ttQ` (19 Oct) | Kwa ki pe touy nou Seselwa ek nou Kreol? | Also labelled **EP 26**. Confirm numbering. |
| `vtr2-7macGM` (12 Oct) | Se sa ki Seselwa pe dir lo bann size ki konsern zot | Looks like street interviews, not an episode. Confirm format. |
| `cIDHX9doXyw` | Breaking the Cycle (Ep 7, Part 1) | Broadcast date. Ep 8 already links to it as Part 1. |
| `8K1VD2tM3P0` | Is the New Generation Ready to Lead? (Ep 13) | Broadcast date. |
| `Dro7oKOoP44` | Eski Bann Vye Dirizan In Pare Pou Pas Dirizans Ek Nouvo Zenerasyon? | Broadcast date and episode number. |
| `aYUa9QMy57c` | Merit or Connections? (Ep 15) | Broadcast date. |
| `29DK4x4aP3w` | Merit Ouswa Koneksyon? – Part 2 (Ep 16) | Broadcast date. |
| `h4ZxRLlE66I` | Lepase Pa Kapab Vin Vizyon En Pep (Ep 18) | Broadcast date, and check the four chapter timestamps (04:01, 07:16, 58:44, 1:28:46) against the replay. |
| `3Q4pSIFHA_c`, `yskDz7E9xAM` | Live Podcast: Mass Sport Extravaganza 2026 | Two streams with the same title. Confirm dates and whether each is a preview or coverage from 22 August. |
| `AakAgm--eAE`, `fjcBbb-sOq4`, `wWn2lG-5j0g`, `SzjY_iUqDaQ`, `pbJauG-57do`, `67neSnGnz30` | Ep 6, 9, 10, 11, 19, 20 | Not in the handover leads. Broadcast dates. |

## Leads with no match yet

- Freedom of expression in Seychelles — no matching title on the official channel.
- Political culture as a barrier, Parts 1 and 2 — no exact match (Ep 9–10 "Productivity vs/and Politics" may be related).
- Short-form discussion on salary increases and personal income tax (November) — no matching YouTube upload; may be a TikTok or Facebook clip.
- Episode 25–28 artwork — the YouTube posters match EP 25, 27 and 28; EP 26 is ambiguous (above).

## Visitor question form (Cloudflare D1): owner decisions needed before it goes live

The form stays hidden until a Worker address is added to `src/data/site.json`. Before that, please decide:

| Item | What's needed |
|---|---|
| Privacy notice wording (`src/pages/privacy.html`) | A draft written in plain language. The owner, and ideally a legal adviser, must approve it. Please check the Seychelles data-protection rules on holding personal data and on storing it outside Seychelles (Cloudflare servers may be in North America). |
| Retention | Draft: contact details removed after 90 days, the question deleted after 365 days. Is that right? |
| On-air promise | The notice says "if we use your question on air, we will not say your name unless you asked us to". Is that the policy? |
| Who reads the questions | The notice says "the small team that runs the programme". Who exactly will have the Cloudflare sign-in? |
| Deletion requests | Who answers WhatsApp deletion requests, and how fast? |
| Kreol version | The notice is English only. Do you want a Kreol Seselwa version? |
| Google Fonts | The site loads fonts from Google, which receives visitors' IP addresses (the notice says so). We can self-host the fonts to remove that. |
