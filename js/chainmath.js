/* chainmath.js — pure chain arithmetic: bits, hashrate, retarget, supply.
   No DOM, no storage, no network: tested directly under node --test. */
(function (root, factory) {
	var api = factory();
	if (typeof module === "object" && module.exports) module.exports = api;
	root.BW = root.BW || {};
	root.BW.chainmath = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
	"use strict";

	var HALVING_INTERVAL = 210000; // blocks between subsidy halvings
	var CAP_SATS = 21000000 * 1e8; // 21M BTC in satoshis
	var EPOCH_BLOCKS = 2016; // blocks per difficulty period
	var TARGET_SECONDS = 600; // target block interval
	var HASH_WINDOW = 432; // blocks in the hashrate window (3 days at 10 min)

	/* compact target: exponent in the top byte, 23-bit mantissa below; the
	   top mantissa bit is a sign bit that must be clear, and zero is invalid */
	function validBits(bits) {
		return (
			typeof bits === "number" &&
			Math.floor(bits) === bits &&
			bits >= 1 &&
			bits <= 0x207fffff &&
			(bits & 0x800000) === 0 &&
			(bits & 0x7fffff) !== 0
		);
	}

	function target(bits) {
		if (!validBits(bits)) return NaN;
		var e = (bits >>> 24) & 0xff;
		var m = bits & 0x7fffff;
		return m * Math.pow(256, e - 3);
	}

	function difficultyFromBits(bits) {
		if (!validBits(bits)) return NaN;
		var e = (bits >>> 24) & 0xff;
		var m = bits & 0x7fffff;
		return (65535 * Math.pow(256, 29 - e)) / m;
	}

	// expected hashes per block: 2^256 / (target + 1)
	function proofFromBits(bits) {
		var t = target(bits);
		if (!isFinite(t)) return NaN;
		return Math.pow(2, 256) / (t + 1);
	}

	/* percent change from oldBits to newBits; adjacent epochs only (the
	   protocol allows a factor of 4 either way, so exponents differ by at most 1) */
	function bitsChange(oldBits, newBits) {
		if (!validBits(oldBits) || !validBits(newBits)) return NaN;
		var oe = (oldBits >>> 24) & 0xff;
		var ne = (newBits >>> 24) & 0xff;
		var om = oldBits & 0x7fffff;
		var nm = newBits & 0x7fffff;
		var d = ne - oe;
		var r;
		if (d === -1) r = ((om << 8) * 100) / nm - 100;
		else if (d === 0) r = (om * 100) / nm - 100;
		else if (d === 1) r = (om * 100) / (nm << 8) - 100;
		else return NaN;
		return r > 300 ? 300 : r < -75 ? -75 : r;
	}

	/* hashrate over the N blocks ending at tip, the way Core's getnetworkhashps
	   does it: difficulty is constant inside an epoch, so the tip header and the
	   header N blocks back are enough. tip/start are {height, timestamp, bits}. */
	function estimateHashrate(tip, start, n) {
		if (!tip || !start) return NaN;
		if (!(tip.height > 0)) return NaN;
		if (!(tip.timestamp > start.timestamp)) return NaN;
		if (!isFinite(proofFromBits(tip.bits))) return NaN;
		if (!isFinite(proofFromBits(start.bits))) return NaN;
		n = n || HASH_WINDOW;
		var epochStart = Math.floor(tip.height / EPOCH_BLOCKS) * EPOCH_BLOCKS;
		var nTip = Math.min(n, tip.height - epochStart + 1);
		var nOld = n - nTip;
		if (nOld < 0) return NaN;
		var hashes = nTip * proofFromBits(tip.bits);
		if (nOld > 0) hashes += nOld * proofFromBits(start.bits);
		var rate = hashes / (tip.timestamp - start.timestamp);
		return isFinite(rate) ? rate : NaN;
	}

	/* retarget estimate, matching the estimate mempool.space publishes: from a
	   header inside the first 503 blocks of an epoch, blend in the 503 blocks
	   before the epoch scaled by the last retarget so the estimate is sane
	   early; otherwise use the epoch's own elapsed time.
	   Input: {tipHeight, tipTimestamp, epochStartTimestamp, epochStartBits,
	   prevEpochBits, quarterTimestamp, now} in seconds.
	   Returns {change, timeAvgMs, adjustedTimeAvgMs} or null. */
	function estimateRetarget(o) {
		if (!o) return null;
		var h = o.tipHeight;
		var now = o.now;
		if (typeof h !== "number" || h < 0 || !isFinite(h)) return null;
		if (!isFinite(now)) return null;
		if (!(o.epochStartTimestamp > 0)) return null;
		if (!isFinite(o.tipTimestamp)) return null;

		var inEpoch = h % EPOCH_BLOCKS;
		var elapsed = Math.max(0, now - o.epochStartTimestamp);
		var timeAvgSecs = inEpoch ? elapsed / inEpoch : TARGET_SECONDS;
		var adjustedSecs = timeAvgSecs;
		var change;

		if (o.quarterTimestamp != null && inEpoch < 503) {
			var prev = bitsChange(o.prevEpochBits, o.epochStartBits);
			if (!isFinite(prev)) return null;
			var span =
				elapsed + (o.epochStartTimestamp - o.quarterTimestamp) * (1 + prev / 100);
			if (!(span > 0)) return null;
			adjustedSecs = span / 503;
			change = (TARGET_SECONDS / (span / 504) - 1) * 100;
		} else {
			var actual = (inEpoch === EPOCH_BLOCKS - 1 ? o.tipTimestamp : now) - o.epochStartTimestamp;
			if (!(actual > 0)) return null;
			change = (TARGET_SECONDS / (actual / (inEpoch + 1)) - 1) * 100;
		}

		if (change > 300) change = 300;
		if (change < -75) change = -75;

		return {
			change: change,
			timeAvgMs: Math.floor(timeAvgSecs * 1000),
			adjustedTimeAvgMs: Math.floor(adjustedSecs * 1000),
		};
	}

	/* exact by protocol rules: each epoch pays 50/2^epoch BTC per block, integer
	   sats. Tip-inclusive: a chain tip at height H means blocks 0..H are mined, so
	   the loop runs while h <= height. The real ledger sits a hair below this — a
	   handful of historical coinbases underpaid their subsidy — but the delta is
	   rounding noise. */
	function supplySats(height) {
		var sats = 0;
		var subsidy = 50 * 1e8;
		var h = 0;
		while (h <= height) {
			var inEpoch = Math.min(HALVING_INTERVAL, height - h + 1); // +1: the tip block
			sats += inEpoch * subsidy;
			subsidy = Math.floor(subsidy / 2);
			h += HALVING_INTERVAL;
		}
		return sats;
	}

	return {
		HALVING_INTERVAL: HALVING_INTERVAL,
		CAP_SATS: CAP_SATS,
		EPOCH_BLOCKS: EPOCH_BLOCKS,
		HASH_WINDOW: HASH_WINDOW,
		validBits: validBits,
		target: target,
		difficultyFromBits: difficultyFromBits,
		proofFromBits: proofFromBits,
		bitsChange: bitsChange,
		estimateHashrate: estimateHashrate,
		estimateRetarget: estimateRetarget,
		supplySats: supplySats,
	};
});
