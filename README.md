# BitcoinWatch

A live Bitcoin network display that runs entirely in the browser. No backend, no trackers, no third-party scripts.

![BitcoinWatch on desktop: block height, BTC price, sats per dollar, mempool, and halving countdown](img/screenshots/desktop.png)

<p align="center">
  <img src="img/screenshots/mobile.png" alt="BitcoinWatch on mobile: the same live stats in a single-column layout" width="320">
</p>

**[Open BitcoinWatch →](https://orangepane.github.io/bitcoinwatch/)** or clone it and run it yourself (see [Run](#run)).

## What it shows

- Block height, sats per dollar (moscow time), mempool size, next-block fee rate
- BTC price in USD, blocks to halving, network hashrate, retarget estimate
- Money supply, issuance remaining, % mined, market cap: derived locally, not fetched

Default board: height, price, sats per dollar, mempool, halving countdown, retarget. Add, remove, and configure displays freely; a display can rotate through several stats.

## Features

- Add, remove, and configure displays; a display can rotate through several stats
- Fullscreen mode per display
- Installable PWA: opens offline and shows last-known values
- Custom chain source in settings: a mempool instance or a libbitcoin `bs` server. Public instances see your IP; your own does not.
- Polls height every 10s, mempool, fees, and price every 30s, mining stats every 60s; pauses when the tab is hidden

## Run

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. Opening `index.html` directly also works, but PWA install needs http(s).

Tests for the chain math (difficulty, hashrate, retarget, supply):

```sh
node --test tests/chainmath.test.js
```

## Data sources

- Chain: choose a backend in settings.
  - **mempool.space API** (default `https://mempool.space/api`; point it at any mempool instance). Height, mempool, fees, hashrate, difficulty adjustment. Falls over to public mirrors (`mempool.emzy.de`, `mempool.bitaroo.net`) if the configured instance fails.
  - **libbitcoin server** (`bs` v4 native REST, e.g. `https://wormer.libbitcoin.net:8143` or your own). Height, mempool count and fee estimates come from `/v1/top/confirmed` and `/v1/fees`. Difficulty, hashrate (432-block window) and retarget estimate are derived from block headers, matching the mempool.space figures within a hair. Falls over to the community servers `wormer.libbitcoin.net` and `carmine.libbitcoin.net` on port 8143.
- The footer names the answering software: `Powered by mempool.space` or `Powered by libbitcoin (bs)`.
- Price: Kraken public API, with CoinGecko and Bitfinex as fallbacks. Every request is time-boxed to 8 seconds.
- Supply math is integer arithmetic on the block height: each epoch pays 50/2^epoch BTC per block, halving every 210,000 blocks. The real ledger sits slightly below the formula because a handful of historical coinbases underpaid their subsidy. The difference is rounding noise.

## Why a mempool instance or libbitcoin server, not your own bitcoind?

`bitcoind`'s RPC server sends no CORS headers and has no option to allow them, so a browser page cannot talk to it directly. `monerod` can (via `--rpc-access-control-origins`), which is why MoneroWatch points at a node. The browser-friendly equivalents of "your node" are a self-hosted [mempool](https://github.com/mempool/mempool) instance, which serves its REST API with CORS enabled, and a [libbitcoin `bs`](https://libbitcoin.org/) server, whose native REST interface sends CORS headers by default.

Point settings at a mempool instance, e.g. `http://192.168.1.10:4080/api`, or at a `bs` server's native REST port, e.g. `https://node.example.com:8143` (secure) or `http://192.168.1.10:8180` (clear). A node reachable from the browser over plain http needs a page served over http too (see below).

### libbitcoin (bs) notes

- Use the **native REST** port: 8143 (https) or 8180 (http) on mainnet; add 10,000 per test chain. Not the Esplora, Electrum or ZMQ port. A URL ending in `/v1` works too.
- Enable it in `bs.cfg`: `[native]` listens on localhost only by default; add `bind`/`safe` (and optionally `origin = orangepane.github.io`) to expose it. The port refuses connections while the node is still syncing (`node.delay_inbound`).
- Leave `credential` unset on the service the browser uses: native answers `OPTIONS` with 405, so a credentialed request fails CORS preflight. Put a reverse proxy in front if you need auth.
- Every native response the app reads asks for `?format=json`; `format=text` is little-endian hex, not decimal.
- Numbers differ from mempool.space by design: each node has its own mempool, `bs` fee estimates are fractional sat/vB, and hashrate/retarget are derived from headers. Height and difficulty match exactly.

Two browser rules to know:

- **A plain-`http` instance needs a plain-`http` page.** Browsers block `http` requests from an `https` page (mixed content), so a LAN instance will not work on the hosted version. The request fails silently and the widgets stop updating. Run BitcoinWatch locally for that, or give your instance TLS and use an `https` URL. The default public instance is `https`, so the hosted version works out of the box.
- The origin must match exactly: scheme, host, and port. Use `https://orangepane.github.io` for the hosted version when configuring a reverse proxy, `http://localhost:8000` for a local one.

## Sister projects

- [BitcoinWatch](https://orangepane.github.io/bitcoinwatch/): this one. Block height, price, sats per dollar, mempool, hashrate, halving countdown.
- [MoneroWatch](https://orangepane.github.io/monerowatch/): the same display for monero. Block height, hashrate, block reward, tx pool, XMR price.
- [btc-ticker](https://orangepane.github.io/btc-ticker/): the same idea, simpler. A live BTC price in 6 currencies on one static page.

Fonts are Red Hat Mono (SIL OFL 1.1). The Bitcoin logo is the public domain symbol by Bitboy; the PWA icons are generated from the official raster, cropped tight to the coin.
