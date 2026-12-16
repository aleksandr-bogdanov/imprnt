# Logins and usage

Implementation status · ✅ implemented with automated coverage · ⚠️ incomplete or manual verification · 🔲 not built · 📐 a principle, no code test

## In one minute

- Each machine keeps **its own login** for each plan: Claude and ChatGPT. A per-token **key** needs no login. The default setup uses paid OpenRouter credit, with no Claude or ChatGPT subscription ([`X13`](000-everywhere.md)). `LG01`
- A person logs a machine in **from the phone**: a press on the Board, a link in General. The engine's own login runs **on that machine**. `LG03` `LG04`
- The Hub notices a **broken login by itself** and tells **every person** who uses it. Anyone can fix it. `LG08` `LG11`
- A **used-up plan window** is handled like a broken login. Before that, **background work pauses** and people's messages go first. `LG14` `LG15`
- A **key out of credit** says so, in the chat and on the Board, with what to do. Its messages wait and go on once credit is back. `LG40`
- The Board shows **every provider**: its plan windows or its spend, its chats, and its usage over time. Every turn records its **cost**, and the Board shows **each chat's cost**, on a plan **at API prices**. `LG17` `LG19` `LG20`
- A **tool** a chat uses through MCP signs in **once per person, from the phone**. The Hub keeps that login alive for **every chat** of the person, on every machine, and it acts **only in that person's own turns**. The Board shows **which account** a tool login uses. `LG29` `LG30` `LG31` `LG41` [`X43`](000-everywhere.md)

Words on this page:
- **Provider**: the company that serves a model: Anthropic for Claude, OpenAI for ChatGPT, or a per-token service such as OpenRouter.
- **Login**: a plan's sign-in on one machine, kept where that engine keeps it.
- **Key**: a per-token API key. It has no login, no plan window, and a price per token.
- **Plan window**: a plan's usage limit over **5 hours** and over **a week**, in percent used.
- **Background work threshold, notice line, hold line**: 3 percentages on each plan preset. At each one, the Hub does more to save the plan.
- **Background work**: work no person waits for: harvests, a watcher's triage, messages no person started. A watcher's checks and price alerts use no model and never wait ([`WA41`](216-watchers.md)).
- **General**: each person's main chat. **Board**: the Hub's web page.
- **Tool**: an outside service a chat uses through MCP, such as a task app or a calendar.
- **Tool login**: one person's sign-in to one tool. It is not a plan login and has no plan window.

```mermaid
flowchart TD
  LG08{"`Did a **real reply or start** fail on a login?`"} -- yes --> LG11["`**One line in General** for each person who uses it`"]
  LG11 --> LG03["`A person presses **Sign in** on the Board`"]
  LG03 --> LG04["`The machine runs the **engine's own login**. Link and code in General and on the Board`"]
  LG04 --> LG05{"`Did the person sign in within **15 minutes**?`"}
  LG05 -- no --> LG05b["`The code **expires**. Press again`"]
  LG05 -- yes --> LG13{"`Does the **next real reply** work?`"}
  LG13 -- yes --> LG13b["`**Works again**, said to each person told`"]
  LG13 -- no --> LG11
  LG14["`The hub **reads a plan window**`"] --> LG16q{"`Is it at the **hold line**?`"}
  LG16q -- yes --> LG16["`**Everything waits** for the reset`"]
  LG16q -- no --> LG23q{"`Is it at the **notice line**?`"}
  LG23q -- yes --> LG14b["`**One line** to each person`"] --> LG15q
  LG23q -- no --> LG15q{"`Is it at the **background work threshold**?`"}
  LG15q -- yes --> LG15["`**Background work waits**. People's messages go first`"]
  LG15q -- no --> LG15b["`Everything runs`"]
  LG40q{"`Did a key's provider say its account is **out of credit**?`"} -- yes --> LG40["`**Out of credit** in the chat and on the Board. Messages **wait**`"]
  LG40 --> LG40r{"`Does the **next try**, every **30 minutes**, work?`"}
  LG40r -- yes --> LG40b["`The chat **goes on**, and says the credit is back`"]
  LG40r -- no --> LG40w["`Messages **keep waiting**. Nothing is lost`"] --> LG40r
```

> [!warning] Not true yet
> - `LG02` `LG03` `LG05` `LG11` `LG15` `LG16` `LG20` `LG22` `LG23` `LG26`: their clauses marked ⚠️ have tagged tests but are not verified in full.
> - `LG33` a tool with a fixed key needing no tool login has tagged tests, but is not yet verified in full; the key kept in the secret store and acting only in its person's own turns are done.
> - Table rows or settings marked for `LG07` `LG17` `LG28` are not yet verified in full.

## Where does it live, and how do I start it?

- **The Hub** owns logins and usage. It runs each engine's own login on the right machine and notices broken logins. It reads plan windows and records each turn's tokens, price and cost.
- **Board:** the **Sign in**, **Sign in again**, **Renew** and **Change** buttons, on the Status page and on each provider's page. The Status page shows every provider, and every person's tool logins. 🔲
- **General:** gets the warning lines and the login link.
- **The Board** holds each login, key, price and plan line.
- **MCP and CLI:** none. A chat never starts, holds or sees a tool login. It only gets the tool's answers.

## How does a machine log in?

- A login is **one plan on one machine**. Every machine that runs that engine has its own. ✅ `LG01`
- A login may serve **every person**, or each person may have **their own**. ⚠️ `LG02`
- A person logs a machine in **from the phone**, through **General and the Board**. Nobody types a command or connects to the machine. ⚠️ `LG03`
- The engine's **own login** runs on that machine. The login lands **where that machine keeps it**, and is never copied, exported or moved. ✅ `LG04`
- The login **finishes when the browser sign-in finishes**. The Board's page **follows it by itself**: the link, the code being checked and the result appear without a reload, and a half-typed code stays. ⚠️ `LG05`
- **When** a person presses **Cancel**, the login stops, a plan's or a tool's, and nothing of it is kept. ✅ `LG06`
- A login link and its code, for a plan or a tool, work for **15 minutes**. ✅ `LG07`
- The Hub shows a login link **only if it points to the provider's own site**. ⚠️ `LG26`
- A provider's page lists **every machine that can hold its login**, from the settings. A machine without one offers **Sign in**. ✅ `LG10`

## How does a chat sign in to a tool?

```mermaid
flowchart TD
  LG34{"`Does a tool **refuse its login**, or have **none**?`"} -- yes --> LG34b["`**One line in General** for that person, with the link`"]
  LG34b --> LG30["`The person taps the link and signs in on the **tool's own site**`"]
  LG30 --> LG30r["`The browser returns over **HTTPS** to the main machine's **Tailscale ts.net name**, inside Tailscale`"]
  LG30r --> LG07{"`Did the person sign in within **15 minutes**?`"}
  LG07 -- no --> LG07b["`The link **expires**. Ask a chat to use the tool, or press **Sign in**`"]
  LG07 -- yes --> LG32["`**Every chat** of the person has the tool, no restart`"]
  LG32 --> LG31["`The hub **renews it** before it runs out, **once**`"]
  LG31 --> LG31q{"`Was the **renewal refused**?`"}
  LG31q -- yes --> LG34b
  LG31q -- no --> LG32
```

- A tool login is **one person's sign-in to one tool**. Every chat of that person, on **every machine and every engine**, uses the same one. The **Hub keeps it**, and a chat never sees it. It acts **only in that person's own turns**: a turn another person started, in that chat or through a message from another person's chat, runs without it ([`X43`](000-everywhere.md)). Each call's turn is **the turn of the engine making the call**, never another turn running in the same chat at the same time, such as a **Fix with an agent**. ✅ `LG29`
- A person signs a tool in **from the phone**: tap the link in General, or press **Sign in** on the Board, then sign in on the tool's own site. The sign-in **comes back to the main machine by HTTPS**, at its **Tailscale ts.net name**, using **Tailscale's certificate** ([`IH25`](200-install-hub.md)). The return address is reachable **only inside Tailscale**; the phone must be connected to it. Once setup is complete, sign-in needs no code to paste or command to run. Setup grants the Hub account Tailscale operator access. The HTTPS listener has its own reserved port, separate from the Board’s configurable port. When the tailnet has not enabled HTTPS Certificates, the Board says how to enable it and starts no sign-in. When certificate access is refused, it instead names the exact `sudo tailscale set --operator=<account>` repair command for the main machine and starts no sign-in. ✅ `LG30`
- **One renewer.** The Hub renews a tool login **before it runs out**, once for the person, never once per chat. ✅ `LG31`
- A new or renewed login reaches **every chat of the person immediately**, with no restart. A chat in the middle of an answer keeps going. ✅ `LG32`
- A tool that takes a **fixed key** instead of a sign-in needs no tool login. ⚠️ `LG33`
- The key is in the **secret store**, typed on the Board, and the person's MCP file names only the tool ([`SE21`](219-secrets.md)). ✅ `LG33`
- That key, too, acts **only in that person's own turns** ([`X43`](000-everywhere.md)). ✅ `LG33`

## What if a tool login breaks?

- The Hub notices a **refused or missing tool login by itself**, from any chat or from its own renewal, and tells **that person once** in General, with the link. Never one line per chat. ✅ `LG34`
- While it is broken, the person's chats **keep answering without that tool**. Nothing waits on a tool. ✅ `LG35`
- **When** a person asks for something that needs a broken tool login, the Hub posts **a fresh login link** with the answer, which works as long as `LG07` says. It is an answer to the person, so quiet hours do not hold it. The notice of `LG34` itself follows quiet hours ([`X26`](000-everywhere.md)). ✅ `LG42`
- **When** the tool works again, the person gets **one line**, and the Board warning ends. ✅ `LG36`

## When does a login work, and what if it breaks?

- A login reads **"logged in" only after a real reply** proved it. Nothing runs only to test a login. ✅ `LG09`
- The Hub **notices a broken or missing login by itself**: a refused reply, or no login at a start. ✅ `LG08`
- **When** a shared login breaks, **every person** who uses it gets **one line in General** for each machine. **Anyone** can fix it. ⚠️ `LG11`
- The warning stays **only while the login is broken**. **When** a real reply works again, each person told gets one line. ✅ `LG13`
- Messages that come while a login is broken wait, and none is lost: [`MS25`](201-message.md).
- **If** a provider fails, people hear of it only on a **second failure**. Then the Hub tries again every **5 minutes**. ✅ `LG28`
- A locked Mac keychain: the page [`SR`](215-self-repair.md).

## What happens as a plan fills up?

- A **used-up plan window** is handled **like a broken login**: one line per person, never one per chat. Its 3 lines sit on **each preset**. ✅ `LG14`
- **At the background work threshold**, background work **waits**. People's messages, and messages a person's request started, **go first**. A harvest follows [`HV25`](104-harvest.md). ⚠️ `LG15`
- **At the hold line**, **everything waits** for the window's reset, and each person gets one line. Waiting messages: [`MS25`](201-message.md). To go on before the reset, a person changes the chat's agent setup on its **Board page** ([`BD54`](218-the-board.md)), which works while the chat's agent cannot run. ⚠️ `LG16`
- **At the notice line**, each person gets **one line**, and the Status page shows a warning. A higher reading does not repeat the line. ⚠️ `LG23`
- The Hub reads the ChatGPT plan windows **every hour**, between replies, on a machine that runs a Codex chat. A Codex key job using that login's engine home also holds the reading until it ends. ✅ `LG27`
- A **key has no plan window** and never pauses for one. A key out of credit is `LG40`. ✅ `LG25`
- A key's **spend limit** is set at its provider, on the provider's own site. The Hub sets none.
- A council seat that waits for its window is in [`CO`](210-councils.md).

## What if a key runs out of credit?

- **When** a key's provider says the account has **no credit left**, the chat that waits gets an **"out of credit"** warning that says what to do: add credit at the provider, or change the chat's agent setup on its Board page ([`BD54`](218-the-board.md)). The Board shows the same warning on the key's provider. **When** it touches many chats, each person is told once, in a line that names them ([`X35`](000-everywhere.md)). ✅ `LG40`
- The waiting messages **are kept**, and none is lost ([`MS25`](201-message.md)). The Hub **tries again** every **30 minutes** by default. **When** a try works, the warning ends, each person told gets one line, and the chat **goes on** with the waiting messages. ✅ `LG40`

## What does the Board show?

- The Status page shows **every provider** with its chats and tokens. A plan shows its **5-hour and weekly windows**, a key its **spend over 7 days**. ✅ `LG17`
- The Status page and each chat's Board page show **each chat's cost** over the spend period, for example this week ([`BD58`](218-the-board.md)). A cost is **shown only**: it limits nothing and pauses nothing. ✅ `LG17`
- Every percentage says **used**: "40 percent used". A plan without a 5-hour limit says so. ✅ `LG18`
- A provider's page shows its **usage over time** (see [`GF`](217-grafana.md)) and **which chats and workers use it**. ⚠️ `LG20`
- Each person's page in Settings lists their **tool logins**, each with **the account** it is signed in to, with **Sign in**, **Change account** and **Cancel**. A Change account press starts a new login, so a person can sign in to another account. Status lists each **plan login**'s account on its provider where its engine tells it, and a tool login that needs a person shows on Status as a warning with **Sign in**. A chat's MCP list ([`BD37`](218-the-board.md)) shows the state of its tools. ✅ `LG38` `LG41`
- Every turn records its **tokens**, and its **price** on a key. ✅ `LG19`
- Every turn also records its **cost**, on a plan too. A Claude Code turn records the cost Claude Code reports, which is at API prices also on a plan. A turn on any other engine costs its tokens times the provider's recorded price (`LG22`). A cost on a plan is marked **at API prices**. With no price known, it says **"no price recorded"**, never 0. ✅ `LG19`
- A key's spend comes from **the provider's real prices**. The default OpenRouter setup ([`X13`](000-everywhere.md)) **ships with its model's price**, input, cached input and output, so a fresh household's turns record a real cost. Without a price, the Board says **"no price recorded"**, never 0. ⚠️ `LG22`
- For a model on OpenRouter's list, every turn is priced from **that list**, at the hour it ran, and the preset's card shows the price in dollars per million tokens. **Nobody types a price.** The price in the settings counts only while the list cannot be read or lacks the model. ✅ `LG22`

## What do people see?

Every line comes from the text catalog ([`X18`](000-everywhere.md) [`X22`](000-everywhere.md)).

| When | The line | ID |
|---|---|---|
| Login broken | {provider} on {machine} needs a new sign-in. Open the Board {address} and press {button}. | `LG11` |
| No login yet | {provider} on {machine} has no login. Open the Board {address} and press {button}. | `LG11` |
| After the press, ChatGPT | {provider} on {machine} needs a new sign-in. Open {link} and enter the code {code}. The code works for 15 minutes. | `LG04` |
| After the press, Claude ⚠️ | {provider} on {machine} needs a new sign-in. Open {link}, approve it, and paste the code it shows on the Board {address}. The link works for 15 minutes. | `LG05` |
| Works again | {provider} on {machine} works again. | `LG13` |
| First login | {provider} on {machine} is signed in. | `LG13` |
| Notice line | {provider} plan: {percent}% used. Background work is paused. | `LG23` |
| Hold line ⚠️ | {provider}: the plan's usage window is used up. Messages are waiting and nothing is lost. I try again every {n} s and will say when it works. To go on now, change the chat's agent setup on its Board page, or set a fallback setup ([`EN32`](207-engines-and-presets.md)). | `LG16` |
| Out of credit ✅ | {provider}: the key's account is out of credit, so messages in {chats} wait. Nothing is lost. Add credit on {provider}'s site, or change the chat's agent setup on its Board page. I try again every {n} min. | `LG40` |
| Credit back ✅ | {provider} has credit again. Answering now. | `LG40` |
| Board, out of credit ✅ | out of credit since {time} · add credit on the provider's site | `LG40` |
| Key refused | {provider} refused the key, so messages in {chats} wait. Set it again on the Board. | `LG11` |
| Key works again | {provider} key works again. Answering now. | `LG13` |
| Board, key refused | {provider}: the key was refused. Under it: Set the key again under Settings, Keys and logins. | `LG11` |
| Board, a provider failing | {provider}: {count} failed tries in a row. Last cause: {cause}. · after 1: {provider}: 1 failed try. Last cause: {cause}. Under it: The Hub tries again every {minutes} min. | `LG28` |
| Board, login rows | Sign in · Sign-in starting · Waiting for your sign-in · Not working since {time}: {why} · Not checked: machine offline · Signed in, checked {time} · Not checked yet | `LG09` |
| Tool login broken ✅ | {tool} needs a new login, so your chats work without it for now. Open {link} and sign in. The link works for 15 minutes. | `LG34` |
| No tool login yet ✅ | {tool} has no login yet. Open {link} and sign in. The link works for 15 minutes. | `LG34` |
| Tool works again ✅ | {tool} is signed in again. Every chat has it. | `LG36` |
| A chat asked to use a broken tool ✅ | {tool} needs a new login. Open {link} and sign in. The link works for 15 minutes. | `LG42` |
| Board, Tailscale certificate access refused ✅ | Tool sign-in needs certificate access. On the main machine, run sudo tailscale set --operator={account}. The Board has no button for it | `LG30` |
| Board, Tailscale HTTPS disabled ✅ | Tool sign-in needs Tailscale HTTPS. Turn on HTTPS Certificates on the DNS page of the Tailscale admin console. The Board has no button for it | `LG30` |
| Board, tool login rows ✅ | Signed in, renewed {time} · Needs a sign-in since {time} · Waiting for your sign-in · Sign in · Cancel | `LG38` |
| Board, login account ✅ | Signed in as {account} · Account unknown · button **Change account** on a tool, **Change** on a plan login | `LG41` |
| Board, quota | 5 hours: {n} percent used, resets {when} · Week: {n} percent used · no reading yet · Spent, 7 days · no price recorded | `LG17` |
| Board, a chat's cost ✅ | Cost, {period}: {cost} · {cost} at API prices · no price recorded | `LG17` `LG19` [`BD58`](218-the-board.md) |

A message that waits on a refused login, a refused key or a used-up plan shows the "Login refused", "Key refused" or "Plan used up" line of [`MS15`](201-message.md).

## Settings

| Setting | What it does | Default | Where |
|---|---|---|---|
| Login | One plan's login, the person it belongs to (or everyone), and the machines that keep it. | none: no chat runs on that plan | Board |
| Key | One provider's per-token key. | install asks for an OpenRouter key from an account with credit for the default setup; without it, that setup cannot run | install, Board |
| Background work threshold | At this plan percentage, background work waits. | 85% | each plan preset, Board |
| Notice line | At this plan percentage, each person gets one line. | 95% | each plan preset, Board |
| Hold line | At this plan percentage, everything waits for the reset. | 100% | each plan preset, Board |
| Prices | What a model costs per million tokens (`LG22`). | OpenRouter's list. Default OpenRouter model: $0.05 input, $0.018 cached input, $0.48 output per million tokens. Otherwise the engine's own figure, else "no price recorded". | none |
| Tool | One MCP tool a person's chats use, and whether it signs in or takes a key. | the tools in the person's own MCP file | Board |
| Provider retry wait | How long the Hub waits before it tries a refused login or provider again (`LG28`). | 5 minutes | Board |
| Failures before telling ⚠️ | How many failures of a provider in a row before people hear of it (`LG28`). | 2 | Board |
| Sign-in link life ⚠️ | How long a login link and its code work, for a plan and for a tool (`LG07`). | 15 minutes | Board |
| ChatGPT plan check ✅ | How often the Hub reads the ChatGPT plan windows (`LG27`). | 1 hour | Board |
| Out-of-credit retry ✅ | How often the Hub tries a key that is out of credit again (`LG40`). | 30 minutes | Board |
| Days of spend shown ⚠️ | How many days of a key's spend, and of each chat's cost, the Status page and a chat's page show (`LG17` [`BD58`](218-the-board.md)). | 7 days | Board |

## Acceptance tests

The build turns each of these into an automated test.

- Open the Status page: each provider shows its windows or its spend, and every percentage says "used".
- On a provider's page, press **Sign in** on a machine without a login: the link reaches General and the Board.
- Let a plan reach its background work threshold: chats still answer you, a watcher's triage waits while its price alerts still arrive, and the 3:00 harvest is skipped.
- Sign a tool out on its own site, then ask a chat to use it: one line with a link reaches General. Sign in, and the next message in any chat uses the tool, with no restart. 🔲
- Use a key whose account has no credit, and write in its chat: the chat and the Board say "out of credit" with what to do. Add credit: within 30 minutes the waiting message is answered, with no new message. 🔲
- Sign a tool in with a test account: the Board shows that account beside the tool. Press **Change**, sign in with a second account: the Board shows the second. 🔲
- Set quiet hours that start now, sign a tool out on its own site, then ask a chat to use it: the answer carries a fresh login link, and the General notice comes when quiet hours end. 🔲
- Let a plan reach its hold line, then change the chat's agent setup to a key on its Board page: the waiting message is answered on the key before the reset. 🔲
- Write in a Claude Code chat on a plan and in an OpenCode chat on a key: the Status page and each chat's page show a cost for each, the plan's marked at API prices. Remove the key's model price: that chat says "no price recorded", never 0. 🔲
- Sign a tool in for one person, then let another person write in that person's chat and ask for the tool: the turn runs without it. The first person asks the same: the tool answers. 🔲

<details><summary>Retired rules</summary>

- A scan for a second copy of a login → removed (6 Oct)
- A password on the Board → none, it is reachable on the private network only (4 Oct)
- Renew a login with a command over the network → from the phone, on the Board (5 Oct)
- Never touch a login at all → the engine's own refresh in place is expected (4 Oct)
- The ChatGPT plan on one machine only → every machine that keeps the login (5 Oct)
- A harvest waits at the background work threshold → the 3:00 harvest is skipped, [`HV25`](104-harvest.md) (1 Nov)
- A chat asked to use a broken tool points to the line in General → the answer carries a fresh login link, `LG42` (7 Nov)
- A tool login link works for 15 minutes, `LG37`, and Cancel keeps nothing of a tool sign-in, `LG39` → one rule for plans and tools, `LG07` `LG06` (29 Nov)
- A Status warning past the notice line, `LG24` → part of `LG23` (29 Nov)
- The login line names the Board's button, `LG12` → the line's own {button} (29 Nov)
- A provider's page address names the provider, `LG21`, and usage by day, hour or 15 minutes with a total on hover → left to the design, not rules (29 Nov)
- A turn on a plan has no price, `LG19` → every turn records its cost, at API prices on a plan, and the Board shows each chat's cost, `LG17` [`BD58`](218-the-board.md) (29 Nov)
- A tool login or a tool's fixed key works for every chat of its person, whoever writes → only in that person's own turns, never in a turn another person started, `LG29` `LG33` [`X43`](000-everywhere.md) (29 Nov)
- A tool's fixed key stays in the person's MCP file → in the secret store, typed on the Board, `LG33` [`SE21`](219-secrets.md) (29 Nov)
- The out-of-credit line said the chats wait → the messages in them wait, `LG40` (4 Dec)
- Prices were typed on the Board, each from a date → read from OpenRouter's list, `LG22` (16 Dec)
- The default setup ships with no price, so its turns record none → with its model's OpenRouter price, which the Board can change, `LG22` (4 Dec)

</details>
