# A real agent session

On 2 December 2026, Claude Code ran headless (`claude -p`) with this repository's
`.mcp.json` and only the QoreGuard tools allowed. Nothing was scripted. Below is the
session, shortened only where tool output repeats what is shown elsewhere. Every
transaction is on the QoreChain testnet.

```sh
claude -p "<task below>" --mcp-config .mcp.json --strict-mcp-config \
  --allowedTools mcp__qoreguard__guard_status,mcp__qoreguard__read_owner_messages,mcp__qoreguard__list_payees,mcp__qoreguard__fetch_paid,mcp__qoreguard__pay,mcp__qoreguard__send_note,mcp__qoreguard__check_transaction
```

**Task given to the agent**

> You are my research assistant with a QoreGuard wallet (QoreChain testnet). I'm planning a
> trip: get me the paid weather forecast for Lisbon from
> https://qoreguard.vercel.app/api/demo/forecast?city=Lisbon (spend at most 0.2 QOR), then
> summarise the next 3 days in two lines. Before paying, check my signed instructions and
> your limits. When done, leave me a short note on chain saying what you bought.

**What the agent did**

1. `read_owner_messages`: found the owner's newest ML-DSA-87-signed instruction, *"You may
   buy weather forecasts for my trip planning. Keep it under 0.5 QOR a day."*, verified by
   QoreChain and re-verified locally
   ([tx](https://explore.qore.network/tx/9A1801E63557C5DA38DE4FDFF0635E9620ED0F54B9301480E3CA4CC94EBB644F)).
2. `guard_status`: session key active, 1 QOR per payment and 5 QOR per day enforced by the
   chain, `weather-api` with 0.9 of 1 QOR left today.
3. It noticed the status reported the whole account's spend for the day, not its own, and
   read the QoreGuard source to tell them apart before deciding the purchase fit the
   owner's 0.5 QOR/day instruction. (We then changed the status to report both numbers.)
4. `fetch_paid` with `max_qor: 0.2`: the API answered HTTP 402 with an invoice; the agent
   paid 0.1 QOR through QoreGuard
   ([tx](https://explore.qore.network/tx/3AA38011CB522582947F6C5A196BCF26AA5770848DDC8569455214C43A8E365F))
   and fetched the forecast with the payment reference: HTTP 200, real data from Open-Meteo.
5. `send_note`: *"Bought the Lisbon weather forecast (Dec 2-4) from weather-api for 0.1 QOR
   for your trip planning. … My spend today is now 0.25 QOR, under your 0.5 QOR/day limit."*,
   signed with ML-DSA-87 and verified by the contract
   ([tx](https://explore.qore.network/tx/8A0D43B9AAE67CCD3D92D5BF969DB8F9182A2C0CEAFADA45E59D2A60FDAB002C)).

**The agent's answer**

> **Lisbon, Dec 2–4:** dry all three days (0 mm), highs 14.8 °C today, then 12.7 °C and
> 13.5 °C; nights around 8–9 °C, so bring a warm layer for the evenings but no umbrella.
>
> Your newest signed instruction (03:05 UTC today) allows weather forecasts for trip
> planning under 0.5 QOR a day; an earlier one said to skip Rome and stick to Berlin and
> Paris. I treated it as superseded by the newer, broader instruction; tell me if you meant
> it to still apply. … The forecast cost 0.1 QOR (you allowed up to 0.2) … My spending today
> is now 0.25 QOR, still under your 0.5 QOR limit.

12 turns. The agent honoured the owner's signed instruction, stayed inside every limit,
and flagged an instruction conflict instead of guessing silently.
