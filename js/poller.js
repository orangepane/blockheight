/* poller.js — data feeds.
   Chain source: mempool REST (default mempool.space; point settings at any
   instance, including a self-hosted mempool) or a libbitcoin bs node's native
   REST interface, chosen in settings. Failover walk per kind: fallbacks must be
   of the same kind, never across — mempool mirrors for mempool, wormer/carmine
   for libbitcoin. bitcoind itself is unreachable from a browser: its RPC server
   sends no CORS headers and has no option to allow them.
   Height: 10s. Mempool+fees: 30s. Price: 30s, Kraken -> CoinGecko -> Bitfinex. Mining: 60s.
   Supply, issuance, halving countdown, market cap: derived client-side from height+price. */
window.BW = window.BW || {};
(function (BW) {
	"use strict";

	var CHAIN_MS = 10000;
	var POOL_MS = 30000;
	var PRICE_MS = 30000;
	var MINING_MS = 60000;

	var LS_HEADERS = "bitcoinwatch.headers.v1";

	var cm = BW.chainmath;
	var http = BW.sources.http;

	var PRICE_SOURCES = [
		{
			name: "Kraken",
			url: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD",
			parse: function (j) {
				var r = j && j.result && (j.result.XXBTZUSD || j.result.XBTUSD);
				return r && r.c && parseFloat(r.c[0]); // last trade
			},
		},
		{
			name: "CoinGecko",
			url: "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd",
			parse: function (j) {
				return j && j.bitcoin && j.bitcoin.usd;
			},
		},
		{
			name: "Bitfinex",
			url: "https://api.bitfinex.com/v1/pubticker/btcusd",
			parse: function (j) {
				return j && parseFloat(j.last_price);
			},
		},
	];

	var sticky = { price: 0 }; // keep using the last source that worked
	var stickyInstance = 0; // same, for the chain feed
	var chainBusy = false; // a hung instance walk must not stack on the 10s tick
	var timers = [];
	var running = false;

	var tip = null; // latest libbitcoin top {height, header}
	var lastTip = null; // {height, hash} to spot a reorg

	/* ---------------- header cache (libbitcoin mining) ---------------- */

	var headerCache = loadHeaders();

	function num(v) {
		return typeof v === "number" && isFinite(v);
	}

	function loadHeaders() {
		try {
			var raw = localStorage.getItem(LS_HEADERS);
			if (raw) {
				var parsed = JSON.parse(raw);
				if (parsed && typeof parsed === "object") {
					var out = {};
					Object.keys(parsed).forEach(function (k) {
						var e = parsed[k];
						if (e && num(e.timestamp) && num(e.bits)) out[k] = e;
					});
					return out;
				}
			}
		} catch (e) {}
		return {};
	}

	function saveHeaders() {
		try {
			localStorage.setItem(LS_HEADERS, JSON.stringify(headerCache));
		} catch (e) {}
	}

	function headerClear() {
		headerCache = {};
		saveHeaders();
	}

	function headerGet(height, get) {
		var key = String(height);
		if (headerCache[key]) return Promise.resolve(headerCache[key]);
		return get("/v1/block/confirmed/" + height + "/header?format=json").then(function (hd) {
			if (!hd || !num(hd.timestamp) || !num(hd.bits)) {
				throw new Error("unparseable header");
			}
			var entry = { hash: hd.hash, timestamp: hd.timestamp, bits: hd.bits };
			headerCache[key] = entry;
			saveHeaders();
			return entry;
		});
	}

	// keep only the headers the current mining window needs
	function headerTrim(heights) {
		var keep = {};
		heights.forEach(function (h) {
			keep[String(h)] = true;
		});
		var changed = false;
		Object.keys(headerCache).forEach(function (k) {
			if (!keep[k]) {
				delete headerCache[k];
				changed = true;
			}
		});
		if (changed) saveHeaders();
	}

	var headerApi = {
		get: function (height) {
			return headerGet(height, chainGet);
		},
		trim: headerTrim,
	};

	/* ---------------- chain source walk ---------------- */

	function source() {
		return BW.sources.get(BW.store.get("instanceKind"));
	}

	/* walk instances starting from the last one that worked; the configured
	   instance is always first in the list, self-hosted ones included. Fallbacks
	   are within the same kind only. */
	function chainGet(path, asText) {
		var src = source();
		var own = src.normalize(BW.store.get("instanceUrl"));
		var bases = [own];
		src.fallbacks.forEach(function (u) {
			if (bases.indexOf(u) === -1) bases.push(u);
		});
		return (function attempt(step) {
			if (step >= bases.length) {
				return Promise.reject(new Error("all instances failed"));
			}
			var i = (stickyInstance + step) % bases.length;
			var base = bases[i];
			var p = asText ? http.text(base + path) : http.json(base + path);
			return p
				.then(function (v) {
					stickyInstance = i;
					BW.store.setStatus("chain", {
						ok: true,
						host: base.replace(/^https?:\/\//, ""),
						label: src.label,
					});
					return v;
				})
				.catch(function (err) {
					if (step + 1 < bases.length) return attempt(step + 1);
					throw err;
				});
		})(0);
	}

	function applyHeight(height) {
		var sats = cm.supplySats(height);
		var epoch = Math.floor(height / cm.HALVING_INTERVAL);
		BW.store.setValues({
			blockHeight: height,
			blocksToHalving: (epoch + 1) * cm.HALVING_INTERVAL - height,
			supply: sats / 1e8,
			issuanceRemaining: (cm.CAP_SATS - sats) / 1e8,
			pctMined: (sats / cm.CAP_SATS) * 100,
		});
	}

	function pollChain() {
		if (chainBusy) return; // three hanging instances can take 3x8s > the 10s tick
		chainBusy = true;
		var src = source();
		src.top(chainGet)
			.then(function (t) {
				var height = t.height;
				if (typeof height !== "number" || !isFinite(height) || height < 0) {
					throw new Error("unparseable height");
				}
				applyHeight(height);
				if (src.kind === "libbitcoin" && t.header) {
					// a reorg moves the tip backwards or swaps its hash at one height
					if (
						lastTip &&
						(height < lastTip.height ||
							(height === lastTip.height &&
								lastTip.hash &&
								t.header.hash &&
								t.header.hash !== lastTip.hash))
					) {
						headerClear();
					}
					lastTip = { height: height, hash: t.header.hash };
					tip = t;
				} else {
					tip = null;
				}
				BW.store.setStatus("chain", { ok: true });
			})
			.catch(function () {
				BW.store.setStatus("chain", { ok: false });
			})
			.finally(function () {
				chainBusy = false;
			});
	}

	function pollPool() {
		source()
			.pool(chainGet)
			.then(function (r) {
				var map = {};
				if (r && typeof r.count === "number") map.mempoolCount = r.count;
				if (r && num(r.feeRate)) map.feeRate = r.feeRate;
				if (Object.keys(map).length) BW.store.setValues(map);
			})
			.catch(function () {}); // mempool/fee cards just go stale
	}

	function getTip() {
		if (tip) return Promise.resolve(tip);
		return source().top(chainGet).then(function (t) {
			if (t && t.header) tip = t;
			return t;
		});
	}

	function pollMining() {
		var src = source();
		var p;
		if (src.kind === "libbitcoin") {
			p = getTip().then(function (t) {
				return src.mining(chainGet, headerApi, t);
			});
		} else {
			p = src.mining(chainGet);
		}
		p.then(function (out) {
			if (out && Object.keys(out).length) BW.store.setValues(out);
		}).catch(function () {}); // mining cards just go stale
	}

	/* walk the sources starting from the last one that worked; onValue gets the
	   first parseable answer, onFail runs only when every source is exhausted */
	function pollFeed(key, sources, onValue, onFail) {
		(function attempt(step) {
			if (step >= sources.length) {
				if (onFail) onFail();
				return;
			}
			var i = (sticky[key] + step) % sources.length;
			var s = sources[i];
			http.json(s.url)
				.then(function (j) {
					var v = s.parse(j);
					if (!v || isNaN(v)) throw new Error("unparseable " + key);
					sticky[key] = i;
					onValue(v, s.name);
				})
				.catch(function () {
					attempt(step + 1);
				});
		})(0);
	}

	function pollPrice() {
		pollFeed(
			"price",
			PRICE_SOURCES,
			function (p, name) {
				var map = { price: p, satsPerDollar: 1e8 / p };
				var h = BW.store.get("values").blockHeight; // market cap needs a height
				if (h !== undefined) map.marketCap = (cm.supplySats(h) / 1e8) * p;
				BW.store.setValues(map);
				BW.store.setStatus("price", { ok: true, source: name });
			},
			function () {
				BW.store.setStatus("price", { ok: false });
			}
		);
	}

	function every(ms, fn) {
		fn();
		timers.push(setInterval(fn, ms));
	}

	// a new choice must be tried first, not buried behind a stale sticky
	BW.store.subscribe("instanceUrl", function () {
		stickyInstance = 0;
		tip = null;
		lastTip = null;
	});
	BW.store.subscribe("instanceKind", function () {
		stickyInstance = 0;
		tip = null;
		lastTip = null;
		headerClear();
	});

	BW.poller = {
		start: function () {
			if (running) return;
			running = true;
			every(CHAIN_MS, pollChain);
			every(POOL_MS, pollPool);
			every(PRICE_MS, pollPrice);
			every(MINING_MS, pollMining);
		},

		stop: function () {
			running = false;
			timers.forEach(clearInterval);
			timers = [];
		},
	};
})(window.BW);
