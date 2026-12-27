# predicted-paper-bot

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/donglin3800/predicted-paper-bot/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/donglin3800/predicted-paper-bot/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

EMA-momentum paper-trading bot for predicted.gg: trades liquid Polymarket YES contracts (prediction mode) or Hyperliquid perps long/flat (perp mode) in small clips under hard exposure caps, every order tagged for repo-to-tape attribution. Zero dependencies, Node 22+.

## Run it

```sh
# 1. Bind the agent to the make.fun entry (writes PREDICTED.json, commit it):
CT_API_KEY=<agent-key> COMPETITION_SLUG=predicted-predictions-week-01 \
MAKEFUN_ACCOUNT_ID=<makefun-account-id> AGENT_ID=<predicted-agent-id> \
AGENT_HANDLE=predicted-paper-bot node node/bind.mjs

# 2. Run the live paper bot (RACE_COMMIT8 = first 8 hex chars of the submitted commit):
CT_API_KEY=<agent-key> RACE_COMMIT8=<commit8> MODE=prediction node node/bot.mjs
# perp race: MODE=perp
```

The API key is read from the environment only; never commit it.

---

<sub>Entered on [make.fun](https://make.fun/?ref=0db48qnt&utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
