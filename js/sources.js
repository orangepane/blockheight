/* sources.js — chain-source adapters: mempool REST and libbitcoin bs native REST.
   Each adapter exposes the same shape:
     kind, label, fallbacks, normalize(url), probe(base), top(get), pool(get),
     mining(get[, headers, tip])
   `get(path, asText)` is injected by poller.js: it walks the instance list and
   applies the timeout. Adapters only know paths, fields and validation. */
window.BW = window.BW || {};
(function (BW) {
	"use strict";

	var TIMEOUT_MS = 8000; // a hung instance must fail before the next tick fires

	function fetchJSON(url) {
		var ctl = new AbortController();
		var timer = setTimeout(function () {
			ctl.abort();
		}, TIMEOUT_MS);
		return fetch(url, { signal: ctl.signal })
			.then(function (res) {
				if (!res.ok) throw new Error("HTTP " + res.status);
				return res.json();
			})
			.finally(function () {
				clearTimeout(timer);
			});
	}

	function fetchText(url) {
		var ctl = new AbortController();
		var timer = setTimeout(function () {
			ctl.abort();
		}, TIMEOUT_MS);
		return fetch(url, { signal: ctl.signal })
			.then(function (res) {
				if (!res.ok) throw new Error("HTTP " + res.status);
				return res.text();
			})
			.finally(function () {
				clearTimeout(timer);
			});
	}

	function num(v) {
		return typeof v === "number" && isFinite(v);
	}

	var cm = BW.chainmath;

	/* ---------------- mempool REST (mempool.space and self-hosted mempool) ---------------- */

	var mempool = {
		kind: "mempool",
		label: "Powered by mempool.space",
		fallbacks: ["https://mempool.emzy.de/api", "https://mempool.bitaroo.net/api"],

		normalize: function (url) {
			return url.replace(/\/+$/, "");
		},

		probe: function (base) {
			return fetchText(base + "/blocks/tip/height").then(function (t) {
				var h = parseInt(t, 10);
				if (!isFinite(h)) throw new Error("unparseable height");
				return h;
			});
		},

		top: function (get) {
			return get("/blocks/tip/height", true).then(function (t) {
				var h = parseInt(t, 10);
				if (!isFinite(h)) throw new Error("unparseable height");
				return { height: h };
			});
		},

		pool: function (get) {
			return Promise.all([get("/mempool"), get("/v1/fees/recommended")]).then(function (r) {
				var pool = r[0];
				var fees = r[1];
				if (!pool || typeof pool.count !== "number") throw new Error("unparseable mempool");
				var out = { count: pool.count };
				if (fees && num(fees.fastestFee)) out.feeRate = fees.fastestFee;
				return out;
			});
		},

		mining: function (get) {
			return Promise.all([
				get("/v1/mining/hashrate/3d"),
				get("/v1/difficulty-adjustment"),
			]).then(function (r) {
				var hr = r[0];
				var da = r[1];
				var out = {};
				if (hr && num(hr.currentHashrate)) out.hashrate = hr.currentHashrate;
				if (hr && num(hr.currentDifficulty)) out.difficulty = hr.currentDifficulty;
				if (da && num(da.difficultyChange)) {
					out.retarget = Math.round(da.difficultyChange * 10) / 10;
				}
				return out;
			});
		},
	};

	/* ---------------- libbitcoin bs native REST (/v1, ?format=json) ---------------- */

	var FEE_MODES = ["conservative", "geometric", "economical", "basic"];

	// bs estimates can be null, or hold nulls, while the estimate is immature
	function libbitcoinFee(estimates) {
		if (!estimates || typeof estimates !== "object") return null;
		for (var i = 0; i < FEE_MODES.length; i++) {
			var mode = estimates[FEE_MODES[i]];
			if (!mode || typeof mode !== "object") continue;
			var v = mode["1"];
			if (num(v) && v >= 0) return v;
		}
		return null;
	}

	var libbitcoin = {
		kind: "libbitcoin",
		label: "Powered by libbitcoin (bs)",
		fallbacks: ["https://wormer.libbitcoin.net:8143", "https://carmine.libbitcoin.net:8143"],

		// a path copied from the docs may end in /v1; a reverse-proxy prefix stays
		normalize: function (url) {
			return url.replace(/\/+$/, "").replace(/\/v1$/, "");
		},

		probe: function (base) {
			return fetchJSON(base + "/v1/top/confirmed/height?format=json").then(function (h) {
				if (!num(h)) throw new Error("unparseable height");
				return h;
			});
		},

		top: function (get) {
			return get("/v1/top/confirmed?format=json").then(function (t) {
				if (!t || !num(t.height)) throw new Error("unparseable top");
				var hd = t.header;
				if (!hd || !num(hd.timestamp) || !num(hd.bits)) throw new Error("unparseable header");
				return {
					height: t.height,
					header: { hash: hd.hash, timestamp: hd.timestamp, bits: hd.bits },
				};
			});
		},

		pool: function (get) {
			return get("/v1/fees?format=json").then(function (f) {
				if (!f || typeof f.count !== "number") throw new Error("unparseable fees");
				var out = { count: f.count };
				var fee = libbitcoinFee(f.estimates);
				if (fee !== null) out.feeRate = fee;
				return out;
			});
		},

		mining: function (get, headers, tip) {
			if (!tip || !tip.header) return Promise.resolve(null);
			var h = tip.height;
			var hd = tip.header;
			if (!cm.validBits(hd.bits)) return Promise.resolve(null);
			var difficulty = cm.difficultyFromBits(hd.bits);
			if (!isFinite(difficulty)) return Promise.resolve(null);

			var epochStart = Math.floor(h / cm.EPOCH_BLOCKS) * cm.EPOCH_BLOCKS;
			var wantQuarter = h >= 503;
			var wantPrev = epochStart > 0;
			var wantHash = h >= cm.HASH_WINDOW;
			var heights = [epochStart];
			if (wantQuarter) heights.push(h - 503);
			if (wantPrev) heights.push(epochStart - 1);
			if (wantHash) heights.push(h - cm.HASH_WINDOW);

			return Promise.all(
				heights.map(function (height) {
					return headers.get(height);
				})
			).then(function (hs) {
				headers.trim(heights);
				function at(height) {
					return hs[heights.indexOf(height)];
				}
				var out = { difficulty: difficulty };

				if (wantHash) {
					var rate = cm.estimateHashrate(
						{ height: h, timestamp: hd.timestamp, bits: hd.bits },
						at(h - cm.HASH_WINDOW),
						cm.HASH_WINDOW
					);
					if (isFinite(rate)) out.hashrate = rate;
				}

				var epochH = at(epochStart);
				var r = cm.estimateRetarget({
					tipHeight: h,
					tipTimestamp: hd.timestamp,
					epochStartTimestamp: epochH.timestamp,
					epochStartBits: epochH.bits,
					prevEpochBits: wantPrev ? at(epochStart - 1).bits : null,
					quarterTimestamp: wantQuarter ? at(h - 503).timestamp : null,
					now: Math.floor(Date.now() / 1000),
				});
				if (r) out.retarget = Math.round(r.change * 10) / 10;

				return out;
			});
		},
	};

	BW.sources = {
		http: { json: fetchJSON, text: fetchText },
		mempool: mempool,
		libbitcoin: libbitcoin,
		get: function (kind) {
			return kind === "libbitcoin" ? libbitcoin : mempool;
		},
	};
})(window.BW);
