# Blockheight

A live Bitcoin network display that leads with the block height and runs entirely in the browser. No backend, no trackers, no third-party scripts. Formerly BitcoinWatch.

![Blockheight on desktop: block height, BTC price, sats per dollar, transaction pool, and halving countdown](img/screenshots/desktop.png)

<p align="center">
  <img src="img/screenshots/mobile.png" alt="Blockheight on mobile: the same live stats in a single-column layout" width="320">
</p>

**[Open Blockheight →](https://orangepane.github.io/blockheight/)** or clone it and run it yourself (see [Run](#run)).

## What it shows

- Block height, sats per dollar (moscow time), transaction pool size, next-block fee rate
- BTC price in USD, blocks to halving, network hashrate, retarget estimate
- Money supply, issuance remaining, % mined, market cap: derived locally, not fetched

Default board: height, price, sats per dollar, transaction pool, halving countdown, retarget. Add, remove, and configure displays freely; a display can rotate through several stats.

## Features

- Add, remove, and configure displays; a display can rotate through several stats
- Fullscreen mode per display
- Installable PWA: opens offline and shows last-known values
- Custom chain source in settings: a mempool.space-compatible instance or a libbitcoin `bs` server. Public instances see your IP; your own does not.
- Polls height every 10s, transaction pool, fees, and price every 30s, mining stats every 60s; pauses when the tab is hidden

## Run

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. Opening `index.html` directly also works, but PWA install needs http(s). Tests: `node --test tests/chainmath.test.js`.

## Data sources

- Chain: choose a backend in settings. The footer says which answered: `Powered by mempool.space` or `Powered by libbitcoin (bs)`.
  - **mempool.space API** (the service; default `https://mempool.space/api`, any compatible instance works). Falls over to `mempool.emzy.de` and `mempool.bitaroo.net`.
  - **libbitcoin server** (`bs` native REST, e.g. `https://wormer.libbitcoin.net:8143`). Height comes from `/v1/top/confirmed`, the transaction pool count and fee estimates from `/v1/fees`. Falls over to the community servers `wormer` and `carmine` on port 8143. Difficulty, hashrate and retarget are derived from block headers, landing within a hair of mempool.space's figures.
- Price: Kraken, with CoinGecko and Bitfinex as fallbacks. Every request times out after 8 seconds.
- Supply math is integer arithmetic on block height: each epoch pays 50/2^epoch BTC per block, halving every 210,000 blocks. The real ledger sits slightly below because a handful of historical coinbases underpaid; that is rounding noise.

Terminology: mempool.space is a service. A *mempool* is bitcoind's name for the transaction pool; libbitcoin calls the same thing the transaction pool.

## Why a mempool.space instance or libbitcoin server, not your own bitcoind?

`bitcoind`'s RPC server sends no CORS headers and has no option to allow them, so a browser page cannot talk to it directly. `monerod` can (via `--rpc-access-control-origins`), which is why Blockheight XMR points at a node. The browser-friendly equivalents of "your node" are a self-hosted [mempool.space instance](https://github.com/mempool/mempool), which serves its REST API with CORS enabled, and a [libbitcoin `bs`](https://libbitcoin.org/) server, whose native REST interface sends CORS headers by default.

Point settings at `http://192.168.1.10:4080/api` (mempool.space API) or `https://node.example.com:8143` (bs native REST).

### libbitcoin (bs) notes

- Use the **native REST** port: 8143 (https) or 8180 (http) on mainnet. Not the Esplora, Electrum or ZMQ port. A URL ending in `/v1` works too.
- `[native]` listens on localhost only by default; add `bind`/`safe` (and optionally `origin = orangepane.github.io`) to expose it. It refuses connections until the chain is current.
- Leave `credential` unset: the browser cannot send Basic auth to the native port (CORS preflight fails). Use a reverse proxy if you need auth.
- Numbers differ from mempool.space by design: each node sees its own transaction pool and `bs` fee estimates are fractional sat/vB. Height and difficulty match exactly.

Two browser rules to know:

- **A plain-`http` instance needs a plain-`http` page.** Browsers block `http` requests from an `https` page (mixed content), so a LAN instance will not work on the hosted version. Run Blockheight locally for that, or give your instance TLS and use an `https` URL.
- The origin must match exactly: scheme, host, and port. Use `https://orangepane.github.io` for the hosted version when configuring a reverse proxy, `http://localhost:8000` for a local one.

## Sister projects

- [Blockheight](https://orangepane.github.io/blockheight/): this one. Block height, price, sats per dollar, transaction pool, hashrate, halving countdown.
- [Blockheight XMR](https://orangepane.github.io/blockheight-xmr/): the same display for monero. Block height, hashrate, block reward, tx pool, XMR price.
- [btc-ticker](https://orangepane.github.io/btc-ticker/): the same idea, simpler. A live BTC price in 6 currencies on one static page.

Fonts are Red Hat Mono (SIL OFL 1.1). The Bitcoin logo is the public domain symbol by Bitboy; the PWA icons are generated from the official raster, cropped tight to the coin.
