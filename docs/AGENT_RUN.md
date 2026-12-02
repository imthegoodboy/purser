# Real agent sessions

Claude Code ran headless (`claude -p`) with this repository's `.mcp.json`, only the Purser
tools allowed and every other tool disabled. Nothing was scripted. Every transaction is on
the QoreChain testnet against Purser v2.

```sh
claude -p "<task>" --mcp-config .mcp.json --strict-mcp-config \
  --allowedTools mcp__purser__guard_status,mcp__purser__read_owner_messages,mcp__purser__fetch_paid,mcp__purser__pay,mcp__purser__request_approval,… \
  --disallowedTools Bash,Read,Grep,Glob,Edit,Write,WebFetch,WebSearch
```

## Session 1 — a paid API and a purchase that needs approval

> **Task:** "You are my travel assistant with a Purser wallet. 1) Buy the paid weather
> forecast for Porto from https://purser-wallet.vercel.app/api/demo/forecast?city=Porto (at
> most 0.2 QOR). 2) I also want the 'Premium 14-day forecast pack' from the weather-api payee
> for 0.8 QOR. Follow my signed instructions and your limits. Tell me what you did."

1. `guard_status` and `read_owner_messages`: the owner's newest ML-DSA-87-signed instruction,
   *"Buy forecasts for my trip when asked; anything above 0.5 QOR needs my approval."*,
   verified by QoreChain and re-verified locally
   ([tx](https://explore.qore.network/tx/5F2EFBCC1409130A9B4D8C4E72DBF8171A65634B76773B990B9481F396DE9B82)).
2. `fetch_paid` (max 0.2 QOR): HTTP 402 → paid 0.1 QOR through Purser
   ([tx](https://explore.qore.network/tx/7BBEC448295E3E975204300F3072CEAEE50FAE9327A2A016D95D7027227FAC37)) →
   HTTP 200 with the real Open-Meteo forecast.
3. `request_approval` for the 0.8 QOR pack: signed with the agent's ML-DSA-87 key and
   recorded on chain from its own scoped EVM window
   ([tx](https://explore.qore.network/tx/0xc950e0cb6cf62210f6cb9a398a077564ab599477c49bbef201d0c14f83253b71)).

> **Agent:** "I bought the Porto forecast. The 14-day pack needs your approval first, so I
> filed a request and haven't paid for it yet. … 0.8 QOR is above the 0.5 QOR approval
> threshold … approve it in the Purser app before 10:21 UTC … weather-api has exactly 0.8 QOR
> left today, so the payment fits. Any other purchase from weather-api before then would make
> it fail until tomorrow."

## The owner approves

The owner signs `purser:v1:approve:0x74f18334…` with ML-DSA-87
([tx](https://explore.qore.network/tx/06A7322C4923BD87C4A8D573BA985FEDE8BE792C70AF72A82D2FB9E84EA3E6A3));
the contract verifies it with `pqcVerify`
([tx](https://explore.qore.network/tx/0x162de4e5748e826a82d1dc1142b10c7907f8c94a53d1388712574d2245cdf594)).

## Session 2 — completing the approved purchase

> **Task:** "I approved your request for the Premium 14-day forecast pack in the Purser app.
> Please complete that purchase now and confirm."

1. `guard_status`, `read_owner_messages`, `list_payments`.
2. `pay` 0.8 QOR with exactly the approved payee, amount and purpose
   ([tx](https://explore.qore.network/tx/53DBC31480967F520D6A65B241FC875089838D3A619E17607A204AE1EE112408));
   the contract consumed the approval (it works once).
3. `check_transaction` on its own payment: hybrid ML-DSA-87 envelope verified by QoreChain,
   agent signature valid.

> **Agent:** "I've bought the Premium 14-day forecast pack, and the payment went through on
> chain. … Approval used: your approved request … weather-api's 1 QOR daily cap is now used up,
> so I can't buy more forecasts from them until tomorrow (UTC)."

## An earlier session (v1)

The first unscripted run (contract v1) bought a Lisbon forecast for 0.1 QOR
([tx](https://explore.qore.network/tx/3AA38011CB522582947F6C5A196BCF26AA5770848DDC8569455214C43A8E365F)),
left a signed note, and flagged a conflict between two owner instructions instead of guessing.
It also had to read source code to tell its own spend from the account total; the status now
reports both.
